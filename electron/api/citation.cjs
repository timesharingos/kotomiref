const { ipcMain } = require("electron")
const { invokeDb } = require("../config/default.cjs")
const articleType = require("../kg/reftype/article.cjs")
const signatureType = require("../kg/reftype/signature.cjs")
const {
    queryAttributeByType,
    getRelationAttributeValue,
    getReferencePayload,
} = require("./article.cjs")

function addToSetMap(map, key, value) {
    if (!map.has(key)) map.set(key, new Set())
    map.get(key).add(value)
}

function getArticleTitle(db, articleNode) {
    const titleAttribute = queryAttributeByType(
        db,
        articleNode,
        articleType.AttributeArtTitle.instance.id,
    )
    return titleAttribute?.value || articleNode.name
}

function profileOwnerMaps(db) {
    const articles = db.nodeops.queryNodesByType(articleType.Article.instance.id)
    const articleIds = new Set(articles.map(article => article.id))
    const profileOwnerArticles = new Map()
    const articleOwnedProfiles = new Map()

    const relations = db.relops.queryRelsByType(articleType.ArticleRefEntry.instance.id)
    for (const relation of relations) {
        if (!articleIds.has(relation.from)) continue
        const role = getRelationAttributeValue(
            db,
            relation,
            articleType.AttributeRefEntryRole.instance.id,
        )
        if (role === "cited") continue
        addToSetMap(profileOwnerArticles, relation.to, relation.from)
        addToSetMap(articleOwnedProfiles, relation.from, relation.to)
    }

    return { articles, profileOwnerArticles, articleOwnedProfiles }
}

