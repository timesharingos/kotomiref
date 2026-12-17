const assert = require("node:assert/strict")
const fs = require("node:fs")
const http = require("node:http")
const os = require("node:os")
const path = require("node:path")
const { _electron: electron } = require("playwright-core")
const { createTables } = require("../electron/db/sqlite/init.cjs")
const { INITIAL_STATE_VERSION, CURRENT_STATE_VERSION } = require("../electron/db/sqlite/stateversion.cjs")

const APP_ROOT = path.resolve(__dirname, "..")
const DIST_INDEX = path.join(APP_ROOT, "dist", "index.html")

function openDatabase(filePath) {
    // Local Node and CI use different SQLite drivers. Both expose the small
    // prepare/run/get surface used here and by the stateversion helpers.
    try {
        const { DatabaseSync } = require("node:sqlite")
        return new DatabaseSync(filePath)
    } catch {
        const Database = require("better-sqlite3")
        return new Database(filePath)
    }
}

function queryOne(filePath, sql, ...params) {
    const db = openDatabase(filePath)
    try {
        return db.prepare(sql).get(...params)
    } finally {
        db.close()
    }
}

function seedConfig(userDataDir) {
    fs.mkdirSync(userDataDir, { recursive: true })
    const config = {
        dbmode: "sqlite",
        filemode: "readonly",
        filedir: "",
        initialized: true,
        stateVersion: "0.0.0",
        compatibleVersion: "0.0.0",
    }
    fs.writeFileSync(path.join(userDataDir, "config.json"), JSON.stringify(config, null, 2), "utf8")
}

// A database created before stateversion existed: all current tables, but no
// meta table at all, plus one row that must survive the upgrade.
function seedLegacyDatabase(dbPath) {
    const db = openDatabase(dbPath)
    try {
        createTables(db)
        db.exec("DROP TABLE meta")
        db.prepare("INSERT INTO type (id, typeclass, typename, supertype, args) VALUES (?, ?, ?, ?, ?)")
            .run("type_legacy", "primitive", "string", null, "null")
    } finally {
        db.close()
    }
}

function seedExistingStateVersion(dbPath, version) {
    const db = openDatabase(dbPath)
    try {
        createTables(db)
        db.prepare("INSERT INTO meta (key, value) VALUES (?, ?)").run("stateversion", version)
        db.prepare("INSERT INTO type (id, typeclass, typename, supertype, args) VALUES (?, ?, ?, ?, ?)")
            .run("type_legacy", "primitive", "string", null, "null")
    } finally {
        db.close()
    }
}

async function launchApp({ userDataDir, dbPath }) {
    const app = await electron.launch({
        args: [APP_ROOT],
        cwd: APP_ROOT,
        env: {
            ...process.env,
            NODE_ENV: "prod",
            KOTOMIREF_USER_DATA: userDataDir,
            KOTOMIREF_DB_PATH: dbPath,
        },
        timeout: 30000,
    })

    app.process().stderr?.on("data", (chunk) => {
        const text = chunk.toString()
        if (text.trim()) console.error(`[electron stderr] ${text.trimEnd()}`)
    })
    return app
}

async function waitForStateVersionOnPage(page, expected) {
    await page.getByRole("tab", { name: "Settings" }).waitFor({ state: "visible", timeout: 30000 })
    await page.getByRole("tab", { name: "Settings" }).click()

    const value = page.getByTestId("db-state-version")
    await value.waitFor({ state: "visible", timeout: 30000 })
    await page.waitForFunction(
        (expectedValue) => {
            const el = document.querySelector('[data-testid="db-state-version"]')
            return !!el && el.textContent?.trim() === expectedValue
        },
        expected,
        { timeout: 30000 },
    )

    const text = (await value.innerText()).trim()
    assert.equal(text, expected, "Settings page should display the database stateversion")
    return page
}

async function waitForStateVersionInUi(app, expected) {
    const page = await app.firstWindow({ timeout: 30000 })
    return waitForStateVersionOnPage(page, expected)
}

async function initializeFreshApp(app) {
    const configPage = await app.firstWindow({ timeout: 30000 })
    await configPage
        .getByRole("heading", { name: "Initial Configuration" })
        .waitFor({ state: "visible", timeout: 30000 })

    const mainWindowPromise = app.waitForEvent("window", { timeout: 30000 })
    await configPage.getByRole("button", { name: "Save Configuration" }).click()
    return mainWindowPromise
}

async function withTempWorkspace(run) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "kotomiref-stateversion-e2e-"))
    const userDataDir = path.join(root, "userData")
    const dbPath = path.join(userDataDir, "kotomiref.db")
    let app

    try {
        await run({
            root,
            userDataDir,
            dbPath,
            launch: async () => {
                app = await launchApp({ userDataDir, dbPath })
                return app
            },
            close: async () => {
                if (app) {
                    await app.close()
                    app = undefined
                }
            },
        })
    } finally {
        if (app) {
            await app.close().catch(() => {})
        }
        fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    }
}

// A tiny OpenAI-compatible provider used by the AI Ingest E2E scenario. It
// checks auth/model, serves /v1/models and scripts three chat completions:
// inspect the catalog, submit an invalid candidate, then submit a corrected one.
async function startMockProvider() {
    const invalidDataset = {
        format: "kotomiref.dataset",
        formatVersion: "2.0",
        stateVersion: INITIAL_STATE_VERSION,
        articles: [
            {
                id: "article:ai-followup",
                kind: "article",
                title: "AI Follow-up",
                primaryProfile: "profile:ai-followup",
                profiles: ["profile:ai-followup"],
                entityTags: ["object:transformer"],
            },
        ],
        profiles: [
            {
                id: "profile:ai-followup",
                kind: "profile",
                title: "AI Follow-up",
                citations: ["profile:missing"],
            },
        ],
    }
    const validDataset = {
        ...invalidDataset,
        profiles: [
            {
                id: "profile:ai-followup",
                kind: "profile",
                title: "AI Follow-up",
                citations: ["profile:p3"],
            },
        ],
    }
    const call = (id, name, args) => ({
        id,
        type: "function",
        function: { name, arguments: JSON.stringify(args) },
    })
    const script = [
        {
            delayMs: 0,
            content: null,
            toolCall: call("call_inspect", "get_library_catalog", {}),
        },
        {
            delayMs: 0,
            content: "I will submit a draft candidate.",
            toolCall: call("call_submit_bad", "submit_dataset", { dataset: invalidDataset }),
        },
        {
            delayMs: 3000,
            content: null,
            toolCall: call("call_submit_good", "submit_dataset", { dataset: validDataset }),
        },
    ]
    const requests = []
    let chatIndex = 0

    const send = (res, status, payload) => {
        if (res.writableEnded) return
        const body = JSON.stringify(payload)
        res.writeHead(status, {
            "content-type": "application/json",
            "content-length": Buffer.byteLength(body),
        })
        res.end(body)
    }

    const server = http.createServer((req, res) => {
        const chunks = []
        req.on("data", chunk => chunks.push(chunk))
        req.on("end", () => {
            const url = new URL(req.url, "http://127.0.0.1")
            let body = null
            if (chunks.length > 0) {
                try {
                    body = JSON.parse(Buffer.concat(chunks).toString("utf-8"))
                } catch {
                    send(res, 400, { error: { message: "invalid JSON body" } })
                    return
                }
            }
            requests.push({
                method: req.method,
                path: url.pathname,
                headers: req.headers,
                body,
            })

            if (url.pathname === "/v1/models") {
                if (req.headers.authorization !== "Bearer test-key") {
                    send(res, 401, { error: { message: "invalid api key" } })
                    return
                }
                send(res, 200, {
                    object: "list",
                    data: [{ id: "mock-model", object: "model" }],
                })
                return
            }

            if (url.pathname === "/v1/chat/completions") {
                if (req.headers.authorization !== "Bearer test-key") {
                    send(res, 401, { error: { message: "invalid api key" } })
                    return
                }
                if (body?.model !== "mock-model") {
                    send(res, 400, { error: { message: "unexpected model" } })
                    return
                }
                if (!Array.isArray(body?.tools) || body.tools.length === 0) {
                    send(res, 400, { error: { message: "tools were not sent" } })
                    return
                }
                const entry = script[chatIndex]
                chatIndex += 1
                if (!entry) {
                    send(res, 500, { error: { message: "mock script exhausted" } })
                    return
                }
                const payload = {
                    id: `chatcmpl-${chatIndex}`,
                    object: "chat.completion",
                    created: Math.floor(Date.now() / 1000),
                    model: body.model,
                    choices: [{
                        index: 0,
                        message: {
                            role: "assistant",
                            content: entry.content,
                            tool_calls: [entry.toolCall],
                        },
                        finish_reason: "tool_calls",
                    }],
                    usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
                }
                if (entry.delayMs > 0) {
                    setTimeout(() => send(res, 200, payload), entry.delayMs)
                } else {
                    send(res, 200, payload)
                }
                return
            }

            send(res, 404, { error: { message: "not found" } })
        })
    })

    await new Promise((resolve, reject) => {
        server.once("error", reject)
        server.listen(0, "127.0.0.1", resolve)
    })
    const address = server.address()
    return {
        baseUrl: `http://127.0.0.1:${address.port}/v1`,
        requests,
        async close() {
            server.closeAllConnections?.()
            await new Promise(resolve => server.close(() => resolve()))
        },
    }
}

