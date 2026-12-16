const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const { createLibraryToolkit, TOOL_DEFINITIONS } = require("./tools.cjs")

function makeSnapshot(extra = {}) {
    return {
        format: "kotomiref.dataset",
        formatVersion: "2.0",
        stateVersion: "0.2.0-20261216",
        domains: [
            { id: "domain:nlp", kind: "domain", level: "main", name: "NLP" },
            { id: "domain:llm", kind: "domain", level: "sub", name: "LLM", parent: "domain:nlp" },
        ],
        entities: [
            {
                id: "object:transformer",
                kind: "object",
                name: "Transformer",
                description: "Sequence architecture based on attention",
                subject: "domain:llm",
                relations: ["problem:long-context"],
            },
            {
                id: "problem:long-context",
                kind: "problem",
                name: "Long-context modeling",
                description: "Contexts beyond training length",
                subject: "domain:llm",
            },
        ],
        authors: [
            { id: "author:alice", kind: "author", name: "Alice Example" },
        ],
        affiliations: [
            { id: "affiliation:lab", kind: "affiliation", name: "Example Lab" },
        ],
        signatures: [
            {
                id: "signature:alice@lab",
                kind: "signature",
                name: "Alice Example",
                author: "author:alice",
                affiliation: "affiliation:lab",
            },
        ],
        articles: [
            {
                id: "article:main",
                kind: "article",
                title: "Main Paper",
                entityTags: ["object:transformer"],
                profiles: ["profile:p1"],
                primaryProfile: "profile:p1",
            },
        ],
        profiles: [
            {
                id: "profile:p1",
                kind: "profile",
                title: "Main Paper",
                publication: "Example Venue",
                year: 2026,
                abstract: "We study sparse attention.",
                signatures: ["signature:alice@lab"],
                citations: ["profile:p2"],
            },
            {
                id: "profile:p2",
                kind: "profile",
                title: "Cited Work",
                publication: "Other Venue",
                year: 2025,
            },
        ],
        ...extra,
    }
}

function makeToolkit(snapshot, overrides = {}) {
    const validateCandidate = overrides.validateCandidate || (async dataset => {
        if (dataset.invalid === true) {
            return {
                ok: false,
                errors: [{ path: "profiles[0].citations[0]", message: 'Reference "profile:missing" does not match any record in this dataset' }],
                warnings: [],
            }
        }
        return {
            ok: true,
            errors: [],
            warnings: [],
            summary: {
                mode: "merge",
                records: { total: 2, created: 2, updated: 0 },
            },
        }
    })
    return createLibraryToolkit({
        snapshot,
        validateCandidate,
        ...overrides,
    })
}

