const packageJson = require("../../../package.json")
const {
    FORMAT,
    FORMAT_VERSION,
    ENTITY_KIND_ORDER,
    ENTITY_KINDS,
    GENERAL_RELATION_SINGLE,
    GENERAL_RELATION_LISTS,
    isPlainObject,
    makeUniqueId,
    getDbStateVersion,
    identityFor,
    loadNodeMetaMap,
    loadRelMetaMap,
    loadIdentityMap,
    getAttrValue,
    getProfileId,
    articleType,
    signatureType,
    subjectType,
    evolutionType,
    crypto,
} = require("./common.cjs")
const { getRelationAttributeValue } = require("../article.cjs")

function chooseId(usedIds, mappedId, prefix, base) {
    if (mappedId && !usedIds.has(mappedId)) {
        usedIds.add(mappedId)
        return mappedId
    }
    return makeUniqueId(prefix, base, usedIds)
}

function exportDataset(db) {
    const usedIds = new Set()
    const mapping = loadIdentityMap(db)
    const nodeMeta = loadNodeMetaMap(db)
    const relMeta = loadRelMetaMap(db)
    const stateVersion = getDbStateVersion(db)
    // Internal record-id -> node index. Callers use it to resolve merge-mode
    // references to records that already exist in the library.
    const index = []

    const evoNameType = evolutionType.evoAttributes.AttributeEvoName.instance.id
    const evoDescType = evolutionType.evoAttributes.AttributeEvoDesc.instance.id
    const evoMetricType = evolutionType.evoAttributes.AttributeEvoMetric.instance.id
    const evoMetricStringType = evolutionType.evoAttributes.AttributeEvoMetricResultString.instance.id
    const evoMetricNumberType = evolutionType.evoAttributes.AttributeEvoMetricResultNumber.instance.id

    const entityTypeIds = new Set(
        ENTITY_KIND_ORDER.filter(kind => kind !== "entity")
            .map(kind => ENTITY_KINDS[kind].type.id),
    )
    const evoEntityTypeId = evolutionType.evoConcepts.EvoEntity.instance.id

    function relationItems(typeId, fromId, targetIdOf, { sort = true } = {}) {
        const relations = db.relops.queryRelsByFromId(typeId, fromId)
        const items = []
        for (const relation of relations) {
            const targetId = targetIdOf(relation.to)
            if (!targetId) continue
            const provenance = relMeta.get(relation.id)
            items.push({
                targetId,
                ref: provenance ? { ref: targetId, provenance } : targetId,
            })
        }
        if (sort) {
            items.sort((left, right) => String(left.targetId).localeCompare(String(right.targetId)))
        }
        return items
    }

    function singleRelationRef(typeId, fromId, targetIdOf) {
        const items = relationItems(typeId, fromId, targetIdOf, { sort: true })
        return items.length > 0 ? items[0].ref : undefined
    }

    function attachNodeMeta(record, nodeId) {
        const meta = nodeMeta.get(nodeId)
        if (!meta) return record
        for (const field of ["provenance", "identifiers", "extensions"]) {
            const value = meta[field]
            if (value === undefined || value === null) continue
            if (field === "provenance" && isPlainObject(value) && Object.keys(value).length === 0) continue
            if (field === "identifiers" && Array.isArray(value) && value.length === 0) continue
            if (field === "extensions" && isPlainObject(value) && Object.keys(value).length === 0) continue
            record[field] = value
        }
        return record
    }

    // ------------------------------------------------------------------
    // IDs
    // ------------------------------------------------------------------

    // Profiles use their persistent profileId as their file record id.
    const profileNodes = db.nodeops.queryNodesByType(articleType.Reference.instance.id)
        .sort((left, right) => left.name.localeCompare(right.name))
    const profileNodeById = new Map(profileNodes.map(node => [node.id, node]))
    const profileFileIdByNode = new Map()
    const profileNodeByFileId = new Map()
    for (const node of profileNodes) {
        let profileId = getProfileId(db, node)
        if (!profileId || profileNodeByFileId.has(profileId)) {
            profileId = `profile_${node.id}`
        }
        if (profileNodeByFileId.has(profileId)) {
            throw new Error(`Cannot export: duplicate profileId "${profileId}"`)
        }
        usedIds.add(profileId)
        profileFileIdByNode.set(node.id, profileId)
        profileNodeByFileId.set(profileId, node)
    }

    const domainEntries = [
        ...db.nodeops.queryNodesByType(subjectType.Subject.instance.id).map(node => ({
            level: "main",
            node,
            name: getAttrValue(db, node, subjectType.AttributeSubjectName.instance.id) || node.name,
            description: getAttrValue(db, node, subjectType.AttributeSubjectDesc.instance.id) || "",
        })),
        ...db.nodeops.queryNodesByType(subjectType.SubSubject.instance.id).map(node => ({
            level: "sub",
            node,
            name: getAttrValue(db, node, subjectType.AttributeSubjectName.instance.id) || node.name,
            description: getAttrValue(db, node, subjectType.AttributeSubjectDesc.instance.id) || "",
        })),
    ].sort((left, right) => {
        if (left.level !== right.level) return left.level === "main" ? -1 : 1
        return left.name.localeCompare(right.name)
    })
    const domainNodeToFileId = new Map()
    for (const entry of domainEntries) {
        entry.id = chooseId(usedIds, identityFor(mapping, "domain", entry.node.id), "domain", entry.name)
        domainNodeToFileId.set(entry.node.id, entry.id)
    }

    const authorEntries = db.nodeops.queryNodesByType(signatureType.Author.instance.id)
        .map(node => ({
            node,
            name: getAttrValue(db, node, signatureType.AttributeSigName.instance.id) || node.name,
        }))
        .sort((left, right) => left.name.localeCompare(right.name))
    const authorNodeToFileId = new Map()
    for (const entry of authorEntries) {
        entry.id = chooseId(usedIds, identityFor(mapping, "author", entry.node.id), "author", entry.name)
        authorNodeToFileId.set(entry.node.id, entry.id)
    }

    const affiliationEntries = db.nodeops.queryNodesByType(signatureType.Affiliation.instance.id)
        .map(node => ({
            node,
            name: getAttrValue(db, node, signatureType.AttributeSigName.instance.id) || node.name,
        }))
        .sort((left, right) => left.name.localeCompare(right.name))
    const affiliationNodeToFileId = new Map()
    for (const entry of affiliationEntries) {
        entry.id = chooseId(
            usedIds,
            identityFor(mapping, "affiliation", entry.node.id),
            "affiliation",
            entry.name,
        )
        affiliationNodeToFileId.set(entry.node.id, entry.id)
    }

    const signatureNodes = db.nodeops.queryNodesByType(signatureType.Signature.instance.id)
        .sort((left, right) => left.name.localeCompare(right.name))
    const signatureNodeToFileId = new Map()
    const signatureEntries = signatureNodes.map(node => {
        const name = getAttrValue(db, node, signatureType.AttributeSigName.instance.id) || node.name
        const authorRel = db.relops.queryRelsByFromId(signatureType.SignatureAuthor.instance.id, node.id)[0]
        const affiliationRel = db.relops.queryRelsByFromId(signatureType.SignatureAffiliation.instance.id, node.id)[0]
        const authorNode = authorRel ? db.nodeops.queryNodeById(authorRel.to) : null
        const affiliationNode = affiliationRel ? db.nodeops.queryNodeById(affiliationRel.to) : null
        let base
        if (authorNode && affiliationNode) base = `${authorNode.name}-${affiliationNode.name}`
        else if (authorNode) base = authorNode.name
        else if (affiliationNode) base = affiliationNode.name
        else base = name
        if (authorNode && name && name !== authorNode.name) base = `${base}-${name}`
        const id = chooseId(usedIds, identityFor(mapping, "signature", node.id), "signature", base)
        signatureNodeToFileId.set(node.id, id)
        return { node, id, name, authorRel, affiliationRel }
    })

    // Concrete entities and shared EvoEntity nodes.
    const concreteEntries = []
    const concreteByName = new Map()
    for (const kind of ENTITY_KIND_ORDER) {
        if (kind === "entity") continue
        const nodes = db.nodeops.queryNodesByType(ENTITY_KINDS[kind].type.id)
            .map(node => ({
                kind,
                node,
                name: getAttrValue(db, node, evoNameType) || node.name,
            }))
            .sort((left, right) => left.name.localeCompare(right.name))
        for (const entry of nodes) {
            concreteEntries.push(entry)
            if (!concreteByName.has(entry.name)) concreteByName.set(entry.name, [])
            concreteByName.get(entry.name).push(entry)
        }
    }

    const evoEntityNodes = db.nodeops.queryNodesByType(evoEntityTypeId)
        .map(node => ({ node, name: getAttrValue(db, node, evoNameType) || node.name }))
        .sort((left, right) => left.name.localeCompare(right.name))
    const evoEntityByName = new Map(evoEntityNodes.map(entry => [entry.name, entry.node]))

    const abstractEntries = []
    for (const entry of evoEntityNodes) {
        const concrete = concreteByName.get(entry.name) || []
        const description = getAttrValue(db, entry.node, evoDescType) || ""
        const hasMeta = nodeMeta.has(entry.node.id)
        const mapped = identityFor(mapping, "entity", entry.node.id)
        const needsAbstract = concrete.length === 0 || description !== "" || hasMeta || !!mapped
        if (!needsAbstract) continue
        abstractEntries.push({
            kind: "entity",
            node: entry.node,
            name: entry.name,
            description,
            abstract: true,
        })
    }

    for (const entry of concreteEntries) {
        entry.id = chooseId(
            usedIds,
            identityFor(mapping, entry.kind, entry.node.id),
            ENTITY_KINDS[entry.kind].idPrefix,
            entry.name,
        )
    }
    for (const entry of abstractEntries) {
        entry.id = chooseId(
            usedIds,
            identityFor(mapping, "entity", entry.node.id),
            "entity",
            entry.name,
        )
    }

    const concreteNodeToFileId = new Map(
        concreteEntries.map(entry => [entry.node.id, entry.id]),
    )
    const entityNameToCanonicalFileId = new Map()
    for (const entry of concreteEntries) {
        if (!entityNameToCanonicalFileId.has(entry.name)) {
            entityNameToCanonicalFileId.set(entry.name, entry.id)
        }
    }
    for (const entry of abstractEntries) {
        if (!entityNameToCanonicalFileId.has(entry.name)) {
            entityNameToCanonicalFileId.set(entry.name, entry.id)
        }
    }
    const entityTargetNodeIdToCanonicalFileId = new Map()
    for (const entry of evoEntityNodes) {
        const canonical = entityNameToCanonicalFileId.get(entry.name)
        if (canonical) entityTargetNodeIdToCanonicalFileId.set(entry.node.id, canonical)
    }
    for (const entry of concreteEntries) {
        const canonical = entityNameToCanonicalFileId.get(entry.name)
        if (canonical) entityTargetNodeIdToCanonicalFileId.set(entry.node.id, canonical)
    }

    const articleEntries = db.nodeops.queryNodesByType(articleType.Article.instance.id)
        .map(node => ({
            node,
            title: getAttrValue(db, node, articleType.AttributeArtTitle.instance.id) || node.name,
        }))
        .sort((left, right) => left.title.localeCompare(right.title))
    for (const entry of articleEntries) {
        entry.id = chooseId(
            usedIds,
            identityFor(mapping, "article", entry.node.id),
            "article",
            entry.title,
        )
    }

    // ------------------------------------------------------------------
    // Records
    // ------------------------------------------------------------------

    const records = {
        domains: [],
        entities: [],
        authors: [],
        affiliations: [],
        signatures: [],
        articles: [],
        profiles: [],
    }

    for (const entry of domainEntries) {
        const record = {
            id: entry.id,
            kind: "domain",
            level: entry.level,
            name: entry.name,
        }
        if (entry.description) record.description = entry.description
        if (entry.level === "sub") {
            const parentRef = singleRelationRef(
                subjectType.SubSubjectRel.instance.id,
                entry.node.id,
                nodeId => domainNodeToFileId.get(nodeId),
            )
            if (parentRef !== undefined) record.parent = parentRef
        }
        attachNodeMeta(record, entry.node.id)
        records.domains.push(record)
        index.push({
            section: "domains",
            kind: "domain",
            recordId: record.id,
            nodeId: entry.node.id,
        })
    }

    for (const entry of authorEntries) {
        const record = { id: entry.id, kind: "author", name: entry.name }
        const affiliations = relationItems(
            signatureType.AuthorBelongTo.instance.id,
            entry.node.id,
            nodeId => affiliationNodeToFileId.get(nodeId),
        ).map(item => item.ref)
        if (affiliations.length > 0) record.affiliations = affiliations
        attachNodeMeta(record, entry.node.id)
        records.authors.push(record)
        index.push({
            section: "authors",
            kind: "author",
            recordId: record.id,
            nodeId: entry.node.id,
        })
    }

    for (const entry of affiliationEntries) {
        const record = { id: entry.id, kind: "affiliation", name: entry.name }
        const parent = singleRelationRef(
            signatureType.AffiliationBelongTo.instance.id,
            entry.node.id,
            nodeId => affiliationNodeToFileId.get(nodeId),
        )
        if (parent !== undefined) record.parent = parent
        attachNodeMeta(record, entry.node.id)
        records.affiliations.push(record)
        index.push({
            section: "affiliations",
            kind: "affiliation",
            recordId: record.id,
            nodeId: entry.node.id,
        })
    }

    for (const entry of signatureEntries) {
        const record = { id: entry.id, kind: "signature", name: entry.name }
        if (entry.authorRel) {
            const target = authorNodeToFileId.get(entry.authorRel.to)
            if (target) {
                const provenance = relMeta.get(entry.authorRel.id)
                record.author = provenance ? { ref: target, provenance } : target
            }
        }
        if (entry.affiliationRel) {
            const target = affiliationNodeToFileId.get(entry.affiliationRel.to)
            if (target) {
                const provenance = relMeta.get(entry.affiliationRel.id)
                record.affiliation = provenance ? { ref: target, provenance } : target
            }
        }
        attachNodeMeta(record, entry.node.id)
        records.signatures.push(record)
        index.push({
            section: "signatures",
            kind: "signature",
            recordId: record.id,
            nodeId: entry.node.id,
        })
    }
    records.signatures.sort((left, right) => left.id.localeCompare(right.id))

    const generalFieldsFor = evoNode => {
        const fields = {}
        if (!evoNode) return fields
        const subjectRef = singleRelationRef(
            GENERAL_RELATION_SINGLE.type.id,
            evoNode.id,
            nodeId => domainNodeToFileId.get(nodeId),
        )
        if (subjectRef !== undefined) fields.subject = subjectRef
        for (const spec of GENERAL_RELATION_LISTS) {
            const refs = relationItems(
                spec.type.id,
                evoNode.id,
                nodeId => entityTargetNodeIdToCanonicalFileId.get(nodeId),
            ).map(item => item.ref)
            if (refs.length > 0) fields[spec.field] = refs
        }
        return fields
    }

    const typeSpecificFieldsFor = entry => {
        const fields = {}
        const metadata = ENTITY_KINDS[entry.kind]
        for (const spec of metadata.relationSpecs) {
            const targetMap = spec.target === "entity"
                ? entityTargetNodeIdToCanonicalFileId
                : concreteNodeToFileId
            if (spec.single) {
                const ref = singleRelationRef(spec.type.id, entry.node.id, nodeId => targetMap.get(nodeId))
                if (ref !== undefined) fields[spec.field] = ref
            } else {
                const refs = relationItems(
                    spec.type.id,
                    entry.node.id,
                    nodeId => targetMap.get(nodeId),
                ).map(item => item.ref)
                if (refs.length > 0) fields[spec.field] = refs
            }
        }
        return fields
    }

    for (const entry of concreteEntries) {
        const record = { id: entry.id, kind: entry.kind, name: entry.name }
        const description = getAttrValue(db, entry.node, evoDescType)
        if (description) record.description = description
        if (entry.kind === "improvement") {
            const metric = getAttrValue(db, entry.node, evoMetricType)
            const resultString = getAttrValue(db, entry.node, evoMetricStringType)
            const resultNumber = getAttrValue(db, entry.node, evoMetricNumberType)
            if (metric) record.metric = metric
            if (resultString) record.metricResultString = resultString
            const numericResult = Number(resultNumber)
            if (
                resultNumber !== undefined
                && resultNumber !== null
                && resultNumber !== ""
                && Number.isFinite(numericResult)
                && numericResult !== -1
            ) {
                record.metricResultNumber = numericResult
            }
        }
        Object.assign(record, generalFieldsFor(evoEntityByName.get(entry.name)))
        Object.assign(record, typeSpecificFieldsFor(entry))
        attachNodeMeta(record, entry.node.id)
        records.entities.push(record)
        index.push({
            section: "entities",
            kind: entry.kind,
            recordId: record.id,
            nodeId: entry.node.id,
            evoNodeId: evoEntityByName.get(entry.name)?.id || null,
        })
    }
    for (const entry of abstractEntries) {
        const record = { id: entry.id, kind: "entity", name: entry.name }
        if (entry.description) record.description = entry.description
        Object.assign(record, generalFieldsFor(entry.node))
        attachNodeMeta(record, entry.node.id)
        records.entities.push(record)
        index.push({
            section: "entities",
            kind: "entity",
            recordId: record.id,
            nodeId: entry.node.id,
            evoNodeId: entry.node.id,
        })
    }
    const kindOrder = new Map(ENTITY_KIND_ORDER.map((kind, index) => [kind, index]))
    records.entities.sort((left, right) => {
        const leftOrder = kindOrder.get(left.kind) ?? 99
        const rightOrder = kindOrder.get(right.kind) ?? 99
        if (leftOrder !== rightOrder) return leftOrder - rightOrder
        const byName = String(left.name || "").localeCompare(String(right.name || ""))
        if (byName !== 0) return byName
        return left.id.localeCompare(right.id)
    })

    const profileEntries = profileNodes.map(node => {
        const title = getAttrValue(db, node, articleType.AttributeRefTitle.instance.id)
        return {
            node,
            id: profileFileIdByNode.get(node.id),
            title: title || "",
        }
    }).sort((left, right) => {
        const byTitle = left.title.localeCompare(right.title)
        if (byTitle !== 0) return byTitle
        return left.id.localeCompare(right.id)
    })

    for (const entry of profileEntries) {
        const node = entry.node
        const record = { id: entry.id, kind: "profile" }
        const profileIndex = getAttrValue(db, node, articleType.AttributeRefIndex.instance.id)
        const title = getAttrValue(db, node, articleType.AttributeRefTitle.instance.id)
        const publication = getAttrValue(db, node, articleType.AttributeRefPublication.instance.id)
        const doi = getAttrValue(db, node, articleType.AttributeRefDoi.instance.id)
        const abstract = getAttrValue(db, node, articleType.AttributeRefAbstract.instance.id)
        if (title) record.title = title
        if (profileIndex) record.index = profileIndex
        if (publication) record.publication = publication
        for (const [field, typeId] of [
            ["year", articleType.AttributeRefYear.instance.id],
            ["volume", articleType.AttributeRefVolume.instance.id],
            ["issue", articleType.AttributeRefIssue.instance.id],
            ["startPage", articleType.AttributeRefStartPage.instance.id],
            ["endPage", articleType.AttributeRefEndPage.instance.id],
        ]) {
            const value = getAttrValue(db, node, typeId)
            const numericValue = Number(value)
            if (
                value !== undefined
                && value !== null
                && value !== ""
                && Number.isFinite(numericValue)
                && numericValue >= 0
            ) {
                record[field] = numericValue
            }
        }
        if (doi) record.doi = doi
        if (abstract) record.abstract = abstract

        const signatures = relationItems(
            articleType.RefSignature.instance.id,
            node.id,
            nodeId => signatureNodeToFileId.get(nodeId),
            { sort: false },
        ).map(item => item.ref)
        if (signatures.length > 0) record.signatures = signatures

        const citations = relationItems(
            articleType.ProfileCitation.instance.id,
            node.id,
            nodeId => profileFileIdByNode.get(nodeId),
            { sort: false },
        ).map(item => item.ref)
        if (citations.length > 0) record.citations = citations

        attachNodeMeta(record, node.id)
        records.profiles.push(record)
        index.push({
            section: "profiles",
            kind: "profile",
            recordId: record.id,
            nodeId: node.id,
        })
    }

    for (const entry of articleEntries) {
        const node = entry.node
        const record = { id: entry.id, kind: "article", title: entry.title }
        const path = getAttrValue(db, node, articleType.AttributeArtPath.instance.id)
        if (path) record.path = path

        const selfRelations = db.relops.queryRelsByFromId(
            articleType.ArticleRefEntry.instance.id,
            node.id,
        ).filter(relation => {
            const role = getRelationAttributeValue(
                db,
                relation,
                articleType.AttributeRefEntryRole.instance.id,
            )
            return role === null || role === "self"
        })

        const profileItems = []
        for (const relation of selfRelations) {
            const profileNode = profileNodeById.get(relation.to)
            const profileId = profileFileIdByNode.get(relation.to)
            if (!profileNode || !profileId) continue
            const refNo = getAttrValue(db, profileNode, articleType.AttributeRefNo.instance.id)
            const provenance = relMeta.get(relation.id)
            profileItems.push({
                targetId: profileId,
                refNo: Number.isFinite(Number(refNo)) ? Number(refNo) : 0,
                ref: provenance ? { ref: profileId, provenance } : profileId,
            })
        }
        profileItems.sort((left, right) => {
            if (left.refNo !== right.refNo) return left.refNo - right.refNo
            return left.targetId.localeCompare(right.targetId)
        })
        if (profileItems.length > 0) {
            record.profiles = profileItems.map(item => item.ref)
            const primaryValue = getAttrValue(
                db,
                node,
                articleType.AttributeArtPrimaryRefEntry.instance.id,
            )
            const primaryItem = profileItems.find(item => item.refNo === Number(primaryValue))
            if (primaryItem) record.primaryProfile = primaryItem.targetId
        }

        const entityTags = relationItems(
            articleType.ArticleTag.instance.id,
            node.id,
            nodeId => entityTargetNodeIdToCanonicalFileId.get(nodeId),
        ).map(item => item.ref)
        if (entityTags.length > 0) record.entityTags = entityTags

        const contributions = relationItems(
            articleType.ArticleContrib.instance.id,
            node.id,
            nodeId => concreteNodeToFileId.get(nodeId),
        ).map(item => item.ref)
        if (contributions.length > 0) record.contributions = contributions

        attachNodeMeta(record, node.id)
        records.articles.push(record)
        index.push({
            section: "articles",
            kind: "article",
            recordId: record.id,
            nodeId: node.id,
        })
    }

    // Counts shown in the UI and in import previews.
    const summary = {
        domains: records.domains.length,
        entities: records.entities.length,
        authors: records.authors.length,
        affiliations: records.affiliations.length,
        signatures: records.signatures.length,
        articles: records.articles.length,
        profiles: records.profiles.length,
        citations: records.profiles.reduce((sum, profile) => sum + (profile.citations?.length || 0), 0),
        selfProfiles: records.articles.reduce((sum, article) => sum + (article.profiles?.length || 0), 0),
    }
    summary.records = summary.domains + summary.entities + summary.authors
        + summary.affiliations + summary.signatures + summary.articles + summary.profiles

    const data = {
        format: FORMAT,
        formatVersion: FORMAT_VERSION,
        stateVersion,
        id: crypto.randomUUID(),
        createdAt: new Date().toISOString(),
        producer: {
            name: "kotomiref",
            version: packageJson.version || "0.0.0",
        },
        ...records,
    }

    return { data, summary, index }
}

module.exports = {
    exportDataset,
}
