const path = require("node:path")
const {
    SECTIONS,
    ENTITY_KINDS,
    GENERAL_RELATION_SINGLE,
    GENERAL_RELATION_LISTS,
    hasOwn,
    refId,
    getDbStateVersion,
    getAttrValue,
    lookupMappedNode,
    rememberRecord,
    applyRecordMetadata,
    rememberRelationProvenance,
    deleteRelMeta,
    findReferenceNodeByProfileId,
    countCurrentData,
    clearKnowledgeData,
    articleType,
    signatureType,
    subjectType,
    evolutionType,
    kg_interface,
    sha256,
} = require("./common.cjs")
const { signatureKey } = require("../../kg/identity.cjs")
const { buildLibraryTargets } = require("./library.cjs")
const {
    DatasetError,
    parseDatasetText,
    validateDataset,
} = require("./validate.cjs")

const evoAttributes = evolutionType.evoAttributes
const evoConcepts = evolutionType.evoConcepts
const evoRels = evolutionType.evoInstanceRel

function fail(pathValue, message) {
    const error = new Error(message)
    error.path = pathValue
    throw error
}

function pickString(record, field, oldValue, fallback = "") {
    if (hasOwn(record, field)) {
        const value = record[field]
        return value === null || value === undefined ? fallback : value
    }
    return oldValue === undefined || oldValue === null ? fallback : oldValue
}

function pickNumeric(record, field, oldValue, fallback = -1) {
    if (hasOwn(record, field)) {
        const value = record[field]
        return value === null || value === undefined ? fallback : value
    }
    if (oldValue === undefined || oldValue === null) return fallback
    if (typeof oldValue === "string" && oldValue.trim() !== "" && Number.isFinite(Number(oldValue))) {
        return Number(oldValue)
    }
    return oldValue
}

function resolveNodePath(value, sourceFile) {
    if (!value || typeof value !== "string") return value ?? ""
    if (!sourceFile || path.isAbsolute(value)) return value
    return path.resolve(path.dirname(sourceFile), value)
}

function deleteRelationWithAttributes(db, relation) {
    for (const attributeId of relation.attributes || []) {
        db.attrops.deleteAttr(attributeId)
    }
    deleteRelMeta(db, relation.id)
    db.relops.deleteRel(relation.id)
}

function deleteRelations(db, typeId, fromId) {
    for (const relation of db.relops.queryRelsByFromId(typeId, fromId)) {
        deleteRelationWithAttributes(db, relation)
    }
}

function createRelation(db, { typeId, name, fromId, toId, attrIds = [], ref }) {
    const relation = new kg_interface.Rel(typeId, name, attrIds, fromId, toId)
    db.relops.mergeRel(relation.toDb())
    if (ref !== undefined) rememberRelationProvenance(db, relation.id, ref)
    return relation.id
}

function saveNode(db, { typeId, name, specs, existingNode }) {
    if (typeof name !== "string" || !name.trim()) {
        throw new Error("Node name must not be empty")
    }
    const collision = db.nodeops.queryNodeByName(typeId, name)
    if (collision && (!existingNode || collision.id !== existingNode.id)) {
        throw new Error(`Node name collision: "${name}" already exists for this type`)
    }
    if (existingNode) {
        for (const attributeId of existingNode.attributes) {
            db.attrops.deleteAttr(attributeId)
        }
    }
    const attributeIds = specs.map(spec => {
        const attribute = new kg_interface.AttributeInstance(spec.typeId, spec.value)
        db.attrops.mergeAttr(attribute.toDb())
        return attribute.id
    })
    const node = new kg_interface.Node(typeId, attributeIds, name)
    const nodeData = node.toDb()
    if (existingNode) nodeData.id = existingNode.id
    db.nodeops.mergeNode(nodeData)
    return nodeData.id
}

function setSingleAttributeValue(db, nodeId, typeId, value) {
    const node = db.nodeops.queryNodeById(nodeId)
    if (!node) return
    let attribute = null
    for (const attributeId of node.attributes) {
        const candidate = db.attrops.queryAttrById(attributeId)
        if (candidate && candidate.type === typeId) {
            attribute = candidate
            break
        }
    }
    if (attribute) {
        const next = new kg_interface.AttributeInstance(typeId, value)
        const data = next.toDb()
        data.id = attribute.id
        db.attrops.mergeAttr(data)
    } else {
        const next = new kg_interface.AttributeInstance(typeId, value)
        db.attrops.mergeAttr(next.toDb())
        node.attributes.push(next.id)
        db.nodeops.mergeNode(node.toDb())
    }
}

function replaceRelationList(db, {
    typeId,
    fromId,
    refs,
    targetMap,
    relationName,
    path: pathValue,
}) {
    deleteRelations(db, typeId, fromId)
    for (const ref of refs) {
        const target = targetMap.get(refId(ref))
        if (!target) fail(pathValue, `Cannot resolve reference "${refId(ref)}"`)
        createRelation(db, {
            typeId,
            name: relationName(target),
            fromId,
            toId: target,
            ref,
        })
    }
}

function replaceSingleRelation(db, {
    typeId,
    fromId,
    value,
    targetMap,
    relationName,
    path: pathValue,
}) {
    deleteRelations(db, typeId, fromId)
    if (value === null || value === undefined) return
    const target = targetMap.get(refId(value))
    if (!target) fail(pathValue, `Cannot resolve reference "${refId(value)}"`)
    createRelation(db, {
        typeId,
        name: relationName(target),
        fromId,
        toId: target,
        ref: value,
    })
}

