const crypto = require("node:crypto")
const sha256 = require("js-sha256").sha256
const yaml = require("js-yaml")
const kg_interface = require("../../kg/interface.cjs")
const articleType = require("../../kg/reftype/article.cjs")
const evolutionType = require("../../kg/reftype/evolution.cjs")
const subjectType = require("../../kg/reftype/subject.cjs")
const signatureType = require("../../kg/reftype/signature.cjs")
const { queryAttributeByType } = require("../article.cjs")
const { CURRENT_STATE_VERSION, readStateVersion } = require("../../db/sqlite/stateversion.cjs")

const FORMAT = "kotomiref.dataset"
const FORMAT_VERSION = "2.0"
const SECTIONS = [
    "domains",
    "entities",
    "authors",
    "affiliations",
    "signatures",
    "articles",
    "profiles",
]
const SECTION_KIND = {
    domains: "domain",
    authors: "author",
    affiliations: "affiliation",
    signatures: "signature",
    articles: "article",
    profiles: "profile",
}

const evoConcepts = evolutionType.evoConcepts
const evoRels = evolutionType.evoInstanceRel

const ENTITY_KIND_ORDER = [
    "object",
    "algorithm",
    "improvement",
    "contribution",
    "problem",
    "definition",
    "entity",
]

const ENTITY_KINDS = {
    object: {
        kind: "object",
        type: evoConcepts.EvoObject.instance,
        idPrefix: "object",
        relationSpecs: [],
    },
    algorithm: {
        kind: "algorithm",
        type: evoConcepts.EvoAlgo.instance,
        idPrefix: "algorithm",
        relationSpecs: [
            { field: "targets", type: evoRels.evoAlgoInstaceRel.AlgoTarget.instance, target: "entity" },
            { field: "expectations", type: evoRels.evoAlgoInstaceRel.AlgoExpectation.instance, target: "entity" },
            { field: "transformations", type: evoRels.evoAlgoInstaceRel.AlgoTransformation.instance, target: "entity" },
        ],
    },
    improvement: {
        kind: "improvement",
        type: evoConcepts.EvoImprovement.instance,
        idPrefix: "improvement",
        attributeFields: ["metric", "metricResultString", "metricResultNumber"],
        relationSpecs: [
            { field: "origins", type: evoRels.evoImprovementInstanceRel.ImprovementOrigin.instance, target: "entity" },
            { field: "advances", type: evoRels.evoImprovementInstanceRel.ImprovementAdvance.instance, target: "entity" },
        ],
    },
    contribution: {
        kind: "contribution",
        type: evoConcepts.EvoContrib.instance,
        idPrefix: "contribution",
        relationSpecs: [
            { field: "improvements", type: evoRels.evoContribInstanceRel.ContribImprovement.instance, target: "improvement" },
            { field: "algorithms", type: evoRels.evoContribInstanceRel.ContribAlgo.instance, target: "algorithm" },
            { field: "objects", type: evoRels.evoContribInstanceRel.ContribObject.instance, target: "object" },
            {
                field: "solutionTo",
                type: evoRels.evoContribInstanceRel.ContribSolutionTo.instance,
                target: "definition",
                single: true,
            },
        ],
    },
    problem: {
        kind: "problem",
        type: evoConcepts.EvoProblem.instance,
        idPrefix: "problem",
        relationSpecs: [
            { field: "problemDomains", type: evoRels.evoProblemInstanceRel.ProblemDomain.instance, target: "entity" },
            { field: "evolution", type: evoRels.evoProblemInstanceRel.ProblemEvo.instance, target: "problem" },
        ],
    },
    definition: {
        kind: "definition",
        type: evoConcepts.EvoDefinition.instance,
        idPrefix: "definition",
        relationSpecs: [
            { field: "refines", type: evoRels.evoDefinitionInstanceRel.DefinitionRefine.instance, target: "problem" },
            { field: "scenarios", type: evoRels.evoDefinitionInstanceRel.DefinitionScenario.instance, target: "entity" },
            { field: "evolution", type: evoRels.evoDefinitionInstanceRel.DefinitionEvo.instance, target: "definition" },
        ],
    },
    entity: {
        kind: "entity",
        type: evoConcepts.EvoEntity.instance,
        idPrefix: "entity",
        relationSpecs: [],
        abstract: true,
    },
}

const GENERAL_RELATION_SINGLE = {
    field: "subject",
    type: evoRels.evoEntityInstanceRel.EntitySubject.instance,
    target: "domain",
}

const GENERAL_RELATION_LISTS = [
    { field: "aliases", type: evoRels.evoEntityInstanceRel.EntityAlias.instance, target: "entity" },
    { field: "parents", type: evoRels.evoEntityInstanceRel.EntityParent.instance, target: "entity" },
    { field: "relations", type: evoRels.evoEntityInstanceRel.EntityRelation.instance, target: "entity" },
]

const COMMON_RECORD_FIELDS = ["id", "kind", "provenance", "identifiers", "extensions"]

