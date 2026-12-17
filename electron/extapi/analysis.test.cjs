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
const { createRagEngine } = require("../analysis/rag.cjs")
const { createAnalysisReportStore } = require("../analysis/reports.cjs")
const { createAnalysisService } = require("../analysis/service.cjs")
const { createExtApiService } = require("./service.cjs")
const { createExtApiMcpHandler } = require("./mcp.cjs")
const { createExtApiServer } = require("./server.cjs")

const TOKEN = "analysis-test-token-0123456789abcdefghijklmnopqrstuvwxyz"
const PNG = Buffer.from(
    "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c6300010000050001",
    "hex",
)
const PDF = Buffer.from("%PDF-1.4\n% external api analysis test\n", "utf-8")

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

function parseMcpResponse(text) {
    const messages = []
    for (const line of String(text).split(/\r?\n/)) {
        if (!line.startsWith("data:")) continue
        try {
            messages.push(JSON.parse(line.slice(5).trim()))
        } catch {
            // Ignore non-JSON keep-alive lines.
        }
    }
    if (messages.length > 0) return messages
    try {
        return [JSON.parse(text)]
    } catch {
        return []
    }
}

describe("external API analysis and report integration", () => {
    let server
    let baseUrl
    let config
    let tempDir
    let db

    async function api(method, pathname, { body, headers = {}, raw = false } = {}) {
        const response = await fetch(`${baseUrl}${pathname}`, {
            method,
            headers: {
                Authorization: `Bearer ${TOKEN}`,
                ...(body !== undefined && !(body instanceof FormData) ? { "content-type": "application/json" } : {}),
                ...headers,
            },
            ...(body !== undefined ? { body: body instanceof FormData ? body : JSON.stringify(body) } : {}),
        })
        if (raw) return response
        const text = await response.text()
        let json = null
        try {
            json = JSON.parse(text)
        } catch {
            json = null
        }
        return { response, json, text }
    }

    async function mcp(payload) {
        const response = await fetch(`${baseUrl}/mcp`, {
            method: "POST",
            headers: {
                Authorization: `Bearer ${TOKEN}`,
                "content-type": "application/json",
                accept: "application/json, text/event-stream",
            },
            body: JSON.stringify(payload),
        })
        const text = await response.text()
        return { response, messages: parseMcpResponse(text), text }
    }

    beforeAll(async () => {
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "kotomiref-extapi-analysis-"))
        const created = createTestDb()
        db = created.db
        const seeded = importDataset(db, JSON.stringify(sampleWithoutPaths()), { mode: "merge" })
        if (!seeded.ok) throw new Error(`Unable to seed library: ${JSON.stringify(seeded.errors)}`)
        config = {
            enabled: true,
            host: "127.0.0.1",
            port: 0,
            token: TOKEN,
            allowMergeImport: false,
            allowRecordCrud: false,
            allowDeletes: false,
        }
        const service = createExtApiService({
            dbProvider: fn => fn(db),
            configProvider: () => config,
            resolveArticlePath: () => null,
            fetchUrl: async () => ({ text: "", truncated: false }),
            deleteHandler: async () => ({ success: true }),
            version: "test",
        })
        const rag = createRagEngine({
            cacheDir: path.join(tempDir, "rag-cache"),
            resolveSource: async () => null,
        })
        const reports = createAnalysisReportStore({ reportsDir: path.join(tempDir, "analyses") })
        const analysisService = createAnalysisService({
            dbProvider: fn => fn(db),
            rag,
            reports,
            version: "test",
            embeddingStatusProvider: async () => ({ configured: false, model: null }),
        })
        const mcpHandler = createExtApiMcpHandler({
            service,
            analysis: analysisService,
            version: "test",
        })
        server = createExtApiServer({
            service,
            analysisService,
            getConfig: () => config,
            mcpHandler,
            getSkill: () => null,
            getOpenApi: () => ({ openapi: "3.1.0" }),
            version: "test",
        })
        await server.start({ host: "127.0.0.1", port: 0 })
        const info = server.getInfo()
        baseUrl = `http://127.0.0.1:${info.port}`
    })

    afterAll(async () => {
        if (server) await server.stop()
        try {
            db?.dbops?.db?.close?.()
        } catch {
            // Ignore close errors.
        }
        fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    })

    beforeEach(() => {
        config.allowDeletes = false
    })

    test("requires authentication for analysis and report routes", async () => {
        const response = await fetch(`${baseUrl}/api/v1/analysis/modes`)
        expect(response.status).toBe(401)
        const reports = await fetch(`${baseUrl}/api/v1/analyses`)
        expect(reports.status).toBe(401)
    })

    test("lists modes and runs analysis modes with RAG evidence", async () => {
        const modes = await api("GET", "/api/v1/analysis/modes")
        expect(modes.response.status).toBe(200)
        expect(modes.json.ok).toBe(true)
        expect(modes.json.modes).toHaveLength(12)
        expect(modes.json.embedding).toEqual({ configured: false, model: null })

        const run = await api("POST", "/api/v1/analysis/run", {
            body: {
                mode: "problem_landscape",
                subject: "problem:long-context",
                question: "What solves long-context attention?",
                evidenceLimit: 5,
            },
        })
        expect(run.response.status).toBe(200)
        expect(run.json.ok).toBe(true)
        expect(run.json.mode).toBe("problem_landscape")
        expect(run.json.graph.nodes.length).toBeGreaterThan(2)
        expect(run.json.evidence.length).toBeGreaterThan(0)
        expect(run.json.evidence.length).toBeLessThanOrEqual(5)
        expect(run.json.evidence[0].id).toBe("E1")
        expect(run.json.context).toContain("## Evidence")
        expect(run.json.retrieval.strategy).toBe("hybrid")

        const gaps = await api("POST", "/api/v1/analysis/run", { body: { mode: "research_gaps" } })
        expect(gaps.response.status).toBe(200)
        expect(gaps.json.graph).toBeNull()
        expect(gaps.json.findings.length).toBeGreaterThan(0)

        const evidence = await api("POST", "/api/v1/analysis/evidence", {
            body: { query: "flash attention", subject: "article:flash-attention", limit: 3 },
        })
        expect(evidence.response.status).toBe(200)
        expect(evidence.json.evidence.length).toBeLessThanOrEqual(3)
        expect(evidence.json.context).toContain("# Kotomiref analysis context")

        const missing = await api("POST", "/api/v1/analysis/run", { body: { mode: "problem_landscape" } })
        expect(missing.response.status).toBe(400)
        expect(missing.json.ok).toBe(false)
        expect(missing.json.code).toBe("SUBJECT_REQUIRED")

        const unknown = await api("POST", "/api/v1/analysis/run", { body: { mode: "unknown_mode" } })
        expect(unknown.response.status).toBe(400)
        expect(unknown.json.code).toBe("UNKNOWN_MODE")

        const unauthorized = await api("POST", "/api/v1/analysis/evidence", { body: { query: "x" }, headers: { Authorization: "Bearer wrong" } })
        expect(unauthorized.response.status).toBe(401)
    })

    test("creates JSON reports with Markdown, image, PDF and evidence, then searches and serves assets", async () => {
        const created = await api("POST", "/api/v1/analyses", {
            body: {
                title: "JSON analysis report",
                mode: "problem_landscape",
                subject: "problem:long-context",
                question: "What solves long-context attention?",
                tags: ["json", "attention"],
                reportMarkdown: "# JSON report\n\n![chart](assets/chart.png)\n\nClaim [E1].",
                images: [{ name: "chart.png", contentBase64: PNG.toString("base64") }],
                pdf: { name: "json-report.pdf", contentBase64: PDF.toString("base64") },
                evidence: [{ id: "E1", sourceId: "article:sparse-attention", text: "evidence" }],
            },
        })
        expect(created.response.status).toBe(201)
        expect(created.json.ok).toBe(true)
        expect(created.json.id).toMatch(/^analysis-/)
        expect(created.json.report).toMatchObject({
            title: "JSON analysis report",
            mode: "problem_landscape",
            modeLabel: "Problem Landscape",
            subjectLabel: "Long-context modeling",
            imageCount: 1,
            evidenceCount: 1,
            hasPdf: true,
        })
        const id = created.json.id

        const list = await api("GET", "/api/v1/analyses?query=JSON%20report&tag=json")
        expect(list.response.status).toBe(200)
        expect(list.json.total).toBe(1)
        expect(list.json.items[0].id).toBe(id)

        const fetched = await api("GET", `/api/v1/analyses/${id}`)
        expect(fetched.response.status).toBe(200)
        expect(fetched.json.report.reportMarkdown).toContain("Claim [E1]")
        expect(fetched.json.report.evidence).toEqual([{ id: "E1", sourceId: "article:sparse-attention", text: "evidence" }])
        expect(fetched.json.report.images[0].url).toBe(`/api/v1/analyses/${id}/assets/chart.png`)
        expect(fetched.json.report.pdf.url).toBe(`/api/v1/analyses/${id}/pdf`)

        const image = await api("GET", `/api/v1/analyses/${id}/assets/chart.png`, { raw: true })
        expect(image.status).toBe(200)
        expect(image.headers.get("content-type")).toBe("image/png")
        expect(Buffer.from(await image.arrayBuffer()).equals(PNG)).toBe(true)

        const pdf = await api("GET", `/api/v1/analyses/${id}/pdf`, { raw: true })
        expect(pdf.status).toBe(200)
        expect(pdf.headers.get("content-type")).toBe("application/pdf")
        expect(Buffer.from(await pdf.arrayBuffer()).equals(PDF)).toBe(true)

        const blockedDelete = await api("DELETE", `/api/v1/analyses/${id}`)
        expect(blockedDelete.response.status).toBe(403)
        config.allowDeletes = true
        const deleted = await api("DELETE", `/api/v1/analyses/${id}`)
        expect(deleted.response.status).toBe(200)
        expect(deleted.json).toMatchObject({ ok: true, id, deleted: true })
        expect((await api("GET", `/api/v1/analyses/${id}`)).response.status).toBe(404)
    })

    test("creates multipart reports with a Markdown file, images and PDF", async () => {
        const form = new FormData()
        form.append("title", "Multipart analysis report")
        form.append("mode", "domain_overview")
        form.append("subject", "domain:llm")
        form.append("question", "What is in this domain?")
        form.append("tags", JSON.stringify(["multipart", "domain"]))
        form.append("evidence", JSON.stringify([{ id: "E1", text: "multipart evidence" }]))
        form.append("report", new Blob(["# Multipart report\n\n![figure](figure.png)"], { type: "text/markdown" }), "report.md")
        form.append("images", new Blob([PNG], { type: "image/png" }), "figure.png")
        form.append("pdf", new Blob([PDF], { type: "application/pdf" }), "multipart.pdf")
        const created = await api("POST", "/api/v1/analyses", { body: form })
        expect(created.response.status).toBe(201)
        expect(created.json.report).toMatchObject({
            title: "Multipart analysis report",
            mode: "domain_overview",
            modeLabel: "Domain Overview",
            subjectLabel: "LLM",
            imageCount: 1,
            evidenceCount: 1,
            hasMarkdown: true,
            hasPdf: true,
        })
        expect(created.json.report.tags).toEqual(["multipart", "domain"])
        const fetched = await api("GET", `/api/v1/analyses/${created.json.id}`)
        expect(fetched.json.report.reportMarkdown).toContain("Multipart report")
        expect(fetched.json.report.evidence).toEqual([{ id: "E1", text: "multipart evidence" }])
    })

    test("validates report submissions", async () => {
        const empty = await api("POST", "/api/v1/analyses", { body: { title: "Empty" } })
        expect(empty.response.status).toBe(400)
        expect(empty.json.code).toBe("REPORT_EMPTY")
        const badImage = await api("POST", "/api/v1/analyses", {
            body: { title: "Bad image", reportMarkdown: "# x", images: [{ name: "x.png", contentBase64: Buffer.from("no").toString("base64") }] },
        })
        expect(badImage.response.status).toBe(400)
        expect(badImage.json.code).toBe("REPORT_IMAGE_UNSUPPORTED")
        const noTitle = await api("POST", "/api/v1/analyses", { body: { reportMarkdown: "# x" } })
        expect(noTitle.response.status).toBe(400)
        expect(noTitle.json.code).toBe("REPORT_TITLE_REQUIRED")
        const missingAsset = await api("GET", "/api/v1/analyses/analysis-missing/assets/none.png")
        expect(missingAsset.response.status).toBe(404)
    })

    test("exposes analysis and report tools over MCP", async () => {
        const initialized = await mcp({
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: {
                protocolVersion: "2025-06-18",
                capabilities: {},
                clientInfo: { name: "analysis-test", version: "1.0.0" },
            },
        })
        expect(initialized.response.status).toBe(200)
        await mcp({ jsonrpc: "2.0", method: "notifications/initialized" })
        const listed = await mcp({ jsonrpc: "2.0", id: 2, method: "tools/list" })
        const names = listed.messages[0].result.tools.map(tool => tool.name)
        expect(names).toHaveLength(21)
        expect(names).toEqual(expect.arrayContaining([
            "list_analysis_modes",
            "run_analysis",
            "retrieve_evidence",
            "save_analysis_report",
            "list_analysis_reports",
            "get_analysis_report",
            "delete_analysis_report",
        ]))

        const modes = await mcp({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "list_analysis_modes", arguments: {} } })
        expect(JSON.parse(modes.messages[0].result.content[0].text).modes).toHaveLength(12)

        const run = await mcp({
            jsonrpc: "2.0",
            id: 4,
            method: "tools/call",
            params: {
                name: "run_analysis",
                arguments: { mode: "entity_lineage", subject: "object:transformer" },
            },
        })
        expect(run.messages[0].result.isError).toBeUndefined()
        const runMetadata = JSON.parse(run.messages[0].result.content[0].text)
        expect(runMetadata.mode).toBe("entity_lineage")
        expect(runMetadata.evidence.length).toBeGreaterThan(0)
        expect(run.messages[0].result.content[1].text).toContain("# Kotomiref analysis context")

        const evidence = await mcp({
            jsonrpc: "2.0",
            id: 5,
            method: "tools/call",
            params: { name: "retrieve_evidence", arguments: { query: "flash attention" } },
        })
        expect(evidence.messages[0].result.isError).toBeUndefined()
        expect(JSON.parse(evidence.messages[0].result.content[0].text).evidence.length).toBeGreaterThan(0)

        const saved = await mcp({
            jsonrpc: "2.0",
            id: 6,
            method: "tools/call",
            params: {
                name: "save_analysis_report",
                arguments: {
                    title: "MCP analysis report",
                    mode: "citation_context",
                    subject: "article:sparse-attention",
                    tags: ["mcp"],
                    reportMarkdown: "# MCP report\n\n![p](assets/p.png)\n\nClaim [E1].",
                    images: [{ name: "p.png", contentBase64: PNG.toString("base64") }],
                    evidence: [{ id: "E1", text: "mcp evidence" }],
                },
            },
        })
        expect(saved.messages[0].result.isError).toBeUndefined()
        const savedPayload = JSON.parse(saved.messages[0].result.content[0].text)
        expect(savedPayload.ok).toBe(true)
        expect(savedPayload.report.subjectLabel).toBe("Sparse Attention for Long Contexts")

        const listedReports = await mcp({
            jsonrpc: "2.0",
            id: 7,
            method: "tools/call",
            params: { name: "list_analysis_reports", arguments: { query: "MCP analysis" } },
        })
        const reportList = JSON.parse(listedReports.messages[0].result.content[0].text)
        expect(reportList.total).toBe(1)
        expect(reportList.items[0].id).toBe(savedPayload.id)

        const fetched = await mcp({
            jsonrpc: "2.0",
            id: 8,
            method: "tools/call",
            params: { name: "get_analysis_report", arguments: { id: savedPayload.id } },
        })
        expect(JSON.parse(fetched.messages[0].result.content[0].text).report.reportMarkdown).toContain("MCP report")

        const blocked = await mcp({
            jsonrpc: "2.0",
            id: 9,
            method: "tools/call",
            params: { name: "delete_analysis_report", arguments: { id: savedPayload.id } },
        })
        expect(blocked.messages[0].result.isError).toBe(true)
        expect(blocked.messages[0].result.content[0].text).toContain("Allow deletes")

        config.allowDeletes = true
        const deleted = await mcp({
            jsonrpc: "2.0",
            id: 10,
            method: "tools/call",
            params: { name: "delete_analysis_report", arguments: { id: savedPayload.id } },
        })
        expect(deleted.messages[0].result.isError).toBeUndefined()
        expect(JSON.parse(deleted.messages[0].result.content[0].text)).toMatchObject({ ok: true, id: savedPayload.id, deleted: true })
    })
})
