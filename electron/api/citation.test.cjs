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
const kg_interface = require("../kg/interface.cjs")
const articleType = require("../kg/reftype/article.cjs")
const signatureType = require("../kg/reftype/signature.cjs")
const { computeCitationStats } = require("./citation.cjs")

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
    const db = openMemoryDatabase()
    if (typeof db.pragma === "function") db.pragma("foreign_keys = ON")
    createTables(db)
    const ops = new AbastractDb(
        db,
        SqliteDbOps,
        SqliteTypeOps,
        SqliteNodeOps,
        SqliteRelOps,
        SqliteTypeRelOps,
        SqliteAttrOps,
    )
    for (const module of [articleType, signatureType]) {
        for (const exported of Object.values(module)) {
            const instance = exported && exported.instance
            if (instance && typeof instance.toDb === "function") {
                ops.typeops.mergeType(instance.toDb())
            }
        }
    }
    return { db, ops }
}

function addAttribute(ops, typeClass, value) {
    const attribute = new kg_interface.AttributeInstance(typeClass.instance.id, value)
    ops.attrops.mergeAttr(attribute.toDb())
    return attribute.id
}

function addNamedNode(ops, typeClass, name, nameAttributeType) {
    const nameAttribute = addAttribute(ops, nameAttributeType, name)
    const node = new kg_interface.Node(typeClass.instance.id, [nameAttribute], name)
    ops.nodeops.mergeNode(node.toDb())
    return node
}

function addArticle(ops, title) {
    const titleAttribute = addAttribute(ops, articleType.AttributeArtTitle, title)
    const node = new kg_interface.Node(articleType.Article.instance.id, [titleAttribute], title)
    ops.nodeops.mergeNode(node.toDb())
    return node
}

function addProfile(ops, refNo, title, profileId) {
    const specs = [
        [articleType.AttributeRefNo, refNo],
        [articleType.AttributeRefIndex, `idx-${refNo}`],
        [articleType.AttributeRefTitle, title],
        [articleType.AttributeRefPublication, "Test Venue"],
        [articleType.AttributeRefYear, 2026],
        [articleType.AttributeRefVolume, -1],
        [articleType.AttributeRefIssue, -1],
        [articleType.AttributeRefStartPage, 1],
        [articleType.AttributeRefEndPage, 10],
        [articleType.AttributeRefDoi, `10.0/${profileId}`],
        [articleType.AttributeRefAbstract, "Test abstract"],
        [articleType.AttributeRefProfileId, profileId],
    ]
    const attributes = specs.map(([typeClass, value]) => addAttribute(ops, typeClass, value))
    const node = new kg_interface.Node(
        articleType.Reference.instance.id,
        attributes,
        `profile_${profileId}`,
    )
    ops.nodeops.mergeNode(node.toDb())
    return node
}

function addSelfRelation(ops, article, profile) {
    const roleAttribute = addAttribute(ops, articleType.AttributeRefEntryRole, "self")
    const relation = new kg_interface.Rel(
        articleType.ArticleRefEntry.instance.id,
        `${article.id}_refEntry_${profile.id}`,
        [roleAttribute],
        article.id,
        profile.id,
    )
    ops.relops.mergeRel(relation.toDb())
}

function addCitation(ops, citingProfile, citedProfile) {
    const relation = new kg_interface.Rel(
        articleType.ProfileCitation.instance.id,
        `${citingProfile.id}_cites_${citedProfile.id}`,
        [],
        citingProfile.id,
        citedProfile.id,
    )
    ops.relops.mergeRel(relation.toDb())
}

function addSignature(ops, reference, name, authorName, affiliationName) {
    const author = addNamedNode(ops, signatureType.Author, authorName, signatureType.AttributeSigName)
    const affiliation = addNamedNode(
        ops,
        signatureType.Affiliation,
        affiliationName,
        signatureType.AttributeSigName,
    )
    const signature = addNamedNode(
        ops,
        signatureType.Signature,
        `${authorName} at ${affiliationName}`,
        signatureType.AttributeSigName,
    )
    const signatureNameAttribute = addAttribute(ops, signatureType.AttributeSigName, name)
    ops.nodeops.mergeNode({
        ...signature.toDb(),
        id: signature.id,
        attr: [signatureNameAttribute],
    })

    ops.relops.mergeRel(new kg_interface.Rel(
        signatureType.SignatureAuthor.instance.id,
        `${signature.id}_author_${author.id}`,
        [],
        signature.id,
        author.id,
    ).toDb())
    ops.relops.mergeRel(new kg_interface.Rel(
        signatureType.SignatureAffiliation.instance.id,
        `${signature.id}_affiliation_${affiliation.id}`,
        [],
        signature.id,
        affiliation.id,
    ).toDb())
    ops.relops.mergeRel(new kg_interface.Rel(
        articleType.RefSignature.instance.id,
        `${reference.id}_signature_${signature.id}`,
        [],
        reference.id,
        signature.id,
    ).toDb())
    return { author, affiliation, signature }
}

describe("citation statistics", () => {
    test("aggregates profile-to-profile citations for every level", () => {
        const { db, ops } = createTestDb()
        try {
            const citedArticle = addArticle(ops, "Cited Work")
            const citingArticle = addArticle(ops, "Citing Work")
            const citedProfile = addProfile(ops, 0, "Cited Profile", "profile_cited")
            const citingProfile1 = addProfile(ops, 0, "Citing Profile 1", "profile_citing_1")
            const citingProfile2 = addProfile(ops, 1, "Citing Profile 2", "profile_citing_2")

            addSelfRelation(ops, citedArticle, citedProfile)
            addSelfRelation(ops, citingArticle, citingProfile1)
            addSelfRelation(ops, citingArticle, citingProfile2)

            addCitation(ops, citingProfile1, citedProfile)
            addCitation(ops, citingProfile2, citedProfile)

            const signature = addSignature(ops, citedProfile, "Alice", "Alice", "Test Lab")

            const stats = computeCitationStats(ops)

            const citedArticleStats = stats.articles.find(row => row.id === citedArticle.id)
            const citingArticleStats = stats.articles.find(row => row.id === citingArticle.id)
            expect(citedArticleStats).toMatchObject({ profileCount: 1, citedByCount: 1 })
            expect(citingArticleStats).toMatchObject({ profileCount: 2, citedByCount: 0 })

            const citedProfileStats = stats.profiles.find(row => row.id === citedProfile.id)
            expect(citedProfileStats).toMatchObject({ citedByCount: 1, citesCount: 0 })
            expect(stats.profiles.find(row => row.id === citingProfile1.id)).toMatchObject({
                citedByCount: 0,
                citesCount: 1,
            })

            expect(stats.signatures.find(row => row.id === signature.signature.id)).toMatchObject({
                name: "Alice",
                authorName: "Alice",
                affiliationName: "Test Lab",
                profileCount: 1,
                workCount: 1,
                profileWeightedCitedBy: 1,
                dedupCitedBy: 1,
            })
            expect(stats.authors.find(row => row.id === signature.author.id)).toMatchObject({
                name: "Alice",
                signatureCount: 1,
                workCount: 1,
                citedByCount: 1,
            })
        } finally {
            db.close()
        }
    })
})