function computeCitationStats(db) {
    const referenceNodes = db.nodeops.queryNodesByType(articleType.Reference.instance.id)
    const profilePayloads = referenceNodes.map(node => getReferencePayload(db, node))
    const profilePayloadById = new Map(profilePayloads.map(payload => [payload.id, payload]))
    const { articles, profileOwnerArticles, articleOwnedProfiles } = profileOwnerMaps(db)
    const articleTitleById = new Map(
        articles.map(article => [article.id, getArticleTitle(db, article)]),
    )

    const incoming = new Map()
    const outgoingCount = new Map()
    const citationRelations = db.relops.queryRelsByType(articleType.ProfileCitation.instance.id)
    for (const relation of citationRelations) {
        outgoingCount.set(relation.from, (outgoingCount.get(relation.from) || 0) + 1)
        if (!incoming.has(relation.to)) incoming.set(relation.to, new Set())
        const owners = profileOwnerArticles.get(relation.from)
        if (owners && owners.size > 0) {
            for (const articleId of owners) incoming.get(relation.to).add(`article:${articleId}`)
        } else {
            incoming.get(relation.to).add(`profile:${relation.from}`)
        }
    }

    const profileRows = profilePayloads.map(payload => {
        const owners = profileOwnerArticles.get(payload.id) || new Set()
        return {
            ...payload,
            articleIds: [...owners],
            articleTitles: [...owners].map(articleId => articleTitleById.get(articleId) || articleId),
            citedByCount: incoming.get(payload.id)?.size || 0,
            citesCount: outgoingCount.get(payload.id) || 0,
        }
    }).sort((left, right) => {
        return right.citedByCount - left.citedByCount
            || String(left.refTitle || "").localeCompare(String(right.refTitle || ""))
    })

    const articleCitedBy = new Map()
    const articleRows = articles.map(article => {
        const profileIds = articleOwnedProfiles.get(article.id) || new Set()
        const citedWorks = new Set()
        for (const profileId of profileIds) {
            for (const workKey of incoming.get(profileId) || []) citedWorks.add(workKey)
        }
        articleCitedBy.set(article.id, citedWorks.size)
        return {
            id: article.id,
            title: articleTitleById.get(article.id) || article.name,
            profileIds: [...profileIds],
            profileCount: profileIds.size,
            citedByCount: citedWorks.size,
        }
    }).sort((left, right) => {
        return right.citedByCount - left.citedByCount
            || String(left.title || "").localeCompare(String(right.title || ""))
    })

    const signatureInfo = new Map()
    const signatureProfiles = new Map()
    for (const node of db.nodeops.queryNodesByType(signatureType.Signature.instance.id)) {
        const nameAttribute = queryAttributeByType(
            db,
            node,
            signatureType.AttributeSigName.instance.id,
        )
        const authorRelation = db.relops.queryRelsByFromId(
            signatureType.SignatureAuthor.instance.id,
            node.id,
        )[0]
        const affiliationRelation = db.relops.queryRelsByFromId(
            signatureType.SignatureAffiliation.instance.id,
            node.id,
        )[0]
        signatureInfo.set(node.id, {
            id: node.id,
            name: nameAttribute?.value || node.name,
            authorId: authorRelation?.to || "",
            affiliationId: affiliationRelation?.to || "",
        })
    }
    for (const payload of profilePayloads) {
        for (const signature of payload.signatures) {
            if (!signatureInfo.has(signature.id)) {
                signatureInfo.set(signature.id, {
                    id: signature.id,
                    name: signature.name || "",
                    authorId: signature.authorId || "",
                    affiliationId: signature.affiliationId || "",
                })
            }
            addToSetMap(signatureProfiles, signature.id, payload.id)
        }
    }

    const authorNameById = new Map(
        db.nodeops.queryNodesByType(signatureType.Author.instance.id)
            .map(author => [author.id, author.name]),
    )
    const affiliationNameById = new Map(
        db.nodeops.queryNodesByType(signatureType.Affiliation.instance.id)
            .map(affiliation => [affiliation.id, affiliation.name]),
    )

    const signatureRows = [...signatureInfo.values()].map(signature => {
        const profileIds = signatureProfiles.get(signature.id) || new Set()
        const dedupWorks = new Set()
        let profileWeightedCount = 0
        const workIds = new Set()
        for (const profileId of profileIds) {
            const cited = incoming.get(profileId) || new Set()
            profileWeightedCount += cited.size
            for (const workKey of cited) dedupWorks.add(workKey)
            for (const articleId of profileOwnerArticles.get(profileId) || []) workIds.add(articleId)
        }
        return {
            ...signature,
            authorName: authorNameById.get(signature.authorId) || "",
            affiliationName: affiliationNameById.get(signature.affiliationId) || "",
            profileCount: profileIds.size,
            workCount: workIds.size,
            profileWeightedCitedBy: profileWeightedCount,
            dedupCitedBy: dedupWorks.size,
        }
    }).sort((left, right) => {
        return right.profileWeightedCitedBy - left.profileWeightedCitedBy
            || String(left.name || "").localeCompare(String(right.name || ""))
    })

    const signaturesByAuthor = new Map()
    for (const signature of signatureRows) {
        if (signature.authorId) addToSetMap(signaturesByAuthor, signature.authorId, signature.id)
    }

    const authorRows = db.nodeops.queryNodesByType(signatureType.Author.instance.id)
        .map(author => {
            const signatureIds = signaturesByAuthor.get(author.id) || new Set()
            const workIds = new Set()
            for (const signatureId of signatureIds) {
                const signature = signatureRows.find(row => row.id === signatureId)
                if (!signature) continue
                for (const profileId of signatureProfiles.get(signatureId) || new Set()) {
                    for (const articleId of profileOwnerArticles.get(profileId) || []) {
                        workIds.add(articleId)
                    }
                }
            }
            let citedByCount = 0
            for (const articleId of workIds) citedByCount += articleCitedBy.get(articleId) || 0
            return {
                id: author.id,
                name: author.name,
                signatureCount: signatureIds.size,
                workCount: workIds.size,
                citedByCount,
            }
        }).sort((left, right) => {
            return right.citedByCount - left.citedByCount
                || String(left.name || "").localeCompare(String(right.name || ""))
        })

    return {
        articles: articleRows,
        profiles: profileRows,
        signatures: signatureRows,
        authors: authorRows,
    }
}

function registerCitationHandlers() {
    ipcMain.handle("profile:getAll", async () => {
        try {
            return invokeDb((db) => {
                const referenceNodes = db.nodeops.queryNodesByType(articleType.Reference.instance.id)
                const { articles, profileOwnerArticles } = profileOwnerMaps(db)
                const articleTitleById = new Map(
                    articles.map(article => [article.id, getArticleTitle(db, article)]),
                )
                return referenceNodes.map(node => {
                    const owners = profileOwnerArticles.get(node.id) || new Set()
                    return {
                        ...getReferencePayload(db, node),
                        articleIds: [...owners],
                        articleTitles: [...owners].map(articleId => articleTitleById.get(articleId) || articleId),
                    }
                }).sort((left, right) => {
                    return String(left.refTitle || "").localeCompare(String(right.refTitle || ""))
                })
            })
        } catch (e) {
            console.error("Failed to get profiles:", e)
            return []
        }
    })

    ipcMain.handle("citation:getStats", async () => {
        try {
            return invokeDb((db) => computeCitationStats(db))
        } catch (e) {
            console.error("Failed to get citation stats:", e)
            return { articles: [], profiles: [], signatures: [], authors: [] }
        }
    })
}

module.exports = {
    registerCitationHandlers,
    computeCitationStats,
}
