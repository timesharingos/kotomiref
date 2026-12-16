const { createTables } = require("./init.cjs")
const {
    runMigrations,
    MIGRATIONS,
    MIGRATION_TABLE,
    ensureMigrationTable,
} = require("./migrations.cjs")
const {
    CURRENT_STATE_VERSION,
    readStateVersion,
    writeStateVersion,
} = require("./stateversion.cjs")
const articleType = require("../../kg/reftype/article.cjs")
const signatureType = require("../../kg/reftype/signature.cjs")
const { primitive, AttrReq } = require("../../kg/predefine.cjs")
const kg_interface = require("../../kg/interface.cjs")

const legacyReferenceRoleType = new kg_interface.Attribute(
    AttrReq.optional.value,
    "refRole",
    primitive.StringType.instance.id,
)

function openMemoryDatabase() {
    try {
        const { DatabaseSync } = require("node:sqlite")
        return new DatabaseSync(":memory:")
    } catch {
        const Database = require("better-sqlite3")
        return new Database(":memory:")
    }
}

function insertType(db, typeInstance) {
    const type = typeInstance.toDb()
    db.prepare(`
        INSERT OR IGNORE INTO type (id, typeclass, typename, supertype, args)
        VALUES (?, ?, ?, ?, ?)
    `).run(type.id, type.typeclass, type.typename, type.supertype, type.args)
}

function insertAttribute(db, attributeTypeId, value) {
    const attribute = new kg_interface.AttributeInstance(attributeTypeId, value)
    const data = attribute.toDb()
    db.prepare("INSERT INTO attribute (id, type, raw) VALUES (?, ?, ?)")
        .run(data.id, data.type, data.raw)
    return attribute.id
}

function insertNode(db, typeId, name, attributeIds) {
    const node = new kg_interface.Node(typeId, attributeIds, name)
    db.prepare("INSERT INTO node (id, type, name, attr) VALUES (?, ?, ?, ?)")
        .run(node.id, node.type, node.name, JSON.stringify(node.attributes))
    return node.id
}

function insertRel(db, typeId, name, fromId, toId) {
    const rel = new kg_interface.Rel(typeId, name, [], fromId, toId)
    db.prepare("INSERT INTO rel (id, type, name, attr, fromid, toid) VALUES (?, ?, ?, ?, ?, ?)")
        .run(rel.id, rel.type, rel.name, JSON.stringify(rel.attributes), rel.from, rel.to)
    return rel.id
}

function seedLegacyTypes(db) {
    const types = [
        articleType.Article.instance,
        articleType.Reference.instance,
        articleType.ArticleRefEntry.instance,
        articleType.RefSignature.instance,
        articleType.AttributeArtTitle.instance,
        articleType.AttributeArtPrimaryRefEntry.instance,
        articleType.AttributeArtPath.instance,
        articleType.AttributeRefNo.instance,
        articleType.AttributeRefIndex.instance,
        articleType.AttributeRefTitle.instance,
        articleType.AttributeRefPublication.instance,
        articleType.AttributeRefYear.instance,
        articleType.AttributeRefVolume.instance,
        articleType.AttributeRefIssue.instance,
        articleType.AttributeRefStartPage.instance,
        articleType.AttributeRefEndPage.instance,
        articleType.AttributeRefDoi.instance,
        articleType.AttributeRefAbstract.instance,
        signatureType.Signature.instance,
        signatureType.Author.instance,
        signatureType.Affiliation.instance,
        signatureType.AttributeSigName.instance,
        signatureType.SignatureAuthor.instance,
        signatureType.SignatureAffiliation.instance,
    ]
    for (const type of types) insertType(db, type)
}

function findAttributeByType(db, nodeId, attributeTypeId) {
    const node = db.prepare("SELECT attr FROM node WHERE id = ?").get(nodeId)
    for (const attributeId of JSON.parse(node.attr)) {
        const row = db.prepare("SELECT * FROM attribute WHERE id = ?").get(attributeId)
        if (row && row.type === attributeTypeId) return row
    }
    return null
}

function findRelationAttributeByType(db, relationTypeId, fromId, toId, attributeTypeId) {
    const relations = db.prepare(
        "SELECT * FROM rel WHERE type = ? AND fromid = ? AND toid = ? ORDER BY rowid",
    ).all(relationTypeId, fromId, toId)
    for (const relation of relations) {
        for (const attributeId of JSON.parse(relation.attr)) {
            const row = db.prepare("SELECT * FROM attribute WHERE id = ?").get(attributeId)
            if (row && row.type === attributeTypeId) return row
        }
    }
    return null
}

