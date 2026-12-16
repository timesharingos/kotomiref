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
const {
    CURRENT_STATE_VERSION,
    writeStateVersion,
} = require("../db/sqlite/stateversion.cjs")
const {
    FORMAT,
    FORMAT_VERSION,
    SECTIONS,
    refId,
} = require("./dataset/common.cjs")
const { exportDataset } = require("./dataset/export.cjs")
const { importDataset, previewDataset } = require("./dataset/import.cjs")
const { validateDataset, parseDatasetText } = require("./dataset/validate.cjs")
const { getSampleDataset } = require("./dataset/sample.cjs")
const { buildLibraryCatalog } = require("./dataset/library.cjs")
const { serializeDataset } = require("./dataset/common.cjs")
const path = require("node:path")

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

const QUOTE_PROVENANCE = {
    source: {
        kind: "article",
        id: "article:main",
        title: "Main Paper",
        url: "https://example.test/main",
    },
    locator: "Section 3.2, p. 4",
    quote: "We replace dense attention with a sparse support.",
    generatedBy: {
        name: "test-agent",
        version: "0.1.0",
        model: "test-model",
        runId: "run-1",
    },
    generatedAt: "2026-12-16T00:00:00Z",
    confidence: 0.9,
    review: "reviewed",
}

const RELATION_PROVENANCE = {
    source: { kind: "manual", id: "editor" },
    locator: "Figure 1",
    quote: "Evidence for this relation.",
    confidence: 0.8,
    review: "draft",
}

function makeFixture() {
    return {
        format: FORMAT,
        formatVersion: FORMAT_VERSION,
        stateVersion: CURRENT_STATE_VERSION,
        id: "batch:test-1",
        createdAt: "2026-12-16T00:00:00Z",
        producer: {
            name: "test-agent",
            version: "0.1.0",
            model: "test-model",
            runId: "run-1",
        },
        description: "Full-model fixture",
        domains: [
            {
                id: "domain:nlp",
                kind: "domain",
                level: "main",
                name: "NLP",
                description: "Natural Language Processing",
            },
            {
                id: "domain:llm",
                kind: "domain",
                level: "sub",
                name: "LLM",
                description: "Large Language Models",
                parent: "domain:nlp",
            },
        ],
        entities: [
            {
                id: "object:attention",
                kind: "object",
                name: "Attention",
                description: "Attention mechanism",
                subject: "domain:llm",
            },
            {
                id: "object:transformer",
                kind: "object",
                name: "Transformer",
                description: "Transformer architecture",
                subject: "domain:llm",
                aliases: [{ ref: "object:attention", provenance: RELATION_PROVENANCE }],
                parents: ["object:attention"],
                relations: ["problem:long-context"],
                provenance: QUOTE_PROVENANCE,
                identifiers: [{ scheme: "doi", value: "10.0/transformer" }],
                extensions: { note: "entity extension" },
            },
            {
                id: "algorithm:flash-attention",
                kind: "algorithm",
                name: "FlashAttention",
                description: "IO-aware exact attention",
                subject: "domain:llm",
                targets: ["object:transformer"],
                expectations: ["problem:long-context"],
                transformations: ["object:attention"],
            },
            {
                id: "improvement:sparse-attention",
                kind: "improvement",
                name: "Sparse Attention",
                description: "Restrict attention to a sparse support",
                subject: "domain:llm",
                metric: "Perplexity",
                metricResultString: "12.3",
                metricResultNumber: 12.3,
                origins: ["object:transformer"],
                advances: ["object:attention"],
            },
            {
                id: "problem:long-context",
                kind: "problem",
                name: "Long-context modeling",
                description: "Modeling sequences beyond training context",
                subject: "domain:llm",
                problemDomains: ["object:transformer"],
                evolution: ["problem:long-context-2"],
            },
            {
                id: "problem:long-context-2",
                kind: "problem",
                name: "Long-context modeling II",
                description: "Follow-up problem statement",
                subject: "domain:llm",
            },
            {
                id: "definition:long-context-scenario",
                kind: "definition",
                name: "Efficient long-context attention",
                description: "Long-context attention without quadratic cost",
                subject: "domain:llm",
                refines: ["problem:long-context"],
                scenarios: ["object:transformer"],
                evolution: ["definition:long-context-scenario-2"],
            },
            {
                id: "definition:long-context-scenario-2",
                kind: "definition",
                name: "Efficient long-context attention II",
                description: "Follow-up scenario",
                subject: "domain:llm",
            },
            {
                id: "contribution:sparse-attention-8k",
                kind: "contribution",
                name: "Sparse attention for 8k context",
                description: "Sparse attention and kernels for 8k tokens",
                subject: "domain:llm",
                improvements: ["improvement:sparse-attention"],
                algorithms: ["algorithm:flash-attention"],
                objects: ["object:transformer"],
                solutionTo: "definition:long-context-scenario",
            },
            {
                id: "entity:orphan",
                kind: "entity",
                name: "Orphan Concept",
                description: "Shared identity without a concrete typed entity",
                subject: "domain:llm",
                relations: ["object:transformer"],
            },
        ],
        authors: [
            {
                id: "author:alice",
                kind: "author",
                name: "Alice Example",
                affiliations: ["affiliation:example", "affiliation:lab"],
                identifiers: [{ scheme: "orcid", value: "0000-0000-0000-0001" }],
                provenance: QUOTE_PROVENANCE,
            },
            {
                id: "author:bob",
                kind: "author",
                name: "Bob Example",
                affiliations: ["affiliation:lab"],
            },
        ],
        affiliations: [
            {
                id: "affiliation:example",
                kind: "affiliation",
                name: "Example University",
            },
            {
                id: "affiliation:lab",
                kind: "affiliation",
                name: "Example Lab",
                parent: "affiliation:example",
            },
        ],
        signatures: [
            {
                id: "signature:alice@example",
                kind: "signature",
                name: "Alice Example",
                author: "author:alice",
                affiliation: {
                    ref: "affiliation:example",
                    provenance: RELATION_PROVENANCE,
                },
            },
            {
                id: "signature:alice@lab",
                kind: "signature",
                name: "Alice Example",
                author: "author:alice",
                affiliation: "affiliation:lab",
            },
            {
                id: "signature:bob@lab",
                kind: "signature",
                name: "Bob Example",
                author: "author:bob",
                affiliation: "affiliation:lab",
            },
        ],
        articles: [
            {
                id: "article:main",
                kind: "article",
                title: "Main Paper",
                path: "papers/main.pdf",
                primaryProfile: "profile:p1",
                profiles: [
                    { ref: "profile:p1", provenance: RELATION_PROVENANCE },
                    "profile:p2",
                ],
                entityTags: [
                    "object:transformer",
                    "problem:long-context",
                    "contribution:sparse-attention-8k",
                    "entity:orphan",
                ],
                contributions: ["contribution:sparse-attention-8k"],
                provenance: QUOTE_PROVENANCE,
                identifiers: [{ scheme: "doi", value: "10.0/main" }],
                extensions: { note: "article extension" },
            },
            {
                id: "article:cited",
                kind: "article",
                title: "Cited Work",
                path: "papers/cited.pdf",
                primaryProfile: "profile:p3",
                profiles: ["profile:p3"],
                entityTags: ["object:attention"],
            },
        ],
        profiles: [
            {
                id: "profile:p1",
                kind: "profile",
                title: "Main Paper Profile 1",
                index: "arxiv:2601.00001",
                publication: "arXiv",
                year: 2026,
                volume: 1,
                issue: 2,
                startPage: 1,
                endPage: 10,
                doi: "10.0/p1",
                abstract: "Abstract P1",
                signatures: ["signature:alice@example"],
                citations: [
                    { ref: "profile:p3", provenance: RELATION_PROVENANCE },
                    "profile:p4",
                ],
                provenance: QUOTE_PROVENANCE,
                identifiers: [{ scheme: "doi", value: "10.0/p1" }],
                extensions: { note: "profile extension" },
            },
            {
                id: "profile:p2",
                kind: "profile",
                title: "Main Paper Profile 2",
                publication: "Journal",
                year: 2026,
                signatures: ["signature:alice@lab", "signature:bob@lab"],
                citations: ["profile:p3"],
            },
            {
                id: "profile:p3",
                kind: "profile",
                title: "Cited Work",
                publication: "Venue",
                year: 2025,
                signatures: ["signature:alice@example"],
            },
            {
                id: "profile:p4",
                kind: "profile",
                title: "External Work",
                publication: "External Venue",
                year: 2024,
            },
        ],
    }
}

