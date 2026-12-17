const { ipcMain } = require("electron")
const { invokeDb } = require("../config/default.cjs")
const kg_interface = require("../kg/interface.cjs")
const articleType = require("../kg/reftype/article.cjs")
const signatureType = require("../kg/reftype/signature.cjs")
const { signatureKey, newProfileId } = require("../kg/identity.cjs")
const { registerIpcHandler } = require("./handlerRegistry.cjs")

function queryAttributeByType(db, node, attributeTypeId) {
    for (const attributeId of node.attributes) {
        const attribute = db.attrops.queryAttrById(attributeId)
        if (attribute && attribute.type === attributeTypeId) return attribute
    }
    return null
}

function getRelationAttributeValue(db, relation, attributeTypeId) {
    for (const attributeId of relation.attributes) {
        const attribute = db.attrops.queryAttrById(attributeId)
        if (attribute && attribute.type === attributeTypeId) return attribute.value
    }
    return null
}

function deleteRelationWithAttributes(db, relation) {
    for (const attributeId of relation.attributes) {
        db.attrops.deleteAttr(attributeId)
    }
    db.relops.deleteRel(relation.id)
}

function getPrimaryReferenceValue(primaryReferenceAttribute) {
    if (!primaryReferenceAttribute) return null
    const value = Number(primaryReferenceAttribute.value)
    return Number.isFinite(value) && value >= 0 ? value : null
}

function ensureSignature(db, signature, referenceNodeId, fallbackOrder) {
    const order = signature.order ?? signature.sigNo ?? fallbackOrder
    const authorId = signature.authorId || null
    const affiliationId = signature.affiliationId || null
    let name = typeof signature.name === "string" ? signature.name.trim() : ""

    if (authorId && !name) {
        const authorNode = db.nodeops.queryNodeById(authorId)
        name = authorNode ? authorNode.name : ""
    }

    // Incomplete identities keep the old per-reference node. The UI requires
    // author and affiliation, so this path is only for legacy/import data.
    if (!authorId || !name) {
        const nodeName = `${referenceNodeId}_sig_${order}`
        const nameAttribute = new kg_interface.AttributeInstance(
            signatureType.AttributeSigName.instance.id,
            name || nodeName,
        )
        db.attrops.mergeAttr(nameAttribute.toDb())
        const signatureNode = new kg_interface.Node(
            signatureType.Signature.instance.id,
            [nameAttribute.id],
            nodeName,
        )
        db.nodeops.mergeNode(signatureNode.toDb())
        if (authorId) {
            const authorRel = new kg_interface.Rel(
                signatureType.SignatureAuthor.instance.id,
                `${signatureNode.id}_author_${authorId}`,
                [],
                signatureNode.id,
                authorId,
            )
            db.relops.mergeRel(authorRel.toDb())
        }
        if (affiliationId) {
            const affiliationRel = new kg_interface.Rel(
                signatureType.SignatureAffiliation.instance.id,
                `${signatureNode.id}_affiliation_${affiliationId}`,
                [],
                signatureNode.id,
                affiliationId,
            )
            db.relops.mergeRel(affiliationRel.toDb())
        }
        return { id: signatureNode.id, order }
    }

    const key = signatureKey({ authorId, name, affiliationId })
    let signatureNode = db.nodeops.queryNodeByName(signatureType.Signature.instance.id, key)
    if (!signatureNode) {
        const nameAttribute = new kg_interface.AttributeInstance(
            signatureType.AttributeSigName.instance.id,
            name,
        )
        db.attrops.mergeAttr(nameAttribute.toDb())
        signatureNode = new kg_interface.Node(
            signatureType.Signature.instance.id,
            [nameAttribute.id],
            key,
        )
        db.nodeops.mergeNode(signatureNode.toDb())
    } else if (!queryAttributeByType(db, signatureNode, signatureType.AttributeSigName.instance.id)) {
        const nameAttribute = new kg_interface.AttributeInstance(
            signatureType.AttributeSigName.instance.id,
            name,
        )
        db.attrops.mergeAttr(nameAttribute.toDb())
        signatureNode.attributes.push(nameAttribute.id)
        db.nodeops.mergeNode(signatureNode.toDb())
    }

    const authorRel = new kg_interface.Rel(
        signatureType.SignatureAuthor.instance.id,
        `${signatureNode.id}_author_${authorId}`,
        [],
        signatureNode.id,
        authorId,
    )
    db.relops.mergeRel(authorRel.toDb())

    if (affiliationId) {
        const affiliationRel = new kg_interface.Rel(
            signatureType.SignatureAffiliation.instance.id,
            `${signatureNode.id}_affiliation_${affiliationId}`,
            [],
            signatureNode.id,
            affiliationId,
        )
        db.relops.mergeRel(affiliationRel.toDb())
    }

    return { id: signatureNode.id, order }
}

