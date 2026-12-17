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
const { createExtApiService } = require("./service.cjs")
const { createExtApiMcpHandler } = require("./mcp.cjs")
const { createExtApiServer } = require("./server.cjs")
const { createAuditLog } = require("./audit.cjs")
const { buildOpenApi } = require("./openapi.cjs")

const TOKEN = "test-token-0123456789abcdefghijklmnopqrstuvwxyz"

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

describe("external API HTTP server", () => {
    let server
    let baseUrl
    let config
    let audit
    let auditDir
    let deletes
    let skill

    beforeAll(async () => {
        const { db } = createTestDb()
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
        deletes = []
        const service = createExtApiService({
            dbProvider: fn => fn(db),
            configProvider: () => config,
            resolveArticlePath: () => null,
            fetchUrl: async url => ({
                input: url,
                url,
                finalUrl: url,
                doi: null,
                title: "Fetched",
                contentType: "text/plain",
                format: "text",
                source: "landing",
                text: "fetched text",
                truncated: false,
                characters: 12,
            }),
            deleteHandler: async (channel, ...args) => {
                deletes.push({ channel, args })
                return { success: true }
            },
            version: "test",
        })
        auditDir = fs.mkdtempSync(path.join(os.tmpdir(), "kotomiref-extapi-server-"))
        audit = createAuditLog({ filePath: path.join(auditDir, "api-audit.log") })
        const mcpHandler = createExtApiMcpHandler({ service, audit, version: "test" })
        skill = {
            name: "kotomiref",
            version: "test",
            files: [{ path: "SKILL.md", content: "---\nname: kotomiref\ndescription: test\n---\n" }],
            install: {
                claudeCode: { targetDir: "~/.claude/skills/kotomiref" },
                codex: { targetDir: "~/.codex/skills/kotomiref" },
                geminiCli: { targetDir: "~/.gemini/skills/kotomiref" },
            },
        }
        server = createExtApiServer({
            service,
            getConfig: () => config,
            audit,
            mcpHandler,
            getSkill: () => skill,
            getOpenApi: () => buildOpenApi({ version: "test" }),
            version: "test",
        })
        await server.start({ host: "127.0.0.1", port: 0 })
        const info = server.getInfo()
        baseUrl = `http://127.0.0.1:${info.port}`
    })

    afterAll(async () => {
        if (server) await server.stop()
        if (auditDir) fs.rmSync(auditDir, { recursive: true, force: true })
    })

    beforeEach(() => {
        config.allowMergeImport = false
        config.allowRecordCrud = false
        config.allowDeletes = false
    })

    function api(pathname, options = {}) {
        const { auth, headers: extraHeaders, body, ...rest } = options
        const isForm = typeof FormData !== "undefined" && body instanceof FormData
        const isRaw = typeof body === "string" || body instanceof Uint8Array || (typeof Blob !== "undefined" && body instanceof Blob)
        const serializedBody = body !== undefined && !isForm && !isRaw ? JSON.stringify(body) : body
        return fetch(`${baseUrl}${pathname}`, {
            ...rest,
            ...(serializedBody !== undefined ? { body: serializedBody } : {}),
            headers: {
                ...(auth === false ? {} : { Authorization: `Bearer ${TOKEN}` }),
                ...(body !== undefined && !isForm && !isRaw ? { "Content-Type": "application/json" } : {}),
                ...(extraHeaders || {}),
            },
        })
    }

    async function readJson(response) {
        return response.json()
    }

    test("requires a valid Bearer token for REST, MCP, health and skill endpoints", async () => {
        for (const pathname of ["/api/v1/health", "/api/v1/openapi.json", "/api/v1/skill", "/mcp"]) {
            const missing = await fetch(`${baseUrl}${pathname}`)
            expect(missing.status).toBe(401)
            expect(missing.headers.get("www-authenticate")).toMatch(/Bearer/)
        }
        const wrong = await fetch(`${baseUrl}/api/v1/health`, { headers: { Authorization: "Bearer wrong" } })
        expect(wrong.status).toBe(401)
        const ok = await api("/api/v1/health")
        expect(ok.status).toBe(200)
        expect(await readJson(ok)).toMatchObject({
            ok: true,
            dbReady: true,
            service: "kotomiref",
            stateVersion: CURRENT_STATE_VERSION,
        })
    })

    test("serves OpenAPI, skill manifest, stats, catalog, search, records, article and export", async () => {
        const openapi = await api("/api/v1/openapi.json")
        expect(openapi.status).toBe(200)
        const spec = await readJson(openapi)
        expect(spec.openapi).toBe("3.1.0")
        expect(spec.paths["/api/v1/records/{section}/{id}"]).toBeTruthy()

        const skillResponse = await api("/api/v1/skill")
        expect((await readJson(skillResponse)).files[0].path).toBe("SKILL.md")

        const stats = await readJson(await api("/api/v1/library/stats"))
        expect(stats.summary.articles).toBe(2)

        const catalog = await readJson(await api("/api/v1/library/catalog?limit=5&sections=profiles,articles"))
        expect(catalog.counts.profiles).toBe(4)
        expect(catalog.sections.domains).toBeUndefined()

        const search = await readJson(await api("/api/v1/library/search?q=Sparse%20Attention&limit=5"))
        expect(search.results.some(item => item.id === "article:sparse-attention")).toBe(true)

        const records = await readJson(await api("/api/v1/library/records?ids=article:sparse-attention,profile:p1"))
        expect(records.items).toHaveLength(2)

        const article = await readJson(await api(`/api/v1/library/articles/${encodeURIComponent("article:sparse-attention")}/text`))
        expect(article.source).toBe("metadata")
        expect(article.text).toContain("Sparse Attention")

        const exported = await readJson(await api("/api/v1/library/export?format=json"))
        expect(exported.format).toBe("json")
        expect(JSON.parse(exported.text).format).toBe("kotomiref.dataset")
    })

    test("validates datasets, rejects import until allowed, and reports validation errors", async () => {
        const dataset = sampleWithoutPaths()
        const validation = await api("/api/v1/datasets/validate", {
            method: "POST",
            body: dataset,
        })
        expect(validation.status).toBe(200)
        expect((await readJson(validation)).ok).toBe(true)

        const blocked = await api("/api/v1/datasets/import", { method: "POST", body: dataset })
        expect(blocked.status).toBe(403)
        expect((await readJson(blocked)).code).toBe("forbidden")

        config.allowMergeImport = true
        const imported = await api("/api/v1/datasets/import", { method: "POST", body: { dataset } })
        expect(imported.status).toBe(200)
        expect((await readJson(imported)).ok).toBe(true)

        const invalid = await api("/api/v1/datasets/validate", {
            method: "POST",
            body: { format: "wrong", formatVersion: "2.0", stateVersion: CURRENT_STATE_VERSION },
        })
        expect(invalid.status).toBe(422)
        expect((await readJson(invalid)).ok).toBe(false)
    })

    test("supports fetch_url and temporary file extraction via raw, JSON base64 and multipart uploads", async () => {
        const fetched = await api("/api/v1/sources/fetch-url", {
            method: "POST",
            body: { url: "https://example.test/paper" },
        })
        expect(fetched.status).toBe(200)
        expect((await readJson(fetched)).text).toBe("fetched text")

        const raw = await api("/api/v1/sources/extract", {
            method: "POST",
            headers: { "Content-Type": "text/plain", "X-Filename": "notes.md" },
            body: "# Notes\n\nRaw upload",
        })
        expect(raw.status).toBe(200)
        expect((await readJson(raw)).text).toContain("Raw upload")

        const jsonUpload = await api("/api/v1/sources/extract", {
            method: "POST",
            body: { name: "notes.md", contentBase64: Buffer.from("# Notes\n\nBase64 upload").toString("base64") },
        })
        expect(jsonUpload.status).toBe(200)
        expect((await readJson(jsonUpload)).text).toContain("Base64 upload")

        const form = new FormData()
        form.append("file", new Blob(["# Notes\n\nMultipart upload"], { type: "text/markdown" }), "notes.md")
        const multipart = await api("/api/v1/sources/extract", { method: "POST", body: form })
        expect(multipart.status).toBe(200)
        expect((await readJson(multipart)).text).toContain("Multipart upload")
    })

    test("enforces CRUD and delete permissions and supports record create/update/get/list/delete", async () => {
        const domain = {
            id: "domain:api",
            kind: "domain",
            level: "main",
            name: "API Domain",
        }
        const blocked = await api("/api/v1/records/domains", { method: "POST", body: domain })
        expect(blocked.status).toBe(403)

        config.allowRecordCrud = true
        const created = await api("/api/v1/records/domains", { method: "POST", body: domain })
        expect(created.status).toBe(201)
        expect((await readJson(created)).created).toBe(true)

        const updated = await api("/api/v1/records/domains/domain:api", {
            method: "PATCH",
            body: { id: "domain:api", name: "API Domain Updated" },
        })
        expect(updated.status).toBe(200)
        expect((await readJson(updated)).record.name).toBe("API Domain Updated")

        const listed = await readJson(await api("/api/v1/records/domains?limit=10"))
        expect(listed.records.some(item => item.id === "domain:api")).toBe(true)
        const got = await readJson(await api("/api/v1/records/domains/domain:api"))
        expect(got.record.name).toBe("API Domain Updated")

        const blockedDelete = await api("/api/v1/records/domains/domain:api", { method: "DELETE" })
        expect(blockedDelete.status).toBe(403)

        config.allowDeletes = true
        const deleted = await api("/api/v1/records/domains/domain:api", { method: "DELETE" })
        expect(deleted.status).toBe(200)
        expect((await readJson(deleted)).deleted).toBe(true)
        expect(deletes.at(-1).channel).toBe("domain:deleteMain")

        const localArticle = await api("/api/v1/records/articles", {
            method: "POST",
            body: {
                id: "article:local",
                kind: "article",
                title: "Local",
                path: "C:/secret/paper.pdf",
                profiles: ["profile:p1"],
            },
        })
        expect(localArticle.status).toBe(400)
        expect((await readJson(localArticle)).error).toMatch(/Local article paths/)
    })

    test("serves MCP Streamable HTTP with the full tool set and permission errors", async () => {
        async function mcp(message) {
            const response = await api("/mcp", {
                method: "POST",
                headers: { Accept: "application/json, text/event-stream" },
                body: message,
            })
            return { response, messages: parseMcpResponse(await response.text()) }
        }

        const initialized = await mcp({
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: {
                protocolVersion: "2025-06-18",
                capabilities: {},
                clientInfo: { name: "server-test", version: "1.0.0" },
            },
        })
        expect(initialized.response.status).toBe(200)
        expect(initialized.messages[0].result.serverInfo.name).toBe("kotomiref")

        await mcp({ jsonrpc: "2.0", method: "notifications/initialized" })
        const listed = await mcp({ jsonrpc: "2.0", id: 2, method: "tools/list" })
        const names = listed.messages[0].result.tools.map(tool => tool.name)
        expect(names).toEqual(expect.arrayContaining([
            "get_library_catalog",
            "search_library",
            "validate_dataset",
            "import_dataset",
            "create_record",
            "delete_record",
            "get_library_stats",
            "export_dataset",
            "extract_source",
        ]))
        expect(names).toHaveLength(21)

        const stats = await mcp({
            jsonrpc: "2.0",
            id: 3,
            method: "tools/call",
            params: { name: "get_library_stats", arguments: {} },
        })
        expect(stats.messages[0].result.isError).toBeUndefined()
        expect(JSON.parse(stats.messages[0].result.content[0].text).summary.articles).toBe(2)

        const blockedImport = await mcp({
            jsonrpc: "2.0",
            id: 4,
            method: "tools/call",
            params: { name: "import_dataset", arguments: { dataset: sampleWithoutPaths() } },
        })
        expect(blockedImport.messages[0].result.isError).toBe(true)
        expect(blockedImport.messages[0].result.content[0].text).toMatch(/forbidden/)
    })

    test("uses JSON errors, 404/405 responses and writes token-free audit entries", async () => {
        const missing = await api("/api/v1/nope")
        expect(missing.status).toBe(404)
        expect((await readJson(missing)).code).toBe("not_found")

        const wrongMethod = await api("/api/v1/health", { method: "POST" })
        expect(wrongMethod.status).toBe(405)

        const recent = audit.readRecent(100)
        expect(recent.length).toBeGreaterThan(0)
        expect(recent.some(entry => entry.path === "/mcp")).toBe(true)
        expect(recent.some(entry => entry.type === "tool")).toBe(true)
        const rawLog = fs.readFileSync(audit.filePath, "utf-8")
        expect(rawLog).not.toContain(TOKEN)
    })
})