const UNORDERED_ENTITY_FIELDS = [
    "aliases",
    "parents",
    "relations",
    "targets",
    "expectations",
    "transformations",
    "origins",
    "advances",
    "improvements",
    "algorithms",
    "objects",
    "problemDomains",
    "evolution",
    "refines",
    "scenarios",
]

function refSortKey(value) {
    return refId(value) || JSON.stringify(value)
}

function normalizeForCompare(data) {
    const copy = JSON.parse(JSON.stringify(data))
    delete copy.id
    delete copy.createdAt
    delete copy.producer
    delete copy.description

    for (const section of SECTIONS) {
        copy[section] = (copy[section] || []).sort((left, right) => left.id.localeCompare(right.id))
    }
    for (const entity of copy.entities) {
        for (const field of UNORDERED_ENTITY_FIELDS) {
            if (Array.isArray(entity[field])) {
                entity[field].sort((left, right) =>
                    refSortKey(left).localeCompare(refSortKey(right))
                )
            }
        }
    }
    for (const author of copy.authors) {
        if (Array.isArray(author.affiliations)) {
            author.affiliations.sort((left, right) =>
                refSortKey(left).localeCompare(refSortKey(right))
            )
        }
    }
    for (const article of copy.articles) {
        for (const field of ["entityTags", "contributions"]) {
            if (Array.isArray(article[field])) {
                article[field].sort((left, right) =>
                    refSortKey(left).localeCompare(refSortKey(right))
                )
            }
        }
    }
    return copy
}

const selectedSections = data => {
    const copy = normalizeForCompare(data)
    return {
        domains: copy.domains,
        entities: copy.entities,
        authors: copy.authors,
        affiliations: copy.affiliations,
        signatures: copy.signatures,
        articles: copy.articles,
        profiles: copy.profiles,
    }
}

