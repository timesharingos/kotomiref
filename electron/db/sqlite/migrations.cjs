const kg_interface = require("../../kg/interface.cjs")
const articleType = require("../../kg/reftype/article.cjs")
const signatureType = require("../../kg/reftype/signature.cjs")
const { primitive, AttrReq } = require("../../kg/predefine.cjs")
const { signatureKey, newProfileId } = require("../../kg/identity.cjs")
const {
    CURRENT_STATE_VERSION,
    createMetaTable,
    readStateVersion,
    writeStateVersion,
    compareStateVersions,
} = require("./stateversion.cjs")

const MIGRATION_TABLE = "schema_migration"
const REFERENCE_PROFILE_ID_ATTR_ID = articleType.AttributeRefProfileId.instance.id
const ARTICLE_REF_ENTRY_ROLE_ATTR_ID = articleType.AttributeRefEntryRole.instance.id
// Type id used by the previous 0.2.0-20261216 build, which stored the role on
// Reference. Kept only so databases migrated by that build can be repaired.
const LEGACY_REFERENCE_ROLE_ATTR_ID = new kg_interface.Attribute(
    AttrReq.optional.value,
    "refRole",
    primitive.StringType.instance.id,
).id

function ensureMigrationTable(db) {
    db.prepare(`
        CREATE TABLE IF NOT EXISTS ${MIGRATION_TABLE} (
            id TEXT PRIMARY KEY NOT NULL,
            version TEXT NOT NULL,
            applied_at TEXT NOT NULL
        )
    `).run()
}

function ensureDatasetSidecarTables(db) {
    // Dataset import/export metadata lives outside the primary graph tables,
    // so normal graph writes are not affected. AI4S provenance and identifiers
    // are preserved per node, and provenance per relation.
    db.prepare(`
        CREATE TABLE IF NOT EXISTS node_meta (
            node_id TEXT PRIMARY KEY NOT NULL,
            provenance TEXT,
            identifiers TEXT,
            extensions TEXT,
            FOREIGN KEY(node_id) REFERENCES node(id) ON DELETE CASCADE
        )
    `).run()
    db.prepare(`
        CREATE TABLE IF NOT EXISTS rel_meta (
            rel_id TEXT PRIMARY KEY NOT NULL,
            provenance TEXT,
            FOREIGN KEY(rel_id) REFERENCES rel(id) ON DELETE CASCADE
        )
    `).run()
    db.prepare(`
        CREATE TABLE IF NOT EXISTS dataset_identity (
            kind TEXT NOT NULL,
            record_id TEXT NOT NULL,
            node_id TEXT NOT NULL,
            PRIMARY KEY (kind, record_id),
            UNIQUE (kind, node_id),
            FOREIGN KEY(node_id) REFERENCES node(id) ON DELETE CASCADE
        )
    `).run()
}

function upsertType(db, typeInstance) {
    const type = typeInstance.toDb()
    db.prepare(`
        INSERT INTO type (id, typeclass, typename, supertype, args)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
            typeclass = excluded.typeclass,
            typename = excluded.typename,
            supertype = excluded.supertype,
            args = excluded.args
    `).run(type.id, type.typeclass, type.typename, type.supertype, type.args)
}

function getNode(db, id) {
    return db.prepare("SELECT * FROM node WHERE id = ?").get(id) ?? null
}

function findAttributeInIds(db, attributeIds, attributeTypeId) {
    for (const attributeId of attributeIds) {
        const row = db.prepare("SELECT * FROM attribute WHERE id = ?").get(attributeId)
        if (row && row.type === attributeTypeId) return row
    }
    return null
}

function findAttributeByType(db, node, attributeTypeId) {
    return findAttributeInIds(db, JSON.parse(node.attr), attributeTypeId)
}

function findRelationAttributeByType(db, relation, attributeTypeId) {
    return findAttributeInIds(db, JSON.parse(relation.attr), attributeTypeId)
}

function addAttribute(db, attributeTypeId, value) {
    const attribute = new kg_interface.AttributeInstance(attributeTypeId, value)
    const data = attribute.toDb()
    db.prepare("INSERT INTO attribute (id, type, raw) VALUES (?, ?, ?)")
        .run(data.id, data.type, data.raw)
    return attribute
}