function deleteSignatureIfUnused(db, signatureId) {
    const remaining = db.relops.queryRelsByToId(articleType.RefSignature.instance.id, signatureId)
    if (remaining.length > 0) return

    const signatureNode = db.nodeops.queryNodeById(signatureId)
    if (signatureNode) {
        for (const attributeId of signatureNode.attributes) {
            db.attrops.deleteAttr(attributeId)
        }
        db.nodeops.deleteNode(signatureId)
    }
    db.relops.deleteRelsByFromId(signatureType.SignatureAuthor.instance.id, signatureId)
    db.relops.deleteRelsByFromId(signatureType.SignatureAffiliation.instance.id, signatureId)
}

function getReferencePayload(db, refNode) {
    const refAttrs = refNode.attributes.map(attrId => db.attrops.queryAttrById(attrId))
    const sigRels = db.relops.queryRelsByFromId(articleType.RefSignature.instance.id, refNode.id)
    const signatures = sigRels.map((sigRel, index) => {
        const sigNode = db.nodeops.queryNodeById(sigRel.to)
        if (!sigNode) return null

        const authorRels = db.relops.queryRelsByFromId(
            signatureType.SignatureAuthor.instance.id,
            sigNode.id,
        )
        const affiliationRels = db.relops.queryRelsByFromId(
            signatureType.SignatureAffiliation.instance.id,
            sigNode.id,
        )
        const nameAttribute = queryAttributeByType(
            db,
            sigNode,
            signatureType.AttributeSigName.instance.id,
        )

        return {
            id: sigNode.id,
            name: nameAttribute?.value || "",
            authorId: authorRels.length > 0 ? authorRels[0].to : "",
            affiliationId: affiliationRels.length > 0 ? affiliationRels[0].to : "",
            order: index,
        }
    }).filter(sig => sig !== null)

    return {
        id: refNode.id,
        profileId: refAttrs[11]?.value || "",
        refNo: refAttrs[0]?.value || 0,
        refIndex: refAttrs[1]?.value || "",
        refTitle: refAttrs[2]?.value || "",
        refPublication: refAttrs[3]?.value || "",
        refYear: (refAttrs[4]?.value !== undefined && refAttrs[4]?.value >= 0) ? refAttrs[4]?.value : null,
        refVolume: (refAttrs[5]?.value !== undefined && refAttrs[5]?.value >= 0) ? refAttrs[5]?.value : null,
        refIssue: (refAttrs[6]?.value !== undefined && refAttrs[6]?.value >= 0) ? refAttrs[6]?.value : null,
        refStartPage: (refAttrs[7]?.value !== undefined && refAttrs[7]?.value >= 0) ? refAttrs[7]?.value : null,
        refEndPage: (refAttrs[8]?.value !== undefined && refAttrs[8]?.value >= 0) ? refAttrs[8]?.value : null,
        refDoi: refAttrs[9]?.value || "",
        refAbs: refAttrs[10]?.value || "",
        signatures: signatures,
    }
}

function getProfileCitations(db, profileId) {
    const relations = db.relops.queryRelsByFromId(
        articleType.ProfileCitation.instance.id,
        profileId,
    )
    return relations.map(relation => {
        const citedProfile = db.nodeops.queryNodeById(relation.to)
        return citedProfile ? getReferencePayload(db, citedProfile) : null
    }).filter(Boolean)
}

