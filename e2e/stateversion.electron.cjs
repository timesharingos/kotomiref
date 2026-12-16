const assert = require("node:assert/strict")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const { _electron: electron } = require("playwright-core")
const { createTables } = require("../electron/db/sqlite/init.cjs")
const { INITIAL_STATE_VERSION } = require("../electron/db/sqlite/stateversion.cjs")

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

// The electron app is launched per scenario through withTempWorkspace. Keeping
// the assertions in one main function makes failures explicit when run as a
// standalone script.
async function main() {
    assert.ok(fs.existsSync(DIST_INDEX), "dist/index.html is missing; run npm run build before the E2E test")

    console.log("E2E 1/4: add stateversion to a legacy database and display it in the renderer")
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

    console.log("E2E 2/4: rerun a migration when the target stateversion has no ledger entry")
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

    console.log("E2E 3/4: initialize a fresh database from the configuration page")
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

    console.log("E2E 4/4: create profiles and reuse signatures through the renderer API")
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

            const makeReference = (profileId, role, refNo) => ({
                profileId,
                role,
                refNo,
                refIndex: `e2e-${refNo}`,
                refTitle: "E2E Article",
                refYear: 2026,
                refPublication: "E2E Venue",
                refVolume: null,
                refIssue: null,
                refStartPage: 1,
                refEndPage: 10,
                refDoi: `10.0/e2e-${refNo}`,
                refAbs: "E2E abstract",
                signatures: [],
            })

            const references = [
                {
                    ...makeReference("profile_e2e_p1", "self", 0),
                    signatures: [
                        { name: "Alice", authorId: alice.id, affiliationId: f1.id, order: 1 },
                        { name: "Bob", authorId: bob.id, affiliationId: f1.id, order: 2 },
                    ],
                },
                {
                    ...makeReference("profile_e2e_p2", "self", 1),
                    signatures: [
                        { name: "Alice", authorId: alice.id, affiliationId: f2.id, order: 1 },
                        { name: "Alice", authorId: alice.id, affiliationId: f1.id, order: 2 },
                    ],
                },
                makeReference("profile_e2e_cited", "cited", 2),
            ]

            const added = await window.article.add({
                artTitle: "E2E Article",
                artPath: "",
                artPrimaryRefEntry: 0,
                references,
                entityTags: [],
                contributions: [],
            })
            if (!added.success) throw new Error(`article add failed: ${added.error}`)

            const loaded = await window.article.getById(added.id)
            const updateResult = await window.article.update({
                ...loaded,
                artTitle: "E2E Article Updated",
            })
            if (!updateResult.success) throw new Error(`article update failed: ${updateResult.error}`)
            const reloaded = await window.article.getById(added.id)

            return {
                authorIds: { alice: alice.id, bob: bob.id },
                affiliationIds: { f1: f1.id, f2: f2.id },
                loaded,
                reloaded,
            }
        })

        const signatureIds = (article) =>
            article.references.map((reference) => reference.signatures.map((signature) => signature.id))

        assert.equal(result.loaded.references.length, 3)
        assert.equal(result.loaded.artPrimaryRefEntry, 0)
        assert.equal(result.loaded.references[0].role, "self")
        assert.equal(result.loaded.references[0].profileId, "profile_e2e_p1")
        assert.equal(result.loaded.references[2].role, "cited")
        assert.equal(result.loaded.references[2].profileId, "profile_e2e_cited")
        assert.deepEqual(
            result.loaded.references.map((reference) => reference.profileId),
            ["profile_e2e_p1", "profile_e2e_p2", "profile_e2e_cited"],
        )
        assert.deepEqual(
            result.loaded.references.map((reference) => reference.role),
            ["self", "self", "cited"],
        )

        const p1 = result.loaded.references[0].signatures
        const p2 = result.loaded.references[1].signatures
        assert.deepEqual(p1.map((signature) => signature.name), ["Alice", "Bob"])
        assert.deepEqual(p2.map((signature) => signature.name), ["Alice", "Alice"])
        assert.equal(p1[0].authorId, result.authorIds.alice)
        assert.equal(p1[0].affiliationId, result.affiliationIds.f1)
        assert.equal(p2[0].affiliationId, result.affiliationIds.f2)
        assert.equal(p2[1].affiliationId, result.affiliationIds.f1)
        assert.equal(p1[0].id, p2[1].id, "the same author/name/affiliation signature must be reused")
        assert.notEqual(p1[0].id, p2[0].id, "a different affiliation must create another signature")

        assert.equal(result.reloaded.artTitle, "E2E Article Updated")
        assert.equal(result.reloaded.artPrimaryRefEntry, 0)
        assert.deepEqual(
            result.reloaded.references.map((reference) => reference.profileId),
            ["profile_e2e_p1", "profile_e2e_p2", "profile_e2e_cited"],
        )
        assert.deepEqual(
            result.reloaded.references.map((reference) => reference.id),
            result.loaded.references.map((reference) => reference.id),
            "reference node ids should remain stable across an update",
        )
        assert.deepEqual(
            signatureIds(result.reloaded),
            signatureIds(result.loaded),
            "signature ids should remain stable and reusable across an update",
        )

        await close()

        assert.equal(
            queryOne(
                dbPath,
                "SELECT COUNT(*) AS count FROM node n JOIN type t ON t.id = n.type WHERE t.typename = 'signature'",
            ).count,
            3,
            "three canonical signatures should remain after the update",
        )
        assert.equal(
            queryOne(
                dbPath,
                "SELECT COUNT(DISTINCT a.raw) AS count FROM attribute a JOIN type t ON t.id = a.type WHERE t.typename = 'refProfileId'",
            ).count,
            3,
        )
        assert.equal(
            queryOne(
                dbPath,
                "SELECT COUNT(*) AS count FROM attribute a JOIN type t ON t.id = a.type WHERE t.typename = 'refEntryRole'",
            ).count,
            3,
            "ArticleRefEntry relations should keep one role attribute after update",
        )
    })

    console.log("Electron stateversion E2E passed")
}

main().catch((error) => {
    console.error(error)
    process.exitCode = 1
})