async function findFreePort() {
    return new Promise((resolve, reject) => {
        const server = http.createServer()
        server.once("error", reject)
        server.listen(0, "127.0.0.1", () => {
            const address = server.address()
            const port = typeof address === "object" && address ? address.port : 0
            server.close(() => resolve(port))
        })
    })
}

function parseMcpMessages(text) {
    const messages = []
    for (const line of String(text).split(/\r?\n/)) {
        if (!line.startsWith("data:")) continue
        try {
            messages.push(JSON.parse(line.slice(5).trim()))
        } catch {
            // Ignore keep-alive comments/non-JSON lines.
        }
    }
    if (messages.length > 0) return messages
    try {
        return [JSON.parse(text)]
    } catch {
        return []
    }
}

function makeMinimalPdf(text) {
    const content = `BT /F1 18 Tf 36 110 Td (${String(text).replace(/[()\\]/g, "\\$&")}) Tj ET`
    const objects = [
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 4 0 R >> >> /MediaBox [0 0 320 200] /Contents 5 0 R >>",
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`,
    ]
    let pdf = "%PDF-1.4\n"
    const offsets = [0]
    objects.forEach((object, index) => {
        offsets.push(Buffer.byteLength(pdf))
        pdf += `${index + 1} 0 obj\n${object}\nendobj\n`
    })
    const xrefOffset = Buffer.byteLength(pdf)
    pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
    for (let index = 1; index <= objects.length; index += 1) {
        pdf += `${String(offsets[index]).padStart(10, "0")} 00000 n \n`
    }
    pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`
    return Buffer.from(pdf, "ascii")
}

// The electron app is launched per scenario through withTempWorkspace. Keeping
// the assertions in one main function makes failures explicit when run as a
// standalone script.
async function main() {
    assert.ok(fs.existsSync(DIST_INDEX), "dist/index.html is missing; run npm run build before the E2E test")

    console.log("E2E 1/9: add stateversion to a legacy database and display it in the renderer")
    await withTempWorkspace(async ({ userDataDir, dbPath, launch, close }) => {
        seedConfig(userDataDir)
        seedLegacyDatabase(dbPath)
        assert.equal(
            queryOne(dbPath, "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'meta'"),
            undefined,
            "seeded legacy database must not have a meta table",
        )

        const app = await launch()
        await waitForStateVersionInUi(app, INITIAL_STATE_VERSION)
        assert.equal(
            queryOne(dbPath, "SELECT value FROM meta WHERE key = ?", "stateversion").value,
            INITIAL_STATE_VERSION,
        )
        assert.equal(
            queryOne(dbPath, "SELECT typename FROM type WHERE id = ?", "type_legacy").typename,
            "string",
            "legacy data must survive the upgrade",
        )
        assert.ok(
            queryOne(dbPath, "SELECT COUNT(*) AS count FROM schema_migration").count >= 1,
            "the Electron main process must record applied migrations",
        )
        assert.equal(
            queryOne(
                dbPath,
                "SELECT COUNT(*) AS count FROM type WHERE typename IN ('refEntryRole', 'refProfileId')",
            ).count,
            2,
            "the profile fields must be seeded by the migration",
        )
        await close()

        // Opening the same database again must keep the same stateversion.
        const secondApp = await launch()
        await waitForStateVersionInUi(secondApp, INITIAL_STATE_VERSION)
        assert.equal(
            queryOne(dbPath, "SELECT COUNT(*) AS count FROM meta WHERE key = ?", "stateversion").count,
            1,
        )
        await close()
    })

    console.log("E2E 2/9: rerun a migration when the target stateversion has no ledger entry")
    await withTempWorkspace(async ({ userDataDir, dbPath, launch, close }) => {
        seedConfig(userDataDir)
        seedExistingStateVersion(dbPath, INITIAL_STATE_VERSION)

        const app = await launch()
        await waitForStateVersionInUi(app, INITIAL_STATE_VERSION)
        assert.equal(
            queryOne(dbPath, "SELECT value FROM meta WHERE key = ?", "stateversion").value,
            INITIAL_STATE_VERSION,
            "the target stateversion must stay unchanged",
        )
        assert.ok(
            queryOne(dbPath, "SELECT COUNT(*) AS count FROM schema_migration").count >= 1,
            "a target-version database without a ledger entry must still be migrated",
        )
        assert.equal(
            queryOne(
                dbPath,
                "SELECT COUNT(*) AS count FROM type WHERE typename IN ('refEntryRole', 'refProfileId')",
            ).count,
            2,
            "the ledger repair must add the profile field types",
        )
        await close()
    })

    console.log("E2E 3/9: initialize a fresh database from the configuration page")
    await withTempWorkspace(async ({ userDataDir, dbPath, launch, close }) => {
        // No config.json and no database: the app must show initial setup.
        const app = await launch()
        const configPage = await app.firstWindow({ timeout: 30000 })
        await configPage
            .getByRole("heading", { name: "Initial Configuration" })
            .waitFor({ state: "visible", timeout: 30000 })
        assert.equal(
            await configPage.evaluate(() => window.data.getStateVersion()),
            null,
            "stateversion must be null before a database has been initialized",
        )

        const mainWindowPromise = app.waitForEvent("window", { timeout: 30000 })
        await configPage.getByRole("button", { name: "Save Configuration" }).click()
        const mainPage = await mainWindowPromise

        await waitForStateVersionOnPage(mainPage, INITIAL_STATE_VERSION)
        assert.equal(
            queryOne(dbPath, "SELECT value FROM meta WHERE key = ?", "stateversion").value,
            INITIAL_STATE_VERSION,
        )
        assert.ok(
            queryOne(dbPath, "SELECT COUNT(*) AS count FROM type").count > 0,
            "fresh initialization should also seed the knowledge-graph types",
        )
        await close()
    })

    console.log("E2E 4/9: record per-profile citations, reuse profiles and aggregate citation stats")
    await withTempWorkspace(async ({ dbPath, launch, close }) => {
        const app = await launch()
        const mainPage = await initializeFreshApp(app)

        const result = await mainPage.evaluate(async () => {
            const f1 = await window.affiliation.add({ name: "E2E Affiliation 1", parentId: null })
            const f2 = await window.affiliation.add({ name: "E2E Affiliation 2", parentId: null })
            if (!f1.success || !f2.success) throw new Error("failed to seed affiliations")
            const alice = await window.author.add({ name: "E2E Alice", affiliations: [] })
            const bob = await window.author.add({ name: "E2E Bob", affiliations: [] })
            if (!alice.success || !bob.success) throw new Error("failed to seed authors")

            const makeReference = (refNo, title, publication, doi, signatures) => ({
                refNo,
                refIndex: `e2e-${refNo}`,
                refTitle: title,
                refYear: 2026,
                refPublication: publication,
                refVolume: null,
                refIssue: null,
                refStartPage: 1,
                refEndPage: 10,
                refDoi: doi,
                refAbs: "E2E abstract",
                signatures,
            })

            const citedArticleResult = await window.article.add({
                artTitle: "Cited Article",
                artPath: "",
                artPrimaryRefEntry: 0,
                references: [
                    makeReference(0, "Cited Article", "E2E Venue", "10.0/e2e-cited", [
                        { name: "Alice", authorId: alice.id, affiliationId: f1.id, order: 1 },
                        { name: "Bob", authorId: bob.id, affiliationId: f1.id, order: 2 },
                    ])
                ],
                entityTags: [],
                contributions: [],
            })
            if (!citedArticleResult.success) throw new Error(`cited article add failed: ${citedArticleResult.error}`)
            const citedArticle = await window.article.getById(citedArticleResult.id)
            const citedProfile = citedArticle.references[0]

            const externalCitation = makeReference(
                1,
                "External Cited Work",
                "External Venue",
                "10.0/e2e-external",
                [{ name: "Bob", authorId: bob.id, affiliationId: f2.id, order: 1 }]
            )
            const citingArticleResult = await window.article.add({
                artTitle: "Citing Article",
                artPath: "",
                artPrimaryRefEntry: 0,
                references: [
                    {
                        ...makeReference(0, "Citing Article Profile 1", "arXiv", "10.0/e2e-p1", [
                            { name: "Bob", authorId: bob.id, affiliationId: f1.id, order: 1 },
                        ]),
                        citations: [citedProfile, externalCitation],
                    },
                    {
                        ...makeReference(1, "Citing Article Profile 2", "Journal", "10.0/e2e-p2", [
                            { name: "Bob", authorId: bob.id, affiliationId: f2.id, order: 1 },
                        ]),
                        citations: [citedProfile],
                    },
                ],
                entityTags: [],
                contributions: [],
            })
            if (!citingArticleResult.success) throw new Error(`citing article add failed: ${citingArticleResult.error}`)
            const citingArticle = await window.article.getById(citingArticleResult.id)
            const externalProfileId = citingArticle.references[0].citations[1].id

            const updateResult = await window.article.update({
                ...citingArticle,
                artTitle: "Citing Article Updated",
                references: citingArticle.references.map((reference, index) => ({
                    ...reference,
                    citations: index === 0 ? [citedProfile] : reference.citations,
                })),
            })
            if (!updateResult.success) throw new Error(`citing article update failed: ${updateResult.error}`)
            const updatedCitingArticle = await window.article.getById(citingArticleResult.id)
            const stats = await window.citation.getStats()

            return {
                authorIds: { alice: alice.id, bob: bob.id },
                citedArticleId: citedArticleResult.id,
                citingArticleId: citingArticleResult.id,
                citedProfileId: citedProfile.id,
                externalProfileId,
                citedArticle,
                citingArticle,
                updatedCitingArticle,
                stats,
            }
        })

        assert.equal(result.citingArticle.references.length, 2)
        assert.equal(result.citingArticle.references[0].citations.length, 2)
        assert.equal(result.citingArticle.references[1].citations.length, 1)
        assert.equal(result.citingArticle.references[0].citations[0].id, result.citedProfileId)
        assert.equal(result.citingArticle.references[1].citations[0].id, result.citedProfileId)
        assert.equal(result.citingArticle.references[0].citations[1].refTitle, "External Cited Work")
        assert.equal(result.updatedCitingArticle.artTitle, "Citing Article Updated")
        assert.equal(result.updatedCitingArticle.references[0].citations.length, 1)
        assert.deepEqual(
            result.updatedCitingArticle.references.map((reference) => reference.profileId),
            result.citingArticle.references.map((reference) => reference.profileId),
            "profile ids must remain stable across an update",
        )
        assert.deepEqual(
            result.updatedCitingArticle.references.map((reference) => reference.id),
            result.citingArticle.references.map((reference) => reference.id),
            "profile node ids must remain stable across an update",
        )

        const citedArticleStats = result.stats.articles.find((article) => article.id === result.citedArticleId)
        const citingArticleStats = result.stats.articles.find((article) => article.id === result.citingArticleId)
        const citedProfileStats = result.stats.profiles.find((profile) => profile.id === result.citedProfileId)
        const citingProfileStats = result.stats.profiles.find(
            (profile) => profile.id === result.updatedCitingArticle.references[0].id,
        )
        const aliceSignature = result.stats.signatures.find(
            (signature) => signature.authorId === result.authorIds.alice,
        )
        const aliceAuthor = result.stats.authors.find((author) => author.id === result.authorIds.alice)

        assert.equal(citedArticleStats.citedByCount, 1)
        assert.equal(citingArticleStats.citedByCount, 0)
        assert.equal(citedProfileStats.citedByCount, 1)
        assert.equal(citedProfileStats.citesCount, 0)
        assert.equal(citingProfileStats.citesCount, 1)
        assert.equal(citingProfileStats.citedByCount, 0)
        assert.equal(aliceSignature.profileWeightedCitedBy, 1)
        assert.equal(aliceSignature.dedupCitedBy, 1)
        assert.equal(aliceAuthor.citedByCount, 1)
        assert.equal(
            result.stats.profiles.some((profile) => profile.id === result.externalProfileId),
            false,
            "the removed external citation profile should be cleaned up when it is orphaned",
        )

        // Dataset export must understand data created through the normal UI APIs.
        const apiExport = await mainPage.evaluate(async () => {
            return window.dataset.exportData({ format: "json" })
        })
        assert.equal(apiExport.success, true)
        assert.equal(apiExport.summary.articles, 2)
        assert.equal(apiExport.summary.profiles, 3)
        assert.equal(apiExport.summary.signatures, 3)
        assert.equal(apiExport.summary.citations, 2)
        assert.match(apiExport.text, /"format": "kotomiref\.dataset"/)
        assert.match(apiExport.text, /Citing Article Profile 1/)

        await mainPage.evaluate(() => {
            window.location.hash = "#/citations"
        })
        await mainPage.getByRole("heading", { name: "Citations" }).waitFor()
        await mainPage.getByText("Cited Article").first().waitFor()
        await mainPage.getByRole("tab", { name: "Profiles" }).click()
        await mainPage.getByText("Citing Article Profile 1").first().waitFor()
        await mainPage.getByRole("tab", { name: "Signatures" }).click()
        await mainPage.getByText("E2E Alice").first().waitFor()
        await mainPage.getByRole("tab", { name: "Authors" }).click()
        await mainPage.getByText("E2E Alice").first().waitFor()

        await close()

        assert.equal(
            queryOne(
                dbPath,
                "SELECT COUNT(*) AS count FROM rel r JOIN type t ON t.id = r.type WHERE t.typename = 'profileCitation'",
            ).count,
            2,
            "two profiles cite the cited profile",
        )
        assert.equal(
            queryOne(dbPath, "SELECT id FROM node WHERE id = ?", result.externalProfileId),
            undefined,
            "external profile should be deleted after its last citation is removed",
        )
    })

    console.log("E2E 5/9: edit per-profile citations in the article dialog and reuse an existing profile")
    await withTempWorkspace(async ({ dbPath, launch, close }) => {
        const app = await launch()
        const mainPage = await initializeFreshApp(app)
        const articleFilePath = path.join(APP_ROOT, "README.md")

        const seeded = await mainPage.evaluate(async (filePath) => {
            const makeReference = (refNo, title) => ({
                refNo,
                refIndex: `ui-${refNo}`,
                refTitle: title,
                refYear: 2026,
                refPublication: "UI Venue",
                refVolume: null,
                refIssue: null,
                refStartPage: 1,
                refEndPage: 10,
                refDoi: `10.0/ui-${refNo}`,
                refAbs: "UI abstract",
                signatures: [],
            })

            const citedArticleResult = await window.article.add({
                artTitle: "UI Cited Article",
                artPath: filePath,
                artPrimaryRefEntry: 0,
                references: [makeReference(0, "UI Cited Profile")],
                entityTags: [],
                contributions: [],
            })
            if (!citedArticleResult.success) throw new Error(`UI cited article add failed: ${citedArticleResult.error}`)

            const extraArticleResult = await window.article.add({
                artTitle: "UI Extra Article",
                artPath: filePath,
                artPrimaryRefEntry: 0,
                references: [makeReference(0, "UI Extra Profile")],
                entityTags: [],
                contributions: [],
            })
            if (!extraArticleResult.success) throw new Error(`UI extra article add failed: ${extraArticleResult.error}`)

            const citedArticle = await window.article.getById(citedArticleResult.id)
            const extraArticle = await window.article.getById(extraArticleResult.id)
            const citedProfile = citedArticle.references[0]
            const extraProfile = extraArticle.references[0]

            const citingArticleResult = await window.article.add({
                artTitle: "UI Citing Article",
                artPath: filePath,
                artPrimaryRefEntry: 0,
                references: [
                    {
                        ...makeReference(0, "UI Citing Profile"),
                        citations: [citedProfile],
                    }
                ],
                entityTags: [],
                contributions: [],
            })
            if (!citingArticleResult.success) throw new Error(`UI citing article add failed: ${citingArticleResult.error}`)

            return {
                citedArticleId: citedArticleResult.id,
                extraArticleId: extraArticleResult.id,
                citingArticleId: citingArticleResult.id,
                citedProfileId: citedProfile.id,
                extraProfileId: extraProfile.id,
            }
        }, articleFilePath)

        await mainPage.evaluate(() => {
            window.location.hash = "#/article"
        })
        await mainPage.getByText("UI Citing Article").first().waitFor()

        const row = mainPage.locator("tr", { hasText: "UI Citing Article" }).first()
        await row.locator('button[title="Edit"]').click()

        const dialog = mainPage.getByRole("dialog")
        await dialog.getByText("Edit Article").waitFor()
        await dialog.getByLabel("Article Title").waitFor()
        await mainPage.waitForFunction(
            (input) => input && input.value === "UI Citing Article",
            await dialog.getByLabel("Article Title").elementHandle(),
        )

        await dialog.getByRole("button", { name: "Next" }).click()
        await dialog.getByRole("button", { name: "Next" }).click()
        await dialog.getByRole("heading", { name: "Citations", exact: true }).waitFor()
        await dialog.getByText("UI Cited Profile").first().waitFor()

        const citationCombo = dialog.getByRole("combobox", { name: "Cite an Existing Profile" })
        await citationCombo.click()
        await citationCombo.fill("UI Extra Profile")
        await mainPage.getByRole("option", { name: /UI Extra Profile/ }).click()
        await dialog.getByText("UI Extra Profile").first().waitFor()

        await dialog.getByRole("button", { name: "Remove" }).last().click()
        await dialog.getByText("UI Extra Profile").waitFor({ state: "detached" })

        await citationCombo.click()
        await citationCombo.fill("UI Extra Profile")
        await mainPage.getByRole("option", { name: /UI Extra Profile/ }).click()
        await dialog.getByText("UI Extra Profile").first().waitFor()

        await dialog.getByRole("button", { name: "Next" }).click()
        await dialog.getByRole("button", { name: "Next" }).click()
        await dialog.getByRole("button", { name: "Next" }).click()
        await dialog.getByRole("button", { name: "Confirm & Save" }).click()
        await dialog.waitFor({ state: "detached" })

        const updated = await mainPage.evaluate(
            async (articleId) => window.article.getById(articleId),
            seeded.citingArticleId,
        )
        assert.equal(updated.references.length, 1)
        assert.equal(updated.references[0].citations.length, 2)
        assert.deepEqual(
            updated.references[0].citations.map((citation) => citation.id),
            [seeded.citedProfileId, seeded.extraProfileId],
            "the citation list should contain the existing cited profile and the reused extra profile",
        )

        await close()

        assert.equal(
            queryOne(
                dbPath,
                "SELECT COUNT(*) AS count FROM rel r JOIN type t ON t.id = r.type WHERE t.typename = 'profileCitation'",
            ).count,
            2,
            "the dialog should persist two profile citations",
        )
        assert.ok(
            queryOne(dbPath, "SELECT id FROM node WHERE id = ?", seeded.extraProfileId),
            "the reused extra profile should still exist",
        )
    })

    console.log("E2E 6/9: export and import datasets through the Import/Export tab")
    await withTempWorkspace(async ({ dbPath, launch, close }) => {
        const app = await launch()
        const mainPage = await initializeFreshApp(app)

        await mainPage.getByRole("tab", { name: "Import/Export" }).click()
        await mainPage.getByRole("heading", { name: "Import / Export" }).waitFor()
        await mainPage.getByText("Library export").waitFor()
        await mainPage.getByText("0 records", { exact: true }).waitFor()

        // Load the built-in example through the guide tab, then import it.
        await mainPage.getByRole("tab", { name: "Format & LLM", exact: true }).click()
        await mainPage.getByText("Format essentials").waitFor()
        await mainPage.getByRole("button", { name: "Use in Import", exact: true }).click()
        await mainPage.getByRole("heading", { name: "Import a dataset" }).waitFor()

        const importEditor = mainPage.getByLabel("Dataset content (JSON or YAML)")
        await importEditor.waitFor()
        await mainPage.waitForFunction(
            (element) => element && element.value.includes("kotomiref.dataset"),
            await importEditor.elementHandle(),
        )

        await mainPage.getByRole("button", { name: "Validate & Preview", exact: true }).click()
        await mainPage.getByText(/Dataset is valid/).waitFor()
        await mainPage.getByText("Records in file: 23").waitFor()

        await mainPage.getByRole("button", { name: "Apply Import", exact: true }).click()
        await mainPage.getByText("Import completed.").waitFor()

        const firstImport = await mainPage.evaluate(async () => {
            const articles = await window.article.getAll()
            const profiles = await window.profile.getAll()
            const stats = await window.citation.getStats()
            const exportedJson = await window.dataset.exportData({ format: "json" })
            const exportedYaml = await window.dataset.exportData({ format: "yaml" })
            return {
                articleCount: articles.length,
                profileCount: profiles.length,
                stats,
                exportedJson,
                exportedYaml,
            }
        })

        assert.equal(firstImport.articleCount, 2)
        assert.equal(firstImport.profileCount, 4)
        assert.equal(firstImport.stats.articles.length, 2)
        assert.equal(firstImport.stats.profiles.length, 4)
        assert.equal(firstImport.exportedJson.summary.records, 23)
        assert.equal(firstImport.exportedJson.summary.citations, 3)
        assert.equal(firstImport.exportedJson.summary.selfProfiles, 3)
        assert.match(firstImport.exportedJson.text, /"review": "draft"/)
        assert.match(firstImport.exportedJson.text, /"provenance"/)
        assert.match(firstImport.exportedYaml.text, /kotomiref\.dataset/)
        assert.match(firstImport.exportedYaml.text, /provenance/)

        await mainPage.getByRole("tab", { name: "Export", exact: true }).click()
        await mainPage.getByText("Library export").waitFor()
        await mainPage.getByText("23 records", { exact: true }).waitFor()
        await mainPage.getByRole("button", { name: "YAML", exact: true }).click()
        await mainPage.getByText("YAML preview").waitFor()
        const yamlPreview = await mainPage.locator("pre").first().innerText()
        assert.match(yamlPreview, /format: kotomiref\.dataset/)
        assert.match(yamlPreview, /provenance:/)

        // Incremental merge: cite existing profiles/signatures/entities without repeating them.
        await mainPage.getByRole("tab", { name: "Format & LLM", exact: true }).click()
        await mainPage.getByText("Existing library catalog").waitFor()
        await mainPage.getByText("4 profiles", { exact: true }).waitFor()

        const incremental = {
            format: "kotomiref.dataset",
            formatVersion: "2.0",
            stateVersion: INITIAL_STATE_VERSION,
            articles: [
                {
                    id: "article:incremental",
                    kind: "article",
                    title: "Incremental Follow-up",
                    primaryProfile: "profile:incremental",
                    profiles: ["profile:incremental"],
                    entityTags: ["object:transformer", "entity:orphan"],
                    contributions: ["contribution:sparse-attention-8k"],
                },
            ],
            profiles: [
                {
                    id: "profile:incremental",
                    kind: "profile",
                    title: "Incremental Follow-up",
                    year: 2026,
                    signatures: ["signature:alice@example"],
                    citations: ["profile:p3"],
                },
            ],
        }

        await mainPage.getByRole("tab", { name: "Import", exact: true }).click()
        await mainPage.getByLabel("Dataset content (JSON or YAML)").fill(JSON.stringify(incremental))
        await mainPage.getByRole("button", { name: "Validate & Preview", exact: true }).click()
        await mainPage.getByText("Records in file: 2").waitFor()
        await mainPage.getByRole("button", { name: "Apply Import", exact: true }).click()
        await mainPage.getByText("Import completed.").waitFor()

        const incrementalState = await mainPage.evaluate(async () => {
            const exported = await window.dataset.exportData({ format: "json" })
            const parsed = JSON.parse(exported.text)
            return {
                summary: exported.summary,
                articleCount: parsed.articles.length,
                profileCount: parsed.profiles.length,
                article: parsed.articles.find(item => item.id === "article:incremental"),
                profile: parsed.profiles.find(item => item.id === "profile:incremental"),
                citedProfile: parsed.profiles.find(item => item.id === "profile:p3"),
            }
        })
        assert.equal(incrementalState.articleCount, 3)
        assert.equal(incrementalState.profileCount, 5)
        assert.equal(incrementalState.summary.records, 25)
        assert.equal(incrementalState.summary.citations, 4)
        assert.equal(incrementalState.summary.selfProfiles, 4)
        assert.deepEqual(incrementalState.article.profiles, ["profile:incremental"])
        assert.equal(incrementalState.article.primaryProfile, "profile:incremental")
        assert.deepEqual(
            [...incrementalState.article.entityTags].sort(),
            ["entity:orphan", "object:transformer"],
        )
        assert.deepEqual(
            incrementalState.article.contributions,
            ["contribution:sparse-attention-8k"],
        )
        assert.deepEqual(incrementalState.profile.signatures, ["signature:alice@example"])
        assert.deepEqual(incrementalState.profile.citations, ["profile:p3"])
        assert.ok(incrementalState.citedProfile, "the existing cited profile should still exist")

        // Replace the library through the UI using a small closed dataset.
        const replacement = {
            format: "kotomiref.dataset",
            formatVersion: "2.0",
            stateVersion: INITIAL_STATE_VERSION,
            domains: [
                { id: "domain:new", kind: "domain", level: "main", name: "New Domain" },
            ],
            entities: [
                { id: "object:new", kind: "object", name: "New Object" },
            ],
            profiles: [
                { id: "profile:new", kind: "profile", title: "New Profile" },
            ],
            articles: [
                {
                    id: "article:new",
                    kind: "article",
                    title: "New Article",
                    primaryProfile: "profile:new",
                    profiles: ["profile:new"],
                },
            ],
        }

        await mainPage.getByRole("tab", { name: "Import", exact: true }).click()
        await mainPage.getByLabel("Dataset content (JSON or YAML)").fill(JSON.stringify(replacement))
        await mainPage.getByRole("button", { name: "Replace", exact: true }).click()
        await mainPage.getByRole("button", { name: "Validate & Preview", exact: true }).click()
        await mainPage.getByText("Records in file: 4").waitFor()
        await mainPage.getByRole("button", { name: "Apply Import", exact: true }).click()

        const replaceDialog = mainPage.getByRole("dialog")
        await replaceDialog.getByText("Replace current library?").waitFor()
        await replaceDialog.getByRole("button", { name: "Replace and Import", exact: true }).click()
        await mainPage.getByText("Import completed.").waitFor()

        const finalState = await mainPage.evaluate(async () => {
            const articles = await window.article.getAll()
            const profiles = await window.profile.getAll()
            const exported = await window.dataset.exportData({ format: "json" })
            return {
                articleCount: articles.length,
                profileCount: profiles.length,
                summary: exported.summary,
                text: exported.text,
            }
        })

        assert.equal(finalState.articleCount, 1)
        assert.equal(finalState.profileCount, 1)
        assert.equal(finalState.summary.records, 4)
        assert.match(finalState.text, /"id": "article:new"/)
        assert.doesNotMatch(finalState.text, /article:sparse-attention/)

        await close()

        assert.equal(
            queryOne(dbPath, "SELECT COUNT(*) AS count FROM dataset_identity").count,
            3,
            "the replacement dataset should retain identity mappings for domain, entity and article",
        )
    })

    console.log("E2E 7/9: let the AI Ingest agent read the library and draft a human-reviewed import")
    const provider = await startMockProvider()
    try {
        await withTempWorkspace(async ({ userDataDir, dbPath, launch, close }) => {
            const app = await launch()
            const mainPage = await initializeFreshApp(app)

            // Seed the library with the validated sample so profile:p3 and
            // object:transformer exist for the agent to reference.
            const seed = await mainPage.evaluate(async () => {
                const sample = await window.dataset.getSample()
                if (!sample.success) return { ok: false, error: sample.error }
                const imported = await window.dataset.importData({
                    content: sample.json,
                    mode: "merge",
                })
                return {
                    ok: imported.ok,
                    error: imported.ok ? null : imported.errors,
                }
            })
            assert.equal(seed.ok, true, JSON.stringify(seed))

            // Configure the OpenAI-compatible provider through the Settings UI.
            await mainPage.getByRole("tab", { name: "Settings", exact: true }).click()
            await mainPage.getByRole("heading", { name: "Settings" }).waitFor()
            await mainPage.getByLabel(/Base URL/).fill(provider.baseUrl)
            await mainPage.getByLabel(/^Model/).fill("mock-model")
            await mainPage.getByLabel(/API Key/).fill("test-key")
            await mainPage.getByRole("button", { name: "Save LLM Settings", exact: true }).click()
            await mainPage.getByText(/LLM configuration saved|kept in memory for this session only/).waitFor()
            await mainPage.getByRole("button", { name: "Test Saved Connection", exact: true }).click()
            await mainPage.getByText(/Provider reachable/).waitFor()

            const modelsRequest = provider.requests.find(request => request.path === "/v1/models")
            assert.ok(modelsRequest, "Test Saved Connection should call /v1/models")
            assert.equal(modelsRequest.headers.authorization, "Bearer test-key")

            await mainPage.getByRole("tab", { name: "Import/Export", exact: true }).click()
            await mainPage.getByRole("heading", { name: "Import / Export" }).waitFor()
            await mainPage.getByRole("tab", { name: "AI Ingest", exact: true }).click()
            await mainPage.getByRole("heading", { name: "AI Ingest agent" }).waitFor()
            await mainPage.getByText("Model: mock-model").waitFor()

            await mainPage.getByLabel(/Task for the agent/).fill(
                "Add a follow-up paper that cites the existing work profile:p3 and tags object:transformer.",
            )
            await mainPage.getByLabel(/Source material \(optional\)/).fill(
                "Abstract: a follow-up study on sparse attention and long-context modeling.",
            )
            await mainPage.getByRole("button", { name: "Run AI Agent", exact: true }).click()

            // The mock delays the third chat response. The invalid-submit tool
            // result should appear in the live trace before the candidate does.
            await mainPage.getByText(/Invalid dataset/).first().waitFor({ timeout: 30000 })
            const candidateVisibleEarly = await mainPage
                .getByRole("heading", { name: "Candidate dataset" })
                .isVisible()
                .catch(() => false)
            assert.equal(
                candidateVisibleEarly,
                false,
                "live progress should be visible before the final candidate",
            )

            await mainPage.getByRole("heading", { name: "Candidate dataset" }).waitFor({ timeout: 30000 })
            await mainPage.getByText(/Candidate dataset ready/).waitFor()

            const chatRequests = provider.requests.filter(request =>
                request.path === "/v1/chat/completions",
            )
            assert.equal(chatRequests.length, 3, "the scripted agent should need three model rounds")
            assert.ok(chatRequests.every(request => request.headers.authorization === "Bearer test-key"))
            assert.ok(chatRequests.every(request => request.body.model === "mock-model"))
            assert.ok(chatRequests[0].body.messages.some(message =>
                message.role === "user" && String(message.content).includes("follow-up paper"),
            ))
            const catalogToolMessage = chatRequests[1].body.messages.find(message =>
                message.role === "tool" && message.tool_call_id === "call_inspect",
            )
            assert.ok(catalogToolMessage, "the second round should receive the catalog tool result")
            const catalogResult = JSON.parse(catalogToolMessage.content)
            assert.equal(catalogResult.ok, true)
            assert.equal(catalogResult.counts.profiles, 4)
            const invalidFeedback = chatRequests[2].body.messages.find(message =>
                message.role === "tool" && message.tool_call_id === "call_submit_bad",
            )
            assert.ok(invalidFeedback, "the third round should receive the invalid submit result")
            assert.match(invalidFeedback.content, /does not match any record|profile:missing/)

            const editor = mainPage.getByLabel(/Candidate dataset \(editable JSON\)/)
            const candidateText = await editor.inputValue()
            const candidate = JSON.parse(candidateText)
            const candidateArticle = candidate.articles.find(item => item.id === "article:ai-followup")
            assert.ok(candidateArticle, "the candidate should contain the new article")
            assert.deepEqual(candidateArticle.profiles, ["profile:ai-followup"])
            assert.deepEqual(candidateArticle.entityTags, ["object:transformer"])
            assert.deepEqual(
                candidate.profiles.find(item => item.id === "profile:ai-followup").citations,
                ["profile:p3"],
            )

            // The in-memory draft should survive leaving and re-entering the page.
            await mainPage.getByRole("tab", { name: "Settings", exact: true }).click()
            await mainPage.getByRole("heading", { name: "Settings" }).waitFor()
            await mainPage.getByRole("tab", { name: "Import/Export", exact: true }).click()
            await mainPage.getByRole("heading", { name: "Import / Export" }).waitFor()
            await mainPage.getByRole("tab", { name: "AI Ingest", exact: true }).click()
            await mainPage.getByRole("heading", { name: "AI Ingest agent" }).waitFor()
            const restoredEditor = mainPage.getByLabel(/Candidate dataset \(editable JSON\)/)
            await restoredEditor.waitFor()
            const restoredCandidate = JSON.parse(await restoredEditor.inputValue())
            const restoredArticle = restoredCandidate.articles.find(item => item.id === "article:ai-followup")
            assert.ok(restoredArticle, "the candidate draft should be restored after navigation")

            // Simulate the human review step: change the title, then send the
            // edited candidate to the Import tab (still no automatic write).
            restoredArticle.title = "AI Follow-up (human edited)"
            const editedText = JSON.stringify(restoredCandidate, null, 2)
            await restoredEditor.fill(editedText)
            await mainPage.getByRole("button", { name: "Send to Import", exact: true }).click()
            await mainPage.getByRole("heading", { name: "Import a dataset" }).waitFor()
            const importEditor = mainPage.getByLabel("Dataset content (JSON or YAML)")
            await mainPage.waitForFunction(
                (element) => element
                    && element.value.includes("AI Follow-up (human edited)")
                    && element.value.includes("profile:ai-followup"),
                await importEditor.elementHandle(),
            )

            await mainPage.getByRole("button", { name: "Validate & Preview", exact: true }).click()
            await mainPage.getByText("Records in file: 2").waitFor()
            await mainPage.getByText(/Dataset is valid/).waitFor()
            await mainPage.getByRole("button", { name: "Apply Import", exact: true }).click()
            await mainPage.getByText("Import completed.").waitFor()

            const finalState = await mainPage.evaluate(async () => {
                const exported = await window.dataset.exportData({ format: "json" })
                const data = JSON.parse(exported.text)
                return {
                    article: data.articles.find(item => item.id === "article:ai-followup"),
                    profile: data.profiles.find(item => item.id === "profile:ai-followup"),
                    summary: exported.summary,
                }
            })
            assert.equal(finalState.article.title, "AI Follow-up (human edited)")
            assert.deepEqual(finalState.article.profiles, ["profile:ai-followup"])
            assert.deepEqual(finalState.article.entityTags, ["object:transformer"])
            assert.deepEqual(finalState.profile.citations, ["profile:p3"])

            await close()
        })
    } finally {
        await provider.close()
    }

    console.log("E2E 8/9: configure the external AI API and interact through REST, MCP and the Agent Skill")
    await withTempWorkspace(async ({ launch, close }) => {
        const app = await launch()
        const mainPage = await initializeFreshApp(app)

        const seed = await mainPage.evaluate(async () => {
            const sample = await window.dataset.getSample()
            if (!sample.success) return { ok: false, error: sample.error }
            const imported = await window.dataset.importData({
                content: sample.json,
                mode: "merge",
            })
            return { ok: imported.ok }
        })
        assert.equal(seed.ok, true, "the sample dataset should seed the library")

        const port = await findFreePort()
        await mainPage.getByRole("tab", { name: "Settings", exact: true }).click()
        await mainPage.getByRole("heading", { name: "Settings" }).waitFor()
        await mainPage.getByText("External AI API (REST · MCP · Skills)", { exact: true }).waitFor()

        const hostInput = mainPage.getByLabel("Bind host")
        const portInput = mainPage.getByLabel("Port", { exact: true })
        const initialExtApi = await mainPage.evaluate(async () => (await window.extapi.getConfig()).config)
        assert.equal(initialExtApi.enabled, false, "external API should default to off")
        assert.equal(await hostInput.inputValue(), "127.0.0.1")
        assert.equal(await portInput.inputValue(), "38471")

        await hostInput.fill("0.0.0.0")
        await mainPage.getByText(/exposes the API beyond localhost/).waitFor()
        await hostInput.fill("127.0.0.1")
        await portInput.fill(String(port))
        await mainPage.getByText("Enable external API", { exact: true }).click()
        await mainPage.getByRole("button", { name: "Save & Apply", exact: true }).click()
        await mainPage.waitForFunction(async () => {
            const result = await window.extapi.getConfig()
            return !!(result?.success && result.config?.enabled && result.status?.running)
        }, null, { timeout: 20000 })
        await mainPage.getByTestId("extapi-status").filter({ hasText: "Running" }).waitFor()

        const initialConfig = await mainPage.evaluate(async () => (await window.extapi.getConfig()).config)
        const token = initialConfig.token
        assert.ok(token && token.length > 20, "the API token should be generated")
        await mainPage.getByRole("button", { name: "Test connection", exact: true }).click()
        await mainPage.getByText("Server responded and accepted the API token.").waitFor()

        const restBase = `http://127.0.0.1:${port}`
        let currentToken = token
        async function api(pathname, options = {}) {
            const { body, headers = {}, auth, ...rest } = options
            const isRaw = typeof body === "string" || body instanceof Uint8Array
            const response = await fetch(`${restBase}${pathname}`, {
                ...rest,
                ...(body !== undefined ? { body: isRaw ? body : JSON.stringify(body) } : {}),
                headers: {
                    ...(auth === false ? {} : { Authorization: `Bearer ${currentToken}` }),
                    ...(body !== undefined && !isRaw ? { "content-type": "application/json" } : {}),
                    ...headers,
                },
            })
            const text = await response.text()
            let parsed = null
            try {
                parsed = JSON.parse(text)
            } catch {
                parsed = null
            }
            return { status: response.status, body: parsed, text, headers: response.headers }
        }
        async function mcp(message) {
            const response = await fetch(`${restBase}/mcp`, {
                method: "POST",
                headers: {
                    Authorization: `Bearer ${currentToken}`,
                    "content-type": "application/json",
                    Accept: "application/json, text/event-stream",
                },
                body: JSON.stringify(message),
            })
            const text = await response.text()
            return { status: response.status, messages: parseMcpMessages(text), text }
        }
        async function saveAndWait(flag) {
            await mainPage.getByRole("button", { name: "Save & Apply", exact: true }).click()
            await mainPage.waitForFunction(async (expectedFlag) => {
                const result = await window.extapi.getConfig()
                return !!(result?.success && result.config?.[expectedFlag] && result.status?.running)
            }, flag, { timeout: 20000 })
        }

        const unauthenticated = await fetch(`${restBase}/api/v1/health`)
        assert.equal(unauthenticated.status, 401, "requests without a token must be rejected")
        const health = await api("/api/v1/health")
        assert.equal(health.status, 200)
        assert.equal(health.body.ok, true)
        assert.equal(health.body.stateVersion, CURRENT_STATE_VERSION)

        const skill = await api("/api/v1/skill")
        assert.equal(skill.status, 200)
        const skillPaths = skill.body.files.map(file => file.path)
        assert.ok(skillPaths.includes("SKILL.md"), "the skill endpoint should serve SKILL.md")
        assert.ok(skillPaths.includes("references/dataset-format.md"))
        assert.match(skill.body.files.find(file => file.path === "SKILL.md").content, /name: kotomiref/)
        const openapi = await api("/api/v1/openapi.json")
        assert.equal(openapi.body.openapi, "3.1.0")

        const integration = await mainPage.evaluate(async () => window.extapi.getIntegration())
        assert.equal(integration.success, true)
        assert.equal(integration.baseUrl, restBase)
        assert.match(integration.clients.claudeCode.mcpConfigWithToken, new RegExp(`Bearer ${token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`))
        assert.match(integration.clients.claudeCode.mcpConfig, /<KOTOMIREF_API_TOKEN>/)
        assert.match(integration.clients.codex.mcpConfigWithToken, /http_headers/)
        assert.match(integration.clients.geminiCli.mcpConfigWithToken, /httpUrl/)
        assert.ok(integration.skill.files.some(file => file.path === "SKILL.md"))
        assert.ok(integration.skillInstall.claudeCode.targetDir.includes(".claude/skills/kotomiref"))
        await mainPage.getByRole("tab", { name: "Claude Code", exact: true }).click()
        await mainPage.getByText(".mcp.json").first().waitFor()
        await mainPage.getByRole("button", { name: "Copy config with token", exact: true }).click()
        await mainPage.getByText(/Copied Claude Code MCP config/).waitFor()
        await mainPage.getByRole("tab", { name: "Codex CLI", exact: true }).click()
        await mainPage.getByText("~/.codex/config.toml").first().waitFor()

        const catalog = await api("/api/v1/library/catalog?limit=10")
        assert.equal(catalog.body.counts.articles, 2)
        const search = await api("/api/v1/library/search?q=Sparse%20Attention&limit=5")
        assert.ok(search.body.results.some(item => item.id === "article:sparse-attention"))
        const exportBefore = await api("/api/v1/library/export?format=json")
        assert.equal(JSON.parse(exportBefore.body.text).format, "kotomiref.dataset")
        const upload = await api("/api/v1/sources/extract", {
            method: "POST",
            body: "# External upload\n\nE2E text body",
            headers: { "content-type": "text/plain", "x-filename": "e2e-notes.md" },
        })
        assert.equal(upload.status, 200)
        assert.match(upload.body.text, /E2E text body/)

        const candidate = {
            format: "kotomiref.dataset",
            formatVersion: "2.0",
            stateVersion: health.body.stateVersion,
            id: "e2e-external-api",
            createdAt: new Date().toISOString(),
            producer: { name: "e2e-external-api", version: "1.0.0" },
            profiles: [
                {
                    id: "profile:external-e2e",
                    kind: "profile",
                    title: "External E2E Paper",
                    publication: "E2E Venue",
                    year: 2026,
                    signatures: ["signature:alice@lab"],
                    citations: [
                        { ref: "profile:p3", provenance: { locator: "Section 2", review: "draft" } },
                    ],
                },
            ],
            articles: [
                {
                    id: "article:external-e2e",
                    kind: "article",
                    title: "External E2E Paper",
                    primaryProfile: "profile:external-e2e",
                    profiles: ["profile:external-e2e"],
                    entityTags: ["object:transformer"],
                    contributions: [],
                },
            ],
        }
        const validation = await api("/api/v1/datasets/validate", { method: "POST", body: candidate })
        assert.equal(validation.status, 200)
        assert.equal(validation.body.ok, true)
        const blockedImport = await api("/api/v1/datasets/import", { method: "POST", body: candidate })
        assert.equal(blockedImport.status, 403, "merge import should require its own switch")

        await mainPage.getByText("Allow merge import", { exact: true }).click()
        await saveAndWait("allowMergeImport")
        const imported = await api("/api/v1/datasets/import", { method: "POST", body: candidate })
        assert.equal(imported.status, 200)
        assert.equal(imported.body.ok, true)
        const afterImport = JSON.parse((await api("/api/v1/library/export?format=json")).body.text)
        assert.equal(afterImport.articles.find(article => article.id === "article:external-e2e")?.title, "External E2E Paper")
        const importedProfile = afterImport.profiles.find(profile => profile.id === "profile:external-e2e")
        assert.equal(importedProfile.citations.length, 1)
        assert.equal(importedProfile.citations[0].ref || importedProfile.citations[0], "profile:p3")

        const initializedMcp = await mcp({
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: {
                protocolVersion: "2025-06-18",
                capabilities: {},
                clientInfo: { name: "e2e", version: "1.0.0" },
            },
        })
        assert.equal(initializedMcp.status, 200)
        assert.equal(initializedMcp.messages[0].result.serverInfo.name, "kotomiref")
        await mcp({ jsonrpc: "2.0", method: "notifications/initialized" })
        const tools = await mcp({ jsonrpc: "2.0", id: 2, method: "tools/list" })
        const toolNames = tools.messages[0].result.tools.map(tool => tool.name)
        assert.equal(toolNames.length, 21)
        assert.ok(toolNames.includes("import_dataset"))
        assert.ok(toolNames.includes("create_record"))
        assert.ok(toolNames.includes("run_analysis"))
        assert.ok(toolNames.includes("save_analysis_report"))
        const stats = await mcp({
            jsonrpc: "2.0",
            id: 3,
            method: "tools/call",
            params: { name: "get_library_stats", arguments: {} },
        })
        assert.equal(stats.messages[0].result.isError, undefined)
        assert.equal(JSON.parse(stats.messages[0].result.content[0].text).summary.articles, 3)
        const blockedCreate = await mcp({
            jsonrpc: "2.0",
            id: 4,
            method: "tools/call",
            params: {
                name: "create_record",
                arguments: {
                    section: "domains",
                    record: { id: "domain:mcp-blocked", kind: "domain", level: "main", name: "Blocked" },
                },
            },
        })
        assert.equal(blockedCreate.messages[0].result.isError, true)
        assert.match(blockedCreate.messages[0].result.content[0].text, /forbidden/)

        await mainPage.getByText("Allow record CRUD", { exact: true }).click()
        await saveAndWait("allowRecordCrud")
        const mcpCreated = await mcp({
            jsonrpc: "2.0",
            id: 5,
            method: "tools/call",
            params: {
                name: "create_record",
                arguments: {
                    section: "domains",
                    record: { id: "domain:mcp-e2e", kind: "domain", level: "main", name: "MCP Domain" },
                },
            },
        })
        assert.equal(mcpCreated.messages[0].result.isError, undefined)
        assert.equal(
            JSON.parse(mcpCreated.messages[0].result.content[0].text).record.id,
            "domain:mcp-e2e",
        )

        const restCreated = await api("/api/v1/records/domains", {
            method: "POST",
            body: { id: "domain:rest-e2e", kind: "domain", level: "main", name: "REST Domain" },
        })
        assert.equal(restCreated.status, 201)
        const restUpdated = await api("/api/v1/records/domains/domain:rest-e2e", {
            method: "PATCH",
            body: { name: "REST Domain Updated" },
        })
        assert.equal(restUpdated.status, 200)
        assert.equal(restUpdated.body.record.name, "REST Domain Updated")
        const blockedDelete = await api("/api/v1/records/domains/domain:rest-e2e", { method: "DELETE" })
        assert.equal(blockedDelete.status, 403, "DELETE should require the allow-deletes switch")
        const localPathArticle = await api("/api/v1/records/articles", {
            method: "POST",
            body: {
                id: "article:external-local",
                kind: "article",
                title: "Local path",
                path: "C:/secret/paper.pdf",
                profiles: ["profile:p1"],
            },
        })
        assert.equal(localPathArticle.status, 400)
        assert.match(localPathArticle.body.error, /Local article paths/)

        await mainPage.getByText("Allow deletes", { exact: true }).click()
        await saveAndWait("allowDeletes")
        const deleted = await api("/api/v1/records/domains/domain:rest-e2e", { method: "DELETE" })
        assert.equal(deleted.status, 200)
        assert.equal((await api("/api/v1/records/domains/domain:rest-e2e")).status, 404)
        const mcpDeleted = await mcp({
            jsonrpc: "2.0",
            id: 6,
            method: "tools/call",
            params: {
                name: "delete_record",
                arguments: { section: "domains", id: "domain:mcp-e2e" },
            },
        })
        assert.equal(mcpDeleted.messages[0].result.isError, undefined)

        await mainPage.getByText("Recent API activity", { exact: true }).click()
        await mainPage.getByTestId("extapi-logs").waitFor({ timeout: 10000 })
        await mainPage.getByText(/\/api\/v1\/health/).first().waitFor()
        const logText = await mainPage.getByTestId("extapi-logs").innerText()
        assert.match(logText, /MCP/)

        const oldToken = currentToken
        mainPage.once("dialog", dialog => dialog.accept())
        await mainPage.getByRole("button", { name: "Regenerate token", exact: true }).click()
        await mainPage.waitForFunction(async (previous) => {
            const result = await window.extapi.getConfig()
            return !!(result?.success && result.config?.token && result.config.token !== previous)
        }, oldToken, { timeout: 15000 })
        const regenerated = await mainPage.evaluate(async () => (await window.extapi.getConfig()).config)
        currentToken = regenerated.token
        assert.notEqual(currentToken, oldToken)
        const oldHealth = await fetch(`${restBase}/api/v1/health`, {
            headers: { Authorization: `Bearer ${oldToken}` },
        })
        assert.equal(oldHealth.status, 401, "the old token should be invalid after regeneration")
        assert.equal((await api("/api/v1/health")).status, 200)

        await close()
        const relaunched = await launch()
        const relaunchedPage = await relaunched.firstWindow({ timeout: 30000 })
        await waitForStateVersionOnPage(relaunchedPage, CURRENT_STATE_VERSION)
        let healthy = false
        for (let attempt = 0; attempt < 60; attempt += 1) {
            try {
                const response = await fetch(`${restBase}/api/v1/health`, {
                    headers: { Authorization: `Bearer ${currentToken}` },
                })
                if (response.status === 200) {
                    healthy = true
                    break
                }
            } catch {
                // Server may still be starting after the renderer initializes the database.
            }
            await new Promise(resolve => setTimeout(resolve, 250))
        }
        assert.equal(healthy, true, "the external API should auto-start when the app launches with it enabled")
        await relaunchedPage.getByTestId("extapi-status").filter({ hasText: "Running" }).waitFor({ timeout: 15000 })
        await relaunchedPage.getByText("Enable external API", { exact: true }).click()
        await relaunchedPage.getByRole("button", { name: "Save & Apply", exact: true }).click()
        await relaunchedPage.waitForFunction(async () => {
            const result = await window.extapi.getConfig()
            return !!(result?.success && !result.config?.enabled && !result.status?.running)
        }, null, { timeout: 15000 })
        let stopped = false
        try {
            await fetch(`${restBase}/api/v1/health`, {
                headers: { Authorization: `Bearer ${currentToken}` },
            })
        } catch {
            stopped = true
        }
        assert.equal(stopped, true, "disabling the external API should stop the server")
        await close()
    })

    console.log("E2E 9/9: run RAG analysis modes and manage saved analysis reports from the Analysis page")
    await withTempWorkspace(async ({ root, launch, close }) => {
        const app = await launch()
        const mainPage = await initializeFreshApp(app)

        const seed = await mainPage.evaluate(async () => {
            const sample = await window.dataset.getSample()
            if (!sample.success) return { ok: false, error: sample.error }
            const imported = await window.dataset.importData({
                content: sample.json,
                mode: "merge",
            })
            return { ok: imported.ok }
        })
        assert.equal(seed.ok, true, "the sample dataset should seed the library")

        await mainPage.getByRole("tab", { name: "Analysis", exact: true }).click()
        await mainPage.getByRole("heading", { name: /Analysis & RAG/ }).waitFor({ timeout: 15000 })
        await mainPage.getByLabel("Analysis mode").waitFor({ timeout: 15000 })
        const navLayout = await mainPage.evaluate(() => ({
            scrollWidth: document.documentElement.scrollWidth,
            clientWidth: document.documentElement.clientWidth,
            tabs: [...document.querySelectorAll('[role="tab"]')].map(tab => ({
                label: (tab.textContent || "").trim(),
                right: Math.round(tab.getBoundingClientRect().right),
            })),
        }))
        assert.ok(
            navLayout.scrollWidth <= navLayout.clientWidth + 1,
            `the Analysis page must not overflow horizontally (${navLayout.scrollWidth} > ${navLayout.clientWidth})`,
        )
        assert.ok(
            navLayout.tabs.every(tab => tab.right <= navLayout.clientWidth + 1),
            "all navigation tabs should fit within the window at the default size",
        )

        // Run a new analysis mode with graph, findings, evidence and context.
        await mainPage.getByLabel("Analysis mode").click()
        await mainPage.getByRole("option", { name: "Problem Landscape", exact: true }).click()
        await mainPage.getByLabel("Subject").click()
        await mainPage.getByRole("option", { name: /Long-context modeling/ }).click()
        await mainPage.getByLabel("Question / focus").fill("What solutions address long-context attention?")
        await mainPage.getByRole("button", { name: "Run analysis", exact: true }).click()
        await mainPage.getByTestId("analysis-result").waitFor({ timeout: 30000 })
        await mainPage.getByRole("heading", { name: "Problem Landscape", exact: true }).waitFor()
        await mainPage.getByTestId("analysis-graph").waitFor()
        const evidenceText = await mainPage.getByTestId("analysis-evidence").innerText()
        assert.match(evidenceText, /E1/)
        assert.match(evidenceText, /Sparse Attention|Sparse attention|long-context/i)
        await mainPage.getByText("LLM-ready context (Markdown)", { exact: true }).click()
        await mainPage.getByTestId("analysis-context").waitFor()
        assert.match(await mainPage.getByTestId("analysis-context").innerText(), /# Kotomiref analysis context/)
        await mainPage.getByRole("button", { name: "Copy LLM context", exact: true }).click()
        await mainPage.getByText("Copied LLM context", { exact: true }).waitFor()

        // Run RAG evidence search without a subject; the question is required.
        await mainPage.getByLabel("Analysis mode").click()
        await mainPage.getByRole("option", { name: "Evidence Search (RAG)", exact: true }).click()
        await mainPage.getByTestId("analysis-result").waitFor({ state: "detached", timeout: 10000 })
        await mainPage.getByLabel("Question / focus").fill("")
        await mainPage.getByRole("button", { name: "Run analysis", exact: true }).click()
        await mainPage.getByText("A question is required for evidence search", { exact: true }).waitFor()
        await mainPage.getByLabel("Question / focus").fill("Which works build on FlashAttention?")
        await mainPage.getByRole("button", { name: "Run analysis", exact: true }).click()
        await mainPage.getByTestId("analysis-result").waitFor({ timeout: 30000 })
        await mainPage.getByRole("heading", { name: "Evidence Search (RAG)", exact: true }).waitFor()
        assert.equal(await mainPage.getByTestId("analysis-graph").count(), 0, "evidence search has no graph")
        assert.match(await mainPage.getByTestId("analysis-evidence").innerText(), /FlashAttention/)

        // Enable the external API only to submit a report; RAG runs above must not be saved automatically.
        const port = await findFreePort()
        const enabled = await mainPage.evaluate(async (portValue) => {
            const current = await window.extapi.getConfig()
            const saved = await window.extapi.saveConfig({
                enabled: true,
                host: "127.0.0.1",
                port: portValue,
                allowMergeImport: current.config.allowMergeImport,
                allowRecordCrud: current.config.allowRecordCrud,
                allowDeletes: current.config.allowDeletes,
            })
            return { success: saved.success, token: saved.config?.token, error: saved.error }
        }, port)
        assert.equal(enabled.success, true)
        await mainPage.waitForFunction(async () => {
            const result = await window.extapi.getStatus()
            return !!(result.success && result.status?.running)
        }, null, { timeout: 20000 })
        const restBase = `http://127.0.0.1:${port}`
        const token = enabled.token

        await mainPage.getByRole("tab", { name: "History", exact: true }).click()
        await mainPage.getByText("No analysis reports saved yet.", { exact: true }).waitFor({ timeout: 10000 })

        const pngBase64 = Buffer.from(
            "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c6300010000050001",
            "hex",
        ).toString("base64")
        const pdfBase64 = makeMinimalPdf("E2E analysis PDF").toString("base64")
        const createReport = await fetch(`${restBase}/api/v1/analyses`, {
            method: "POST",
            headers: {
                Authorization: `Bearer ${token}`,
                "content-type": "application/json",
            },
            body: JSON.stringify({
                title: "E2E Analysis Report",
                mode: "problem_landscape",
                subject: "problem:long-context",
                question: "What solutions address long-context attention?",
                tags: ["e2e", "analysis"],
                reportMarkdown: "# E2E report\n\nE2E report body with evidence [E1].\n\n![chart](assets/chart.png)",
                images: [{ name: "chart.png", contentBase64: pngBase64 }],
                pdf: { name: "e2e-report.pdf", contentBase64: pdfBase64 },
                evidence: [{ id: "E1", sourceId: "article:sparse-attention", text: "Sparse attention evidence" }],
            }),
        })
        assert.equal(createReport.status, 201, "the external API should save a submitted analysis report")
        const createdReport = await createReport.json()
        assert.equal(createdReport.ok, true)
        assert.match(createdReport.report.subjectLabel, /Long-context modeling/)

        await mainPage.getByRole("button", { name: "Refresh reports", exact: true }).click()
        await mainPage.getByText("E2E Analysis Report", { exact: true }).first().waitFor({ timeout: 15000 })
        await mainPage.getByTestId("analysis-report").waitFor({ timeout: 15000 })
        await mainPage.getByTestId("analysis-report-markdown").waitFor()
        assert.match(await mainPage.getByTestId("analysis-report-markdown").innerText(), /E2E report body/)
        await mainPage.waitForFunction(() => {
            const image = document.querySelector('[data-testid="analysis-report-markdown"] img')
            return !!image && (image.getAttribute("src") || "").startsWith("data:image/png")
        }, null, { timeout: 10000 })

        await mainPage.getByRole("tab", { name: "PDF", exact: true }).click()
        const pdfFrame = mainPage.getByTestId("analysis-pdf-frame")
        await pdfFrame.waitFor({ timeout: 10000 })
        const pdfPage = mainPage.getByTestId("analysis-pdf-page").first()
        await pdfPage.waitFor({ timeout: 15000 })
        const pdfCanvas = await pdfPage.evaluate((element) => ({
            width: element.width,
            height: element.height,
        }))
        assert.ok(pdfCanvas.width > 100 && pdfCanvas.height > 50, "the PDF report should render at least one page")

        // Search the history; a non-matching query shows the empty state.
        await mainPage.getByLabel("Search reports").fill("E2E Analysis")
        await mainPage.getByText("E2E Analysis Report", { exact: true }).first().waitFor({ timeout: 10000 })
        await mainPage.getByLabel("Search reports").fill("no such report")
        await mainPage.getByText("No reports match this search.", { exact: true }).waitFor({ timeout: 10000 })
        await mainPage.getByLabel("Search reports").fill("")
        await mainPage.getByText("E2E Analysis Report", { exact: true }).first().waitFor({ timeout: 10000 })

        // The backup operation copies analysis reports together with the database.
        const backupDir = path.join(root, "analysis-backup")
        const backupResult = await mainPage.evaluate(async (target) => window.data.backup(target, false), backupDir)
        assert.equal(backupResult, true)
        assert.equal(
            fs.existsSync(path.join(backupDir, "analyses", createdReport.id, "meta.json")),
            true,
            "the backup should include analysis report metadata",
        )
        assert.equal(
            fs.existsSync(path.join(backupDir, "analyses", createdReport.id, "assets", "chart.png")),
            true,
            "the backup should include report image assets",
        )
        assert.equal(
            fs.existsSync(path.join(backupDir, "analyses", createdReport.id, "report.pdf")),
            true,
            "the backup should include the PDF report",
        )

        // Delete the report from the Analysis page.
        await mainPage.getByRole("button", { name: "Delete", exact: true }).click()
        await mainPage.getByRole("heading", { name: "Delete analysis report?", exact: true }).waitFor()
        await mainPage.getByRole("button", { name: "Delete report", exact: true }).click()
        await mainPage.getByText("No analysis reports saved yet.", { exact: true }).waitFor({ timeout: 15000 })
        assert.equal(fs.existsSync(path.join(backupDir, "analyses", createdReport.id)), true, "deleting the report must not touch the backup")

        await close()
    })

    console.log("Electron E2E passed")
}

main().catch((error) => {
    console.error(error)
    process.exitCode = 1
})
