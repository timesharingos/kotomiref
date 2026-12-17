const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const { createAnalysisReportStore, detectImageMime, isPdf, safeAssetName } = require("./reports.cjs")
const { backupAnalysisData, restoreAnalysisData, clearAnalysisData } = require("./backup.cjs")

const PNG = Buffer.from(
    "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c6300010000050001",
    "hex",
)
const PDF = Buffer.from("%PDF-1.4\n% test report\n", "utf-8")

async function withDir(run) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kotomiref-reports-"))
    try {
        return await run(dir)
    } finally {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
}

function storeFor(dir) {
    return createAnalysisReportStore({ reportsDir: path.join(dir, "analyses") })
}

describe("analysis report store", () => {
    test("validates binary types and safe asset names", () => {
        expect(detectImageMime(PNG)).toBe("image/png")
        expect(detectImageMime(Buffer.from("not an image"))).toBeNull()
        expect(isPdf(PDF)).toBe(true)
        expect(isPdf(Buffer.from("not a pdf"))).toBe(false)
        expect(safeAssetName("../weird chart.png", "image/png", new Set())).toBe("weird-chart.png")
        const used = new Set()
        expect(safeAssetName("chart", "image/png", used)).toBe("chart.png")
        expect(safeAssetName("chart.png", "image/png", used)).toBe("chart-2.png")
    })

    test("creates a Markdown report with images, PDF and evidence, then lists and reads it", () => {
        return withDir(async (dir) => {
            const store = storeFor(dir)
            const created = await store.createReport({
                title: "Sparse attention review",
                mode: "problem_landscape",
                modeLabel: "Problem Landscape",
                subject: "problem:long-context",
                subjectLabel: "Long-context modeling",
                question: "What solves long-context attention?",
                tags: ["attention", "survey", "attention"],
                reportMarkdown: "# Review\n\n![chart](assets/chart.png)\n\nEvidence [E1].",
                images: [{ name: "chart.png", data: PNG }],
                pdf: { name: "review.pdf", data: PDF },
                evidence: [{ id: "E1", sourceId: "article:sparse-attention", text: "evidence" }],
            })
            expect(created.report.id).toMatch(/^analysis-/)
            expect(created.summary).toMatchObject({
                title: "Sparse attention review",
                mode: "problem_landscape",
                modeLabel: "Problem Landscape",
                hasMarkdown: true,
                hasPdf: true,
                imageCount: 1,
                evidenceCount: 1,
            })
            expect(created.summary.tags).toEqual(["attention", "survey"])
            expect(created.summary.pdfName).toBe("review.pdf")

            const all = await store.listReports({})
            expect(all.total).toBe(1)
            expect(all.items[0].id).toBe(created.report.id)
            expect((await store.listReports({ query: "long-context" })).total).toBe(1)
            expect((await store.listReports({ query: "assets/chart" })).total).toBe(1)
            expect((await store.listReports({ query: "nothing matches" })).total).toBe(0)
            expect((await store.listReports({ mode: "problem_landscape" })).total).toBe(1)
            expect((await store.listReports({ mode: "domain_overview" })).total).toBe(0)
            expect((await store.listReports({ tag: "survey" })).total).toBe(1)
            expect((await store.listReports({ tag: "missing" })).total).toBe(0)

            const report = await store.getReport(created.report.id)
            expect(report.reportMarkdown).toContain("assets/chart.png")
            expect(report.evidence).toEqual([{ id: "E1", sourceId: "article:sparse-attention", text: "evidence" }])
            expect(report.images[0]).toMatchObject({ name: "chart.png", mime: "image/png" })

            const ui = await store.getReportForUi(created.report.id)
            expect(ui.assetDataUrls["chart.png"]).toMatch(/^data:image\/png;base64,/)
            expect(ui.pdfDataUrl).toMatch(/^data:application\/pdf;base64,/)
            expect(ui.reportMarkdown).toContain("# Review")

            const asset = await store.getAsset(created.report.id, "chart.png")
            expect(asset.mime).toBe("image/png")
            expect(asset.data.equals(PNG)).toBe(true)
            const pdf = await store.getPdf(created.report.id)
            expect(pdf.mime).toBe("application/pdf")
            expect(pdf.data.equals(PDF)).toBe(true)
        })
    })

    test("supports Markdown-only and PDF-only reports", () => {
        return withDir(async (dir) => {
            const store = storeFor(dir)
            const markdownOnly = await store.createReport({
                title: "Markdown only",
                reportMarkdown: "# Notes",
                tags: "a, b, c",
            })
            expect(markdownOnly.summary.hasPdf).toBe(false)
            expect(markdownOnly.summary.tags).toEqual(["a", "b", "c"])
            const pdfOnly = await store.createReport({
                title: "PDF only",
                pdf: { name: "paper.pdf", data: PDF },
            })
            expect(pdfOnly.summary.hasMarkdown).toBe(false)
            expect(pdfOnly.summary.hasPdf).toBe(true)
            expect(pdfOnly.summary.evidenceCount).toBe(0)
            expect((await store.getReport(pdfOnly.report.id)).reportMarkdown).toBe("")
            expect((await store.listReports({})).total).toBe(2)
        })
    })

    test("rejects invalid reports and invalid ids", () => {
        return withDir(async (dir) => {
            const store = storeFor(dir)
            await expect(store.createReport({ title: "Empty", reportMarkdown: "  " })).rejects.toMatchObject({ code: "REPORT_EMPTY" })
            await expect(store.createReport({ title: "", reportMarkdown: "# x" })).rejects.toMatchObject({ code: "REPORT_TITLE_REQUIRED" })
            await expect(store.createReport({
                title: "Bad image",
                reportMarkdown: "# x",
                images: [{ name: "bad.png", data: Buffer.from("not an image") }],
            })).rejects.toMatchObject({ code: "REPORT_IMAGE_UNSUPPORTED" })
            await expect(store.createReport({
                title: "Bad pdf",
                pdf: { name: "bad.pdf", data: Buffer.from("not a pdf") },
            })).rejects.toMatchObject({ code: "REPORT_PDF_UNSUPPORTED" })
            await expect(store.createReport({
                title: "Too many",
                reportMarkdown: "# x",
                images: Array.from({ length: 21 }, (_, index) => ({ name: `i${index}.png`, data: PNG })),
            })).rejects.toMatchObject({ code: "REPORT_TOO_MANY_IMAGES" })
            await expect(store.createReport({
                title: "Bad evidence",
                reportMarkdown: "# x",
                evidence: "not an object",
            })).rejects.toMatchObject({ code: "REPORT_EVIDENCE_INVALID" })
            await expect(store.getReport("../escape")).rejects.toMatchObject({ code: "INVALID_REPORT_ID" })
            await expect(store.getReport("analysis-does-not-exist")).rejects.toMatchObject({ code: "REPORT_NOT_FOUND" })
            await expect(store.deleteReport("analysis-does-not-exist")).rejects.toMatchObject({ code: "REPORT_NOT_FOUND" })
            await expect(store.getAsset("analysis-does-not-exist", "a.png")).rejects.toMatchObject({ code: "REPORT_NOT_FOUND" })
            expect((await store.listReports({})).total).toBe(0)
        })
    })

    test("rejects an empty report image and oversized markdown/evidence", () => {
        return withDir(async (dir) => {
            const store = storeFor(dir)
            await expect(store.createReport({
                title: "Empty image",
                reportMarkdown: "# x",
                images: [{ name: "empty.png", data: Buffer.alloc(0) }],
            })).rejects.toMatchObject({ code: "REPORT_IMAGE_EMPTY" })
            await expect(store.createReport({
                title: "Huge markdown",
                reportMarkdown: "x".repeat(2 * 1024 * 1024 + 1),
            })).rejects.toMatchObject({ code: "REPORT_MARKDOWN_TOO_LARGE" })
            await expect(store.createReport({
                title: "Huge evidence",
                reportMarkdown: "# x",
                evidence: { data: "x".repeat(3 * 1024 * 1024 + 1) },
            })).rejects.toMatchObject({ code: "REPORT_EVIDENCE_TOO_LARGE" })
        })
    })
})