const SECTION_FIELDS = {
    domains: ["level", "name", "description", "parent", ...COMMON_RECORD_FIELDS],
    authors: ["name", "affiliations", ...COMMON_RECORD_FIELDS],
    affiliations: ["name", "parent", ...COMMON_RECORD_FIELDS],
    signatures: ["name", "author", "affiliation", ...COMMON_RECORD_FIELDS],
    articles: [
        "title",
        "path",
        "primaryProfile",
        "profiles",
        "entityTags",
        "contributions",
        ...COMMON_RECORD_FIELDS,
    ],
    profiles: [
        "index",
        "title",
        "publication",
        "year",
        "volume",
        "issue",
        "startPage",
        "endPage",
        "doi",
        "abstract",
        "signatures",
        "citations",
        ...COMMON_RECORD_FIELDS,
    ],
}

const TOP_LEVEL_FIELDS = new Set([
    "format",
    "formatVersion",
    "stateVersion",
    "id",
    "createdAt",
    "producer",
    "description",
    "extensions",
    ...SECTIONS,
])

function entityFields(kind) {
    const metadata = ENTITY_KINDS[kind]
    if (!metadata) return []
    return [
        "name",
        "description",
        GENERAL_RELATION_SINGLE.field,
        ...GENERAL_RELATION_LISTS.map(spec => spec.field),
        ...metadata.relationSpecs.map(spec => spec.field),
        ...(metadata.attributeFields || []),
        ...COMMON_RECORD_FIELDS,
    ]
}

function isPlainObject(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value)
}

function hasOwn(object, key) {
    return Object.prototype.hasOwnProperty.call(object, key)
}

function slugify(value) {
    const raw = String(value ?? "").normalize("NFKC").trim().toLowerCase()
    let slug = raw
        .replace(/[^\p{L}\p{N}]+/gu, "-")
        .replace(/^-+|-+$/g, "")
    if (!slug) slug = "item"
    if (slug.length > 80) {
        slug = `${slug.slice(0, 60).replace(/-+$/g, "")}-${sha256(raw).slice(0, 8)}`
    }
    return slug
}

function makeUniqueId(prefix, base, usedIds) {
    const scopedPrefix = prefix ? `${prefix}:` : ""
    const normalizedBase = slugify(base)
    let candidate = `${scopedPrefix}${normalizedBase}`
    let suffix = 2
    while (usedIds.has(candidate)) {
        candidate = `${scopedPrefix}${normalizedBase}-${suffix}`
        suffix += 1
    }
    usedIds.add(candidate)
    return candidate
}

function reserveId(id, usedIds) {
    usedIds.add(id)
    return id
}

function refId(value) {
    if (typeof value === "string") return value
    if (isPlainObject(value) && typeof value.ref === "string") return value.ref
    return null
}

function refProvenance(value) {
    if (isPlainObject(value) && isPlainObject(value.provenance)) return value.provenance
    return null
}

function getDbStateVersion(db) {
    return readStateVersion(db.dbops.db) || CURRENT_STATE_VERSION
}

function rawGet(db, sql, ...params) {
    return db.dbops.db.prepare(sql).get(...params)
}

function rawAll(db, sql, ...params) {
    return db.dbops.db.prepare(sql).all(...params)
}

function rawRun(db, sql, ...params) {
    return db.dbops.db.prepare(sql).run(...params)
}

function loadNodeMetaMap(db) {
    const map = new Map()
    for (const row of rawAll(db, "SELECT node_id, provenance, identifiers, extensions FROM node_meta")) {
        let entry = null
        for (const field of ["provenance", "identifiers", "extensions"]) {
            if (row[field] === null || row[field] === undefined) continue
            try {
                if (!entry) entry = {}
                entry[field] = JSON.parse(row[field])
            } catch {
                // Ignore malformed sidecar data; export should remain usable.
            }
        }
        if (entry) map.set(row.node_id, entry)
    }
    return map
}

function loadRelMetaMap(db) {
    const map = new Map()
    for (const row of rawAll(db, "SELECT rel_id, provenance FROM rel_meta")) {
        if (row.provenance === null || row.provenance === undefined) continue
        try {
            map.set(row.rel_id, JSON.parse(row.provenance))
        } catch {
            // Ignore malformed sidecar data.
        }
    }
    return map
}

function loadIdentityMap(db) {
    const map = new Map()
    let rows = []
    try {
        rows = rawAll(db, "SELECT kind, record_id, node_id FROM dataset_identity ORDER BY record_id")
    } catch {
        return map
    }
    for (const row of rows) {
        map.set(`${row.kind}\u0000${row.node_id}`, row.record_id)
    }
    return map
}

function identityFor(identityMap, kind, nodeId) {
    return identityMap.get(`${kind}\u0000${nodeId}`) || null
}

function lookupMappedNode(db, kind, recordId) {
    let row
    try {
        row = rawGet(
            db,
            "SELECT node_id FROM dataset_identity WHERE kind = ? AND record_id = ?",
            kind,
            recordId,
        )
    } catch {
        return null
    }
    if (!row) return null
    return db.nodeops.queryNodeById(row.node_id)
}