function ensureSignatureRelation(db, {
    nodeId,
    typeId,
    targetId,
    relationName,
    ref,
    fieldPresent,
}) {
    if (fieldPresent) {
        deleteRelations(db, typeId, nodeId)
        if (targetId) {
            createRelation(db, {
                typeId,
                name: relationName(targetId),
                fromId: nodeId,
                toId: targetId,
                ref,
            })
        }
        return
    }
    if (!targetId) return
    const existing = db.relops.queryRelsByFromId(typeId, nodeId)
    if (existing.length === 0) {
        createRelation(db, {
            typeId,
            name: relationName(targetId),
            fromId: nodeId,
            toId: targetId,
        })
    }
}

/**
 * Merge-mode references may point at existing library records by their export
 * / catalog ids. Seed the maps with those targets; file records processed
 * afterwards overwrite entries with the same id, so the file always wins.
 */
function populateMapsFromLibrary(db, maps, libraryTargets) {
    if (!libraryTargets) return
    const evoEntityTypeId = evoConcepts.EvoEntity.instance.id
    for (const target of libraryTargets.values()) {
        const id = target.recordId
        if (target.section === "domains") {
            maps.domains.set(id, target.nodeId)
        } else if (target.section === "authors") {
            maps.authors.set(id, target.nodeId)
        } else if (target.section === "affiliations") {
            maps.affiliations.set(id, target.nodeId)
        } else if (target.section === "signatures") {
            maps.signatures.set(id, target.nodeId)
        } else if (target.section === "profiles") {
            maps.profiles.set(id, target.nodeId)
        } else if (target.section === "articles") {
            maps.articles.set(id, target.nodeId)
        } else if (target.section === "entities") {
            if (target.kind === "entity") {
                maps.entityEvo.set(id, target.nodeId)
                if (target.record?.name) {
                    maps.evoEntityByName.set(target.record.name, target.nodeId)
                }
            } else {
                maps.entityConcrete.set(id, target.nodeId)
                let evoNodeId = target.evoNodeId || null
                if (!evoNodeId && target.record?.name) {
                    evoNodeId = db.nodeops.queryNodeByName(
                        evoEntityTypeId,
                        target.record.name,
                    )?.id || null
                }
                if (evoNodeId) {
                    maps.entityEvo.set(id, evoNodeId)
                    if (target.record?.name) {
                        maps.evoEntityByName.set(target.record.name, evoNodeId)
                    }
                }
            }
        }
    }
}

/**
 * A merge can add a parent link from a file affiliation into an existing
 * library chain. Validation sees the file-only graph, so re-check the actual
 * post-merge chains here (starting from every file affiliation node).
 */
function assertAffiliationHierarchyAcyclic(db, sections, maps) {
    const relationType = signatureType.AffiliationBelongTo.instance.id
    for (const record of sections.affiliations) {
        let current = maps.affiliations.get(record.id)
        const seen = new Set()
        while (current) {
            if (seen.has(current)) {
                fail("affiliations", "Affiliation hierarchy contains a cycle")
            }
            seen.add(current)
            const relation = db.relops.queryRelsByFromId(relationType, current)[0]
            current = relation ? relation.to : null
        }
    }
}

