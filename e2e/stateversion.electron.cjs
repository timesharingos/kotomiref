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

    console.log("E2E 1/3: add stateversion to a legacy database and display it in the renderer")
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

    console.log("E2E 2/3: keep an existing stateversion untouched")
    await withTempWorkspace(async ({ userDataDir, dbPath, launch, close }) => {
        seedConfig(userDataDir)
        const existingVersion = "9.9.9-e2e"
        seedExistingStateVersion(dbPath, existingVersion)

        const app = await launch()
        await waitForStateVersionInUi(app, existingVersion)
        assert.equal(
            queryOne(dbPath, "SELECT value FROM meta WHERE key = ?", "stateversion").value,
            existingVersion,
            "existing stateversion must not be overwritten",
        )
        await close()
    })

    console.log("E2E 3/3: initialize a fresh database from the configuration page")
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

    console.log("Electron stateversion E2E passed")
}

main().catch((error) => {
    console.error(error)
    process.exitCode = 1
})