describe("dataset import/export", () => {
    test("imports and exports the full current model", () => {
        const { raw, db } = createTestDb()
        try {
            const fixture = makeFixture()
            const validated = validateDataset(fixture, {
                dbStateVersion: CURRENT_STATE_VERSION,
            })
            expect(validated.warnings).toEqual([])

            const imported = importDataset(db, JSON.stringify(fixture), { mode: "merge" })
            expect(imported.ok).toBe(true)
            expect(imported.errors).toBeUndefined()
            expect(imported.warnings).toEqual([])
            expect(imported.summary.records).toEqual({
                total: 25,
                created: 25,
                updated: 0,
            })
            expect(imported.summary.input).toMatchObject({
                domains: 2,
                entities: 10,
                authors: 2,
                affiliations: 2,
                signatures: 3,
                articles: 2,
                profiles: 4,
                citations: 3,
                selfProfiles: 3,
            })

            const exported = exportDataset(db)
            expect(selectedSections(exported.data)).toEqual(selectedSections(fixture))
            expect(exported.data.format).toBe(FORMAT)
            expect(exported.data.formatVersion).toBe(FORMAT_VERSION)
            expect(exported.data.stateVersion).toBe(CURRENT_STATE_VERSION)
            expect(exported.summary).toMatchObject({
                domains: 2,
                entities: 10,
                authors: 2,
                affiliations: 2,
                signatures: 3,
                articles: 2,
                profiles: 4,
                citations: 3,
                selfProfiles: 3,
            })
        } finally {
            raw.close()
        }
    })

    test("parses equivalent YAML and validates into the same model", () => {
        const fixture = makeFixture()
        const yaml = require("js-yaml")
        const text = yaml.dump(fixture, { noRefs: true, sortKeys: false })
        const parsed = parseDatasetText(text)
        expect(parsed.detectedFormat).toBe("yaml")
        const validated = validateDataset(parsed.data, {
            dbStateVersion: CURRENT_STATE_VERSION,
        })
        expect(validated.sections.entities).toHaveLength(10)
    })

    test("re-importing is idempotent and merge updates only fields present in the file", () => {
        const { raw, db } = createTestDb()
        try {
            const fixture = makeFixture()
            const first = importDataset(db, JSON.stringify(fixture), { mode: "merge" })
            expect(first.ok).toBe(true)
            const nodesAfterFirst = raw.prepare("SELECT COUNT(*) AS count FROM node").get().count
            const relationsAfterFirst = raw.prepare("SELECT COUNT(*) AS count FROM rel").get().count

            const second = importDataset(db, JSON.stringify(fixture), { mode: "merge" })
            expect(second.ok).toBe(true)
            expect(second.summary.records).toEqual({ total: 25, created: 0, updated: 25 })
            expect(raw.prepare("SELECT COUNT(*) AS count FROM node").get().count).toBe(nodesAfterFirst)
            expect(raw.prepare("SELECT COUNT(*) AS count FROM rel").get().count).toBe(relationsAfterFirst)
            expect(selectedSections(exportDataset(db).data)).toEqual(selectedSections(fixture))

            const update = {
                format: FORMAT,
                formatVersion: FORMAT_VERSION,
                stateVersion: CURRENT_STATE_VERSION,
                domains: [
                    { id: "domain:nlp", kind: "domain", level: "main", name: "NLP" },
                    {
                        id: "domain:llm",
                        kind: "domain",
                        level: "sub",
                        name: "LLM",
                        parent: "domain:nlp",
                    },
                ],
                entities: [
                    {
                        id: "object:transformer",
                        kind: "object",
                        name: "Transformer",
                        description: "Updated Transformer",
                        subject: "domain:llm",
                    },
                ],
                articles: [
                    {
                        id: "article:main",
                        kind: "article",
                        title: "Main Paper Revised",
                        path: "papers/main.pdf",
                        primaryProfile: "profile:p1",
                        profiles: [
                            { ref: "profile:p1", provenance: RELATION_PROVENANCE },
                            "profile:p2",
                        ],
                    },
                ],
                profiles: [
                    {
                        id: "profile:p1",
                        kind: "profile",
                        title: "Main Paper Profile 1",
                        citations: ["profile:p4"],
                    },
                    {
                        id: "profile:p2",
                        kind: "profile",
                        title: "Main Paper Profile 2",
                    },
                    {
                        id: "profile:p4",
                        kind: "profile",
                        title: "External Work",
                    },
                ],
            }

            const updated = importDataset(db, JSON.stringify(update), { mode: "merge" })
            if (!updated.ok) console.error("update import errors:", updated.errors)
            expect(updated.ok).toBe(true)
            expect(updated.summary.records).toEqual({ total: 7, created: 0, updated: 7 })

            const exported = exportDataset(db).data
            const transformer = exported.entities.find(entity => entity.id === "object:transformer")
            expect(transformer.description).toBe("Updated Transformer")
            expect(transformer.aliases).toEqual([
                { ref: "object:attention", provenance: RELATION_PROVENANCE },
            ])
            expect(transformer.parents).toEqual(["object:attention"])
            expect(transformer.relations).toEqual(["problem:long-context"])
            expect(transformer.provenance).toEqual(QUOTE_PROVENANCE)
            expect(transformer.identifiers).toEqual([{ scheme: "doi", value: "10.0/transformer" }])

            const article = exported.articles.find(item => item.id === "article:main")
            expect(article.title).toBe("Main Paper Revised")
            expect(article.entityTags.sort()).toEqual([
                "contribution:sparse-attention-8k",
                "entity:orphan",
                "object:transformer",
                "problem:long-context",
            ])
            expect(article.contributions).toEqual(["contribution:sparse-attention-8k"])
            expect(article.provenance).toEqual(QUOTE_PROVENANCE)
            expect(article.profiles).toEqual([
                { ref: "profile:p1", provenance: RELATION_PROVENANCE },
                "profile:p2",
            ])

            const profile = exported.profiles.find(item => item.id === "profile:p1")
            expect(profile.citations).toEqual(["profile:p4"])
            expect(profile.signatures).toEqual(["signature:alice@example"])
            expect(profile.year).toBe(2026)
            expect(profile.provenance).toEqual(QUOTE_PROVENANCE)
            expect(exported.profiles.find(item => item.id === "profile:p2").citations).toEqual([
                "profile:p3",
            ])
        } finally {
            raw.close()
        }
    })

    test("replace mode clears existing data and preview is side-effect free", () => {
        const { raw, db } = createTestDb()
        try {
            const fixture = makeFixture()
            expect(importDataset(db, JSON.stringify(fixture), { mode: "merge" }).ok).toBe(true)
            const nodesBefore = raw.prepare("SELECT COUNT(*) AS count FROM node").get().count

            const replacement = {
                format: FORMAT,
                formatVersion: FORMAT_VERSION,
                stateVersion: CURRENT_STATE_VERSION,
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

            const preview = previewDataset(db, JSON.stringify(replacement), { mode: "replace" })
            expect(preview.ok).toBe(true)
            expect(preview.summary.current.nodes).toBe(nodesBefore)
            expect(preview.summary.input.records).toBe(4)
            expect(raw.prepare("SELECT COUNT(*) AS count FROM node").get().count).toBe(nodesBefore)
            expect(exportDataset(db).data.articles).toHaveLength(2)

            const replaced = importDataset(db, JSON.stringify(replacement), { mode: "replace" })
            expect(replaced.ok).toBe(true)
            expect(replaced.summary.current.nodes).toBe(nodesBefore)
            expect(replaced.summary.records).toEqual({ total: 4, created: 4, updated: 0 })

            const exported = exportDataset(db).data
            expect(exported.domains.map(item => item.id)).toEqual(["domain:new"])
            expect(exported.entities.map(item => item.id)).toEqual(["object:new"])
            expect(exported.profiles.map(item => item.id)).toEqual(["profile:new"])
            expect(exported.articles.map(item => item.id)).toEqual(["article:new"])
            expect(exported.authors).toEqual([])
            expect(exported.affiliations).toEqual([])
            expect(exported.signatures).toEqual([])
        } finally {
            raw.close()
        }
    })

    test("resolves relative article paths against the source file", () => {
        const { raw, db } = createTestDb()
        try {
            const sourceFile = path.join(process.cwd(), "tmp", "dataset", "batch.json")
            const dataset = {
                format: FORMAT,
                formatVersion: FORMAT_VERSION,
                stateVersion: CURRENT_STATE_VERSION,
                articles: [
                    {
                        id: "article:relative",
                        kind: "article",
                        title: "Relative Path Paper",
                        path: "papers/paper.pdf",
                    },
                ],
            }
            const result = importDataset(db, JSON.stringify(dataset), {
                mode: "merge",
                sourceFile,
            })
            expect(result.ok).toBe(true)
            const exported = exportDataset(db).data
            expect(exported.articles[0].path).toBe(
                path.resolve(path.dirname(sourceFile), "papers/paper.pdf"),
            )
        } finally {
            raw.close()
        }
    })

    test("shares one EvoEntity when different entity kinds use the same name", () => {
        const { raw, db } = createTestDb()
        try {
            const dataset = {
                format: FORMAT,
                formatVersion: FORMAT_VERSION,
                stateVersion: CURRENT_STATE_VERSION,
                domains: [
                    { id: "domain:field", kind: "domain", level: "main", name: "Field" },
                    {
                        id: "domain:subfield",
                        kind: "domain",
                        level: "sub",
                        name: "Subfield",
                        parent: "domain:field",
                    },
                ],
                entities: [
                    {
                        id: "object:shared",
                        kind: "object",
                        name: "Shared",
                        description: "Object view",
                        subject: "domain:subfield",
                    },
                    {
                        id: "algorithm:shared",
                        kind: "algorithm",
                        name: "Shared",
                        description: "Algorithm view",
                        subject: "domain:subfield",
                    },
                ],
                articles: [
                    {
                        id: "article:shared",
                        kind: "article",
                        title: "Shared Paper",
                        entityTags: ["object:shared"],
                    },
                ],
            }
            const result = importDataset(db, JSON.stringify(dataset), { mode: "merge" })
            expect(result.ok).toBe(true)
            expect(result.warnings.some(warning => warning.message.includes("share one EvoEntity"))).toBe(true)

            const exported = exportDataset(db).data
            expect(exported.entities).toHaveLength(2)
            expect(exported.entities.map(entity => entity.kind).sort()).toEqual([
                "algorithm",
                "object",
            ])
            expect(exported.entities.every(entity => entity.name === "Shared")).toBe(true)
            expect(exported.entities.every(entity => entity.subject === "domain:subfield")).toBe(true)
            expect(exported.articles[0].entityTags).toEqual(["object:shared"])
        } finally {
            raw.close()
        }
    })

    test("reports validation errors before writing anything", () => {
        const { raw, db } = createTestDb()
        try {
            const fixture = makeFixture()
            const expectInvalid = (dataset, pattern) => {
                const result = previewDataset(
                    db,
                    typeof dataset === "string" ? dataset : JSON.stringify(dataset),
                    { mode: "merge" },
                )
                expect(result.ok).toBe(false)
                const text = result.errors
                    .map(error => `${error.path}: ${error.message}`)
                    .join("\n")
                expect(text).toMatch(pattern)
                return result
            }
            const clone = () => JSON.parse(JSON.stringify(fixture))

            const badFormat = clone()
            badFormat.format = "other"
            expectInvalid(badFormat, /must be "kotomiref\.dataset"/)

            const badVersion = clone()
            badVersion.formatVersion = "1.0"
            expectInvalid(badVersion, /Unsupported formatVersion/)

            const badState = clone()
            badState.stateVersion = "0.1.0-rc1"
            expectInvalid(badState, /older than the database stateversion/)

            expectInvalid("{ not json or yaml", /Unable to parse dataset as JSON or YAML/)

            const unknownField = clone()
            unknownField.entities[0].unexpected = "value"
            expectInvalid(unknownField, /entities\[0\]\.unexpected: Unknown field "unexpected"/)

            const dangling = clone()
            dangling.articles[0].entityTags.push("object:missing")
            expectInvalid(dangling, /Reference "object:missing" does not match any record/)

            const wrongTarget = clone()
            wrongTarget.entities.find(entity => entity.id === "contribution:sparse-attention-8k")
                .solutionTo = "object:transformer"
            expectInvalid(wrongTarget, /must point to a definition entity/)

            const duplicateId = clone()
            duplicateId.authors.push({ ...duplicateId.authors[0] })
            expectInvalid(duplicateId, /Duplicate record id "author:alice"/)

            const duplicateEntity = clone()
            duplicateEntity.entities.push({
                ...duplicateEntity.entities[0],
                id: "object:attention-2",
            })
            expectInvalid(duplicateEntity, /Duplicate entity "Attention"/)

            const badPrimary = clone()
            badPrimary.articles[0].primaryProfile = "profile:p3"
            expectInvalid(badPrimary, /primaryProfile must be one of the article's profiles/)

            const badYear = clone()
            badYear.profiles[0].year = "2026"
            expectInvalid(badYear, /year must be an integer or null/)

            const badProvenance = clone()
            badProvenance.entities[1].provenance.confidence = 2
            expectInvalid(badProvenance, /confidence must be a number between 0 and 1/)

            const cycle = {
                format: FORMAT,
                formatVersion: FORMAT_VERSION,
                stateVersion: CURRENT_STATE_VERSION,
                affiliations: [
                    { id: "affiliation:a", kind: "affiliation", name: "A", parent: "affiliation:b" },
                    { id: "affiliation:b", kind: "affiliation", name: "B", parent: "affiliation:a" },
                ],
            }
            expectInvalid(cycle, /Affiliation hierarchy contains a cycle/)

            const sharedConflict = {
                format: FORMAT,
                formatVersion: FORMAT_VERSION,
                stateVersion: CURRENT_STATE_VERSION,
                domains: [
                    { id: "domain:a", kind: "domain", level: "main", name: "A" },
                    { id: "domain:b", kind: "domain", level: "main", name: "B" },
                    { id: "domain:sub-a", kind: "domain", level: "sub", name: "Sub A", parent: "domain:a" },
                    { id: "domain:sub-b", kind: "domain", level: "sub", name: "Sub B", parent: "domain:b" },
                ],
                entities: [
                    { id: "object:shared", kind: "object", name: "Shared", subject: "domain:sub-a" },
                    { id: "algorithm:shared", kind: "algorithm", name: "Shared", subject: "domain:sub-b" },
                ],
            }
            expectInvalid(sharedConflict, /General field "subject" conflicts/)

            expect(raw.prepare("SELECT COUNT(*) AS count FROM node").get().count).toBe(0)
            expect(raw.prepare("SELECT COUNT(*) AS count FROM rel").get().count).toBe(0)
        } finally {
            raw.close()
        }
    })

    test("preserves rejected review records and reports a warning", () => {
        const { raw, db } = createTestDb()
        try {
            const fixture = makeFixture()
            fixture.entities[1].provenance.review = "rejected"
            const preview = previewDataset(db, JSON.stringify(fixture), { mode: "merge" })
            expect(preview.ok).toBe(true)
            expect(
                preview.warnings.some(warning => warning.message.includes('review="rejected"')),
            ).toBe(true)
            const result = importDataset(db, JSON.stringify(fixture), { mode: "merge" })
            expect(result.ok).toBe(true)
            expect(result.warnings.some(warning => warning.message.includes('review="rejected"'))).toBe(true)
            const exported = exportDataset(db).data
            const transformer = exported.entities.find(entity => entity.id === "object:transformer")
            expect(transformer.provenance.review).toBe("rejected")
        } finally {
            raw.close()
        }
    })

    test("imports YAML content and produces the same model", () => {
        const { raw, db } = createTestDb()
        try {
            const fixture = makeFixture()
            const yaml = require("js-yaml")
            const text = yaml.dump(fixture, { noRefs: true, sortKeys: false })
            const imported = importDataset(db, text, { mode: "merge" })
            expect(imported.ok).toBe(true)
            expect(imported.detectedFormat).toBe("yaml")
            expect(selectedSections(exportDataset(db).data)).toEqual(selectedSections(fixture))
        } finally {
            raw.close()
        }
    })

    test("the shipped sample dataset is valid and both serializations parse", () => {
        const sample = getSampleDataset()
        const validated = validateDataset(sample, {
            dbStateVersion: CURRENT_STATE_VERSION,
        })
        expect(validated.sections.domains).toHaveLength(2)
        expect(validated.sections.entities).toHaveLength(8)
        expect(validated.sections.articles).toHaveLength(2)
        expect(validated.sections.profiles).toHaveLength(4)

        const json = serializeDataset(sample, "json")
        const yaml = serializeDataset(sample, "yaml")
        expect(parseDatasetText(json).detectedFormat).toBe("json")
        expect(parseDatasetText(yaml).detectedFormat).toBe("yaml")
        expect(
            validateDataset(parseDatasetText(yaml).data, {
                dbStateVersion: CURRENT_STATE_VERSION,
            }).sections.profiles,
        ).toHaveLength(4)
    })

    test("builds a compact library catalog using the same ids as export", () => {
        const { raw, db } = createTestDb()
        try {
            expect(importDataset(db, JSON.stringify(makeFixture()), { mode: "merge" }).ok).toBe(true)
            const exported = exportDataset(db).data
            const catalog = buildLibraryCatalog(db)
            expect(catalog.counts).toEqual({
                domains: 2,
                entities: 10,
                authors: 2,
                affiliations: 2,
                signatures: 3,
                articles: 2,
                profiles: 4,
            })
            expect(catalog.data.profiles.map(item => item.id).sort()).toEqual(
                exported.profiles.map(item => item.id).sort(),
            )
            expect(catalog.data.entities.map(item => item.id).sort()).toEqual(
                exported.entities.map(item => item.id).sort(),
            )
            expect(catalog.data.profiles.find(item => item.id === "profile:p3").title)
                .toBe("Cited Work")
            expect(catalog.text).toContain('"format": "kotomiref.library-catalog"')
        } finally {
            raw.close()
        }
    })

    test("supports legacy signatures that have no author or affiliation", () => {
        const { raw, db } = createTestDb()
        try {
            const dataset = {
                format: FORMAT,
                formatVersion: FORMAT_VERSION,
                stateVersion: CURRENT_STATE_VERSION,
                signatures: [
                    { id: "signature:incomplete", kind: "signature", name: "Anonymous" },
                ],
                profiles: [
                    {
                        id: "profile:p1",
                        kind: "profile",
                        title: "Legacy Profile",
                        signatures: ["signature:incomplete"],
                    },
                ],
                articles: [
                    {
                        id: "article:a",
                        kind: "article",
                        title: "Legacy Article",
                        primaryProfile: "profile:p1",
                        profiles: ["profile:p1"],
                    },
                ],
            }
            const result = importDataset(db, JSON.stringify(dataset), { mode: "merge" })
            expect(result.ok).toBe(true)
            const exported = exportDataset(db).data
            expect(exported.signatures).toEqual([
                {
                    id: "signature:incomplete",
                    kind: "signature",
                    name: "Anonymous",
                },
            ])
            expect(exported.profiles[0].signatures).toEqual(["signature:incomplete"])
        } finally {
            raw.close()
        }
    })

    test("merge resolves references to existing library objects without repeating them", () => {
        const { raw, db } = createTestDb()
        try {
            const fixture = makeFixture()
            expect(importDataset(db, JSON.stringify(fixture), { mode: "merge" }).ok).toBe(true)

            const externalMerge = {
                format: FORMAT,
                formatVersion: FORMAT_VERSION,
                stateVersion: CURRENT_STATE_VERSION,
                domains: [
                    {
                        id: "domain:new-sub",
                        kind: "domain",
                        level: "sub",
                        name: "New Sub",
                        description: "Uses an existing main domain",
                        parent: "domain:nlp",
                    },
                ],
                entities: [
                    {
                        id: "object:new",
                        kind: "object",
                        name: "New Object",
                        description: "References existing entities",
                        subject: "domain:llm",
                        aliases: [
                            { ref: "object:attention", provenance: RELATION_PROVENANCE },
                        ],
                        parents: ["object:transformer"],
                        relations: ["problem:long-context"],
                    },
                    {
                        id: "contribution:new",
                        kind: "contribution",
                        name: "New Contribution",
                        subject: "domain:llm",
                        improvements: ["improvement:sparse-attention"],
                        algorithms: ["algorithm:flash-attention"],
                        objects: ["object:transformer"],
                        solutionTo: "definition:long-context-scenario",
                    },
                ],
                authors: [
                    {
                        id: "author:new",
                        kind: "author",
                        name: "New Author",
                        affiliations: ["affiliation:example"],
                    },
                ],
                affiliations: [
                    {
                        id: "affiliation:new",
                        kind: "affiliation",
                        name: "New Lab",
                        parent: "affiliation:example",
                    },
                ],
                signatures: [
                    {
                        id: "signature:new",
                        kind: "signature",
                        name: "New Author",
                        author: "author:new",
                        affiliation: "affiliation:example",
                    },
                ],
                profiles: [
                    {
                        id: "profile:new",
                        kind: "profile",
                        title: "New Profile",
                        publication: "New Venue",
                        year: 2026,
                        signatures: ["signature:alice@example", "signature:new"],
                        citations: [
                            { ref: "profile:p3", provenance: RELATION_PROVENANCE },
                            "profile:p4",
                        ],
                    },
                ],
                articles: [
                    {
                        id: "article:new",
                        kind: "article",
                        title: "New Article",
                        primaryProfile: "profile:new",
                        profiles: ["profile:new", "profile:p4"],
                        entityTags: ["object:transformer", "entity:orphan", "object:new"],
                        contributions: ["contribution:sparse-attention-8k"],
                    },
                ],
            }

            const preview = previewDataset(db, JSON.stringify(externalMerge), { mode: "merge" })
            if (!preview.ok) console.error("external merge preview errors:", preview.errors)
            expect(preview.ok).toBe(true)
            expect(preview.summary.input.records).toBe(8)
            expect(preview.summary.records).toEqual({ total: 8, created: 8, updated: 0 })

            const result = importDataset(db, JSON.stringify(externalMerge), { mode: "merge" })
            expect(result.ok).toBe(true)
            expect(result.summary.records).toEqual({ total: 8, created: 8, updated: 0 })

            const exported = exportDataset(db).data
            expect(exported.domains.find(item => item.id === "domain:new-sub").parent)
                .toBe("domain:nlp")

            const object = exported.entities.find(item => item.id === "object:new")
            expect(object.subject).toBe("domain:llm")
            expect(object.aliases).toEqual([
                { ref: "object:attention", provenance: RELATION_PROVENANCE },
            ])
            expect(object.parents).toEqual(["object:transformer"])
            expect(object.relations).toEqual(["problem:long-context"])

            const contribution = exported.entities.find(item => item.id === "contribution:new")
            expect(contribution.improvements).toEqual(["improvement:sparse-attention"])
            expect(contribution.algorithms).toEqual(["algorithm:flash-attention"])
            expect(contribution.objects).toEqual(["object:transformer"])
            expect(contribution.solutionTo).toBe("definition:long-context-scenario")

            expect(exported.authors.find(item => item.id === "author:new").affiliations)
                .toEqual(["affiliation:example"])
            expect(exported.affiliations.find(item => item.id === "affiliation:new").parent)
                .toBe("affiliation:example")

            const signature = exported.signatures.find(item => item.id === "signature:new")
            expect(signature.author).toBe("author:new")
            expect(signature.affiliation).toBe("affiliation:example")

            const profile = exported.profiles.find(item => item.id === "profile:new")
            expect(profile.signatures).toEqual(["signature:alice@example", "signature:new"])
            expect(profile.citations).toEqual([
                { ref: "profile:p3", provenance: RELATION_PROVENANCE },
                "profile:p4",
            ])

            const article = exported.articles.find(item => item.id === "article:new")
            expect(article.primaryProfile).toBe("profile:new")
            expect(article.profiles).toEqual(["profile:new", "profile:p4"])
            expect(article.entityTags).toEqual([
                "entity:orphan",
                "object:new",
                "object:transformer",
            ])
            expect(article.contributions).toEqual(["contribution:sparse-attention-8k"])

            // The base article's primary profile and ordering remain intact.
            const mainArticle = exported.articles.find(item => item.id === "article:main")
            expect(mainArticle.profiles.map(refId)).toEqual(["profile:p1", "profile:p2"])
            expect(mainArticle.primaryProfile).toBe("profile:p1")
        } finally {
            raw.close()
        }
    })

    test("merge can resolve library references using ids generated from UI-created data", () => {
        const { raw, db } = createTestDb()
        try {
            expect(importDataset(db, JSON.stringify(makeFixture()), { mode: "merge" }).ok).toBe(true)
            // Simulate records that were never imported with a file id: the
            // current library has no identity mappings for them.
            raw.exec("DELETE FROM dataset_identity")

            const base = exportDataset(db).data
            const llm = base.domains.find(item => item.level === "sub" && item.name === "LLM")
            const attention = base.entities.find(item => item.kind === "object" && item.name === "Attention")
            const transformer = base.entities.find(item => item.kind === "object" && item.name === "Transformer")
            const aliceExample = base.signatures.find(item =>
                item.name === "Alice Example"
                && base.affiliations.find(affiliation =>
                    affiliation.id === refId(item.affiliation)
                    && affiliation.name === "Example University",
                ),
            )
            expect(llm).toBeTruthy()
            expect(attention).toBeTruthy()
            expect(transformer).toBeTruthy()
            expect(aliceExample).toBeTruthy()

            const merge = {
                format: FORMAT,
                formatVersion: FORMAT_VERSION,
                stateVersion: CURRENT_STATE_VERSION,
                entities: [
                    {
                        id: "object:generated-ref",
                        kind: "object",
                        name: "Generated Ref Object",
                        subject: llm.id,
                        aliases: [attention.id],
                        relations: [transformer.id],
                    },
                ],
                profiles: [
                    {
                        id: "profile:generated",
                        kind: "profile",
                        title: "Generated Ref Profile",
                        signatures: [aliceExample.id],
                        citations: ["profile:p3"],
                    },
                ],
                articles: [
                    {
                        id: "article:generated",
                        kind: "article",
                        title: "Generated Ref Article",
                        primaryProfile: "profile:generated",
                        profiles: ["profile:generated"],
                        entityTags: [transformer.id],
                    },
                ],
            }

            const result = importDataset(db, JSON.stringify(merge), { mode: "merge" })
            if (!result.ok) console.error("generated-id merge errors:", result.errors)
            expect(result.ok).toBe(true)
            expect(result.summary.records).toEqual({ total: 3, created: 3, updated: 0 })

            const exported = exportDataset(db).data
            const object = exported.entities.find(item => item.id === "object:generated-ref")
            expect(object.subject).toBe(llm.id)
            expect(object.aliases).toEqual([attention.id])
            expect(object.relations).toEqual([transformer.id])

            const profile = exported.profiles.find(item => item.id === "profile:generated")
            expect(profile.signatures).toEqual([aliceExample.id])
            expect(profile.citations).toEqual(["profile:p3"])

            const article = exported.articles.find(item => item.id === "article:generated")
            expect(article.entityTags).toEqual([transformer.id])
        } finally {
            raw.close()
        }
    })

    test("merge can add a new version to an existing article using existing self profiles", () => {
        const { raw, db } = createTestDb()
        try {
            expect(importDataset(db, JSON.stringify(makeFixture()), { mode: "merge" }).ok).toBe(true)
            const merge = {
                format: FORMAT,
                formatVersion: FORMAT_VERSION,
                stateVersion: CURRENT_STATE_VERSION,
                profiles: [
                    {
                        id: "profile:new-version",
                        kind: "profile",
                        title: "Main Paper New Version",
                    },
                ],
                articles: [
                    {
                        id: "article:main",
                        kind: "article",
                        title: "Main Paper",
                        primaryProfile: "profile:p1",
                        profiles: ["profile:p1", "profile:p2", "profile:new-version"],
                    },
                ],
            }
            const result = importDataset(db, JSON.stringify(merge), { mode: "merge" })
            if (!result.ok) console.error("new-version merge errors:", result.errors)
            expect(result.ok).toBe(true)
            expect(result.summary.records).toEqual({ total: 2, created: 1, updated: 1 })

            const exported = exportDataset(db).data
            const article = exported.articles.find(item => item.id === "article:main")
            expect(article.profiles.map(refId)).toEqual([
                "profile:p1",
                "profile:p2",
                "profile:new-version",
            ])
            expect(article.primaryProfile).toBe("profile:p1")
            expect(exported.profiles.find(item => item.id === "profile:new-version").title)
                .toBe("Main Paper New Version")
        } finally {
            raw.close()
        }
    })

    test("merge detects an affiliation cycle that crosses into existing library data", () => {
        const { raw, db } = createTestDb()
        try {
            expect(importDataset(db, JSON.stringify(makeFixture()), { mode: "merge" }).ok).toBe(true)
            const cyclic = {
                format: FORMAT,
                formatVersion: FORMAT_VERSION,
                stateVersion: CURRENT_STATE_VERSION,
                affiliations: [
                    {
                        id: "affiliation:example",
                        kind: "affiliation",
                        name: "Example University",
                        parent: "affiliation:lab",
                    },
                ],
            }
            const result = importDataset(db, JSON.stringify(cyclic), { mode: "merge" })
            expect(result.ok).toBe(false)
            expect(result.errors.map(error => error.message).join("\n"))
                .toMatch(/Affiliation hierarchy contains a cycle/)

            const exported = exportDataset(db).data
            expect(exported.affiliations.find(item => item.id === "affiliation:example").parent)
                .toBeUndefined()
        } finally {
            raw.close()
        }
    })

    test("replace mode keeps references closed and external target kinds are enforced", () => {
        const { raw, db } = createTestDb()
        try {
            expect(importDataset(db, JSON.stringify(makeFixture()), { mode: "merge" }).ok).toBe(true)
            const nodesBefore = raw.prepare("SELECT COUNT(*) AS count FROM node").get().count

            const externalOnly = {
                format: FORMAT,
                formatVersion: FORMAT_VERSION,
                stateVersion: CURRENT_STATE_VERSION,
                articles: [
                    {
                        id: "article:external",
                        kind: "article",
                        title: "External Reference In Replace",
                        primaryProfile: "profile:p3",
                        profiles: ["profile:p3"],
                    },
                ],
            }
            const replacePreview = previewDataset(db, JSON.stringify(externalOnly), { mode: "replace" })
            expect(replacePreview.ok).toBe(false)
            expect(replacePreview.errors.map(error => error.message).join("\n"))
                .toMatch(/does not match any record in this dataset$/)

            const wrongKind = {
                format: FORMAT,
                formatVersion: FORMAT_VERSION,
                stateVersion: CURRENT_STATE_VERSION,
                articles: [
                    {
                        id: "article:wrong-kind",
                        kind: "article",
                        title: "Wrong Target Kind",
                        contributions: ["object:transformer"],
                    },
                ],
            }
            const mergePreview = previewDataset(db, JSON.stringify(wrongKind), { mode: "merge" })
            expect(mergePreview.ok).toBe(false)
            expect(mergePreview.errors.map(error => error.message).join("\n"))
                .toMatch(/must point to a contribution entity/)

            expect(raw.prepare("SELECT COUNT(*) AS count FROM node").get().count).toBe(nodesBefore)
        } finally {
            raw.close()
        }
    })
})