function getArticleSelfProfiles(db, articleId) {
    const relations = db.relops.queryRelsByFromId(
        articleType.ArticleRefEntry.instance.id,
        articleId,
    )
    return relations.filter(relation => {
        const role = getRelationAttributeValue(
            db,
            relation,
            articleType.AttributeRefEntryRole.instance.id,
        )
        return role === null || role === "self"
    }).map(relation => {
        const profile = db.nodeops.queryNodeById(relation.to)
        return profile ? { relation, profile } : null
    }).filter(Boolean)
}

function getArticleProfilePayloads(db, articleId) {
    return getArticleSelfProfiles(db, articleId).map(({ profile }) => ({
        ...getReferencePayload(db, profile),
        citations: getProfileCitations(db, profile.id),
    }))
}

function findReferenceByProfileId(db, profileId) {
    if (!profileId) return null
    const nodes = db.nodeops.queryNodesByType(articleType.Reference.instance.id)
    for (const node of nodes) {
        const attribute = queryAttributeByType(
            db,
            node,
            articleType.AttributeRefProfileId.instance.id,
        )
        if (attribute && String(attribute.value) === profileId) return node
    }
    return null
}

function buildReferenceAttributeInstances(reference, profileId) {
    return [
        new kg_interface.AttributeInstance(
            articleType.AttributeRefNo.instance.id,
            reference.refNo !== null && reference.refNo !== undefined ? reference.refNo : 0,
        ),
        new kg_interface.AttributeInstance(
            articleType.AttributeRefIndex.instance.id,
            reference.refIndex || "",
        ),
        new kg_interface.AttributeInstance(
            articleType.AttributeRefTitle.instance.id,
            reference.refTitle || "",
        ),
        new kg_interface.AttributeInstance(
            articleType.AttributeRefPublication.instance.id,
            reference.refPublication || "",
        ),
        new kg_interface.AttributeInstance(
            articleType.AttributeRefYear.instance.id,
            reference.refYear !== null && reference.refYear !== undefined ? reference.refYear : -1,
        ),
        new kg_interface.AttributeInstance(
            articleType.AttributeRefVolume.instance.id,
            reference.refVolume !== null && reference.refVolume !== undefined ? reference.refVolume : -1,
        ),
        new kg_interface.AttributeInstance(
            articleType.AttributeRefIssue.instance.id,
            reference.refIssue !== null && reference.refIssue !== undefined ? reference.refIssue : -1,
        ),
        new kg_interface.AttributeInstance(
            articleType.AttributeRefStartPage.instance.id,
            reference.refStartPage !== null && reference.refStartPage !== undefined ? reference.refStartPage : -1,
        ),
        new kg_interface.AttributeInstance(
            articleType.AttributeRefEndPage.instance.id,
            reference.refEndPage !== null && reference.refEndPage !== undefined ? reference.refEndPage : -1,
        ),
        new kg_interface.AttributeInstance(
            articleType.AttributeRefDoi.instance.id,
            reference.refDoi || "",
        ),
        new kg_interface.AttributeInstance(
            articleType.AttributeRefAbstract.instance.id,
            reference.refAbs || "",
        ),
        new kg_interface.AttributeInstance(
            articleType.AttributeRefProfileId.instance.id,
            profileId,
        ),
    ]
}

function writeReferenceSignatures(db, referenceNodeId, signatures) {
    const existingRelations = db.relops.queryRelsByFromId(
        articleType.RefSignature.instance.id,
        referenceNodeId,
    )
    for (const relation of existingRelations) {
        db.relops.deleteRel(relation.id)
        deleteSignatureIfUnused(db, relation.to)
    }

    ;(signatures || []).forEach((signature, index) => {
        const signatureNode = ensureSignature(db, signature, referenceNodeId, index)
        const relation = new kg_interface.Rel(
            articleType.RefSignature.instance.id,
            `${referenceNodeId}_signature_${signatureNode.id}`,
            [],
            referenceNodeId,
            signatureNode.id,
        )
        db.relops.mergeRel(relation.toDb())
    })
}

