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
const { exportDataset } = require("../api/dataset/export.cjs")
const { createExtApiService } = require("./service.cjs")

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

function setup() {
    const { raw, db } = createTestDb()
    const seeded = importDataset(db, JSON.stringify(sampleWithoutPaths()), { mode: "merge" })
    if (!seeded.ok) throw new Error(`Unable to seed sample library: ${JSON.stringify(seeded.errors)}`)
    const config = {
        allowMergeImport: false,
        allowRecordCrud: false,
        allowDeletes: false,
    }
    const deletes = []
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
    return { raw, db, config, deletes, service }
}

describe("external API service", () => {
    test("reads the library without write permissions and reports health", async () => {
        const { service } = setup()

        expect(service.getHealth()).toMatchObject({ ok: true, dbReady: true, stateVersion: CURRENT_STATE_VERSION })
        const stats = await service.getStats()
        expect(stats.ok).toBe(true)
        expect(stats.summary.articles).toBe(2)
        expect(stats.summary.profiles).toBe(4)
        expect(Array.isArray(stats.citationStats.profiles)).toBe(true)

        const catalog = await service.getCatalog({ limit: 10 })
        expect(catalog.counts.articles).toBe(2)
        expect(catalog.sections.domains.length).toBeGreaterThan(0)

        const search = await service.search({ query: "Sparse Attention", limit: 5 })
        expect(search.results.some(item => item.id === "article:sparse-attention")).toBe(true)

        const records = await service.getRecords(["article:sparse-attention", "profile:p1"])
        expect(records.items).toHaveLength(2)
        expect(records.missing).toEqual([])

        const article = await service.readArticle({ id: "article:sparse-attention" })
        expect(article.source).toBe("metadata")
        expect(article.text).toContain("Sparse Attention")

        const exported = await service.exportAsDataset({ format: "yaml" })
        expect(exported.format).toBe("yaml")
        expect(exported.text).toContain("kotomiref.dataset")
    })

    test("validates datasets without permission and gates merge import", async () => {
        const { service, config } = setup()
        const dataset = sampleWithoutPaths()
        dataset.entities[0].description = "Changed from external API"

        const validation = await service.validateDataset(dataset)
        expect(validation.ok).toBe(true)
        expect(validation.mode).toBe("merge")

        await expect(service.importMerge(dataset)).rejects.toMatchObject({
            status: 403,
            code: "forbidden",
        })

        config.allowMergeImport = true
        const imported = await service.importMerge(dataset)
        expect(imported.ok).toBe(true)
        const stats = await service.getStats()
        expect(stats.summary.records).toBeGreaterThanOrEqual(23)
    })

    test("rejects local article paths on external writes but accepts http(s) paths", async () => {
        const { service, config } = setup()
        config.allowMergeImport = true
        const article = {
            id: "article:external-local",
            kind: "article",
            title: "External Local Path",
            path: "C:/secret/paper.pdf",
            profiles: ["profile:p1"],
        }
        const dataset = {
            format: "kotomiref.dataset",
            formatVersion: "2.0",
            stateVersion: CURRENT_STATE_VERSION,
            articles: [article],
        }
        const validation = await service.validateDataset(dataset)
        expect(validation.ok).toBe(false)
        expect(validation.errors[0].message).toMatch(/Local article paths/)

        await expect(service.importMerge(dataset)).rejects.toMatchObject({
            status: 422,
            code: "validation_failed",
        })

        const safe = {
            ...dataset,
            articles: [{ ...article, path: "https://example.test/paper.pdf" }],
        }
        const safeValidation = await service.validateDataset(safe)
        expect(safeValidation.ok).toBe(true)
        const imported = await service.importMerge(safe)
        expect(imported.ok).toBe(true)
    })

    test("creates, updates and reads all section records with CRUD enabled", async () => {
        const { service, config } = setup()
        config.allowRecordCrud = true

        const domain = await service.createRecord("domains", {
            id: "domain:external",
            kind: "domain",
            level: "main",
            name: "External Domain",
            description: "Created through the external API",
        })
        expect(domain.created).toBe(true)
        expect(domain.record.id).toBe("domain:external")

        await service.createRecord("domains", {
            id: "domain:external-sub",
            kind: "domain",
            level: "sub",
            name: "External Subdomain",
            parent: "domain:external",
        })
        const entity = await service.createRecord("entities", {
            id: "object:external",
            kind: "object",
            name: "External Object",
            description: "An object",
            subject: "domain:external-sub",
        })
        expect(entity.record.name).toBe("External Object")

        const author = await service.createRecord("authors", {
            id: "author:external",
            kind: "author",
            name: "External Author",
        })
        expect(author.created).toBe(true)
        const affiliation = await service.createRecord("affiliations", {
            id: "affiliation:external",
            kind: "affiliation",
            name: "External Lab",
        })
        expect(affiliation.created).toBe(true)
        const signature = await service.createRecord("signatures", {
            id: "signature:external",
            kind: "signature",
            name: "External Author",
            author: "author:external",
            affiliation: "affiliation:external",
        })
        expect(signature.created).toBe(true)
        const profile = await service.createRecord("profiles", {
            id: "profile:external",
            kind: "profile",
            title: "External Work",
            publication: "External Venue",
            year: 2026,
            signatures: ["signature:external"],
        })
        expect(profile.record.title).toBe("External Work")

        const updated = await service.updateRecord("profiles", "profile:external", {
            title: "External Work (updated)",
            abstract: "Updated abstract",
        })
        expect(updated.updated).toBe(true)
        expect(updated.record.title).toBe("External Work (updated)")
        expect(updated.record.abstract).toBe("Updated abstract")
        expect(updated.record.signatures).toEqual(["signature:external"])

        const article = await service.createRecord("articles", {
            id: "article:external",
            kind: "article",
            title: "External Article",
            profiles: ["profile:external"],
            entityTags: ["object:external"],
        })
        expect(article.created).toBe(true)
        expect(article.record.profiles).toContain("profile:external")

        const listed = await service.listRecords("articles", { limit: 10 })
        expect(listed.records.some(item => item.id === "article:external")).toBe(true)
        const fetched = await service.getRecord("articles", "article:external")
        expect(fetched.record.title).toBe("External Article")

        await expect(service.createRecord("domains", {
            id: "domain:external",
            kind: "domain",
            level: "main",
            name: "Duplicate",
        })).rejects.toMatchObject({ status: 409 })

        await expect(service.createRecord("articles", {
            id: "article:bad-local",
            kind: "article",
            title: "Local path",
            path: "papers/local.pdf",
            profiles: ["profile:external"],
        })).rejects.toMatchObject({ status: 400 })
    })

    test("deletes orphan profiles and signatures and reports conflicts for referenced ones", async () => {
        const { service, config } = setup()
        config.allowRecordCrud = true
        config.allowDeletes = true

        const signature = await service.createRecord("signatures", {
            id: "signature:orphan",
            kind: "signature",
            name: "Orphan Author",
            author: "author:alice",
            affiliation: "affiliation:example",
        })
        expect(signature.created).toBe(true)
        const profile = await service.createRecord("profiles", {
            id: "profile:orphan",
            kind: "profile",
            title: "Orphan Work",
            signatures: ["signature:orphan"],
        })
        expect(profile.created).toBe(true)

        await expect(service.deleteRecord("signatures", "signature:orphan")).rejects.toMatchObject({ status: 409 })
        await expect(service.deleteRecord("profiles", "profile:p4")).rejects.toMatchObject({ status: 409 })

        const deletedProfile = await service.deleteRecord("profiles", "profile:orphan")
        expect(deletedProfile.deleted).toBe(true)
        await expect(service.getRecord("signatures", "signature:orphan")).rejects.toMatchObject({ status: 404 })

        const unusedSignature = await service.createRecord("signatures", {
            id: "signature:unused",
            kind: "signature",
            name: "Unused Author",
            author: "author:alice",
            affiliation: "affiliation:example",
        })
        expect(unusedSignature.created).toBe(true)
        const deletedSignature = await service.deleteRecord("signatures", "signature:unused")
        expect(deletedSignature.deleted).toBe(true)
    })

    test("maps section deletions to the existing IPC handlers", async () => {
        const { service, config, deletes } = setup()
        config.allowRecordCrud = true
        config.allowDeletes = true

        await service.deleteRecord("domains", "domain:nlp")
        expect(deletes.at(-1).channel).toBe("domain:deleteMain")

        await service.deleteRecord("entities", "object:attention")
        expect(deletes.slice(-2).map(entry => entry.channel)).toEqual(["entity:deleteEntity", "entity:deleteNode"])

        await service.deleteRecord("authors", "author:alice")
        expect(deletes.at(-1).channel).toBe("author:delete")

        await service.deleteRecord("affiliations", "affiliation:example")
        expect(deletes.at(-1).channel).toBe("affiliation:delete")

        await service.deleteRecord("articles", "article:flash-attention")
        expect(deletes.at(-1).channel).toBe("article:delete")

        config.allowDeletes = false
        await expect(service.deleteRecord("articles", "article:flash-attention")).rejects.toMatchObject({ status: 403 })
    })

    test("fetches public URLs, extracts uploaded text and enforces upload limits", async () => {
        const { service } = setup()
        const fetched = await service.fetchPublicUrl({ url: "https://example.test/paper" })
        expect(fetched.text).toBe("fetched text")

        const extracted = await service.extractSource({
            fileName: "notes.md",
            buffer: Buffer.from("# Notes\n\nHello"),
            maxChars: 1000,
        })
        expect(extracted.format).toBe("text")
        expect(extracted.text).toContain("Hello")

        await expect(service.extractSource({
            fileName: "paper.exe",
            buffer: Buffer.from("nope"),
        })).rejects.toMatchObject({ status: 400 })
    })
})