function ensureNodeAttribute(db, node, attributeTypeId, value) {
    const existing = findAttributeByType(db, node, attributeTypeId)
    if (existing) return existing.id

    const attribute = addAttribute(db, attributeTypeId, value)
    const attributeIds = JSON.parse(node.attr)
    attributeIds.push(attribute.id)
    node.attr = JSON.stringify(attributeIds)
    db.prepare("UPDATE node SET attr = ? WHERE id = ?").run(node.attr, node.id)
    return attribute.id
}

function ensureRelationAttribute(db, relation, attributeTypeId, value) {
    const existing = findRelationAttributeByType(db, relation, attributeTypeId)
    if (existing) return existing.id

    const attribute = addAttribute(db, attributeTypeId, value)
    const attributeIds = JSON.parse(relation.attr)
    attributeIds.push(attribute.id)
    relation.attr = JSON.stringify(attributeIds)
    db.prepare("UPDATE rel SET attr = ? WHERE id = ?").run(relation.attr, relation.id)
    return attribute.id
}

function insertNode(db, node) {
    db.prepare("INSERT INTO node (id, type, name, attr) VALUES (?, ?, ?, ?)")
        .run(node.id, node.type, node.name, JSON.stringify(node.attr))
    return node.id
}

function insertRel(db, rel) {
    db.prepare(`
        INSERT INTO rel (id, type, name, attr, fromid, toid)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
            type = excluded.type,
            name = excluded.name,
            attr = excluded.attr,
            fromid = excluded.fromid,
            toid = excluded.toid
    `).run(rel.id, rel.type, rel.name, JSON.stringify(rel.attr), rel.from, rel.to)
    return rel.id
}

function deleteRelationAndAttributes(db, relation) {
    for (const attributeId of JSON.parse(relation.attr)) {
        db.prepare("DELETE FROM attribute WHERE id = ?").run(attributeId)
    }
    db.prepare("DELETE FROM rel WHERE id = ?").run(relation.id)
}