describe("analysis backup and restore", () => {
    test("copies reports into a backup and restores them, clearing cache on reset", () => {
        return withDir(async (dir) => {
            const userDataDir = path.join(dir, "userData")
            const backupDir = path.join(dir, "backup")
            const store = createAnalysisReportStore({ reportsDir: path.join(userDataDir, "analyses") })
            fs.mkdirSync(path.join(userDataDir, "rag-cache"), { recursive: true })
            fs.writeFileSync(path.join(userDataDir, "rag-cache", "cache.json"), "{}", "utf-8")
            const created = await store.createReport({
                title: "Backup me",
                reportMarkdown: "# Backup\n\n![x](assets/x.png)",
                images: [{ name: "x.png", data: PNG }],
                tags: ["backup"],
            })
            expect(backupAnalysisData({ userDataDir, targetDir: backupDir }).copied).toBe(true)
            expect(fs.existsSync(path.join(backupDir, "analyses", created.report.id, "meta.json"))).toBe(true)
            expect(fs.existsSync(path.join(backupDir, "analyses", created.report.id, "assets", "x.png"))).toBe(true)

            await store.deleteReport(created.report.id)
            expect((await store.listReports({})).total).toBe(0)
            expect(restoreAnalysisData({ userDataDir, sourceDir: backupDir }).restored).toBe(true)
            expect((await store.listReports({})).total).toBe(1)
            expect((await store.getReportForUi(created.report.id)).assetDataUrls["x.png"]).toMatch(/^data:image\/png/)

            clearAnalysisData({ userDataDir })
            expect(fs.existsSync(path.join(userDataDir, "analyses"))).toBe(false)
            expect(fs.existsSync(path.join(userDataDir, "rag-cache"))).toBe(false)
        })
    })

    test("removes stale analysis data when a backup has no reports", () => {
        return withDir(async (dir) => {
            const userDataDir = path.join(dir, "userData")
            const backupDir = path.join(dir, "empty-backup")
            const store = createAnalysisReportStore({ reportsDir: path.join(userDataDir, "analyses") })
            fs.mkdirSync(backupDir, { recursive: true })
            await store.createReport({ title: "Keep?", reportMarkdown: "# x" })
            backupAnalysisData({ userDataDir, targetDir: backupDir })
            await store.createReport({ title: "Newer", reportMarkdown: "# y" })
            expect((await store.listReports({})).total).toBe(2)
            restoreAnalysisData({ userDataDir, sourceDir: backupDir })
            const after = await store.listReports({})
            expect(after.total).toBe(1)
            expect(after.items[0].title).toBe("Keep?")
        })
    })
})
