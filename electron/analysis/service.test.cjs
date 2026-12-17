const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const { createTables } = require("../db/sqlite/init.cjs")
const { AbastractDb } = require("../db/interface.cjs")
const { SqliteDbOps } = require("../db/sqlite/dbops.cjs")
const {
    SqliteTypeOps,
    SqliteNodeOps,
    SqliteRelOps,
    SqliteTypeRelOps,
    SqliteAttrOps,
} = require("../db/sqlite/actualops.cjs")
const { collectTypes } = require("../kg/init.cjs")
const refType = require("../kg/reftype.cjs")
const { CURRENT_STATE_VERSION, writeStateVersion } = require("../db/sqlite/stateversion.cjs")
const { getSampleDataset } = require("../api/dataset/sample.cjs")
const { importDataset } = require("../api/dataset/import.cjs")
const { createRagEngine } = require("./rag.cjs")
const { createAnalysisReportStore } = require("./reports.cjs")
const { createAnalysisService, buildContext } = require("./service.cjs")

const PNG = Buffer.from(
    "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c6300010000050001",
    "hex",
)
const PDF = Buffer.from("%PDF-1.4\n% service test\n", "utf-8")

function openMemoryDatabase() {
    try {
        const { DatabaseSync } = require("node:sqlite")
        return new DatabaseSync(":memory:")
    } catch {
        const Database = require("better-sqlite3")
        return new Database(":memory:")
    }
}

function createTestDb() {
    const raw = openMemoryDatabase()
    if (typeof raw.pragma === "function") raw.pragma("foreign_keys = ON")
    createTables(raw)
    const db = new AbastractDb(
        raw,
        SqliteDbOps,
        SqliteTypeOps,
        SqliteNodeOps,
        SqliteRelOps,
        SqliteTypeRelOps,
        SqliteAttrOps,
    )
    const { types } = collectTypes(refType)
    for (const type of types) {
        if (type && typeof type.toDb === "function") db.typeops.mergeType(type.toDb())
    }
    writeStateVersion(raw, CURRENT_STATE_VERSION)
    return { raw, db }
}

function sampleWithoutPaths() {
    const sample = getSampleDataset()
    for (const article of sample.articles) delete article.path
    return sample
}