function applyValidatedDataset(db, validated, options = {}) {
    const {
        mode = "merge",
        sourceFile = null,
        dryRun = false,
        libraryTargets = null,
    } = options
    if (!["merge", "replace"].includes(mode)) {
        throw new DatasetError([{ path: "mode", message: 'mode must be "merge" or "replace"' }])
    }

    const sections = validated.sections
    const counts = {}
    for (const section of SECTIONS) {
        counts[section] = {
            total: sections[section].length,
            created: 0,
            updated: 0,
        }
    }

    const effectiveLibraryTargets = mode === "merge"
        ? (libraryTargets !== null && libraryTargets !== undefined
            ? libraryTargets
            : buildLibraryTargets(db))
        : null

    const current = countCurrentData(db)
    let after = null
    let summary = null

    db.dbops.begin()
    try {
        if (mode === "replace") {
            clearKnowledgeData(db)
        }

        const maps = {
            domains: new Map(),
            authors: new Map(),
            affiliations: new Map(),
            signatures: new Map(),
            profiles: new Map(),
            articles: new Map(),
            entityEvo: new Map(),
            entityConcrete: new Map(),
            evoEntityByName: new Map(),
        }
        populateMapsFromLibrary(db, maps, effectiveLibraryTargets)

        // ------------------------------------------------------------------
        // Domain, author and affiliation nodes
        // ------------------------------------------------------------------
        sections.domains.forEach((record, index) => {
            const pathValue = `domains[${index}]`
            const typeId = record.level === "main"
                ? subjectType.Subject.instance.id
                : subjectType.SubSubject.instance.id
            let node = lookupMappedNode(db, "domain", record.id)
            if (node && node.type !== typeId) {
                fail(pathValue, `Record mapping for "${record.id}" points to a node of a different type`)
            }
            if (!node) node = db.nodeops.queryNodeByName(typeId, record.name)
            const created = !node
            const oldDescription = node
                ? getAttrValue(db, node, subjectType.AttributeSubjectDesc.instance.id)
                : undefined
            const description = pickString(record, "description", oldDescription, "")
            const nodeId = saveNode(db, {
                typeId,
                name: record.name,
                specs: [
                    { typeId: subjectType.AttributeSubjectName.instance.id, value: record.name },
                    { typeId: subjectType.AttributeSubjectDesc.instance.id, value: description },
                ],
                existingNode: node,
            })
            rememberRecord(db, "domain", record.id, nodeId)
            maps.domains.set(record.id, nodeId)
            applyRecordMetadata(db, nodeId, record)
            counts.domains[created ? "created" : "updated"] += 1
        })

        sections.authors.forEach((record, index) => {
            const pathValue = `authors[${index}]`
            let node = lookupMappedNode(db, "author", record.id)
            if (node && node.type !== signatureType.Author.instance.id) {
                fail(pathValue, `Record mapping for "${record.id}" points to a node of a different type`)
            }
            if (!node) node = db.nodeops.queryNodeByName(signatureType.Author.instance.id, record.name)
            const created = !node
            const nodeId = saveNode(db, {
                typeId: signatureType.Author.instance.id,
                name: record.name,
                specs: [
                    { typeId: signatureType.AttributeSigName.instance.id, value: record.name },
                ],
                existingNode: node,
            })
            rememberRecord(db, "author", record.id, nodeId)
            maps.authors.set(record.id, nodeId)
            applyRecordMetadata(db, nodeId, record)
            counts.authors[created ? "created" : "updated"] += 1
        })

        sections.affiliations.forEach((record, index) => {
            const pathValue = `affiliations[${index}]`
            let node = lookupMappedNode(db, "affiliation", record.id)
            if (node && node.type !== signatureType.Affiliation.instance.id) {
                fail(pathValue, `Record mapping for "${record.id}" points to a node of a different type`)
            }
            if (!node) node = db.nodeops.queryNodeByName(signatureType.Affiliation.instance.id, record.name)
            const created = !node
            const nodeId = saveNode(db, {
                typeId: signatureType.Affiliation.instance.id,
                name: record.name,
                specs: [
                    { typeId: signatureType.AttributeSigName.instance.id, value: record.name },
                ],
                existingNode: node,
            })
            rememberRecord(db, "affiliation", record.id, nodeId)
            maps.affiliations.set(record.id, nodeId)
            applyRecordMetadata(db, nodeId, record)
            counts.affiliations[created ? "created" : "updated"] += 1
        })

        // ------------------------------------------------------------------
        // Signatures (canonical reusable nodes)
        // ------------------------------------------------------------------
        sections.signatures.forEach((record, index) => {
            const pathValue = `signatures[${index}]`
            const mappedNode = lookupMappedNode(db, "signature", record.id)
            if (mappedNode && mappedNode.type !== signatureType.Signature.instance.id) {
                fail(pathValue, `Record mapping for "${record.id}" points to a node of a different type`)
            }
            const authorFieldPresent = hasOwn(record, "author")
            const affiliationFieldPresent = hasOwn(record, "affiliation")

            const existingAuthorRel = mappedNode
                ? db.relops.queryRelsByFromId(signatureType.SignatureAuthor.instance.id, mappedNode.id)[0]
                : null
            const existingAffiliationRel = mappedNode
                ? db.relops.queryRelsByFromId(signatureType.SignatureAffiliation.instance.id, mappedNode.id)[0]
                : null
            const existingName = mappedNode
                ? getAttrValue(db, mappedNode, signatureType.AttributeSigName.instance.id)
                : undefined

            const desiredAuthorId = authorFieldPresent
                ? (record.author === null ? null : maps.authors.get(refId(record.author)))
                : (existingAuthorRel?.to || null)
            const desiredAffiliationId = affiliationFieldPresent
                ? (record.affiliation === null ? null : maps.affiliations.get(refId(record.affiliation)))
                : (existingAffiliationRel?.to || null)
            if (authorFieldPresent && record.author !== null && !desiredAuthorId) {
                fail(`${pathValue}.author`, `Cannot resolve author reference "${refId(record.author)}"`)
            }
            if (affiliationFieldPresent && record.affiliation !== null && !desiredAffiliationId) {
                fail(
                    `${pathValue}.affiliation`,
                    `Cannot resolve affiliation reference "${refId(record.affiliation)}"`,
                )
            }

            const providedName = hasOwn(record, "name")
                && typeof record.name === "string"
                && record.name.trim()
                ? record.name
                : null
            let desiredName = providedName
            if (!desiredName && authorFieldPresent && desiredAuthorId) {
                desiredName = db.nodeops.queryNodeById(desiredAuthorId)?.name || null
            }
            if (!desiredName && mappedNode) desiredName = existingName || null
            if (!desiredName && desiredAuthorId) {
                desiredName = db.nodeops.queryNodeById(desiredAuthorId)?.name || null
            }

            let nodeName
            let existingNode
            if (desiredAuthorId && desiredName) {
                nodeName = signatureKey({
                    authorId: desiredAuthorId,
                    name: desiredName,
                    affiliationId: desiredAffiliationId || null,
                })
                existingNode = db.nodeops.queryNodeByName(signatureType.Signature.instance.id, nodeName)
            } else if (mappedNode) {
                nodeName = mappedNode.name
                existingNode = mappedNode
            } else {
                nodeName = `sig_import_${sha256(`signature:${record.id}`)}`
                existingNode = db.nodeops.queryNodeByName(signatureType.Signature.instance.id, nodeName)
            }
            const created = !existingNode
            const finalName = desiredName
                || (existingNode
                    ? getAttrValue(db, existingNode, signatureType.AttributeSigName.instance.id)
                    : null)
                || nodeName
            const nodeId = saveNode(db, {
                typeId: signatureType.Signature.instance.id,
                name: nodeName,
                specs: [
                    { typeId: signatureType.AttributeSigName.instance.id, value: finalName },
                ],
                existingNode,
            })

            ensureSignatureRelation(db, {
                nodeId,
                typeId: signatureType.SignatureAuthor.instance.id,
                targetId: desiredAuthorId,
                relationName: targetId => `${nodeId}_author_${targetId}`,
                ref: authorFieldPresent ? record.author : undefined,
                fieldPresent: authorFieldPresent,
            })
            ensureSignatureRelation(db, {
                nodeId,
                typeId: signatureType.SignatureAffiliation.instance.id,
                targetId: desiredAffiliationId,
                relationName: targetId => `${nodeId}_affiliation_${targetId}`,
                ref: affiliationFieldPresent ? record.affiliation : undefined,
                fieldPresent: affiliationFieldPresent,
            })

            rememberRecord(db, "signature", record.id, nodeId)
            maps.signatures.set(record.id, nodeId)
            applyRecordMetadata(db, nodeId, record)
            counts.signatures[created ? "created" : "updated"] += 1
        })

        // ------------------------------------------------------------------
        // Entity records and shared EvoEntity nodes
        // ------------------------------------------------------------------
        const evoEntityCreatedByName = new Map()
        for (const record of sections.entities) {
            if (maps.evoEntityByName.has(record.name)) continue
            let evoNode = db.nodeops.queryNodeByName(
                evoConcepts.EvoEntity.instance.id,
                record.name,
            )
            let created = false
            if (!evoNode) {
                const nodeId = saveNode(db, {
                    typeId: evoConcepts.EvoEntity.instance.id,
                    name: record.name,
                    specs: [
                        { typeId: evoAttributes.AttributeEvoName.instance.id, value: record.name },
                    ],
                    existingNode: null,
                })
                evoNode = db.nodeops.queryNodeById(nodeId)
                created = true
            }
            maps.evoEntityByName.set(record.name, evoNode.id)
            evoEntityCreatedByName.set(record.name, created)
        }

        sections.entities.forEach((record, index) => {
            if (record.kind === "entity") return
            const pathValue = `entities[${index}]`
            const metadata = ENTITY_KINDS[record.kind]
            let node = lookupMappedNode(db, record.kind, record.id)
            if (node && node.type !== metadata.type.id) {
                fail(pathValue, `Record mapping for "${record.id}" points to a node of a different type`)
            }
            if (!node) node = db.nodeops.queryNodeByName(metadata.type.id, record.name)
            const created = !node
            const oldDescription = node
                ? getAttrValue(db, node, evoAttributes.AttributeEvoDesc.instance.id)
                : undefined
            const description = pickString(record, "description", oldDescription, "")
            const specs = [
                { typeId: evoAttributes.AttributeEvoName.instance.id, value: record.name },
                { typeId: evoAttributes.AttributeEvoDesc.instance.id, value: description },
            ]
            if (record.kind === "improvement") {
                const oldMetric = node
                    ? getAttrValue(db, node, evoAttributes.AttributeEvoMetric.instance.id)
                    : undefined
                const oldResultString = node
                    ? getAttrValue(db, node, evoAttributes.AttributeEvoMetricResultString.instance.id)
                    : undefined
                const oldResultNumber = node
                    ? getAttrValue(db, node, evoAttributes.AttributeEvoMetricResultNumber.instance.id)
                    : undefined
                specs.push(
                    {
                        typeId: evoAttributes.AttributeEvoMetric.instance.id,
                        value: pickString(record, "metric", oldMetric, ""),
                    },
                    {
                        typeId: evoAttributes.AttributeEvoMetricResultString.instance.id,
                        value: pickString(record, "metricResultString", oldResultString, ""),
                    },
                    {
                        typeId: evoAttributes.AttributeEvoMetricResultNumber.instance.id,
                        value: pickNumeric(record, "metricResultNumber", oldResultNumber, -1),
                    },
                )
            }
            const nodeId = saveNode(db, {
                typeId: metadata.type.id,
                name: record.name,
                specs,
                existingNode: node,
            })
            rememberRecord(db, record.kind, record.id, nodeId)
            maps.entityConcrete.set(record.id, nodeId)
            maps.entityEvo.set(record.id, maps.evoEntityByName.get(record.name))
            applyRecordMetadata(db, nodeId, record)
            counts.entities[created ? "created" : "updated"] += 1
        })

        sections.entities.forEach((record, index) => {
            if (record.kind !== "entity") return
            const pathValue = `entities[${index}]`
            const evoNodeId = maps.evoEntityByName.get(record.name)
            if (!evoNodeId) fail(pathValue, `Cannot create shared EvoEntity for "${record.name}"`)
            const evoNode = db.nodeops.queryNodeById(evoNodeId)
            const oldDescription = getAttrValue(
                db,
                evoNode,
                evoAttributes.AttributeEvoDesc.instance.id,
            )
            const descriptionPresent = hasOwn(record, "description")
            const description = pickString(record, "description", oldDescription, "")
            const specs = [
                { typeId: evoAttributes.AttributeEvoName.instance.id, value: record.name },
            ]
            if (descriptionPresent || oldDescription !== undefined) {
                specs.push({
                    typeId: evoAttributes.AttributeEvoDesc.instance.id,
                    value: description,
                })
            }
            const nodeId = saveNode(db, {
                typeId: evoConcepts.EvoEntity.instance.id,
                name: record.name,
                specs,
                existingNode: evoNode,
            })
            rememberRecord(db, "entity", record.id, nodeId)
            maps.entityEvo.set(record.id, nodeId)
            applyRecordMetadata(db, nodeId, record)
            const created = evoEntityCreatedByName.get(record.name) === true
            counts.entities[created ? "created" : "updated"] += 1
        })

        // ------------------------------------------------------------------
        // Profile nodes
        // ------------------------------------------------------------------
        sections.profiles.forEach((record, index) => {
            const pathValue = `profiles[${index}]`
            const profileId = record.id
            let node = findReferenceNodeByProfileId(db, profileId)
            if (!node) {
                const candidateName = `profile_${profileId}`
                const candidate = db.nodeops.queryNodeByName(
                    articleType.Reference.instance.id,
                    candidateName,
                )
                if (candidate) {
                    let candidateProfileId = null
                    for (const attributeId of candidate.attributes) {
                        const attribute = db.attrops.queryAttrById(attributeId)
                        if (
                            attribute
                            && attribute.type === articleType.AttributeRefProfileId.instance.id
                        ) {
                            candidateProfileId = attribute.value
                            break
                        }
                    }
                    if (candidateProfileId === null || String(candidateProfileId) === profileId) {
                        node = candidate
                    } else {
                        fail(
                            pathValue,
                            `Cannot create profile "${profileId}": profile node name is already used by "${candidateProfileId}"`,
                        )
                    }
                }
            }
            const created = !node
            const old = {
                refNo: node ? getAttrValue(db, node, articleType.AttributeRefNo.instance.id) : undefined,
                index: node ? getAttrValue(db, node, articleType.AttributeRefIndex.instance.id) : undefined,
                title: node ? getAttrValue(db, node, articleType.AttributeRefTitle.instance.id) : undefined,
                publication: node ? getAttrValue(db, node, articleType.AttributeRefPublication.instance.id) : undefined,
                year: node ? getAttrValue(db, node, articleType.AttributeRefYear.instance.id) : undefined,
                volume: node ? getAttrValue(db, node, articleType.AttributeRefVolume.instance.id) : undefined,
                issue: node ? getAttrValue(db, node, articleType.AttributeRefIssue.instance.id) : undefined,
                startPage: node ? getAttrValue(db, node, articleType.AttributeRefStartPage.instance.id) : undefined,
                endPage: node ? getAttrValue(db, node, articleType.AttributeRefEndPage.instance.id) : undefined,
                doi: node ? getAttrValue(db, node, articleType.AttributeRefDoi.instance.id) : undefined,
                abstract: node ? getAttrValue(db, node, articleType.AttributeRefAbstract.instance.id) : undefined,
            }
            const refNo = old.refNo !== undefined && old.refNo !== null ? old.refNo : 0
            const specs = [
                { typeId: articleType.AttributeRefNo.instance.id, value: refNo },
                {
                    typeId: articleType.AttributeRefIndex.instance.id,
                    value: pickString(record, "index", old.index, ""),
                },
                {
                    typeId: articleType.AttributeRefTitle.instance.id,
                    value: pickString(record, "title", old.title, ""),
                },
                {
                    typeId: articleType.AttributeRefPublication.instance.id,
                    value: pickString(record, "publication", old.publication, ""),
                },
                {
                    typeId: articleType.AttributeRefYear.instance.id,
                    value: pickNumeric(record, "year", old.year, -1),
                },
                {
                    typeId: articleType.AttributeRefVolume.instance.id,
                    value: pickNumeric(record, "volume", old.volume, -1),
                },
                {
                    typeId: articleType.AttributeRefIssue.instance.id,
                    value: pickNumeric(record, "issue", old.issue, -1),
                },
                {
                    typeId: articleType.AttributeRefStartPage.instance.id,
                    value: pickNumeric(record, "startPage", old.startPage, -1),
                },
                {
                    typeId: articleType.AttributeRefEndPage.instance.id,
                    value: pickNumeric(record, "endPage", old.endPage, -1),
                },
                {
                    typeId: articleType.AttributeRefDoi.instance.id,
                    value: pickString(record, "doi", old.doi, ""),
                },
                {
                    typeId: articleType.AttributeRefAbstract.instance.id,
                    value: pickString(record, "abstract", old.abstract, ""),
                },
                {
                    typeId: articleType.AttributeRefProfileId.instance.id,
                    value: profileId,
                },
            ]
            const nodeId = saveNode(db, {
                typeId: articleType.Reference.instance.id,
                name: node ? node.name : `profile_${profileId}`,
                specs,
                existingNode: node,
            })
            maps.profiles.set(record.id, nodeId)
            applyRecordMetadata(db, nodeId, record)
            counts.profiles[created ? "created" : "updated"] += 1
        })

        // ------------------------------------------------------------------
        // Article nodes, self-profile relations and primary-profile plan
        // ------------------------------------------------------------------
        const articlePlans = []
        sections.articles.forEach((record, index) => {
            const pathValue = `articles[${index}]`
            let node = lookupMappedNode(db, "article", record.id)
            if (node && node.type !== articleType.Article.instance.id) {
                fail(pathValue, `Record mapping for "${record.id}" points to a node of a different type`)
            }
            if (!node) node = db.nodeops.queryNodeByName(articleType.Article.instance.id, record.title)
            const created = !node

            const oldPrimaryValue = node
                ? getAttrValue(db, node, articleType.AttributeArtPrimaryRefEntry.instance.id)
                : undefined
            const oldPathValue = node
                ? getAttrValue(db, node, articleType.AttributeArtPath.instance.id)
                : undefined
            let oldPrimaryProfileNodeId = null
            if (node) {
                const selfRelations = db.relops.queryRelsByFromId(
                    articleType.ArticleRefEntry.instance.id,
                    node.id,
                ).filter(relation => {
                    const role = getAttrValue(
                        db,
                        { attributes: relation.attributes },
                        articleType.AttributeRefEntryRole.instance.id,
                    )
                    return role === null || role === undefined || role === "self"
                })
                for (const relation of selfRelations) {
                    const profileNode = db.nodeops.queryNodeById(relation.to)
                    if (!profileNode) continue
                    const refNo = getAttrValue(db, profileNode, articleType.AttributeRefNo.instance.id)
                    if (Number(refNo) === Number(oldPrimaryValue)) {
                        oldPrimaryProfileNodeId = profileNode.id
                        break
                    }
                }
            }

            const pathValueField = hasOwn(record, "path")
                ? resolveNodePath(record.path, sourceFile)
                : resolveNodePath(oldPathValue ?? "", sourceFile)

            const profilesFieldPresent = hasOwn(record, "profiles")
            let profileEntries = []
            let primaryProfileNodeId = null
            let primaryIndex = oldPrimaryValue !== undefined && oldPrimaryValue !== null
                ? Number(oldPrimaryValue)
                : -1

            if (profilesFieldPresent) {
                const rawProfiles = record.profiles === null ? [] : record.profiles
                profileEntries = rawProfiles.map(ref => {
                    const profileNodeId = maps.profiles.get(refId(ref))
                    if (!profileNodeId) fail(`${pathValue}.profiles`, `Cannot resolve profile "${refId(ref)}"`)
                    return { ref, profileNodeId }
                })
                if (hasOwn(record, "primaryProfile")) {
                    primaryProfileNodeId = maps.profiles.get(record.primaryProfile)
                    primaryIndex = profileEntries.findIndex(
                        entry => entry.profileNodeId === primaryProfileNodeId,
                    )
                    if (primaryIndex < 0) {
                        fail(
                            `${pathValue}.primaryProfile`,
                            "primaryProfile is not in the article's profiles list",
                        )
                    }
                } else if (
                    oldPrimaryProfileNodeId
                    && profileEntries.some(entry => entry.profileNodeId === oldPrimaryProfileNodeId)
                ) {
                    primaryProfileNodeId = oldPrimaryProfileNodeId
                    primaryIndex = profileEntries.findIndex(
                        entry => entry.profileNodeId === oldPrimaryProfileNodeId,
                    )
                } else if (profileEntries.length > 0) {
                    primaryProfileNodeId = profileEntries[0].profileNodeId
                    primaryIndex = 0
                } else {
                    primaryProfileNodeId = null
                    primaryIndex = -1
                }
            }

            const nodeId = saveNode(db, {
                typeId: articleType.Article.instance.id,
                name: record.title,
                specs: [
                    { typeId: articleType.AttributeArtTitle.instance.id, value: record.title },
                    {
                        typeId: articleType.AttributeArtPrimaryRefEntry.instance.id,
                        value: primaryIndex,
                    },
                    { typeId: articleType.AttributeArtPath.instance.id, value: pathValueField || "" },
                ],
                existingNode: node,
            })
            rememberRecord(db, "article", record.id, nodeId)
            maps.articles.set(record.id, nodeId)
            applyRecordMetadata(db, nodeId, record)
            counts.articles[created ? "created" : "updated"] += 1

            if (profilesFieldPresent) {
                deleteRelations(db, articleType.ArticleRefEntry.instance.id, nodeId)
                profileEntries.forEach((entry, profileIndex) => {
                    setSingleAttributeValue(
                        db,
                        entry.profileNodeId,
                        articleType.AttributeRefNo.instance.id,
                        profileIndex,
                    )
                    const roleAttribute = new kg_interface.AttributeInstance(
                        articleType.AttributeRefEntryRole.instance.id,
                        "self",
                    )
                    db.attrops.mergeAttr(roleAttribute.toDb())
                    createRelation(db, {
                        typeId: articleType.ArticleRefEntry.instance.id,
                        name: `${nodeId}_refEntry_${entry.profileNodeId}`,
                        fromId: nodeId,
                        toId: entry.profileNodeId,
                        attrIds: [roleAttribute.id],
                        ref: entry.ref,
                    })
                })
                articlePlans.push({
                    articleNodeId: nodeId,
                    primaryProfileNodeId,
                })
            }
        })

        // Finalize article primaryProfile after all profile refNo values settle.
        for (const plan of articlePlans) {
            if (!plan.primaryProfileNodeId) {
                setSingleAttributeValue(
                    db,
                    plan.articleNodeId,
                    articleType.AttributeArtPrimaryRefEntry.instance.id,
                    -1,
                )
                continue
            }
            const profileNode = db.nodeops.queryNodeById(plan.primaryProfileNodeId)
            const refNo = profileNode
                ? getAttrValue(db, profileNode, articleType.AttributeRefNo.instance.id)
                : undefined
            const primaryValue = Number.isFinite(Number(refNo)) ? Number(refNo) : 0
            setSingleAttributeValue(
                db,
                plan.articleNodeId,
                articleType.AttributeArtPrimaryRefEntry.instance.id,
                primaryValue,
            )
        }

        // ------------------------------------------------------------------
        // Relation phases
        // ------------------------------------------------------------------

        // Domain -> main domain
        sections.domains.forEach((record, index) => {
            const nodeId = maps.domains.get(record.id)
            if (record.level === "main") {
                deleteRelations(db, subjectType.SubSubjectRel.instance.id, nodeId)
                return
            }
            const parentNodeId = maps.domains.get(refId(record.parent))
            if (!parentNodeId) fail(`domains[${index}].parent`, "Cannot resolve parent domain")
            replaceSingleRelation(db, {
                typeId: subjectType.SubSubjectRel.instance.id,
                fromId: nodeId,
                value: record.parent,
                targetMap: maps.domains,
                relationName: targetId => `${nodeId}_belongTo_${targetId}`,
                path: `domains[${index}].parent`,
            })
        })
        // Affiliation hierarchy
        sections.affiliations.forEach((record, index) => {
            if (!hasOwn(record, "parent")) return
            const nodeId = maps.affiliations.get(record.id)
            replaceSingleRelation(db, {
                typeId: signatureType.AffiliationBelongTo.instance.id,
                fromId: nodeId,
                value: record.parent,
                targetMap: maps.affiliations,
                relationName: targetId => `${nodeId}_belongTo_${targetId}`,
                path: `affiliations[${index}].parent`,
            })
        })
        assertAffiliationHierarchyAcyclic(db, sections, maps)

        // Author affiliations
        sections.authors.forEach((record, index) => {
            if (!hasOwn(record, "affiliations")) return
            const nodeId = maps.authors.get(record.id)
            const refs = record.affiliations === null ? [] : record.affiliations
            replaceRelationList(db, {
                typeId: signatureType.AuthorBelongTo.instance.id,
                fromId: nodeId,
                refs,
                targetMap: maps.affiliations,
                relationName: targetId => `${nodeId}_belongTo_${targetId}`,
                path: `authors[${index}].affiliations`,
            })
        })

        // Shared EvoEntity general fields. Multiple same-name records must
        // agree; validation already checks this, so the first present field wins.
        for (const [name, group] of validated.entityGroupsByName) {
            const evoNodeId = maps.evoEntityByName.get(name)
            if (!evoNodeId) continue
            const firstPresent = field => {
                for (const entry of group) {
                    if (hasOwn(entry.record, field)) return { found: true, value: entry.record[field] }
                }
                return { found: false, value: undefined }
            }

            const subject = firstPresent(GENERAL_RELATION_SINGLE.field)
            if (subject.found) {
                const value = subject.value
                replaceSingleRelation(db, {
                    typeId: GENERAL_RELATION_SINGLE.type.id,
                    fromId: evoNodeId,
                    value,
                    targetMap: maps.domains,
                    relationName: targetId => `${evoNodeId}-${GENERAL_RELATION_SINGLE.field}-${targetId}`,
                    path: `${group[0].path}.${GENERAL_RELATION_SINGLE.field}`,
                })
            }
            for (const spec of GENERAL_RELATION_LISTS) {
                const field = firstPresent(spec.field)
                if (!field.found) continue
                const refs = field.value === null ? [] : field.value
                replaceRelationList(db, {
                    typeId: spec.type.id,
                    fromId: evoNodeId,
                    refs,
                    targetMap: maps.entityEvo,
                    relationName: targetId => `${evoNodeId}-${spec.field}-${targetId}`,
                    path: `${group[0].path}.${spec.field}`,
                })
            }
        }

        // Concrete entity type-specific fields
        sections.entities.forEach((record, index) => {
            if (record.kind === "entity") return
            const nodeId = maps.entityConcrete.get(record.id)
            const metadata = ENTITY_KINDS[record.kind]
            for (const spec of metadata.relationSpecs) {
                if (!hasOwn(record, spec.field)) continue
                const targetMap = spec.target === "entity" ? maps.entityEvo : maps.entityConcrete
                const pathValue = `entities[${index}].${spec.field}`
                if (spec.single) {
                    replaceSingleRelation(db, {
                        typeId: spec.type.id,
                        fromId: nodeId,
                        value: record[spec.field],
                        targetMap,
                        relationName: targetId => `${nodeId}-${spec.field}-${targetId}`,
                        path: pathValue,
                    })
                } else {
                    const refs = record[spec.field] === null ? [] : record[spec.field]
                    replaceRelationList(db, {
                        typeId: spec.type.id,
                        fromId: nodeId,
                        refs,
                        targetMap,
                        relationName: targetId => `${nodeId}-${spec.field}-${targetId}`,
                        path: pathValue,
                    })
                }
            }
        })

        // Profile signatures and citations
        sections.profiles.forEach((record, index) => {
            const nodeId = maps.profiles.get(record.id)
            if (hasOwn(record, "signatures")) {
                const refs = record.signatures === null ? [] : record.signatures
                replaceRelationList(db, {
                    typeId: articleType.RefSignature.instance.id,
                    fromId: nodeId,
                    refs,
                    targetMap: maps.signatures,
                    relationName: targetId => `${nodeId}_signature_${targetId}`,
                    path: `profiles[${index}].signatures`,
                })
            }
            if (hasOwn(record, "citations")) {
                const refs = record.citations === null ? [] : record.citations
                replaceRelationList(db, {
                    typeId: articleType.ProfileCitation.instance.id,
                    fromId: nodeId,
                    refs,
                    targetMap: maps.profiles,
                    relationName: targetId => `${nodeId}_cites_${targetId}`,
                    path: `profiles[${index}].citations`,
                })
            }
        })

        // Article tags and contributions
        sections.articles.forEach((record, index) => {
            const nodeId = maps.articles.get(record.id)
            if (hasOwn(record, "entityTags")) {
                const refs = record.entityTags === null ? [] : record.entityTags
                replaceRelationList(db, {
                    typeId: articleType.ArticleTag.instance.id,
                    fromId: nodeId,
                    refs,
                    targetMap: maps.entityEvo,
                    relationName: targetId => `${nodeId}_tag_${targetId}`,
                    path: `articles[${index}].entityTags`,
                })
            }
            if (hasOwn(record, "contributions")) {
                const refs = record.contributions === null ? [] : record.contributions
                replaceRelationList(db, {
                    typeId: articleType.ArticleContrib.instance.id,
                    fromId: nodeId,
                    refs,
                    targetMap: maps.entityConcrete,
                    relationName: targetId => `${nodeId}_contrib_${targetId}`,
                    path: `articles[${index}].contributions`,
                })
            }
        })

        after = countCurrentData(db)
        if (dryRun) db.dbops.rollback()
        else db.dbops.commit()
    } catch (error) {
        try {
            db.dbops.rollback()
        } catch {
            // Ignore rollback failures; the original error is more useful.
        }
        throw error
    }

    const input = {
        domains: sections.domains.length,
        entities: sections.entities.length,
        authors: sections.authors.length,
        affiliations: sections.affiliations.length,
        signatures: sections.signatures.length,
        articles: sections.articles.length,
        profiles: sections.profiles.length,
        citations: sections.profiles.reduce(
            (sum, profile) => sum + (Array.isArray(profile.citations) ? profile.citations.length : 0),
            0,
        ),
        selfProfiles: sections.articles.reduce(
            (sum, article) => sum + (Array.isArray(article.profiles) ? article.profiles.length : 0),
            0,
        ),
    }
    input.records = input.domains + input.entities + input.authors + input.affiliations
        + input.signatures + input.articles + input.profiles

    const records = {
        total: input.records,
        created: Object.values(counts).reduce((sum, entry) => sum + entry.created, 0),
        updated: Object.values(counts).reduce((sum, entry) => sum + entry.updated, 0),
    }
    summary = {
        mode,
        input,
        sections: counts,
        records,
        current,
        after,
    }
    return summary
}