function appendNodeAttribute(db, nodeId, attributeId) {
    const node = db.prepare("SELECT attr FROM node WHERE id = ?").get(nodeId)
    const attributeIds = JSON.parse(node.attr)
    attributeIds.push(attributeId)
    db.prepare("UPDATE node SET attr = ? WHERE id = ?")
        .run(JSON.stringify(attributeIds), nodeId)
}

function hasProfileCitation(db, fromId, toId) {
    return !!db.prepare(
        "SELECT id FROM rel WHERE type = ? AND fromid = ? AND toid = ?",
    ).get(articleType.ProfileCitation.instance.id, fromId, toId)
}

function createLegacyArticle(db) {
    const title = "Legacy Article"
    const titleAttribute = insertAttribute(db, articleType.AttributeArtTitle.instance.id, title)
    const primaryAttribute = insertAttribute(
        db,
        articleType.AttributeArtPrimaryRefEntry.instance.id,
        0,
    )
    const pathAttribute = insertAttribute(db, articleType.AttributeArtPath.instance.id, "")
    const articleId = insertNode(
        db,
        articleType.Article.instance.id,
        title,
        [titleAttribute, primaryAttribute, pathAttribute],
    )

    const aliceId = insertNode(db, signatureType.Author.instance.id, "Alice", [])
    const bobId = insertNode(db, signatureType.Author.instance.id, "Bob", [])
    const affiliationId = insertNode(db, signatureType.Affiliation.instance.id, "F1", [])

    function createLegacyReference(refNo, authorIds) {
        const referenceTitle = refNo === 0 ? title : "A cited work"
        const attributes = [
            insertAttribute(db, articleType.AttributeRefNo.instance.id, refNo),
            insertAttribute(db, articleType.AttributeRefIndex.instance.id, refNo === 0 ? "arxiv 2501.00001" : "wos 1"),
            insertAttribute(db, articleType.AttributeRefTitle.instance.id, referenceTitle),
            insertAttribute(db, articleType.AttributeRefPublication.instance.id, "Legacy Venue"),
            insertAttribute(db, articleType.AttributeRefYear.instance.id, 2024),
            insertAttribute(db, articleType.AttributeRefVolume.instance.id, -1),
            insertAttribute(db, articleType.AttributeRefIssue.instance.id, -1),
            insertAttribute(db, articleType.AttributeRefStartPage.instance.id, 1),
            insertAttribute(db, articleType.AttributeRefEndPage.instance.id, 10),
            insertAttribute(db, articleType.AttributeRefDoi.instance.id, refNo === 0 ? "10.0/legacy" : "10.0/cited"),
            insertAttribute(db, articleType.AttributeRefAbstract.instance.id, "Abstract"),
        ]
        const referenceId = insertNode(
            db,
            articleType.Reference.instance.id,
            `${title}_ref_${refNo}`,
            attributes,
        )
        insertRel(
            db,
            articleType.ArticleRefEntry.instance.id,
            `${articleId}_refEntry_${referenceId}`,
            articleId,
            referenceId,
        )

        authorIds.forEach((authorId, order) => {
            const legacyName = `${referenceId}_sig_${order}`
            const nameAttribute = insertAttribute(
                db,
                signatureType.AttributeSigName.instance.id,
                legacyName,
            )
            const signatureId = insertNode(
                db,
                signatureType.Signature.instance.id,
                legacyName,
                [nameAttribute],
            )
            insertRel(
                db,
                articleType.RefSignature.instance.id,
                `${referenceId}_signature_${signatureId}`,
                referenceId,
                signatureId,
            )
            insertRel(
                db,
                signatureType.SignatureAuthor.instance.id,
                `${signatureId}_author_${authorId}`,
                signatureId,
                authorId,
            )
            insertRel(
                db,
                signatureType.SignatureAffiliation.instance.id,
                `${signatureId}_affiliation_${affiliationId}`,
                signatureId,
                affiliationId,
            )
        })
        return referenceId
    }

    const primaryReferenceId = createLegacyReference(0, [aliceId, bobId])
    const citedReferenceId = createLegacyReference(1, [aliceId])

    return { articleId, primaryReferenceId, citedReferenceId, aliceId, bobId, affiliationId }
}

function createLegacyDatabase(db, stateVersion = null) {
    createTables(db)
    seedLegacyTypes(db)
    const data = createLegacyArticle(db)
    if (stateVersion !== null) writeStateVersion(db, stateVersion)
    return data
}