function rememberRecord(db, kind, recordId, nodeId) {
    rawRun(
        db,
        "DELETE FROM dataset_identity WHERE kind = ? AND (record_id = ? OR node_id = ?)",
        kind,
        recordId,
        nodeId,
    )
    rawRun(
        db,
        "INSERT INTO dataset_identity (kind, record_id, node_id) VALUES (?, ?, ?)",
        kind,
        recordId,
        nodeId,
    )
}

function applyRecordMetadata(db, nodeId, record) {
    const existingRow = rawGet(
        db,
        "SELECT provenance, identifiers, extensions FROM node_meta WHERE node_id = ?",
        nodeId,
    )
    const next = {}
    for (const field of ["provenance", "identifiers", "extensions"]) {
        if (hasOwn(record, field)) {
            next[field] = record[field] === null || record[field] === undefined
                ? null
                : JSON.stringify(record[field])
        } else if (existingRow) {
            next[field] = existingRow[field] ?? null
        } else {
            next[field] = null
        }
    }
    if (next.provenance === null && next.identifiers === null && next.extensions === null) {
        rawRun(db, "DELETE FROM node_meta WHERE node_id = ?", nodeId)
        return
    }
    rawRun(
        db,
        `INSERT INTO node_meta (node_id, provenance, identifiers, extensions)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(node_id) DO UPDATE SET
            provenance = excluded.provenance,
            identifiers = excluded.identifiers,
            extensions = excluded.extensions`,
        nodeId,
        next.provenance,
        next.identifiers,
        next.extensions,
    )
}

function rememberRelationProvenance(db, relationId, ref) {
    const provenance = refProvenance(ref)
    if (!provenance) return
    rawRun(
        db,
        `INSERT INTO rel_meta (rel_id, provenance) VALUES (?, ?)
         ON CONFLICT(rel_id) DO UPDATE SET provenance = excluded.provenance`,
        relationId,
        JSON.stringify(provenance),
    )
}

function deleteRelMeta(db, relationId) {
    rawRun(db, "DELETE FROM rel_meta WHERE rel_id = ?", relationId)
}

function getAttrValue(db, node, attributeTypeId) {
    if (!node) return undefined
    return queryAttributeByType(db, node, attributeTypeId)?.value
}

function getProfileId(db, referenceNode) {
    const attribute = queryAttributeByType(
        db,
        referenceNode,
        articleType.AttributeRefProfileId.instance.id,
    )
    return attribute?.value ? String(attribute.value) : referenceNode.id
}

function findReferenceNodeByProfileId(db, profileId) {
    const nodes = db.nodeops.queryNodesByType(articleType.Reference.instance.id)
    for (const node of nodes) {
        const attribute = queryAttributeByType(
            db,
            node,
            articleType.AttributeRefProfileId.instance.id,
        )
        if (attribute && String(attribute.value) === String(profileId)) return node
    }
    return null
}

function countCurrentData(db) {
    const nodes = rawGet(db, "SELECT COUNT(*) AS count FROM node")?.count || 0
    const relations = rawGet(db, "SELECT COUNT(*) AS count FROM rel")?.count || 0
    return { nodes, relations }
}

function clearKnowledgeData(db) {
    const raw = db.dbops.db
    raw.exec("DELETE FROM rel")
    raw.exec("DELETE FROM node")
    raw.exec("DELETE FROM attribute")
    raw.exec("DELETE FROM rel_meta")
    raw.exec("DELETE FROM node_meta")
    raw.exec("DELETE FROM dataset_identity")
}

function serializeDataset(data, format = "json") {
    if (format === "yaml" || format === "yml") {
        return yaml.dump(data, {
            noRefs: true,
            sortKeys: false,
            lineWidth: 120,
            quotingType: "\"",
        })
    }
    return `${JSON.stringify(data, null, 2)}\n`
}

module.exports = {
    FORMAT,
    FORMAT_VERSION,
    SECTIONS,
    SECTION_KIND,
    TOP_LEVEL_FIELDS,
    SECTION_FIELDS,
    ENTITY_KIND_ORDER,
    ENTITY_KINDS,
    GENERAL_RELATION_SINGLE,
    GENERAL_RELATION_LISTS,
    COMMON_RECORD_FIELDS,
    entityFields,
    isPlainObject,
    hasOwn,
    slugify,
    makeUniqueId,
    reserveId,
    refId,
    refProvenance,
    getDbStateVersion,
    rawGet,
    rawAll,
    rawRun,
    loadNodeMetaMap,
    loadRelMetaMap,
    loadIdentityMap,
    identityFor,
    lookupMappedNode,
    rememberRecord,
    applyRecordMetadata,
    rememberRelationProvenance,
    deleteRelMeta,
    getAttrValue,
    getProfileId,
    findReferenceNodeByProfileId,
    countCurrentData,
    clearKnowledgeData,
    serializeDataset,
    articleType,
    signatureType,
    subjectType,
    evolutionType,
    kg_interface,
    sha256,
    crypto,
}