function createReferenceProfile(db, reference, profileId = reference.profileId || newProfileId()) {
    const attributes = buildReferenceAttributeInstances(reference, profileId)
    for (const attribute of attributes) db.attrops.mergeAttr(attribute.toDb())

    const node = new kg_interface.Node(
        articleType.Reference.instance.id,
        attributes.map(attribute => attribute.id),
        `profile_${profileId}`,
    )
    db.nodeops.mergeNode(node.toDb())
    writeReferenceSignatures(db, node.id, reference.signatures)
    return { id: node.id, profileId }
}

function updateReferenceProfile(db, nodeId, reference) {
    const existing = db.nodeops.queryNodeById(nodeId)
    if (!existing || existing.type !== articleType.Reference.instance.id) {
        return createReferenceProfile(db, reference)
    }

    const existingProfileAttribute = queryAttributeByType(
        db,
        existing,
        articleType.AttributeRefProfileId.instance.id,
    )
    const profileId = existingProfileAttribute
        ? String(existingProfileAttribute.value)
        : (reference.profileId || newProfileId())

    for (const attributeId of existing.attributes) {
        db.attrops.deleteAttr(attributeId)
    }
    const attributes = buildReferenceAttributeInstances(reference, profileId)
    for (const attribute of attributes) db.attrops.mergeAttr(attribute.toDb())

    const nodeData = new kg_interface.Node(
        articleType.Reference.instance.id,
        attributes.map(attribute => attribute.id),
        `profile_${profileId}`,
    ).toDb()
    nodeData.id = nodeId
    db.nodeops.mergeNode(nodeData)
    writeReferenceSignatures(db, nodeId, reference.signatures)
    return { id: nodeId, profileId }
}

function resolveSelfProfile(db, reference) {
    if (reference.id) {
        const node = db.nodeops.queryNodeById(reference.id)
        if (node && node.type === articleType.Reference.instance.id) {
            return updateReferenceProfile(db, node.id, reference)
        }
    }
    if (reference.profileId) {
        const node = findReferenceByProfileId(db, reference.profileId)
        if (node) return updateReferenceProfile(db, node.id, reference)
    }
    return createReferenceProfile(db, reference)
}

function resolveCitationProfile(db, citation) {
    if (citation && citation.id) {
        const node = db.nodeops.queryNodeById(citation.id)
        if (node && node.type === articleType.Reference.instance.id) return node.id
    }
    if (citation && citation.profileId) {
        const node = findReferenceByProfileId(db, citation.profileId)
        if (node) return node.id
    }
    const created = createReferenceProfile(
        db,
        citation || {},
        citation?.profileId || newProfileId(),
    )
    return created.id
}

function deleteProfileRecord(db, profileId) {
    const profile = db.nodeops.queryNodeById(profileId)
    if (!profile || profile.type !== articleType.Reference.instance.id) {
        throw new Error("Profile not found")
    }
    const owned = db.relops.queryRelsByToId(articleType.ArticleRefEntry.instance.id, profileId)
    if (owned.length > 0) {
        throw new Error("Profile is still attached to an article; update the article instead")
    }
    const citedBy = db.relops.queryRelsByToId(articleType.ProfileCitation.instance.id, profileId)
    if (citedBy.length > 0) {
        throw new Error("Profile is still cited by another profile; remove that citation first")
    }
    db.dbops.begin()
    try {
        deleteProfileIfOrphan(db, profileId)
        db.dbops.commit()
    } catch (error) {
        db.dbops.rollback()
        throw error
    }
    return { success: true, id: profileId }
}

function deleteSignatureRecord(db, signatureId) {
    const signature = db.nodeops.queryNodeById(signatureId)
    if (!signature || signature.type !== signatureType.Signature.instance.id) {
        throw new Error("Signature not found")
    }
    const usedBy = db.relops.queryRelsByToId(articleType.RefSignature.instance.id, signatureId)
    if (usedBy.length > 0) {
        throw new Error("Signature is still used by a profile; remove it from the profile first")
    }
    db.dbops.begin()
    try {
        deleteSignatureIfUnused(db, signatureId)
        db.dbops.commit()
    } catch (error) {
        db.dbops.rollback()
        throw error
    }
    return { success: true, id: signatureId }
}