describe("stateversion migrations", () => {
    let db

    beforeEach(() => {
        db = openMemoryDatabase()
    })

    afterEach(() => {
        db.close()
    })

    test("upgrades a legacy database without a stateversion", () => {
        createLegacyDatabase(db)

        expect(runMigrations(db)).toBe(CURRENT_STATE_VERSION)
        expect(readStateVersion(db)).toBe(CURRENT_STATE_VERSION)
        expect(
            db.prepare(`SELECT COUNT(*) AS count FROM ${MIGRATION_TABLE}`).get().count,
        ).toBe(MIGRATIONS.length)
    })

    test("migrates cited references to profile citations and keeps profile ids", () => {
        const { articleId, primaryReferenceId, citedReferenceId } = createLegacyDatabase(db)
        runMigrations(db)

        const primaryRole = findRelationAttributeByType(
            db,
            articleType.ArticleRefEntry.instance.id,
            articleId,
            primaryReferenceId,
            articleType.AttributeRefEntryRole.instance.id,
        )
        const citedRole = findRelationAttributeByType(
            db,
            articleType.ArticleRefEntry.instance.id,
            articleId,
            citedReferenceId,
            articleType.AttributeRefEntryRole.instance.id,
        )
        const primaryProfileId = findAttributeByType(
            db,
            primaryReferenceId,
            articleType.AttributeRefProfileId.instance.id,
        )
        const citedProfileId = findAttributeByType(
            db,
            citedReferenceId,
            articleType.AttributeRefProfileId.instance.id,
        )

        expect(primaryRole.raw).toBe("self")
        expect(citedRole).toBeNull()
        expect(hasProfileCitation(db, primaryReferenceId, citedReferenceId)).toBe(true)
        expect(primaryProfileId.raw).toMatch(/^profile_/)
        expect(citedProfileId.raw).toMatch(/^profile_/)
        expect(primaryProfileId.raw).not.toBe(citedProfileId.raw)
        expect(
            db.prepare("SELECT COUNT(*) AS count FROM type WHERE id = ?")
                .get(legacyReferenceRoleType.id).count,
        ).toBe(0)
    })

    test("reuses canonical signatures across references", () => {
        const { primaryReferenceId, citedReferenceId, aliceId } = createLegacyDatabase(db)
        runMigrations(db)

        const refSignatureTypeId = articleType.RefSignature.instance.id
        const primarySignatureIds = db.prepare(
            "SELECT toid FROM rel WHERE type = ? AND fromid = ? ORDER BY rowid",
        ).all(refSignatureTypeId, primaryReferenceId).map((row) => row.toid)
        const citedSignatureIds = db.prepare(
            "SELECT toid FROM rel WHERE type = ? AND fromid = ? ORDER BY rowid",
        ).all(refSignatureTypeId, citedReferenceId).map((row) => row.toid)

        expect(primarySignatureIds).toHaveLength(2)
        expect(citedSignatureIds).toHaveLength(1)
        expect(citedSignatureIds[0]).toBe(primarySignatureIds[0])

        const signatureNodes = db.prepare(
            "SELECT * FROM node WHERE type = ?",
        ).all(signatureType.Signature.instance.id)
        expect(signatureNodes).toHaveLength(2)
        for (const signatureNode of signatureNodes) {
            expect(signatureNode.name).toMatch(/^sig_/)
        }

        const aliceSignatures = signatureNodes.filter(
            (signatureNode) => signatureNode.id === primarySignatureIds[0],
        )
        expect(aliceSignatures).toHaveLength(1)
        const nameAttribute = findAttributeByType(
            db,
            aliceSignatures[0].id,
            signatureType.AttributeSigName.instance.id,
        )
        expect(nameAttribute.raw).toBe("Alice")
        const authorRel = db.prepare(
            "SELECT toid FROM rel WHERE type = ? AND fromid = ? LIMIT 1",
        ).get(signatureType.SignatureAuthor.instance.id, primarySignatureIds[0])
        expect(authorRel.toid).toBe(aliceId)
    })

    test("is idempotent through the migration ledger", () => {
        createLegacyDatabase(db)
        runMigrations(db)
        const before = db.prepare("SELECT COUNT(*) AS count FROM node").get().count
        const ledgerBefore = db.prepare(
            `SELECT COUNT(*) AS count FROM ${MIGRATION_TABLE}`,
        ).get().count

        runMigrations(db)

        expect(db.prepare("SELECT COUNT(*) AS count FROM node").get().count).toBe(before)
        expect(
            db.prepare(`SELECT COUNT(*) AS count FROM ${MIGRATION_TABLE}`).get().count,
        ).toBe(ledgerBefore)
    })

    test("leaves ambiguous legacy signatures untouched", () => {
        const { primaryReferenceId, bobId } = createLegacyDatabase(db)
        const signatureId = db.prepare(
            "SELECT toid FROM rel WHERE type = ? AND fromid = ? ORDER BY rowid LIMIT 1",
        ).get(articleType.RefSignature.instance.id, primaryReferenceId).toid
        insertRel(
            db,
            signatureType.SignatureAuthor.instance.id,
            `${signatureId}_author_${bobId}`,
            signatureId,
            bobId,
        )

        runMigrations(db)

        expect(db.prepare("SELECT id FROM node WHERE id = ?").get(signatureId)).toBeTruthy()
        const referenceSignatures = db.prepare(
            "SELECT toid FROM rel WHERE type = ? AND fromid = ? ORDER BY rowid",
        ).all(articleType.RefSignature.instance.id, primaryReferenceId).map((row) => row.toid)
        expect(referenceSignatures).toContain(signatureId)
    })

    test("runs the target migration when stateversion matches but ledger is missing", () => {
        const { articleId, primaryReferenceId } = createLegacyDatabase(
            db,
            CURRENT_STATE_VERSION,
        )
        expect(
            db.prepare(
                "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
            ).get(MIGRATION_TABLE),
        ).toBeUndefined()
        expect(
            findRelationAttributeByType(
                db,
                articleType.ArticleRefEntry.instance.id,
                articleId,
                primaryReferenceId,
                articleType.AttributeRefEntryRole.instance.id,
            ),
        ).toBeNull()

        runMigrations(db)

        expect(
            findRelationAttributeByType(
                db,
                articleType.ArticleRefEntry.instance.id,
                articleId,
                primaryReferenceId,
                articleType.AttributeRefEntryRole.instance.id,
            ).raw,
        ).toBe("self")
        expect(db.prepare(
            `SELECT COUNT(*) AS count FROM ${MIGRATION_TABLE}`,
        ).get().count).toBe(MIGRATIONS.length)
    })

    test("moves a legacy reference role onto the ArticleRefEntry relation", () => {
        const { articleId, primaryReferenceId, citedReferenceId } = createLegacyDatabase(
            db,
            CURRENT_STATE_VERSION,
        )
        insertType(db, legacyReferenceRoleType)
        appendNodeAttribute(
            db,
            primaryReferenceId,
            insertAttribute(db, legacyReferenceRoleType.id, "self"),
        )
        appendNodeAttribute(
            db,
            citedReferenceId,
            insertAttribute(db, legacyReferenceRoleType.id, "cited"),
        )

        ensureMigrationTable(db)
        db.prepare(
            `INSERT INTO ${MIGRATION_TABLE} (id, version, applied_at) VALUES (?, ?, ?)`,
        ).run(
            "0.2.0-20261216.profile-signature-model",
            CURRENT_STATE_VERSION,
            new Date().toISOString(),
        )

        runMigrations(db)

        expect(
            findRelationAttributeByType(
                db,
                articleType.ArticleRefEntry.instance.id,
                articleId,
                primaryReferenceId,
                articleType.AttributeRefEntryRole.instance.id,
            ).raw,
        ).toBe("self")
        expect(
            findRelationAttributeByType(
                db,
                articleType.ArticleRefEntry.instance.id,
                articleId,
                citedReferenceId,
                articleType.AttributeRefEntryRole.instance.id,
            ),
        ).toBeNull()
        expect(hasProfileCitation(db, primaryReferenceId, citedReferenceId)).toBe(true)
        expect(findAttributeByType(db, primaryReferenceId, legacyReferenceRoleType.id)).toBeNull()
        expect(
            db.prepare("SELECT COUNT(*) AS count FROM type WHERE id = ?")
                .get(legacyReferenceRoleType.id).count,
        ).toBe(0)
    })

    test.each(["0.0.0", "0.1.0-rc1"])("upgrades stateversion %s to the current target", (version) => {
        createLegacyDatabase(db, version)
        expect(runMigrations(db)).toBe(CURRENT_STATE_VERSION)
    })

    test("records the dataset sidecar migration and creates its tables", () => {
        createLegacyDatabase(db)
        runMigrations(db)

        const appliedIds = db.prepare(`SELECT id FROM ${MIGRATION_TABLE}`).all()
            .map(row => row.id)
        expect(appliedIds).toContain("0.2.0-20261216.dataset-sidecar")

        const tables = db.prepare(
            "SELECT name FROM sqlite_master WHERE type = 'table'",
        ).all().map(row => row.name)
        expect(tables).toEqual(expect.arrayContaining([
            "node_meta",
            "rel_meta",
            "dataset_identity",
        ]))
    })

    test("rejects a database newer than the supported stateversion", () => {
        createTables(db)
        writeStateVersion(db, "0.3.0")
        expect(() => runMigrations(db)).toThrow(/newer than supported/)
        expect(readStateVersion(db)).toBe("0.3.0")
    })

    test("rejects an invalid stateversion", () => {
        createTables(db)
        writeStateVersion(db, "not-a-version")
        expect(() => runMigrations(db)).toThrow(/Invalid stateversion/)
    })
})
