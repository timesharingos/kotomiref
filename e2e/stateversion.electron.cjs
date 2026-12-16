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

    console.log("E2E 1/5: add stateversion to a legacy database and display it in the renderer")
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

    console.log("E2E 2/5: rerun a migration when the target stateversion has no ledger entry")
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

    console.log("E2E 3/5: initialize a fresh database from the configuration page")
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

    console.log("E2E 4/5: record per-profile citations, reuse profiles and aggregate citation stats")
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

    console.log("E2E 5/5: edit per-profile citations in the article dialog and reuse an existing profile")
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

    console.log("Electron stateversion E2E passed")
}

main().catch((error) => {
    console.error(error)
    process.exitCode = 1
})