function deleteProfileIfOrphan(db, profileId, visited = new Set()) {
    if (!profileId || visited.has(profileId)) return
    visited.add(profileId)

    const profile = db.nodeops.queryNodeById(profileId)
    if (!profile || profile.type !== articleType.Reference.instance.id) return
    if (db.relops.queryRelsByToId(articleType.ArticleRefEntry.instance.id, profileId).length > 0) return
    if (db.relops.queryRelsByToId(articleType.ProfileCitation.instance.id, profileId).length > 0) return

    const outgoing = db.relops.queryRelsByFromId(
        articleType.ProfileCitation.instance.id,
        profileId,
    )
    const citedProfileIds = outgoing.map(relation => relation.to)
    for (const relation of outgoing) db.relops.deleteRel(relation.id)

    const signatureRelations = db.relops.queryRelsByFromId(
        articleType.RefSignature.instance.id,
        profileId,
    )
    for (const relation of signatureRelations) {
        db.relops.deleteRel(relation.id)
        deleteSignatureIfUnused(db, relation.to)
    }

    for (const attributeId of profile.attributes) db.attrops.deleteAttr(attributeId)
    db.nodeops.deleteNode(profileId)
    for (const citedProfileId of citedProfileIds) {
        deleteProfileIfOrphan(db, citedProfileId, visited)
    }
}

function syncProfileCitations(db, citingProfileId, citations) {
    const relationTypeId = articleType.ProfileCitation.instance.id
    const oldRelations = db.relops.queryRelsByFromId(relationTypeId, citingProfileId)
    const oldTargetIds = new Set(oldRelations.map(relation => relation.to))
    for (const relation of oldRelations) db.relops.deleteRel(relation.id)

    const newTargetIds = new Set()
    for (const citation of citations || []) {
        const citedProfileId = resolveCitationProfile(db, citation)
        newTargetIds.add(citedProfileId)
        const relation = new kg_interface.Rel(
            relationTypeId,
            `${citingProfileId}_cites_${citedProfileId}`,
            [],
            citingProfileId,
            citedProfileId,
        )
        db.relops.mergeRel(relation.toDb())
    }

    for (const oldTargetId of oldTargetIds) {
        if (!newTargetIds.has(oldTargetId)) deleteProfileIfOrphan(db, oldTargetId)
    }
}

function ensureArticleProfileRelation(db, articleId, profileId, role = "self") {
    const relationTypeId = articleType.ArticleRefEntry.instance.id
    const relationName = `${articleId}_refEntry_${profileId}`
    const existing = db.relops.queryRelByName(relationTypeId, relationName)
    if (existing) return existing.id

    const roleAttribute = new kg_interface.AttributeInstance(
        articleType.AttributeRefEntryRole.instance.id,
        role,
    )
    db.attrops.mergeAttr(roleAttribute.toDb())
    const relation = new kg_interface.Rel(
        relationTypeId,
        relationName,
        [roleAttribute.id],
        articleId,
        profileId,
    )
    db.relops.mergeRel(relation.toDb())
    return relation.id
}

/**
 * Register article management IPC handlers
 */