describe("LLM library tools", () => {
    test("exposes the expected tool definitions", () => {
        const names = TOOL_DEFINITIONS.map(tool => tool.function.name)
        expect(names).toEqual([
            "get_library_catalog",
            "search_library",
            "get_library_records",
            "read_library_article",
            "fetch_url",
            "validate_dataset",
            "submit_dataset",
        ])
    })

    test("returns a compact catalog with limits and truncation markers", async () => {
        const toolkit = makeToolkit(makeSnapshot())
        const result = await toolkit.execute("get_library_catalog", { limit: 1 })
        expect(result.ok).toBe(true)
        expect(result.content.stateVersion).toBe("0.2.0-20261216")
        expect(result.content.counts).toMatchObject({ entities: 2, profiles: 2, articles: 1 })
        expect(result.content.sections.entities).toHaveLength(1)
        expect(result.content.sections.profiles).toHaveLength(1)
        expect(result.content.truncatedSections).toContain("profiles")
        expect(result.content.note).toMatch(/truncated/)

        const filtered = await toolkit.execute("get_library_catalog", {
            sections: ["profiles"],
            limit: 10,
        })
        expect(Object.keys(filtered.content.sections)).toEqual(["profiles"])
        expect(filtered.content.sections.profiles).toHaveLength(2)
    })

    test("searches enriched names and relations, with section filters", async () => {
        const toolkit = makeToolkit(makeSnapshot())
        const byAuthor = await toolkit.execute("search_library", { query: "Alice Example" })
        expect(byAuthor.ok).toBe(true)
        const byAuthorSections = byAuthor.content.results.map(item => `${item.section}:${item.id}`)
        expect(byAuthorSections).toContain("profiles:profile:p1")
        expect(byAuthorSections).toContain("signatures:signature:alice@lab")
        expect(byAuthorSections).toContain("authors:author:alice")

        const byTag = await toolkit.execute("search_library", {
            query: "Transformer",
            sections: ["articles"],
        })
        expect(byTag.content.results).toEqual([
            expect.objectContaining({ section: "articles", id: "article:main", title: "Main Paper" }),
        ])

        const none = await toolkit.execute("search_library", { query: "definitely-not-present" })
        expect(none.content.total).toBe(0)
        expect(none.content.results).toEqual([])

        const missingQuery = await toolkit.execute("search_library", { query: "  " })
        expect(missingQuery.ok).toBe(false)
    })

    test("fetches full records and reports missing ids", async () => {
        const toolkit = makeToolkit(makeSnapshot())
        const result = await toolkit.execute("get_library_records", {
            ids: ["object:transformer", "profile:p1", "missing:id"],
        })
        expect(result.ok).toBe(true)
        expect(result.content.items).toHaveLength(2)
        expect(result.content.items[0]).toEqual({
            section: "entities",
            record: expect.objectContaining({ id: "object:transformer", kind: "object" }),
        })
        expect(result.content.items[1].record.citations).toEqual(["profile:p2"])
        expect(result.content.missing).toEqual(["missing:id"])

        const tooMany = await toolkit.execute("get_library_records", {
            ids: Array.from({ length: 21 }, (_, index) => `id:${index}`),
        })
        expect(tooMany.ok).toBe(false)
    })

    test("reads a library article file and resolves profile ids to their owning article", async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kotomiref-tools-"))
        try {
            const filePath = path.join(dir, "main.md")
            fs.writeFileSync(filePath, "# Main Paper\n\nThis is the full local paper text.", "utf-8")
            const snapshot = makeSnapshot()
            snapshot.articles[0].path = filePath
            const toolkit = makeToolkit(snapshot)

            const byArticle = await toolkit.execute("read_library_article", { id: "article:main" })
            expect(byArticle.ok).toBe(true)
            expect(byArticle.content.source).toBe("text")
            expect(byArticle.content.text).toContain("full local paper text")
            expect(byArticle.content.profiles.map(item => item.id)).toEqual(["profile:p1"])

            const byProfile = await toolkit.execute("read_library_article", { id: "profile:p1" })
            expect(byProfile.content.articleId).toBe("article:main")
            expect(byProfile.content.source).toBe("text")
        } finally {
            fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
        }
    })

    test("falls back to metadata for profiles without a local full text", async () => {
        const toolkit = makeToolkit(makeSnapshot())
        const result = await toolkit.execute("read_library_article", { id: "profile:p2" })
        expect(result.ok).toBe(true)
        expect(result.content.source).toBe("metadata")
        expect(result.content.text).toContain("Cited Work")
        expect(result.content.profiles.map(item => item.id)).toEqual(["profile:p2"])

        const missing = await toolkit.execute("read_library_article", { id: "profile:missing" })
        expect(missing.ok).toBe(false)
    })

    test("delegates URL fetching and reports fetch failures", async () => {
        let calls = []
        const toolkit = makeToolkit(makeSnapshot(), {
            fetchUrl: async (url, options) => {
                calls.push({ url, options })
                if (url.includes("fail")) throw new Error("HTTP 403 Forbidden")
                return {
                    input: url,
                    url,
                    finalUrl: url,
                    title: "Fetched Paper",
                    contentType: "text/html",
                    format: "html",
                    source: "landing",
                    text: "Fetched paper body",
                    truncated: false,
                    characters: 17,
                }
            },
        })
        const success = await toolkit.execute("fetch_url", { url: "https://example.test/paper", maxChars: 5000 })
        expect(success.ok).toBe(true)
        expect(success.content.title).toBe("Fetched Paper")
        expect(success.content.text).toBe("Fetched paper body")
        expect(calls[0].options).toMatchObject({ maxChars: 5000 })

        const failure = await toolkit.execute("fetch_url", { url: "https://example.test/fail" })
        expect(failure.ok).toBe(false)
        expect(failure.content.error).toMatch(/403/)
    })

    test("validates and submits candidates, returning validation errors without submitting", async () => {
        const toolkit = makeToolkit(makeSnapshot())
        const invalid = { invalid: true }
        const validation = await toolkit.execute("validate_dataset", { dataset: invalid })
        expect(validation.ok).toBe(false)
        expect(validation.content.errors[0].message).toMatch(/does not match/)
        expect(validation.summary).toMatch(/Invalid dataset/)

        const badSubmit = await toolkit.execute("submit_dataset", { dataset: invalid })
        expect(badSubmit.ok).toBe(false)
        expect(badSubmit.submitted).toBe(false)
        expect(badSubmit.content.errors).toHaveLength(1)

        const goodDataset = { format: "kotomiref.dataset" }
        const goodValidation = await toolkit.execute("validate_dataset", { dataset: goodDataset })
        expect(goodValidation.ok).toBe(true)
        expect(goodValidation.content.ok).toBe(true)

        const goodSubmit = await toolkit.execute("submit_dataset", { dataset: goodDataset })
        expect(goodSubmit.ok).toBe(true)
        expect(goodSubmit.submitted).toBe(true)
        expect(goodSubmit.dataset).toEqual(goodDataset)
        expect(goodSubmit.summary).toMatch(/Valid merge dataset/)
    })
})