describe("analysis service", () => {
    let tempDir
    let service
    let reportsDir
    let cacheDir
    let db

    beforeEach(() => {
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "kotomiref-analysis-service-"))
        reportsDir = path.join(tempDir, "analyses")
        cacheDir = path.join(tempDir, "rag-cache")
        const created = createTestDb()
        db = created.db
        const seeded = importDataset(db, JSON.stringify(sampleWithoutPaths()), { mode: "merge" })
        if (!seeded.ok) throw new Error(`Unable to seed library: ${JSON.stringify(seeded.errors)}`)
        const rag = createRagEngine({
            cacheDir,
            resolveSource: async () => null,
        })
        const reports = createAnalysisReportStore({ reportsDir })
        service = createAnalysisService({
            dbProvider: fn => fn(db),
            rag,
            reports,
            version: "test",
            embeddingStatusProvider: async () => ({ configured: false, model: null }),
        })
    })

    afterEach(() => {
        try {
            db?.dbops?.db?.close?.()
        } catch {
            // Ignore close errors.
        }
        fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    })

    test("lists modes, status and subject options", async () => {
        const modes = await service.getModes()
        expect(modes.ok).toBe(true)
        expect(modes.modes).toHaveLength(12)
        expect(modes.embedding).toEqual({ configured: false, model: null })
        const status = await service.getStatus()
        expect(status).toMatchObject({
            ok: true,
            version: "test",
            reportsDir,
            cacheDir,
            modes: 12,
        })
        const options = await service.subjectOptions("problem_landscape")
        expect(options.options.map(item => item.id)).toEqual(["problem:long-context"])
    })

    test("runs an analysis mode with graph, findings, evidence and LLM-ready context", async () => {
        const result = await service.runAnalysis({
            mode: "problem_landscape",
            subject: "problem:long-context",
            question: "What solutions address long-context attention?",
        })
        expect(result.ok).toBe(true)
        expect(result.mode).toBe("problem_landscape")
        expect(result.subject).toMatchObject({ id: "problem:long-context", label: "Long-context modeling" })
        expect(result.graph.nodes.length).toBeGreaterThan(3)
        expect(result.findings.length).toBeGreaterThan(0)
        expect(result.evidence.length).toBeGreaterThan(0)
        expect(result.evidence[0].id).toBe("E1")
        expect(result.retrieval.strategy).toBe("hybrid")
        expect(result.stats.evidenceCount).toBe(result.evidence.length)
        expect(result.context).toContain("# Kotomiref analysis context")
        expect(result.context).toContain("## Evidence")
        expect(result.context).toContain("[E1]")
        expect(result.context).toContain("## Use of this context")
        expect(result.generatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    })

    test("supports evidence search, optional subject and evidence limits", async () => {
        const result = await service.runAnalysis({
            mode: "evidence_search",
            question: "sparse attention for long context",
            evidenceLimit: 4,
        })
        expect(result.ok).toBe(true)
        expect(result.graph).toBeNull()
        expect(result.evidence.length).toBeLessThanOrEqual(4)
        expect(result.context).toContain("sparse attention")

        const focused = await service.retrieveEvidence({
            query: "what builds on flash attention?",
            subject: "article:flash-attention",
            limit: 3,
        })
        expect(focused.ok).toBe(true)
        expect(focused.subject).toMatchObject({ id: "article:flash-attention", label: "FlashAttention" })
        expect(focused.evidence.length).toBeGreaterThan(0)
        expect(focused.context).toContain("[E1]")
    })

    test("runs research gaps without a graph", async () => {
        const result = await service.runAnalysis({ mode: "research_gaps" })
        expect(result.ok).toBe(true)
        expect(result.graph).toBeNull()
        expect(result.stats.gaps.uncoveredEntities).toBeGreaterThanOrEqual(0)
        expect(result.findings.length).toBeGreaterThan(0)
        expect(result.context).toContain("## Deterministic findings")
        expect(result.context).not.toContain("## Graph")
    })

    test("reports analysis errors with stable codes", async () => {
        await expect(service.runAnalysis({ mode: "nope" })).rejects.toMatchObject({ code: "UNKNOWN_MODE" })
        await expect(service.runAnalysis({ mode: "problem_landscape" })).rejects.toMatchObject({ code: "SUBJECT_REQUIRED" })
        await expect(service.runAnalysis({ mode: "problem_landscape", subject: "problem:missing" })).rejects.toMatchObject({ code: "SUBJECT_NOT_FOUND" })
        await expect(service.runAnalysis({ mode: "evidence_search" })).rejects.toMatchObject({ code: "QUESTION_REQUIRED" })
        await expect(service.retrieveEvidence({ query: "" })).rejects.toMatchObject({ code: "QUESTION_REQUIRED" })
        await expect(service.retrieveEvidence({ query: "x", subject: "missing:id" })).rejects.toMatchObject({ code: "SUBJECT_NOT_FOUND" })
        await expect(service.runAnalysis({ mode: "evidence_search", question: "x".repeat(8001) })).rejects.toMatchObject({ code: "QUESTION_TOO_LONG" })
    })

    test("creates, lists, reads and deletes reports with assets and evidence", async () => {
        const created = await service.createReport({
            title: "Long-context review",
            mode: "problemLandscape",
            subject: "problem:long-context",
            question: "What solves long-context attention?",
            tags: ["attention", "review"],
            reportMarkdown: "# Review\n\n![chart](assets/chart.png)\n\nClaim [E1].",
            images: [{ name: "chart.png", contentBase64: PNG.toString("base64") }],
            pdf: { name: "review.pdf", contentBase64: PDF.toString("base64") },
            evidence: JSON.stringify([{ id: "E1", sourceId: "article:sparse-attention" }]),
        })
        expect(created.ok).toBe(true)
        expect(created.id).toMatch(/^analysis-/)
        expect(created.report).toMatchObject({
            title: "Long-context review",
            mode: "problem_landscape",
            modeLabel: "Problem Landscape",
            subject: "problem:long-context",
            subjectLabel: "Long-context modeling",
            hasMarkdown: true,
            hasPdf: true,
            imageCount: 1,
            evidenceCount: 1,
        })
        expect(created.report.tags).toEqual(["attention", "review"])

        const listed = await service.listReports({ query: "long-context", tag: "review" })
        expect(listed.ok).toBe(true)
        expect(listed.total).toBe(1)
        expect(listed.items[0].id).toBe(created.id)

        const fetched = await service.getReport(created.id)
        expect(fetched.ok).toBe(true)
        expect(fetched.report.reportMarkdown).toContain("Claim [E1]")
        expect(fetched.report.evidence).toEqual([{ id: "E1", sourceId: "article:sparse-attention" }])
        expect(fetched.report.images[0].url).toBe(`/api/v1/analyses/${created.id}/assets/chart.png`)
        expect(fetched.report.pdf.url).toBe(`/api/v1/analyses/${created.id}/pdf`)
        expect(fetched.report.assetDataUrls).toBeUndefined()

        const ui = await service.getReportForUi(created.id)
        expect(ui.ok).toBe(true)
        expect(ui.report.assetDataUrls["chart.png"]).toMatch(/^data:image\/png;base64,/)
        expect(ui.report.pdfDataUrl).toMatch(/^data:application\/pdf;base64,/)

        const asset = await service.getAsset(created.id, "chart.png")
        expect(asset.mime).toBe("image/png")
        expect(asset.data.equals(PNG)).toBe(true)
        const pdf = await service.getPdf(created.id)
        expect(pdf.mime).toBe("application/pdf")
        expect(pdf.data.equals(PDF)).toBe(true)

        const deleted = await service.deleteReport(created.id)
        expect(deleted).toMatchObject({ ok: true, id: created.id, deleted: true })
        expect((await service.listReports({})).total).toBe(0)
        await expect(service.getReport(created.id)).rejects.toMatchObject({ code: "REPORT_NOT_FOUND" })
    })

    test("accepts buffered uploads, custom modes and reports without a database label", async () => {
        const created = await service.createReport({
            title: "Buffered upload",
            mode: "custom_research_note",
            modeLabel: "Custom research note",
            subject: "custom:subject",
            tags: "one, two",
            reportMarkdown: "# Buffered\n\n![img](img.png)",
            images: [{ name: "img.png", data: PNG }],
            evidence: [{ id: "E1" }],
        })
        expect(created.report).toMatchObject({
            mode: "custom_research_note",
            modeLabel: "Custom research note",
            subjectLabel: null,
            tags: ["one", "two"],
            imageCount: 1,
        })
        const listed = await service.listReports({ mode: "custom_research_note" })
        expect(listed.total).toBe(1)
        expect((await service.listReports({ query: "# Buffered" })).total).toBe(1)
    })

    test("buildContext includes findings, graph, evidence and warnings with a size cap", () => {
        const context = buildContext({
            mode: "demo",
            label: "Demo",
            subject: { id: "problem:x", label: "X", type: "problem" },
            question: "Why?",
            graph: {
                nodes: [{ id: "problem:x", label: "X", type: "problem" }],
                edges: [{ from: "problem:x", to: "problem:y", type: "evolution" }],
            },
            findings: [{ severity: "warning", title: "Gap", detail: "No solution", recordIds: ["problem:x"] }],
            evidence: [{ id: "E1", title: "Source", sourceId: "article:a", section: "articles", kind: "article_text", locator: "chunk 1", score: 1.2, reasons: ["keyword"], text: "line one\nline two" }],
            stats: { nodes: 2, ignored: { nested: true } },
            warnings: ["A warning"],
        })
        expect(context).toContain("Demo (`demo`)")
        expect(context).toContain("[warning] Gap: No solution (refs: problem:x)")
        expect(context).toContain("X --evolution-->")
        expect(context).toContain("> line one")
        expect(context).toContain("> line two")
        expect(context).toContain("## Warnings")
        expect(context).toContain("- A warning")
    })
})
