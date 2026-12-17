const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const {
    htmlToText,
    isPrivateAddress,
    normalizeUrlOrDoi,
    fetchReadableUrl,
    extractTextFromFile,
} = require("./sources.cjs")

// PDF.js is imported dynamically and cold-start can exceed the default 5 s
// timeout on slower CI machines.
jest.setTimeout(20000)

function makeMinimalPdf(text) {
    const objects = [
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
        `<< /Length ${text.length} >>\nstream\n${text}\nendstream`,
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    let body = "%PDF-1.4\n"
    const offsets = []
    objects.forEach((object, index) => {
        offsets.push(body.length)
        body += `${index + 1} 0 obj\n${object}\nendobj\n`
    })
    const xrefOffset = body.length
    body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
    for (const offset of offsets) {
        body += `${String(offset).padStart(10, "0")} 00000 n \n`
    }
    body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`
    return Buffer.from(body, "binary")
}

const PUBLIC_LOOKUP = async () => [{ address: "93.184.216.34", family: 4 }]

function htmlResponse(html, status = 200) {
    return new Response(html, {
        status,
        headers: { "content-type": "text/html; charset=utf-8" },
    })
}

describe("LLM source readers", () => {
    test("converts HTML into readable text and strips scripts/styles", () => {
        const result = htmlToText(`
            <html>
              <head>
                <title>Attention &amp; Transformers</title>
                <style>.hidden { color: red; }</style>
                <script>alert("ignore me")</script>
              </head>
              <body>
                <h1>Paper Title</h1>
                <p>We study <strong>sparse</strong> attention.</p>
                <p>Second&nbsp;paragraph &lt;kept&gt;.</p>
              </body>
            </html>
        `)
        expect(result.title).toBe("Attention & Transformers")
        expect(result.text).toContain("Paper Title")
        expect(result.text).toContain("We study sparse attention.")
        expect(result.text).toContain("Second paragraph <kept>.")
        expect(result.text).not.toContain("ignore me")
        expect(result.text).not.toContain("color: red")
    })

    test("detects private and loopback addresses", () => {
        for (const address of ["127.0.0.1", "10.0.0.5", "192.168.1.2", "169.254.169.254", "::1", "fe80::1", "fd00::1"]) {
            expect(isPrivateAddress(address)).toBe(true)
        }
        for (const address of ["8.8.8.8", "93.184.216.34", "2606:4700:4700::1111"]) {
            expect(isPrivateAddress(address)).toBe(false)
        }
    })

    test("normalizes URLs and DOIs", () => {
        expect(normalizeUrlOrDoi("10.1000/example.paper")).toEqual({
            url: "https://doi.org/10.1000/example.paper",
            doi: "10.1000/example.paper",
        })
        expect(normalizeUrlOrDoi("doi: 10.1000/example.paper").doi).toBe("10.1000/example.paper")
        expect(normalizeUrlOrDoi("https://doi.org/10.1000/example.paper").doi).toBe("10.1000/example.paper")
        expect(() => normalizeUrlOrDoi("not a url")).toThrow(/valid http/)
        expect(() => normalizeUrlOrDoi("file:///etc/passwd")).toThrow(/http/)
    })

    test("blocks private URLs and redirects before fetching", async () => {
        let called = false
        await expect(fetchReadableUrl("http://127.0.0.1/private", {
            fetchImpl: async () => {
                called = true
                return htmlResponse("secret")
            },
            lookupImpl: PUBLIC_LOOKUP,
        })).rejects.toThrow(/Local\/private URLs are not allowed/)
        expect(called).toBe(false)

        await expect(fetchReadableUrl("https://public.example/redirect", {
            fetchImpl: async () => new Response("", {
                status: 302,
                headers: { location: "http://169.254.169.254/latest/meta-data" },
            }),
            lookupImpl: PUBLIC_LOOKUP,
        })).rejects.toThrow(/Local\/private URLs are not allowed/)
    })

    test("fetches and extracts HTML pages", async () => {
        const result = await fetchReadableUrl("https://example.test/paper", {
            fetchImpl: async () => htmlResponse(`
                <html><head><title>Example Paper</title></head>
                <body><h1>Abstract</h1><p>We present a new method.</p></body></html>
            `),
            lookupImpl: PUBLIC_LOOKUP,
        })
        expect(result.format).toBe("html")
        expect(result.title).toBe("Example Paper")
        expect(result.text).toContain("We present a new method.")
        expect(result.truncated).toBe(false)
        expect(result.doi).toBeNull()
    })

    test("fetches PDF URLs and extracts their text", async () => {
        const pdf = makeMinimalPdf("BT /F1 18 Tf 72 700 Td (Fetched PDF body) Tj ET")
        const result = await fetchReadableUrl("https://example.test/paper.pdf", {
            fetchImpl: async () => new Response(pdf, {
                status: 200,
                headers: { "content-type": "application/pdf" },
            }),
            lookupImpl: PUBLIC_LOOKUP,
        })
        expect(result.format).toBe("pdf")
        expect(result.text).toContain("Fetched PDF body")
    })

    test("falls back to Crossref metadata when a DOI landing page is blocked", async () => {
        const calls = []
        const result = await fetchReadableUrl("10.1000/example.paper", {
            fetchImpl: async (url) => {
                calls.push(url)
                if (url.startsWith("https://doi.org/")) {
                    return new Response("Forbidden", { status: 403 })
                }
                return new Response(JSON.stringify({
                    message: {
                        title: ["An Example Paper"],
                        author: [{ given: "Alice", family: "Example" }],
                        "container-title": ["Example Journal"],
                        issued: { "date-parts": [[2026]] },
                        DOI: "10.1000/example.paper",
                        URL: "https://example.test/paper",
                        abstract: "<jats:p>We study incremental ingestion.</jats:p>",
                    },
                }), {
                    status: 200,
                    headers: { "content-type": "application/json" },
                })
            },
            lookupImpl: PUBLIC_LOOKUP,
        })

        expect(calls[0]).toMatch(/^https:\/\/doi\.org\//)
        expect(result.format).toBe("doi-metadata")
        expect(result.source).toBe("crossref")
        expect(result.title).toBe("An Example Paper")
        expect(result.text).toContain("Authors: Alice Example")
        expect(result.text).toContain("Abstract: We study incremental ingestion.")
    })

    test("extracts text from local text and PDF files", async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kotomiref-sources-"))
        try {
            const textPath = path.join(dir, "notes.md")
            fs.writeFileSync(textPath, "# Notes\n\nA local note about attention.", "utf-8")
            const textResult = await extractTextFromFile(textPath)
            expect(textResult.format).toBe("text")
            expect(textResult.text).toContain("A local note about attention.")

            const pdfPath = path.join(dir, "paper.pdf")
            fs.writeFileSync(pdfPath, makeMinimalPdf("BT /F1 18 Tf 72 700 Td (Local PDF body) Tj ET"))
            const pdfResult = await extractTextFromFile(pdfPath)
            expect(pdfResult.format).toBe("pdf")
            expect(pdfResult.text).toContain("Local PDF body")
        } finally {
            fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
        }
    })
})