function isSyntheticSignatureName(name) {
    return (
        /^node_.*_sig_/.test(name) ||
        /^signature.*_sig_/.test(name) ||
        /-Ref\d+-Sig\d+ \(/.test(name)
    )
}

function ensureCanonicalSignature(db, { authorId, name, affiliationId }) {
    const key = signatureKey({ authorId, name, affiliationId })
    let signatureNode = db.prepare(
        "SELECT * FROM node WHERE type = ? AND name = ?",
    ).get(signatureType.Signature.instance.id, key)

    if (!signatureNode) {
        const nameAttribute = addAttribute(db, signatureType.AttributeSigName.instance.id, name)
        const node = new kg_interface.Node(
            signatureType.Signature.instance.id,
            [nameAttribute.id],
            key,
        )
        insertNode(db, node.toDb())
        signatureNode = getNode(db, node.id)
    } else {
        ensureNodeAttribute(db, signatureNode, signatureType.AttributeSigName.instance.id, name)
    }

    const authorRel = new kg_interface.Rel(
        signatureType.SignatureAuthor.instance.id,
        `${signatureNode.id}_author_${authorId}`,
        [],
        signatureNode.id,
        authorId,
    )
    insertRel(db, authorRel.toDb())

    if (affiliationId) {
        const affiliationRel = new kg_interface.Rel(
            signatureType.SignatureAffiliation.instance.id,
            `${signatureNode.id}_affiliation_${affiliationId}`,
            [],
            signatureNode.id,
            affiliationId,
        )
        insertRel(db, affiliationRel.toDb())
    }

    return signatureNode.id
}

function resolveSignature(db, oldSignatureId) {
    const oldSignature = getNode(db, oldSignatureId)
    if (!oldSignature) return null

    const authorRels = db.prepare(
        "SELECT toid FROM rel WHERE type = ? AND fromid = ? ORDER BY rowid",
    ).all(signatureType.SignatureAuthor.instance.id, oldSignatureId)
    // An old per-reference signature with several authors/affiliations was
    // already ambiguous (the legacy writer collapsed several signatures into
    // one node). Do not guess; leave it untouched for manual review.
    if (authorRels.length !== 1) return null
    const author = getNode(db, authorRels[0].toid)
    if (!author) return null

    const affiliationRels = db.prepare(
        "SELECT toid FROM rel WHERE type = ? AND fromid = ? ORDER BY rowid",
    ).all(signatureType.SignatureAffiliation.instance.id, oldSignatureId)
    if (affiliationRels.length > 1) return null
    const affiliationId = affiliationRels.length === 1 ? affiliationRels[0].toid : null

    const oldNameAttribute = findAttributeByType(
        db,
        oldSignature,
        signatureType.AttributeSigName.instance.id,
    )
    let name = oldNameAttribute ? String(oldNameAttribute.raw) : ""
    if (!name || isSyntheticSignatureName(name)) name = author.name || ""
    if (!name) return null

    return ensureCanonicalSignature(db, {
        authorId: author.id,
        name,
        affiliationId,
    })
}

function deleteSignatureNode(db, signatureId) {
    const signatureNode = getNode(db, signatureId)
    if (!signatureNode) return

    db.prepare("DELETE FROM rel WHERE fromid = ? OR toid = ?").run(signatureId, signatureId)
    for (const attributeId of JSON.parse(signatureNode.attr)) {
        db.prepare("DELETE FROM attribute WHERE id = ?").run(attributeId)
    }
    db.prepare("DELETE FROM node WHERE id = ?").run(signatureId)
}

function migrateReferenceAttributes(db) {
    const referenceTypeId = articleType.Reference.instance.id

    const references = db.prepare(
        "SELECT * FROM node WHERE type = ? ORDER BY rowid",
    ).all(referenceTypeId)

    for (const reference of references) {
        if (!findAttributeByType(db, reference, REFERENCE_PROFILE_ID_ATTR_ID)) {
            ensureNodeAttribute(db, reference, REFERENCE_PROFILE_ID_ATTR_ID, newProfileId())
        }
    }
}

function deriveArticleReferenceRole(db, articleReferenceRelation) {
    const reference = getNode(db, articleReferenceRelation.toid)
    const legacyRoleAttribute = reference
        ? findAttributeByType(db, reference, LEGACY_REFERENCE_ROLE_ATTR_ID)
        : null
    if (legacyRoleAttribute) {
        const legacyRole = String(legacyRoleAttribute.raw)
        if (legacyRole === "self" || legacyRole === "cited") return legacyRole
    }

    const article = getNode(db, articleReferenceRelation.fromid)
    if (!article || !reference) return "cited"

    const primaryAttribute = findAttributeByType(
        db,
        article,
        articleType.AttributeArtPrimaryRefEntry.instance.id,
    )
    const refNoAttribute = findAttributeByType(
        db,
        reference,
        articleType.AttributeRefNo.instance.id,
    )
    if (
        primaryAttribute &&
        refNoAttribute &&
        Number(primaryAttribute.raw) === Number(refNoAttribute.raw)
    ) {
        return "self"
    }
    return "cited"
}

function migrateArticleReferenceRoles(db) {
    const articleReferenceRelTypeId = articleType.ArticleRefEntry.instance.id
    const relations = db.prepare(
        "SELECT * FROM rel WHERE type = ? ORDER BY rowid",
    ).all(articleReferenceRelTypeId)

    for (const relation of relations) {
        if (findRelationAttributeByType(db, relation, ARTICLE_REF_ENTRY_ROLE_ATTR_ID)) continue
        ensureRelationAttribute(
            db,
            relation,
            ARTICLE_REF_ENTRY_ROLE_ATTR_ID,
            deriveArticleReferenceRole(db, relation),
        )
    }

    // Remove the obsolete role attribute from Reference nodes after copying it
    // onto the ArticleRefEntry relation.
    const references = db.prepare(
        "SELECT * FROM node WHERE type = ? ORDER BY rowid",
    ).all(articleType.Reference.instance.id)
    for (const reference of references) {
        const attributeIds = JSON.parse(reference.attr)
        const keptAttributeIds = []
        let removed = false
        for (const attributeId of attributeIds) {
            const row = db.prepare("SELECT type FROM attribute WHERE id = ?").get(attributeId)
            if (row && row.type === LEGACY_REFERENCE_ROLE_ATTR_ID) {
                db.prepare("DELETE FROM attribute WHERE id = ?").run(attributeId)
                removed = true
            } else {
                keptAttributeIds.push(attributeId)
            }
        }
        if (removed) {
            db.prepare("UPDATE node SET attr = ? WHERE id = ?")
                .run(JSON.stringify(keptAttributeIds), reference.id)
        }
    }

    const remainingLegacyAttributes = db.prepare(
        "SELECT COUNT(*) AS count FROM attribute WHERE type = ?",
    ).get(LEGACY_REFERENCE_ROLE_ATTR_ID).count
    if (remainingLegacyAttributes === 0) {
        db.prepare("DELETE FROM type WHERE id = ?").run(LEGACY_REFERENCE_ROLE_ATTR_ID)
    }
}

function findPrimarySelfProfileId(db, articleId) {
    const article = getNode(db, articleId)
    if (!article) return null

    const primaryAttribute = findAttributeByType(
        db,
        article,
        articleType.AttributeArtPrimaryRefEntry.instance.id,
    )
    const articleRelations = db.prepare(
        "SELECT * FROM rel WHERE type = ? AND fromid = ? ORDER BY rowid",
    ).all(articleType.ArticleRefEntry.instance.id, articleId)

    const selfRelations = articleRelations.filter((relation) => {
        const roleAttribute = findRelationAttributeByType(
            db,
            relation,
            ARTICLE_REF_ENTRY_ROLE_ATTR_ID,
        )
        if (roleAttribute) return String(roleAttribute.raw) === "self"
        return deriveArticleReferenceRole(db, relation) === "self"
    })
    if (selfRelations.length === 0) return null

    if (primaryAttribute) {
        const primaryRefNo = Number(primaryAttribute.raw)
        for (const relation of selfRelations) {
            const reference = getNode(db, relation.toid)
            const refNoAttribute = reference
                ? findAttributeByType(db, reference, articleType.AttributeRefNo.instance.id)
                : null
            if (refNoAttribute && Number(refNoAttribute.raw) === primaryRefNo) {
                return relation.toid
            }
        }
    }

    return selfRelations[0].toid
}

function migrateProfileCitations(db) {
    const articleRelations = db.prepare(
        "SELECT * FROM rel WHERE type = ? ORDER BY rowid",
    ).all(articleType.ArticleRefEntry.instance.id)

    for (const relation of articleRelations) {
        const roleAttribute = findRelationAttributeByType(
            db,
            relation,
            ARTICLE_REF_ENTRY_ROLE_ATTR_ID,
        )
        const role = roleAttribute
            ? String(roleAttribute.raw)
            : deriveArticleReferenceRole(db, relation)
        if (role !== "cited") continue

        const citingProfileId = findPrimarySelfProfileId(db, relation.fromid)
        if (!citingProfileId) continue

        const citationRel = new kg_interface.Rel(
            articleType.ProfileCitation.instance.id,
            `${citingProfileId}_cites_${relation.toid}`,
            [],
            citingProfileId,
            relation.toid,
        )
        insertRel(db, citationRel.toDb())
        deleteRelationAndAttributes(db, relation)
    }
}

function migrateCanonicalSignatures(db) {
    const refSignatureTypeId = articleType.RefSignature.instance.id
    const relations = db.prepare(
        "SELECT * FROM rel WHERE type = ? ORDER BY rowid",
    ).all(refSignatureTypeId)
    if (relations.length === 0) return

    const oldSignatureIds = [...new Set(relations.map((rel) => rel.toid))]
    const signatureMap = new Map()
    for (const oldSignatureId of oldSignatureIds) {
        signatureMap.set(oldSignatureId, resolveSignature(db, oldSignatureId))
    }

    const referenceIds = [...new Set(relations.map((rel) => rel.fromid))]
    for (const referenceId of referenceIds) {
        const referenceRelations = db.prepare(
            "SELECT * FROM rel WHERE type = ? AND fromid = ? ORDER BY rowid",
        ).all(refSignatureTypeId, referenceId)

        const targetSignatureIds = []
        const seen = new Set()
        for (const rel of referenceRelations) {
            const signatureId = signatureMap.get(rel.toid) ?? rel.toid
            if (!seen.has(signatureId)) {
                seen.add(signatureId)
                targetSignatureIds.push(signatureId)
            }
        }

        db.prepare("DELETE FROM rel WHERE type = ? AND fromid = ?")
            .run(refSignatureTypeId, referenceId)
        for (const signatureId of targetSignatureIds) {
            const rel = new kg_interface.Rel(
                refSignatureTypeId,
                `${referenceId}_signature_${signatureId}`,
                [],
                referenceId,
                signatureId,
            )
            insertRel(db, rel.toDb())
        }
    }

    const usedSignatureIds = new Set(
        db.prepare("SELECT toid FROM rel WHERE type = ?")
            .all(refSignatureTypeId)
            .map((rel) => rel.toid),
    )
    for (const oldSignatureId of oldSignatureIds) {
        if (!usedSignatureIds.has(oldSignatureId)) {
            deleteSignatureNode(db, oldSignatureId)
        }
    }
}

function migrateTo_0_2_0_20261216(db) {
    // New profile fields are stored as KG attributes, so their type rows must
    // exist before any Reference node is updated.
    upsertType(db, articleType.AttributeRefProfileId.instance)
    upsertType(db, articleType.AttributeRefEntryRole.instance)
    upsertType(db, articleType.Reference.instance)
    upsertType(db, articleType.ArticleRefEntry.instance)

    migrateReferenceAttributes(db)
    migrateArticleReferenceRoles(db)
    migrateCanonicalSignatures(db)
}

function migrateTo_0_2_0_20261216WithCitations(db) {
    migrateTo_0_2_0_20261216(db)
    upsertType(db, articleType.ProfileCitation.instance)
    migrateProfileCitations(db)
}

function migrateDatasetSidecar(db) {
    ensureDatasetSidecarTables(db)
}

const MIGRATIONS = [
    {
        id: "0.2.0-20261216.profile-signature-model",
        version: CURRENT_STATE_VERSION,
        up: migrateTo_0_2_0_20261216,
    },
    {
        // Databases migrated by the previous 0.2.0-20261216 build stored the
        // role on Reference. This step moves it to ArticleRefEntry.
        id: "0.2.0-20261216.role-on-article-ref-entry",
        version: CURRENT_STATE_VERSION,
        up: migrateTo_0_2_0_20261216,
    },
    {
        // Citations are profile-to-profile relations. Legacy ArticleRefEntry
        // relations with role cited become ProfileCitation relations, with the
        // article's primary self profile as the citing profile.
        id: "0.2.0-20261216.profile-citations",
        version: CURRENT_STATE_VERSION,
        up: migrateTo_0_2_0_20261216WithCitations,
    },
    {
        // Sidecar tables for the LLM/AI4S dataset format. They keep
        // provenance, identifiers, extensions and import identity mappings
        // outside the primary graph tables.
        id: "0.2.0-20261216.dataset-sidecar",
        version: CURRENT_STATE_VERSION,
        up: migrateDatasetSidecar,
    },
]

function appliedMigrationIds(db) {
    return new Set(
        db.prepare(`SELECT id FROM ${MIGRATION_TABLE}`).all().map((row) => row.id),
    )
}

/**
 * Bring a database's data model to CURRENT_STATE_VERSION.
 *
 * The version comparison selects the migration path; the ledger guarantees
 * that a migration is applied exactly once, including the case where an older
 * build already wrote the target stateversion without having the new schema.
 */
function runMigrations(db) {
    createMetaTable(db)
    ensureMigrationTable(db)

    const currentVersion = readStateVersion(db)
    if (currentVersion !== null) {
        if (compareStateVersions(currentVersion, CURRENT_STATE_VERSION) > 0) {
            throw new Error(
                `Database stateversion ${currentVersion} is newer than supported ${CURRENT_STATE_VERSION}`,
            )
        }
    }

    const applied = appliedMigrationIds(db)
    for (const migration of MIGRATIONS) {
        if (applied.has(migration.id)) continue
        if (compareStateVersions(migration.version, CURRENT_STATE_VERSION) > 0) continue

        db.exec("BEGIN")
        try {
            migration.up(db)
            db.prepare(
                `INSERT INTO ${MIGRATION_TABLE} (id, version, applied_at) VALUES (?, ?, ?)`,
            ).run(migration.id, migration.version, new Date().toISOString())
            writeStateVersion(db, migration.version)
            db.exec("COMMIT")
        } catch (error) {
            db.exec("ROLLBACK")
            throw error
        }
    }

    const finalVersion = readStateVersion(db)
    if (
        finalVersion === null ||
        compareStateVersions(finalVersion, CURRENT_STATE_VERSION) < 0
    ) {
        writeStateVersion(db, CURRENT_STATE_VERSION)
    }

    return readStateVersion(db)
}

module.exports = {
    MIGRATION_TABLE,
    MIGRATIONS,
    runMigrations,
    migrateTo_0_2_0_20261216,
    ensureMigrationTable,
    ensureDatasetSidecarTables,
}