function errorResult(error, fallbackWarnings = []) {
    const errors = Array.isArray(error?.errors)
        ? error.errors
        : [{ path: error?.path || "$", message: error?.message || String(error) }]
    return {
        ok: false,
        errors,
        warnings: Array.isArray(error?.warnings) ? error.warnings : fallbackWarnings,
    }
}

function runDatasetOperation(db, content, options = {}) {
    const {
        mode = "merge",
        sourceFile = null,
        dryRun = false,
    } = options
    if (!["merge", "replace"].includes(mode)) {
        return {
            ok: false,
            errors: [{ path: "mode", message: 'mode must be "merge" or "replace"' }],
            warnings: [],
        }
    }

    let parsed = null
    let validated = null
    let libraryTargets = null
    try {
        parsed = parseDatasetText(content)
        if (mode === "merge") {
            libraryTargets = buildLibraryTargets(db)
        }
        validated = validateDataset(parsed.data, {
            dbStateVersion: getDbStateVersion(db),
            libraryTargets,
        })
    } catch (error) {
        return errorResult(error)
    }

    try {
        const summary = applyValidatedDataset(db, validated, {
            mode,
            sourceFile,
            dryRun,
            libraryTargets,
        })
        return {
            ok: true,
            mode,
            detectedFormat: parsed.detectedFormat,
            envelope: {
                format: parsed.data.format,
                formatVersion: String(parsed.data.formatVersion),
                stateVersion: parsed.data.stateVersion,
                id: parsed.data.id ?? null,
                createdAt: parsed.data.createdAt ?? null,
                producer: parsed.data.producer ?? null,
                description: parsed.data.description ?? null,
            },
            summary,
            warnings: validated.warnings,
        }
    } catch (error) {
        return errorResult(error, validated.warnings)
    }
}

function previewDataset(db, content, options = {}) {
    return runDatasetOperation(db, content, { ...options, dryRun: true })
}

function importDataset(db, content, options = {}) {
    return runDatasetOperation(db, content, { ...options, dryRun: false })
}

module.exports = {
    applyValidatedDataset,
    runDatasetOperation,
    previewDataset,
    importDataset,
}