function registerArticleHandlers() {
    // Get all articles
    ipcMain.handle("article:getAll", async () => {
        try {
            return invokeDb((db) => {
                const articleTypeInstance = articleType.Article.instance
                const nodes = db.nodeops.queryNodesByType(articleTypeInstance.id)

                return nodes.map(node => {
                    // Get article attributes
                    const titleAttr = node.attributes[0] ? db.attrops.queryAttrById(node.attributes[0]) : null
                    const primaryRefAttr = node.attributes[1] ? db.attrops.queryAttrById(node.attributes[1]) : null
                    const pathAttr = node.attributes[2] ? db.attrops.queryAttrById(node.attributes[2]) : null

                    // Self profiles with their own citation lists
                    const references = getArticleProfilePayloads(db, node.id)

                    // Get entity tags
                    const tagType = articleType.ArticleTag.instance
                    const tagRels = db.relops.queryRelsByFromId(tagType.id, node.id)
                    const entityTags = tagRels.map(rel => rel.to)

                    // Get contributions
                    const contribType = articleType.ArticleContrib.instance
                    const contribRels = db.relops.queryRelsByFromId(contribType.id, node.id)
                    const contributions = contribRels.map(rel => rel.to)

                    return {
                        id: node.id,
                        artTitle: titleAttr?.value || '',
                        artPrimaryRefEntry: getPrimaryReferenceValue(primaryRefAttr),
                        artPath: pathAttr?.value || '',
                        references: references,
                        entityTags: entityTags,
                        contributions: contributions
                    }
                })
            })
        } catch (e) {
            console.error("Failed to get articles:", e)
            return []
        }
    })

    // Get article by ID
    ipcMain.handle("article:getById", async (_ev, id) => {
        try {
            return invokeDb((db) => {
                const node = db.nodeops.queryNodeById(id)
                if (!node) return null

                // Get article attributes
                const titleAttr = node.attributes[0] ? db.attrops.queryAttrById(node.attributes[0]) : null
                const primaryRefAttr = node.attributes[1] ? db.attrops.queryAttrById(node.attributes[1]) : null
                const pathAttr = node.attributes[2] ? db.attrops.queryAttrById(node.attributes[2]) : null

                // Self profiles with their own citation lists
                const references = getArticleProfilePayloads(db, node.id)

                // Get entity tags
                const tagType = articleType.ArticleTag.instance
                const tagRels = db.relops.queryRelsByFromId(tagType.id, node.id)
                const entityTags = tagRels.map(rel => rel.to)

                // Get contributions
                const contribType = articleType.ArticleContrib.instance
                const contribRels = db.relops.queryRelsByFromId(contribType.id, node.id)
                const contributions = contribRels.map(rel => rel.to)

                return {
                    id: node.id,
                    artTitle: titleAttr?.value || '',
                    artPrimaryRefEntry: getPrimaryReferenceValue(primaryRefAttr),
                    artPath: pathAttr?.value || '',
                    references: references,
                    entityTags: entityTags,
                    contributions: contributions
                }
            })
        } catch (e) {
            console.error("Failed to get article by ID:", e)
            return null
        }
    })

    // Add article
    ipcMain.handle("article:add", async (_ev, data) => {
        try {
            const { artTitle, artPath, artPrimaryRefEntry, references, entityTags, contributions } = data
            return invokeDb((db) => {
                db.dbops.begin()
                try {
                    const articleTypeInstance = articleType.Article.instance

                    // Create attribute instances for article
                    const titleAttr = new kg_interface.AttributeInstance(
                        articleType.AttributeArtTitle.instance.id,
                        artTitle || ""
                    )
                    const primaryRefAttr = new kg_interface.AttributeInstance(
                        articleType.AttributeArtPrimaryRefEntry.instance.id,
                        artPrimaryRefEntry !== null && artPrimaryRefEntry !== undefined ? artPrimaryRefEntry : -1
                    )
                    const pathAttr = new kg_interface.AttributeInstance(
                        articleType.AttributeArtPath.instance.id,
                        artPath || ""
                    )

                    // Store attributes
                    db.attrops.mergeAttr(titleAttr.toDb())
                    db.attrops.mergeAttr(primaryRefAttr.toDb())
                    db.attrops.mergeAttr(pathAttr.toDb())

                    // Create article node
                    const articleNode = new kg_interface.Node(
                        articleTypeInstance.id,
                        [titleAttr.id, primaryRefAttr.id, pathAttr.id],
                        artTitle
                    )
                    db.nodeops.mergeNode(articleNode.toDb())

                    // Create references
                    if (references && references.length > 0) {
                        const createdProfiles = []
                        for (const ref of references) {
                            const profile = resolveSelfProfile(db, ref)
                            ensureArticleProfileRelation(db, articleNode.id, profile.id, "self")
                            createdProfiles.push({ reference: ref, profileId: profile.id })
                        }

                        for (const { reference, profileId } of createdProfiles) {
                            if (Array.isArray(reference.citations)) {
                                syncProfileCitations(db, profileId, reference.citations)
                            }
                        }
                    }

                    // Create article-entity tag relations
                    if (entityTags && entityTags.length > 0) {
                        const tagType = articleType.ArticleTag.instance
                        for (const entityId of entityTags) {
                            const tagRel = new kg_interface.Rel(
                                tagType.id,
                                `${articleNode.id}_tag_${entityId}`,
                                [],
                                articleNode.id,
                                entityId
                            )
                            db.relops.mergeRel(tagRel.toDb())
                        }
                    }

                    // Create article-contribution relations
                    if (contributions && contributions.length > 0) {
                        const contribType = articleType.ArticleContrib.instance
                        for (const contribId of contributions) {
                            const contribRel = new kg_interface.Rel(
                                contribType.id,
                                `${articleNode.id}_contrib_${contribId}`,
                                [],
                                articleNode.id,
                                contribId
                            )
                            db.relops.mergeRel(contribRel.toDb())
                        }
                    }

                    db.dbops.commit()
                    return { success: true, id: articleNode.id }
                } catch (e) {
                    db.dbops.rollback()
                    throw e
                }
            })
        } catch (e) {
            console.error("Failed to add article:", e)
            return { success: false, error: e.message }
        }
    })

    // Update article
    ipcMain.handle("article:update", async (_ev, data) => {
        try {
            const { id, artTitle, artPath, artPrimaryRefEntry, references, entityTags, contributions } = data
            return invokeDb((db) => {
                db.dbops.begin()
                try {
                    const existingNode = db.nodeops.queryNodeById(id)
                    if (!existingNode) {
                        throw new Error("Article not found")
                    }

                    // Delete old attributes
                    for (const attrId of existingNode.attributes) {
                        db.attrops.deleteAttr(attrId)
                    }

                    // Create new attribute instances
                    const titleAttr = new kg_interface.AttributeInstance(
                        articleType.AttributeArtTitle.instance.id,
                        artTitle || ""
                    )
                    const primaryRefAttr = new kg_interface.AttributeInstance(
                        articleType.AttributeArtPrimaryRefEntry.instance.id,
                        artPrimaryRefEntry !== null && artPrimaryRefEntry !== undefined ? artPrimaryRefEntry : -1
                    )
                    const pathAttr = new kg_interface.AttributeInstance(
                        articleType.AttributeArtPath.instance.id,
                        artPath || ""
                    )

                    // Store new attributes
                    db.attrops.mergeAttr(titleAttr.toDb())
                    db.attrops.mergeAttr(primaryRefAttr.toDb())
                    db.attrops.mergeAttr(pathAttr.toDb())

                    // Update article node
                    const updatedNode = new kg_interface.Node(
                        existingNode.type,
                        [titleAttr.id, primaryRefAttr.id, pathAttr.id],
                        artTitle
                    )
                    const updatedNodeData = updatedNode.toDb()
                    updatedNodeData.id = id
                    db.nodeops.mergeNode(updatedNodeData)

                    // Replace self profiles and their citation lists. Reference
                    // nodes are preserved whenever the client sends their id or
                    // profileId so citations from other profiles are not lost.
                    const oldSelfProfiles = getArticleSelfProfiles(db, id)
                    const oldSelfProfileIds = new Set(
                        oldSelfProfiles.map(({ profile }) => profile.id),
                    )
                    const keptProfileIds = new Set()
                    const incomingProfiles = []

                    for (const ref of references || []) {
                        let existingProfileId = null
                        if (ref.id && oldSelfProfileIds.has(ref.id)) {
                            existingProfileId = ref.id
                        } else if (ref.id) {
                            const node = db.nodeops.queryNodeById(ref.id)
                            if (node && node.type === articleType.Reference.instance.id) {
                                existingProfileId = node.id
                            }
                        }
                        if (!existingProfileId && ref.profileId) {
                            const node = findReferenceByProfileId(db, ref.profileId)
                            if (node) existingProfileId = node.id
                        }

                        const profile = existingProfileId
                            ? updateReferenceProfile(db, existingProfileId, ref)
                            : createReferenceProfile(db, ref)
                        ensureArticleProfileRelation(db, id, profile.id, "self")
                        keptProfileIds.add(profile.id)
                        incomingProfiles.push({ reference: ref, profileId: profile.id })
                    }

                    for (const { relation, profile } of oldSelfProfiles) {
                        if (keptProfileIds.has(profile.id)) continue
                        deleteRelationWithAttributes(db, relation)
                        deleteProfileIfOrphan(db, profile.id)
                    }

                    for (const { reference, profileId } of incomingProfiles) {
                        if (Array.isArray(reference.citations)) {
                            syncProfileCitations(db, profileId, reference.citations)
                        }
                    }

                    // Delete old entity tag relations
                    const tagType = articleType.ArticleTag.instance
                    db.relops.deleteRelsByFromId(tagType.id, id)

                    // Create new entity tag relations
                    if (entityTags && entityTags.length > 0) {
                        for (const entityId of entityTags) {
                            const tagRel = new kg_interface.Rel(
                                tagType.id,
                                `${id}_tag_${entityId}`,
                                [],
                                id,
                                entityId
                            )
                            db.relops.mergeRel(tagRel.toDb())
                        }
                    }

                    // Delete old contribution relations
                    const contribType = articleType.ArticleContrib.instance
                    db.relops.deleteRelsByFromId(contribType.id, id)

                    // Create new contribution relations
                    if (contributions && contributions.length > 0) {
                        for (const contribId of contributions) {
                            const contribRel = new kg_interface.Rel(
                                contribType.id,
                                `${id}_contrib_${contribId}`,
                                [],
                                id,
                                contribId
                            )
                            db.relops.mergeRel(contribRel.toDb())
                        }
                    }

                    db.dbops.commit()
                    return { success: true, id: id }
                } catch (e) {
                    db.dbops.rollback()
                    throw e
                }
            })
        } catch (e) {
            console.error("Failed to update article:", e)
            return { success: false, error: e.message }
        }
    })

    // Delete article
    registerIpcHandler("article:delete", async (_ev, id) => {
        try {
            return invokeDb((db) => {
                db.dbops.begin()
                try {
                    // Remove self-profile links, then clean up profiles that are
                    // no longer referenced (profiles cited by other works remain).
                    const selfProfiles = getArticleSelfProfiles(db, id)
                    for (const { relation, profile } of selfProfiles) {
                        deleteRelationWithAttributes(db, relation)
                        deleteProfileIfOrphan(db, profile.id)
                    }

                    // Defensive cleanup for legacy ArticleRefEntry relations that
                    // were not converted into ProfileCitation relations.
                    const refEntryType = articleType.ArticleRefEntry.instance
                    const remainingRefRels = db.relops.queryRelsByFromId(refEntryType.id, id)
                    for (const relation of remainingRefRels) {
                        const profileId = relation.to
                        deleteRelationWithAttributes(db, relation)
                        deleteProfileIfOrphan(db, profileId)
                    }

                    // Delete entity tag relations
                    const tagType = articleType.ArticleTag.instance
                    db.relops.deleteRelsByFromId(tagType.id, id)

                    // Delete contribution relations
                    const contribType = articleType.ArticleContrib.instance
                    db.relops.deleteRelsByFromId(contribType.id, id)

                    // Delete article node and its attributes
                    const node = db.nodeops.queryNodeById(id)
                    if (node) {
                        for (const attrId of node.attributes) {
                            db.attrops.deleteAttr(attrId)
                        }
                    }
                    db.nodeops.deleteNode(id)

                    db.dbops.commit()
                    return { success: true }
                } catch (e) {
                    db.dbops.rollback()
                    throw e
                }
            })
        } catch (e) {
            console.error("Failed to delete article:", e)
            return { success: false, error: e.message }
        }
    })
}

module.exports = {
    registerArticleHandlers,
    queryAttributeByType,
    getRelationAttributeValue,
    buildReferenceAttributeInstances,
    getReferencePayload,
    getProfileCitations,
    getArticleSelfProfiles,
    getArticleProfilePayloads,
    deleteProfileRecord,
    deleteSignatureRecord,
}
