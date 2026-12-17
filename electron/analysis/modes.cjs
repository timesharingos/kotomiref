const { AnalysisError } = require("./errors.cjs")

const SECTIONS = ["domains", "entities", "authors", "affiliations", "signatures", "articles", "profiles"]
const ENTITY_KINDS = ["object", "algorithm", "improvement", "contribution", "problem", "definition", "entity"]
const MAX_GRAPH_NODES = 180
const MAX_GRAPH_EDGES = 420
const MAX_FINDINGS = 60

const MODE_DEFINITIONS = [
    {
        id: "problem_evolution",
        label: "Problem Evolution Chain",
        group: "graph",
        description: "Follow outgoing problem-evolution links from a selected problem.",
        subjectTypes: ["problem"],
        requiresSubject: true,
        questionRequired: false,
        supportsGraph: true,
    },
    {
        id: "definition_evolution",
        label: "Definition Evolution Chain",
        group: "graph",
        description: "Follow outgoing definition-evolution links from a selected definition.",
        subjectTypes: ["definition"],
        requiresSubject: true,
        questionRequired: false,
        supportsGraph: true,
    },
    {
        id: "entity_improvement_path",
        label: "Entity Improvement Path",
        group: "graph",
        description: "Trace the improvements and origins that led to an entity.",
        subjectTypes: ENTITY_KINDS,
        requiresSubject: true,
        questionRequired: false,
        supportsGraph: true,
    },
    {
        id: "problem_definitions_and_solutions",
        label: "Problem Definitions & Solutions",
        group: "graph",
        description: "Show a problem's definitions and the contributions that solve them.",
        subjectTypes: ["problem"],
        requiresSubject: true,
        questionRequired: false,
        supportsGraph: true,
    },
    {
        id: "one_hop_neighbors",
        label: "One-Hop Neighbors",
        group: "graph",
        description: "List the records directly connected to a selected record.",
        subjectTypes: ["any"],
        requiresSubject: true,
        questionRequired: false,
        supportsGraph: true,
    },
    {
        id: "problem_landscape",
        label: "Problem Landscape",
        group: "analysis",
        description: "Map a problem's definitions, solutions, contributions, entities, articles and unsolved gaps.",
        subjectTypes: ["problem"],
        requiresSubject: true,
        questionRequired: false,
        supportsGraph: true,
    },
    {
        id: "entity_lineage",
        label: "Entity Lineage",
        group: "analysis",
        description: "Trace an entity's full upstream/downstream improvement lineage, contributions, articles and timeline.",
        subjectTypes: ENTITY_KINDS,
        requiresSubject: true,
        questionRequired: false,
        supportsGraph: true,
    },
    {
        id: "domain_overview",
        label: "Domain Overview",
        group: "analysis",
        description: "Summarize a domain or subdomain: entity distribution, articles, authors, citations and coverage.",
        subjectTypes: ["domain"],
        requiresSubject: true,
        questionRequired: false,
        supportsGraph: true,
    },
    {
        id: "citation_context",
        label: "Citation Context",
        group: "analysis",
        description: "Inspect an article/profile's citing and cited works, co-citation, bibliographic coupling and shared entities.",
        subjectTypes: ["article", "profile"],
        requiresSubject: true,
        questionRequired: false,
        supportsGraph: true,
    },
    {
        id: "research_gaps",
        label: "Research Gaps",
        group: "analysis",
        description: "Detect unsolved definitions, problems without definitions, incomplete improvements and article coverage gaps.",
        subjectTypes: ["domain"],
        requiresSubject: false,
        questionRequired: false,
        supportsGraph: false,
    },
    {
        id: "author_expertise",
        label: "Author Expertise",
        group: "analysis",
        description: "Summarize an author or signature's works, entities, problems, citations, venues and collaborators.",
        subjectTypes: ["author", "signature"],
        requiresSubject: true,
        questionRequired: false,
        supportsGraph: true,
    },
    {
        id: "evidence_search",
        label: "Evidence Search (RAG)",
        group: "rag",
        description: "Retrieve and rank article passages, abstracts and records for a question, with evidence ids and LLM-ready context.",
        subjectTypes: [],
        requiresSubject: false,
        questionRequired: true,
        supportsGraph: false,
    },
]

const MODE_BY_ID = new Map(MODE_DEFINITIONS.map(def => [def.id, def]))

const MODE_ALIASES = {
    problemEvolution: "problem_evolution",
    problemEvolutionChain: "problem_evolution",
    definitionEvolution: "definition_evolution",
    definitionEvolutionChain: "definition_evolution",
    entityImprovement: "entity_improvement_path",
    entityImprovementPath: "entity_improvement_path",
    problemDefinitions: "problem_definitions_and_solutions",
    problemDefinitionsAndSolutions: "problem_definitions_and_solutions",
    oneHopNeighbors: "one_hop_neighbors",
    problemLandscape: "problem_landscape",
    entityLineage: "entity_lineage",
    domainOverview: "domain_overview",
    citationContext: "citation_context",
    researchGaps: "research_gaps",
    authorExpertise: "author_expertise",
    evidenceSearch: "evidence_search",
}

function listModes() {
    return MODE_DEFINITIONS.map(def => ({ ...def }))
}

function getModeDefinition(modeId) {
    const raw = String(modeId ?? "").trim()
    const id = MODE_BY_ID.has(raw) ? raw : MODE_ALIASES[raw]
    const definition = id ? MODE_BY_ID.get(id) : null
    if (!definition) {
        throw new AnalysisError(`Unknown analysis mode "${raw}"`, { code: "UNKNOWN_MODE" })
    }
    return definition
}

function refId(value) {
    if (typeof value === "string") return value
    if (value && typeof value === "object" && typeof value.ref === "string") return value.ref
    return null
}

function refs(value) {
    if (value === null || value === undefined) return []
    const values = Array.isArray(value) ? value : [value]
    return values.map(refId).filter(Boolean)
}

function unique(values) {
    return [...new Set(values.filter(Boolean))]
}

function truncate(value, limit = 400) {
    const text = String(value ?? "").replace(/\s+/g, " ").trim()
    return text.length > limit ? `${text.slice(0, limit - 1)}…` : text
}

function normalizeName(value) {
    return String(value ?? "").trim().toLowerCase()
}

function pushMap(map, key, value) {
    if (!key) return
    if (!map.has(key)) map.set(key, [])
    map.get(key).push(value)
}

function labelFor(entry) {
    const record = entry.record
    if (entry.section === "entities" || entry.section === "domains") return record.name || record.id
    if (entry.section === "authors" || entry.section === "affiliations" || entry.section === "signatures") {
        return record.name || record.id
    }
    if (entry.section === "articles" || entry.section === "profiles") return record.title || record.id
    return record.id
}

function typeFor(entry) {
    if (entry.section === "entities") return entry.record.kind || "entity"
    if (entry.section === "domains") return "domain"
    if (entry.section === "authors") return "author"
    if (entry.section === "affiliations") return "affiliation"
    if (entry.section === "signatures") return "signature"
    if (entry.section === "articles") return "article"
    if (entry.section === "profiles") return "profile"
    return entry.section
}

function descriptionFor(entry) {
    const record = entry.record
    if (entry.section === "entities" || entry.section === "domains") return truncate(record.description || "")
    if (entry.section === "profiles") return truncate(record.abstract || "")
    return ""
}

function entityRelationMap() {
    return {
        algorithm: [
            ["targets", "targets"],
            ["expectations", "expectations"],
            ["transformations", "transformations"],
        ],
        improvement: [
            ["origins", "origin"],
            ["advances", "advance"],
        ],
        contribution: [
            ["improvements", "improvement"],
            ["algorithms", "algorithm"],
            ["objects", "object"],
            ["solutionTo", "solutionTo"],
        ],
        problem: [
            ["problemDomains", "problemDomain"],
            ["evolution", "evolution"],
        ],
        definition: [
            ["refines", "refines"],
            ["scenarios", "scenario"],
            ["evolution", "evolution"],
        ],
    }
}

const ENTITY_RELATIONS = entityRelationMap()

function buildIndex(snapshot) {
    const list = {}
    const records = new Map()
    for (const section of SECTIONS) {
        const items = Array.isArray(snapshot?.[section]) ? snapshot[section] : []
        list[section] = items
        for (const record of items) {
            if (record && typeof record.id === "string") {
                records.set(record.id, { id: record.id, section, record })
            }
        }
    }
    const index = {
        snapshot,
        list,
        records,
        entities: list.entities,
        domains: list.domains,
        profiles: list.profiles,
        articles: list.articles,
        entitiesByKind: new Map(),
        entityByName: new Map(),
        profilesBySignature: new Map(),
        signaturesByAuthor: new Map(),
        profilesByAuthor: new Map(),
        profilesByArticle: new Map(),
        articlesByProfile: new Map(),
        citationsOut: new Map(),
        citationsIn: new Map(),
        definitionsByProblem: new Map(),
        contributionsByDefinition: new Map(),
        contributionsByImprovement: new Map(),
        contributionsByAlgorithm: new Map(),
        contributionsByObject: new Map(),
        improvementsByAdvance: new Map(),
        improvementsByOrigin: new Map(),
        articlesByEntity: new Map(),
        articlesByContribution: new Map(),
        domainsByParent: new Map(),
        relationEdges: [],
    }

    for (const entry of records.values()) {
        if (entry.section === "entities") {
            const kind = entry.record.kind || "entity"
            if (!index.entitiesByKind.has(kind)) index.entitiesByKind.set(kind, [])
            index.entitiesByKind.get(kind).push(entry)
            pushMap(index.entityByName, normalizeName(entry.record.name || entry.record.id), entry.record.id)
        } else if (entry.section === "domains") {
            for (const parent of refs(entry.record.parent)) pushMap(index.domainsByParent, parent, entry.record.id)
        } else if (entry.section === "signatures") {
            const author = refId(entry.record.author)
            if (author) pushMap(index.signaturesByAuthor, author, entry.record.id)
        } else if (entry.section === "profiles") {
            for (const signatureId of refs(entry.record.signatures)) {
                pushMap(index.profilesBySignature, signatureId, entry.record.id)
            }
            for (const citedId of refs(entry.record.citations)) {
                if (!records.has(citedId)) continue
                pushMap(index.citationsOut, entry.record.id, citedId)
                pushMap(index.citationsIn, citedId, entry.record.id)
            }
        } else if (entry.section === "articles") {
            const profileIds = refs(entry.record.profiles)
            const primary = refId(entry.record.primaryProfile)
            if (primary && !profileIds.includes(primary)) profileIds.push(primary)
            for (const profileId of profileIds) {
                if (!records.has(profileId)) continue
                pushMap(index.profilesByArticle, entry.record.id, profileId)
                pushMap(index.articlesByProfile, profileId, entry.record.id)
            }
            for (const entityId of refs(entry.record.entityTags)) {
                if (!records.has(entityId)) continue
                pushMap(index.articlesByEntity, entityId, entry.record.id)
            }
            for (const contributionId of refs(entry.record.contributions)) {
                if (!records.has(contributionId)) continue
                pushMap(index.articlesByContribution, contributionId, entry.record.id)
            }
        }
        if (entry.section !== "entities") continue
        const record = entry.record
        const kind = record.kind || "entity"
        if (kind === "improvement") {
            for (const entityId of refs(record.advances)) {
                if (records.has(entityId)) pushMap(index.improvementsByAdvance, entityId, record.id)
            }
            for (const entityId of refs(record.origins)) {
                if (records.has(entityId)) pushMap(index.improvementsByOrigin, entityId, record.id)
            }
        } else if (kind === "contribution") {
            for (const improvementId of refs(record.improvements)) {
                if (records.has(improvementId)) pushMap(index.contributionsByImprovement, improvementId, record.id)
            }
            for (const algorithmId of refs(record.algorithms)) {
                if (records.has(algorithmId)) pushMap(index.contributionsByAlgorithm, algorithmId, record.id)
            }
            for (const objectId of refs(record.objects)) {
                if (records.has(objectId)) pushMap(index.contributionsByObject, objectId, record.id)
            }
            const solution = refId(record.solutionTo)
            if (solution && records.has(solution)) pushMap(index.contributionsByDefinition, solution, record.id)
        } else if (kind === "definition") {
            for (const problemId of refs(record.refines)) {
                if (records.has(problemId)) pushMap(index.definitionsByProblem, problemId, record.id)
            }
        }
    }

    for (const entry of list.profiles) {
        for (const signatureId of refs(entry.signatures)) {
            const signature = records.get(signatureId)
            if (!signature) continue
            const authorId = refId(signature.record.author)
            if (authorId) pushMap(index.profilesByAuthor, authorId, entry.id)
        }
    }

    index.relationEdges = buildRelationEdges(index)
    index.entityCluster = (id) => {
        const entry = records.get(id)
        if (!entry || entry.section !== "entities") return [id]
        const key = normalizeName(entry.record.name || entry.record.id)
        return unique(index.entityByName.get(key) || [id])
    }
    index.entityClusterForIds = (ids) => {
        const result = new Set()
        for (const id of ids) for (const member of index.entityCluster(id)) result.add(member)
        return result
    }
    index.articleCitationCount = (articleId) => {
        const citers = new Set()
        for (const profileId of index.profilesByArticle.get(articleId) || []) {
            for (const citingId of index.citationsIn.get(profileId) || []) citers.add(citingId)
        }
        return citers.size
    }
    index.profileCitationCount = (profileId) => (index.citationsIn.get(profileId) || []).length
    index.articleYears = (articleId) => {
        const years = []
        for (const profileId of index.profilesByArticle.get(articleId) || []) {
            const year = records.get(profileId)?.record.year
            if (Number.isFinite(Number(year))) years.push(Number(year))
        }
        return years.filter(value => value > 0)
    }
    return index
}

function buildRelationEdges(index) {
    const edges = []
    const seen = new Set()
    function add(from, to, type) {
        if (!from || !to || from === to) return
        if (!index.records.has(from) || !index.records.has(to)) return
        const key = `${from}|${type}|${to}`
        if (seen.has(key)) return
        seen.add(key)
        edges.push({ from, to, type })
    }
    for (const entry of index.records.values()) {
        const record = entry.record
        if (entry.section === "entities") {
            const kind = record.kind || "entity"
            for (const target of refs(record.subject)) add(record.id, target, "subject")
            for (const target of refs(record.aliases)) add(record.id, target, "alias")
            for (const target of refs(record.parents)) add(record.id, target, "parent")
            for (const target of refs(record.relations)) add(record.id, target, "relation")
            for (const [field, type] of ENTITY_RELATIONS[kind] || []) {
                for (const target of refs(record[field])) add(record.id, target, type)
            }
        } else if (entry.section === "articles") {
            const profiles = refs(record.profiles)
            const primary = refId(record.primaryProfile)
            if (primary && !profiles.includes(primary)) profiles.push(primary)
            for (const target of profiles) add(record.id, target, "profile")
            for (const target of refs(record.entityTags)) add(record.id, target, "entityTag")
            for (const target of refs(record.contributions)) add(record.id, target, "contribution")
        } else if (entry.section === "profiles") {
            for (const target of refs(record.signatures)) add(record.id, target, "signature")
            for (const target of refs(record.citations)) add(record.id, target, "cites")
        } else if (entry.section === "authors") {
            for (const target of refs(record.affiliations)) add(record.id, target, "affiliation")
        } else if (entry.section === "signatures") {
            for (const target of refs(record.author)) add(record.id, target, "author")
            for (const target of refs(record.affiliation)) add(record.id, target, "affiliation")
        } else if (entry.section === "affiliations" || entry.section === "domains") {
            for (const target of refs(record.parent)) add(record.id, target, "parent")
        }
    }
    return edges
}

function createGraph(index) {
    const nodes = []
    const nodeMap = new Map()
    const edges = []
    const edgeSet = new Set()
    let truncated = false
    function addNode(id) {
        if (!id) return false
        if (nodeMap.has(id)) return true
        const entry = index.records.get(id)
        if (!entry) return false
        if (nodes.length >= MAX_GRAPH_NODES) {
            truncated = true
            return false
        }
        const node = {
            id,
            label: labelFor(entry),
            type: typeFor(entry),
            section: entry.section,
        }
        if (entry.section === "entities") node.kind = entry.record.kind || "entity"
        const description = descriptionFor(entry)
        if (description) node.description = description
        nodes.push(node)
        nodeMap.set(id, node)
        return true
    }
    function addEdge(from, to, type) {
        if (!nodeMap.has(from) || !nodeMap.has(to)) return false
        const key = `${from}|${type}|${to}`
        if (edgeSet.has(key)) return true
        if (edges.length >= MAX_GRAPH_EDGES) {
            truncated = true
            return false
        }
        edgeSet.add(key)
        edges.push({ from, to, type })
        return true
    }
    function link(from, to, type) {
        if (!addNode(from) || !addNode(to)) return false
        return addEdge(from, to, type)
    }
    return {
        nodes,
        edges,
        nodeMap,
        addNode,
        addEdge,
        link,
        isTruncated: () => truncated,
        result: () => ({ nodes, edges }),
    }
}

function makeFindingBuilder() {
    let counter = 0
    return function finding(category, title, detail, {
        severity = "info",
        recordIds = [],
        evidenceRefs = [],
    } = {}) {
        counter += 1
        const finding = {
            id: `F${counter}`,
            kind: "finding",
            category,
            title,
            detail,
            severity,
            recordIds: unique(recordIds),
        }
        if (evidenceRefs.length > 0) finding.evidenceRefs = unique(evidenceRefs)
        return finding
    }
}

function resolveSubject(index, definition, subjectId) {
    const raw = String(subjectId ?? "").trim()
    if (!raw) {
        if (definition.requiresSubject) {
            throw new AnalysisError(`${definition.label} requires a subject id`, { code: "SUBJECT_REQUIRED" })
        }
        return null
    }
    const entry = index.records.get(raw)
    if (!entry) {
        throw new AnalysisError(`No record found for subject "${raw}"`, { code: "SUBJECT_NOT_FOUND" })
    }
    if (definition.id !== "evidence_search") {
        const allowed = definition.subjectTypes.includes("any") || definition.subjectTypes.includes(typeFor(entry))
        if (!allowed) {
            throw new AnalysisError(
                `Subject "${raw}" (${typeFor(entry)}) is not valid for ${definition.label}`,
                { code: "SUBJECT_TYPE_MISMATCH" },
            )
        }
    }
    return {
        id: entry.record.id,
        label: labelFor(entry),
        type: typeFor(entry),
        section: entry.section,
        ...(entry.section === "entities" ? { kind: entry.record.kind || "entity" } : {}),
        ...(descriptionFor(entry) ? { description: descriptionFor(entry) } : {}),
    }
}

function queryPartsFor(index, subject, mode, extra = []) {
    const parts = [mode.label]
    if (subject) {
        parts.push(subject.label)
        if (subject.description) parts.push(subject.description)
    }
    parts.push(...extra)
    return unique(parts.map(part => truncate(part, 300)).filter(Boolean))
}

function finishOutcome(index, graph, findings, stats, extra = {}) {
    const graphResult = graph ? graph.result() : null
    const graphTruncated = !!(graph && graph.isTruncated && graph.isTruncated())
    return {
        graph: graphResult,
        findings: findings || [],
        stats: {
            ...(stats || {}),
            graphNodes: graphResult ? graphResult.nodes.length : 0,
            graphEdges: graphResult ? graphResult.edges.length : 0,
            graphTruncated,
        },
        focusIds: unique([...(extra.focusIds || []), ...(graphResult ? graphResult.nodes.map(node => node.id) : [])]),
        focusArticles: unique(extra.focusArticles || []),
        queryParts: extra.queryParts || [],
        warnings: extra.warnings || [],
    }
}

function runProblemEvolution(index, subject) {
    const graph = createGraph(index)
    const visited = new Set()
    function visit(id) {
        if (visited.has(id)) return
        visited.add(id)
        graph.addNode(id)
        const entry = index.records.get(id)
        if (!entry || entry.section !== "entities" || entry.record.kind !== "problem") return
        for (const target of refs(entry.record.evolution)) {
            graph.addNode(target)
            graph.addEdge(id, target, "evolution")
            if (index.records.has(target)) visit(target)
        }
    }
    visit(subject.id)
    const findings = []
    if (graph.nodes.length === 1) {
        findings.push(makeFindingBuilder()("evolution", "No evolution links", "This problem has no outgoing evolution links in the library."))
    }
    return finishOutcome(index, graph, findings, { nodes: graph.nodes.length }, {
        queryParts: queryPartsFor(index, subject, MODE_BY_ID.get("problem_evolution"), ["problem evolution"]),
    })
}

function runDefinitionEvolution(index, subject) {
    const graph = createGraph(index)
    const visited = new Set()
    function visit(id) {
        if (visited.has(id)) return
        visited.add(id)
        graph.addNode(id)
        const entry = index.records.get(id)
        if (!entry || entry.section !== "entities" || entry.record.kind !== "definition") return
        for (const target of refs(entry.record.evolution)) {
            graph.addNode(target)
            graph.addEdge(id, target, "evolution")
            if (index.records.has(target)) visit(target)
        }
    }
    visit(subject.id)
    const findings = []
    if (graph.nodes.length === 1) {
        findings.push(makeFindingBuilder()("evolution", "No evolution links", "This definition has no outgoing evolution links in the library."))
    }
    return finishOutcome(index, graph, findings, { nodes: graph.nodes.length }, {
        queryParts: queryPartsFor(index, subject, MODE_BY_ID.get("definition_evolution"), ["definition evolution"]),
    })
}

function buildLineageOutcome(index, subject, { includeDownstream }) {
    const graph = createGraph(index)
    const finding = makeFindingBuilder()
    graph.addNode(subject.id)
    const seenImprovements = new Set()
    const seenContributions = new Set()
    const collectedEntities = new Set([subject.id])
    const processedEntityClusters = new Set()
    const skippedMissingOrigins = []
    const skippedMissingAdvances = []

    function addImprovement(improvementId) {
        if (!index.records.has(improvementId)) return
        if (seenImprovements.has(improvementId)) return
        seenImprovements.add(improvementId)
        const improvement = index.records.get(improvementId).record
        graph.addNode(improvementId)
        for (const advance of refs(improvement.advances)) {
            if (!graph.addNode(advance)) continue
            graph.addEdge(improvementId, advance, "advance")
            collectedEntities.add(advance)
        }
        for (const origin of refs(improvement.origins)) {
            if (!graph.addNode(origin)) continue
            graph.addEdge(origin, improvementId, "origin")
            collectedEntities.add(origin)
        }
        if (refs(improvement.origins).length === 0) skippedMissingOrigins.push(improvementId)
        if (refs(improvement.advances).length === 0) skippedMissingAdvances.push(improvementId)
    }

    function processEntityCluster(entityId, depth = 0) {
        if (depth > 40) return
        const cluster = index.entityCluster(entityId)
        const key = [...cluster].sort().join("|")
        if (processedEntityClusters.has(key)) return
        processedEntityClusters.add(key)
        for (const member of cluster) collectedEntities.add(member)

        for (const member of cluster) {
            for (const improvementId of index.improvementsByAdvance.get(member) || []) addImprovement(improvementId)
        }
        for (const improvementId of seenImprovements) {
            const improvement = index.records.get(improvementId)?.record
            if (!improvement) continue
            for (const origin of refs(improvement.origins)) {
                if (index.records.has(origin)) processEntityCluster(origin, depth + 1)
            }
        }
        if (!includeDownstream) return
        for (const member of cluster) {
            for (const improvementId of index.improvementsByOrigin.get(member) || []) addImprovement(improvementId)
        }
        for (const improvementId of seenImprovements) {
            const improvement = index.records.get(improvementId)?.record
            if (!improvement) continue
            for (const advance of refs(improvement.advances)) {
                if (index.records.has(advance)) processEntityCluster(advance, depth + 1)
            }
        }
    }

    processEntityCluster(subject.id)

    for (const improvementId of seenImprovements) {
        for (const contributionId of index.contributionsByImprovement.get(improvementId) || []) {
            seenContributions.add(contributionId)
        }
    }
    for (const contributionId of seenContributions) {
        const entry = index.records.get(contributionId)
        if (!entry) continue
        const record = entry.record
        graph.addNode(contributionId)
        collectedEntities.add(contributionId)
        for (const improvementId of refs(record.improvements)) {
            if (seenImprovements.has(improvementId)) graph.addEdge(contributionId, improvementId, "improvement")
        }
        for (const algorithmId of refs(record.algorithms)) {
            if (!graph.addNode(algorithmId)) continue
            graph.addEdge(contributionId, algorithmId, "algorithm")
            collectedEntities.add(algorithmId)
        }
        for (const objectId of refs(record.objects)) {
            if (!graph.addNode(objectId)) continue
            graph.addEdge(contributionId, objectId, "object")
            collectedEntities.add(objectId)
        }
        const solution = refId(record.solutionTo)
        if (solution) {
            graph.addNode(solution)
            graph.addEdge(contributionId, solution, "solutionTo")
            collectedEntities.add(solution)
            const definition = index.records.get(solution)?.record
            if (definition) {
                for (const problemId of refs(definition.refines)) {
                    if (!graph.addNode(problemId)) continue
                    graph.addEdge(solution, problemId, "refines")
                    collectedEntities.add(problemId)
                }
            }
        }
    }

    const articleIds = new Set()
    for (const entityId of collectedEntities) {
        for (const articleId of index.articlesByEntity.get(entityId) || []) articleIds.add(articleId)
    }
    for (const contributionId of seenContributions) {
        for (const articleId of index.articlesByContribution.get(contributionId) || []) articleIds.add(articleId)
    }
    for (const articleId of articleIds) {
        if (!graph.addNode(articleId)) continue
        const article = index.records.get(articleId)?.record
        if (!article) continue
        for (const entityId of refs(article.entityTags)) {
            if (graph.nodeMap.has(entityId)) graph.addEdge(articleId, entityId, "entityTag")
        }
        for (const contributionId of refs(article.contributions)) {
            if (graph.nodeMap.has(contributionId)) graph.addEdge(articleId, contributionId, "contribution")
        }
    }

    const findings = []
    findings.push(finding(
        "lineage",
        "Lineage summary",
        `${seenImprovements.size} improvement${seenImprovements.size === 1 ? "" : "s"}, ${seenContributions.size} contribution${seenContributions.size === 1 ? "" : "s"} and ${articleIds.size} article${articleIds.size === 1 ? "" : "s"} connected to "${subject.label}".`,
        { recordIds: [subject.id, ...seenImprovements, ...seenContributions] },
    ))
    if (skippedMissingOrigins.length > 0) {
        findings.push(finding(
            "lineage",
            "Improvements without origins",
            `${skippedMissingOrigins.length} improvement${skippedMissingOrigins.length === 1 ? "" : "s"} in this lineage have no recorded origin.`,
            { severity: "warning", recordIds: skippedMissingOrigins.slice(0, 30) },
        ))
    }
    if (skippedMissingAdvances.length > 0) {
        findings.push(finding(
            "lineage",
            "Improvements without advances",
            `${skippedMissingAdvances.length} improvement${skippedMissingAdvances.length === 1 ? "" : "s"} in this lineage have no recorded advance target.`,
            { severity: "warning", recordIds: skippedMissingAdvances.slice(0, 30) },
        ))
    }
    const articlesByYear = new Map()
    for (const articleId of articleIds) {
        const years = index.articleYears(articleId)
        for (const year of years) {
            if (!articlesByYear.has(year)) articlesByYear.set(year, new Set())
            articlesByYear.get(year).add(articleId)
        }
    }
    const years = [...articlesByYear.keys()].sort((a, b) => a - b)
    for (const year of years.slice(0, 12)) {
        const yearArticles = [...articlesByYear.get(year)]
        findings.push(finding(
            "timeline",
            `${year}`,
            yearArticles.slice(0, 8).map(id => labelFor(index.records.get(id))).join("; "),
            { recordIds: yearArticles.slice(0, 8) },
        ))
    }
    const rankedArticles = [...articleIds]
        .map(id => ({ id, citations: index.articleCitationCount(id) }))
        .filter(item => item.citations > 0)
        .sort((a, b) => b.citations - a.citations)
        .slice(0, 5)
    for (const item of rankedArticles) {
        findings.push(finding(
            "citation",
            "Most-cited related article",
            `${labelFor(index.records.get(item.id))} — ${item.citations} citing profile${item.citations === 1 ? "" : "s"} in the library.`,
            { recordIds: [item.id] },
        ))
    }

    return finishOutcome(index, graph, findings.slice(0, MAX_FINDINGS), {
        improvements: seenImprovements.size,
        contributions: seenContributions.size,
        articles: articleIds.size,
        entities: collectedEntities.size,
        years,
    }, {
        focusIds: [...collectedEntities, ...seenImprovements, ...seenContributions, ...articleIds],
        focusArticles: [...articleIds],
        queryParts: queryPartsFor(index, subject, MODE_BY_ID.get(includeDownstream ? "entity_lineage" : "entity_improvement_path"), [
            ...seenImprovements,
            ...seenContributions,
        ].map(id => labelFor(index.records.get(id))).slice(0, 25)),
    })
}

function runEntityImprovementPath(index, subject) {
    return buildLineageOutcome(index, subject, { includeDownstream: false })
}

function runEntityLineage(index, subject) {
    return buildLineageOutcome(index, subject, { includeDownstream: true })
}

function runProblemDefinitions(index, subject) {
    const graph = createGraph(index)
    const finding = makeFindingBuilder()
    graph.addNode(subject.id)
    const problem = index.records.get(subject.id).record
    for (const domainId of refs(problem.problemDomains)) graph.link(subject.id, domainId, "problemDomain")
    const definitionIds = new Set(index.definitionsByProblem.get(subject.id) || [])
    const contributionIds = new Set()
    for (const definitionId of definitionIds) {
        graph.addNode(definitionId)
        graph.addEdge(definitionId, subject.id, "refines")
        for (const contributionId of index.contributionsByDefinition.get(definitionId) || []) {
            contributionIds.add(contributionId)
        }
    }
    for (const contributionId of contributionIds) {
        graph.addNode(contributionId)
        const record = index.records.get(contributionId).record
        const solution = refId(record.solutionTo)
        if (solution && graph.nodeMap.has(solution)) graph.addEdge(contributionId, solution, "solutionTo")
    }
    const findings = []
    findings.push(finding(
        "landscape",
        "Definitions and solutions",
        `${definitionIds.size} definition${definitionIds.size === 1 ? "" : "s"} and ${contributionIds.size} contribution${contributionIds.size === 1 ? "" : "s"} for "${subject.label}".`,
        { recordIds: [subject.id, ...definitionIds, ...contributionIds] },
    ))
    const unsolved = [...definitionIds].filter(definitionId => (index.contributionsByDefinition.get(definitionId) || []).length === 0)
    for (const definitionId of unsolved.slice(0, 20)) {
        findings.push(finding(
            "gap",
            "Definition has no solution",
            `${labelFor(index.records.get(definitionId))} is refined for this problem but no contribution solves it.`,
            { severity: "warning", recordIds: [definitionId] },
        ))
    }
    return finishOutcome(index, graph, findings, {
        definitions: definitionIds.size,
        solutions: contributionIds.size,
        unsolvedDefinitions: unsolved.length,
    }, {
        focusIds: [subject.id, ...definitionIds, ...contributionIds],
        focusArticles: unique([...contributionIds].flatMap(id => index.articlesByContribution.get(id) || [])),
        queryParts: queryPartsFor(index, subject, MODE_BY_ID.get("problem_definitions_and_solutions"), [
            "problem definitions solutions contributions",
            ...[...definitionIds, ...contributionIds].map(id => labelFor(index.records.get(id))).slice(0, 20),
        ]),
    })
}

function runOneHopNeighbors(index, subject) {
    const graph = createGraph(index)
    graph.addNode(subject.id)
    const around = index.relationEdges.filter(edge => edge.from === subject.id || edge.to === subject.id)
    for (const edge of around) {
        if (!graph.addNode(edge.from) || !graph.addNode(edge.to)) continue
        graph.addEdge(edge.from, edge.to, edge.type)
    }
    const findings = []
    findings.push(makeFindingBuilder()(
        "neighbors",
        "One-hop neighborhood",
        `${around.length} direct relation${around.length === 1 ? "" : "s"} connected to "${subject.label}".`,
        { recordIds: [subject.id, ...around.map(edge => edge.from === subject.id ? edge.to : edge.from)] },
    ))
    return finishOutcome(index, graph, findings, { neighbors: around.length }, {
        queryParts: queryPartsFor(index, subject, MODE_BY_ID.get("one_hop_neighbors"), ["neighbors relations"]),
    })
}

function runProblemLandscape(index, subject) {
    const graph = createGraph(index)
    const finding = makeFindingBuilder()
    const problemEntry = index.records.get(subject.id)
    const problem = problemEntry.record
    graph.addNode(subject.id)
    const definitionIds = new Set(index.definitionsByProblem.get(subject.id) || [])
    const contributionIds = new Set()
    const relatedEntities = new Set()
    for (const domainId of refs(problem.problemDomains)) {
        if (graph.link(subject.id, domainId, "problemDomain")) relatedEntities.add(domainId)
    }
    for (const definitionId of definitionIds) {
        const definition = index.records.get(definitionId).record
        graph.addNode(definitionId)
        graph.addEdge(definitionId, subject.id, "refines")
        relatedEntities.add(definitionId)
        for (const scenarioId of refs(definition.scenarios)) {
            if (graph.link(definitionId, scenarioId, "scenario")) relatedEntities.add(scenarioId)
        }
        for (const contributionId of index.contributionsByDefinition.get(definitionId) || []) {
            contributionIds.add(contributionId)
        }
    }
    for (const contributionId of contributionIds) {
        const record = index.records.get(contributionId).record
        graph.addNode(contributionId)
        relatedEntities.add(contributionId)
        const solution = refId(record.solutionTo)
        if (solution) graph.addEdge(contributionId, solution, "solutionTo")
        for (const improvementId of refs(record.improvements)) {
            if (graph.link(contributionId, improvementId, "improvement")) relatedEntities.add(improvementId)
        }
        for (const algorithmId of refs(record.algorithms)) {
            if (graph.link(contributionId, algorithmId, "algorithm")) relatedEntities.add(algorithmId)
        }
        for (const objectId of refs(record.objects)) {
            if (graph.link(contributionId, objectId, "object")) relatedEntities.add(objectId)
        }
    }
    const articleIds = new Set()
    for (const entityId of relatedEntities) {
        for (const articleId of index.articlesByEntity.get(entityId) || []) articleIds.add(articleId)
    }
    for (const contributionId of contributionIds) {
        for (const articleId of index.articlesByContribution.get(contributionId) || []) articleIds.add(articleId)
    }
    for (const articleId of articleIds) {
        if (!graph.addNode(articleId)) continue
        const article = index.records.get(articleId).record
        for (const entityId of refs(article.entityTags)) {
            if (graph.nodeMap.has(entityId)) graph.addEdge(articleId, entityId, "entityTag")
        }
        for (const contributionId of refs(article.contributions)) {
            if (graph.nodeMap.has(contributionId)) graph.addEdge(articleId, contributionId, "contribution")
        }
    }

    const findings = []
    findings.push(finding(
        "landscape",
        "Problem landscape",
        `${definitionIds.size} definition${definitionIds.size === 1 ? "" : "s"}, ${contributionIds.size} solution${contributionIds.size === 1 ? "" : "s"}, ${articleIds.size} article${articleIds.size === 1 ? "" : "s"} and ${relatedEntities.size} related record${relatedEntities.size === 1 ? "" : "s"}.`,
        { recordIds: [subject.id, ...definitionIds, ...contributionIds] },
    ))
    const unsolved = [...definitionIds].filter(definitionId => (index.contributionsByDefinition.get(definitionId) || []).length === 0)
    if (unsolved.length > 0) {
        findings.push(finding(
            "gap",
            "Unsolved definitions",
            `${unsolved.length} definition${unsolved.length === 1 ? "" : "s"} of this problem have no recorded solution.`,
            { severity: "warning", recordIds: unsolved.slice(0, 30) },
        ))
    }
    for (const definitionId of unsolved.slice(0, 12)) {
        findings.push(finding(
            "gap",
            "Definition has no solution",
            labelFor(index.records.get(definitionId)),
            { severity: "warning", recordIds: [definitionId] },
        ))
    }
    const unsupportedContributions = [...contributionIds].filter(contributionId =>
        (index.articlesByContribution.get(contributionId) || []).length === 0)
    if (unsupportedContributions.length > 0) {
        findings.push(finding(
            "gap",
            "Contributions without articles",
            `${unsupportedContributions.length} contribution${unsupportedContributions.length === 1 ? "" : "s"} have no article link in the library.`,
            { severity: "warning", recordIds: unsupportedContributions.slice(0, 30) },
        ))
    }
    const rankedArticles = [...articleIds]
        .map(id => ({ id, citations: index.articleCitationCount(id) }))
        .sort((a, b) => b.citations - a.citations)
        .slice(0, 5)
    for (const item of rankedArticles) {
        findings.push(finding(
            "citation",
            "Related article citation",
            `${labelFor(index.records.get(item.id))} — ${item.citations} citing profile${item.citations === 1 ? "" : "s"} in the library.`,
            { recordIds: [item.id] },
        ))
    }

    return finishOutcome(index, graph, findings.slice(0, MAX_FINDINGS), {
        definitions: definitionIds.size,
        solutions: contributionIds.size,
        articles: articleIds.size,
        sections: {
            problems: 1,
            definitions: definitionIds.size,
            contributions: contributionIds.size,
            improvements: [...relatedEntities].filter(id => index.records.get(id)?.record.kind === "improvement").length,
            algorithms: [...relatedEntities].filter(id => index.records.get(id)?.record.kind === "algorithm").length,
            objects: [...relatedEntities].filter(id => index.records.get(id)?.record.kind === "object").length,
        },
        unsolvedDefinitions: unsolved.length,
    }, {
        focusIds: [subject.id, ...relatedEntities, ...articleIds],
        focusArticles: [...articleIds],
        queryParts: queryPartsFor(index, subject, MODE_BY_ID.get("problem_landscape"), [
            "problem definitions solutions contributions improvements",
            ...[...definitionIds, ...contributionIds].map(id => labelFor(index.records.get(id))).slice(0, 20),
        ]),
    })
}

function descendantDomains(index, domainId) {
    const result = new Set([domainId])
    const queue = [domainId]
    while (queue.length > 0) {
        const current = queue.shift()
        for (const child of index.domainsByParent.get(current) || []) {
            if (result.has(child)) continue
            result.add(child)
            queue.push(child)
        }
    }
    return result
}

function runDomainOverview(index, subject) {
    const graph = createGraph(index)
    const finding = makeFindingBuilder()
    const domainIds = descendantDomains(index, subject.id)
    const entityEntries = [...index.records.values()].filter(entry => entry.section === "entities").filter(entry => {
        const domainId = refId(entry.record.subject)
        return domainId && domainIds.has(domainId)
    })
    const entityIds = new Set(entityEntries.map(entry => entry.id))
    for (const domainId of domainIds) graph.addNode(domainId)
    for (const childId of index.domainsByParent.get(subject.id) || []) {
        graph.addEdge(childId, subject.id, "parent")
    }
    for (const entry of entityEntries) {
        if (!graph.addNode(entry.id)) continue
        const domainId = refId(entry.record.subject)
        if (domainId) graph.addEdge(entry.id, domainId, "subject")
    }
    for (const edge of index.relationEdges) {
        if (graph.nodeMap.has(edge.from) && graph.nodeMap.has(edge.to)) graph.addEdge(edge.from, edge.to, edge.type)
    }
    const articleIds = new Set()
    for (const entityId of entityIds) {
        for (const articleId of index.articlesByEntity.get(entityId) || []) articleIds.add(articleId)
    }
    for (const articleId of articleIds) {
        if (!graph.addNode(articleId)) continue
        const article = index.records.get(articleId).record
        for (const entityId of refs(article.entityTags)) {
            if (graph.nodeMap.has(entityId)) graph.addEdge(articleId, entityId, "entityTag")
        }
    }

    const byKind = {}
    for (const kind of ENTITY_KINDS) byKind[kind] = 0
    for (const entry of entityEntries) byKind[entry.record.kind || "entity"] += 1
    const years = new Map()
    for (const articleId of articleIds) {
        for (const year of index.articleYears(articleId)) {
            if (!years.has(year)) years.set(year, new Set())
            years.get(year).add(articleId)
        }
    }
    const authors = new Map()
    const venues = new Map()
    for (const articleId of articleIds) {
        for (const profileId of index.profilesByArticle.get(articleId) || []) {
            const profile = index.records.get(profileId)?.record
            if (!profile) continue
            if (profile.publication) {
                const venue = String(profile.publication).trim()
                if (venue) venues.set(venue, (venues.get(venue) || 0) + 1)
            }
            for (const signatureId of refs(profile.signatures)) {
                const signature = index.records.get(signatureId)?.record
                const authorId = signature ? refId(signature.author) : null
                if (authorId) authors.set(authorId, (authors.get(authorId) || 0) + 1)
            }
        }
    }
    const uncovered = entityEntries.filter(entry => (index.articlesByEntity.get(entry.id) || []).length === 0)
    const rankedArticles = [...articleIds]
        .map(id => ({ id, citations: index.articleCitationCount(id) }))
        .sort((a, b) => b.citations - a.citations)
    const topAuthors = [...authors.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5)
    const topVenues = [...venues.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5)
    const findings = []
    findings.push(finding(
        "overview",
        "Domain inventory",
        `${entityEntries.length} entities, ${articleIds.size} articles and ${authors.size} authors across ${domainIds.size} domain${domainIds.size === 1 ? "" : "s"} (${Object.entries(byKind).filter(([, count]) => count > 0).map(([kind, count]) => `${kind}: ${count}`).join(", ") || "no entities"}).`,
        { recordIds: [subject.id, ...entityIds] },
    ))
    if (rankedArticles.length > 0) {
        findings.push(finding(
            "citation",
            "Most-cited articles",
            rankedArticles.slice(0, 5).map(item => `${labelFor(index.records.get(item.id))} (${item.citations} citing profiles)`).join("; "),
            { recordIds: rankedArticles.slice(0, 5).map(item => item.id) },
        ))
    }
    if (topAuthors.length > 0) {
        findings.push(finding(
            "authors",
            "Most represented authors",
            topAuthors.map(([authorId, count]) => `${labelFor(index.records.get(authorId))} (${count} profiles)`).join("; "),
            { recordIds: topAuthors.map(([authorId]) => authorId) },
        ))
    }
    if (topVenues.length > 0) {
        findings.push(finding(
            "venues",
            "Top venues",
            topVenues.map(([venue, count]) => `${venue} (${count})`).join("; "),
        ))
    }
    if (uncovered.length > 0) {
        findings.push(finding(
            "gap",
            "Entities without article coverage",
            `${uncovered.length} entit${uncovered.length === 1 ? "y has" : "ies have"} no article tag in the library.`,
            { severity: "warning", recordIds: uncovered.slice(0, 30).map(entry => entry.id) },
        ))
    }
    return finishOutcome(index, graph, findings.slice(0, MAX_FINDINGS), {
        domains: domainIds.size,
        entities: entityEntries.length,
        byKind,
        articles: articleIds.size,
        authors: authors.size,
        venues: venues.size,
        uncoveredEntities: uncovered.length,
        years: [...years.keys()].sort((a, b) => a - b),
    }, {
        focusIds: [...domainIds, ...entityIds, ...articleIds],
        focusArticles: [...articleIds],
        queryParts: queryPartsFor(index, subject, MODE_BY_ID.get("domain_overview"), [
            "domain overview",
            ...[...domainIds].map(id => labelFor(index.records.get(id))),
            ...entityEntries.slice(0, 25).map(entry => labelFor(entry)),
        ]),
    })
}

function subjectProfilesFor(index, subject) {
    if (subject.section === "profiles") {
        return { profileIds: [subject.id], articleIds: [...(index.articlesByProfile.get(subject.id) || [])] }
    }
    return {
        profileIds: [...(index.profilesByArticle.get(subject.id) || [])],
        articleIds: [subject.id],
    }
}

function runCitationContext(index, subject) {
    const graph = createGraph(index)
    const finding = makeFindingBuilder()
    const { profileIds: subjectProfileIds, articleIds: subjectArticleIds } = subjectProfilesFor(index, subject)
    const subjectProfileSet = new Set(subjectProfileIds)
    const outgoing = new Set()
    const incoming = new Set()
    for (const profileId of subjectProfileIds) {
        for (const citedId of index.citationsOut.get(profileId) || []) outgoing.add(citedId)
        for (const citingId of index.citationsIn.get(profileId) || []) incoming.add(citingId)
    }
    const relatedProfiles = new Set([...outgoing, ...incoming])
    const relatedArticles = new Set(subjectArticleIds)
    for (const profileId of relatedProfiles) {
        for (const articleId of index.articlesByProfile.get(profileId) || []) relatedArticles.add(articleId)
    }

    for (const articleId of subjectArticleIds) graph.addNode(articleId)
    for (const profileId of subjectProfileIds) {
        graph.addNode(profileId)
        for (const articleId of index.articlesByProfile.get(profileId) || []) {
            if (graph.addNode(articleId)) graph.addEdge(articleId, profileId, "profile")
        }
    }
    for (const citedId of outgoing) {
        if (!graph.addNode(citedId)) continue
        for (const profileId of subjectProfileIds) graph.addEdge(profileId, citedId, "cites")
        for (const articleId of index.articlesByProfile.get(citedId) || []) {
            if (graph.addNode(articleId)) graph.addEdge(articleId, citedId, "profile")
        }
    }
    for (const citingId of incoming) {
        if (!graph.addNode(citingId)) continue
        for (const profileId of subjectProfileIds) graph.addEdge(citingId, profileId, "cites")
        for (const articleId of index.articlesByProfile.get(citingId) || []) {
            if (graph.addNode(articleId)) graph.addEdge(articleId, citingId, "profile")
        }
    }

    const coCited = new Map()
    for (const citedId of outgoing) {
        for (const citingId of index.citationsIn.get(citedId) || []) {
            if (subjectProfileSet.has(citingId)) continue
            coCited.set(citingId, (coCited.get(citingId) || 0) + 1)
        }
    }
    const coCitedTop = [...coCited.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5)
    const outgoingSet = new Set(outgoing)
    const coupling = []
    for (const profile of index.profiles) {
        if (subjectProfileSet.has(profile.id)) continue
        const shared = (index.citationsOut.get(profile.id) || []).filter(id => outgoingSet.has(id)).length
        if (shared > 0) coupling.push({ id: profile.id, shared })
    }
    coupling.sort((a, b) => b.shared - a.shared)
    const couplingTop = coupling.slice(0, 5)

    const entitySetFor = (articleIds) => {
        const set = new Set()
        for (const articleId of articleIds) {
            const article = index.records.get(articleId)?.record
            if (!article) continue
            for (const entityId of refs(article.entityTags)) set.add(entityId)
            for (const contributionId of refs(article.contributions)) set.add(contributionId)
        }
        return set
    }
    const subjectEntities = entitySetFor(subjectArticleIds)
    const relatedOnlyArticles = new Set([...relatedArticles].filter(id => !subjectArticleIds.includes(id)))
    const relatedEntities = entitySetFor(relatedOnlyArticles)
    const sharedEntities = [...subjectEntities].filter(id => relatedEntities.has(id))
    const subjectCitations = unique([...subjectProfileIds].flatMap(id => index.citationsIn.get(id) || []))
    const libraryCitations = new Set(subjectCitations)
    const findings = []
    findings.push(finding(
        "citations",
        "Citation summary",
        `"${subject.label}" has ${libraryCitations.size} citing profile${libraryCitations.size === 1 ? "" : "s"} in the library and cites ${outgoing.size} work${outgoing.size === 1 ? "" : "s"}.`,
        { recordIds: [subject.id] },
    ))
    if (incoming.size > 0) {
        findings.push(finding(
            "citations",
            "Citing works",
            [...incoming].slice(0, 8).map(id => labelFor(index.records.get(id))).join("; "),
            { recordIds: [...incoming].slice(0, 20) },
        ))
    }
    if (outgoing.size > 0) {
        findings.push(finding(
            "citations",
            "Cited works",
            [...outgoing].slice(0, 8).map(id => labelFor(index.records.get(id))).join("; "),
            { recordIds: [...outgoing].slice(0, 20) },
        ))
    }
    if (coCitedTop.length > 0) {
        findings.push(finding(
            "citations",
            "Co-cited profiles",
            coCitedTop.map(([id, count]) => `${labelFor(index.records.get(id))} (${count} shared references)`).join("; "),
            { recordIds: coCitedTop.map(([id]) => id) },
        ))
    }
    if (couplingTop.length > 0) {
        findings.push(finding(
            "citations",
            "Bibliographic coupling",
            couplingTop.map(item => `${labelFor(index.records.get(item.id))} (${item.shared} shared references)`).join("; "),
            { recordIds: couplingTop.map(item => item.id) },
        ))
    }
    if (sharedEntities.length > 0) {
        findings.push(finding(
            "entities",
            "Shared entity context",
            sharedEntities.slice(0, 12).map(id => labelFor(index.records.get(id))).join("; "),
            { recordIds: sharedEntities.slice(0, 20) },
        ))
    }
    return finishOutcome(index, graph, findings.slice(0, MAX_FINDINGS), {
        outgoing: outgoing.size,
        incoming: incoming.size,
        relatedProfiles: relatedProfiles.size,
        relatedArticles: relatedArticles.size,
        sharedEntities: sharedEntities.length,
        libraryCitations: libraryCitations.size,
    }, {
        focusIds: [...subjectArticleIds, ...subjectProfileIds, ...relatedProfiles, ...relatedArticles, ...sharedEntities],
        focusArticles: [...relatedArticles],
        queryParts: queryPartsFor(index, subject, MODE_BY_ID.get("citation_context"), [
            "citation context cited citing co-citation",
            ...[...subjectArticleIds, ...subjectProfileIds, ...relatedProfiles].map(id => labelFor(index.records.get(id))).slice(0, 20),
        ]),
    })
}

function runAuthorExpertise(index, subject) {
    const graph = createGraph(index)
    const finding = makeFindingBuilder()
    const authorId = subject.section === "authors" ? subject.id : refId(index.records.get(subject.id).record.author)
    const signatureIds = subject.section === "authors"
        ? [...(index.signaturesByAuthor.get(subject.id) || [])]
        : [subject.id]
    const signatureSet = new Set(signatureIds)
    const profileIds = new Set()
    for (const signatureId of signatureIds) {
        for (const profileId of index.profilesBySignature.get(signatureId) || []) profileIds.add(profileId)
    }
    const articleIds = new Set()
    for (const profileId of profileIds) {
        for (const articleId of index.articlesByProfile.get(profileId) || []) articleIds.add(articleId)
    }
    const entityIds = new Set()
    const contributionIds = new Set()
    for (const articleId of articleIds) {
        const article = index.records.get(articleId)?.record
        if (!article) continue
        for (const entityId of refs(article.entityTags)) entityIds.add(entityId)
        for (const contributionId of refs(article.contributions)) {
            contributionIds.add(contributionId)
            entityIds.add(contributionId)
        }
    }
    for (const contributionId of contributionIds) {
        const contribution = index.records.get(contributionId)?.record
        if (!contribution) continue
        for (const improvementId of refs(contribution.improvements)) entityIds.add(improvementId)
        for (const algorithmId of refs(contribution.algorithms)) entityIds.add(algorithmId)
        for (const objectId of refs(contribution.objects)) entityIds.add(objectId)
        const solution = refId(contribution.solutionTo)
        if (solution) entityIds.add(solution)
    }

    if (authorId) graph.addNode(authorId)
    for (const signatureId of signatureIds) {
        graph.addNode(signatureId)
        if (authorId) graph.addEdge(signatureId, authorId, "author")
    }
    for (const profileId of profileIds) {
        graph.addNode(profileId)
        for (const signatureId of refs(index.records.get(profileId).record.signatures)) {
            if (signatureSet.has(signatureId)) graph.addEdge(profileId, signatureId, "signature")
        }
        for (const articleId of index.articlesByProfile.get(profileId) || []) {
            if (graph.addNode(articleId)) graph.addEdge(articleId, profileId, "profile")
        }
    }
    const rankedEntities = [...entityIds]
        .map(id => ({
            id,
            count: (index.articlesByEntity.get(id) || []).length + (index.articlesByContribution.get(id) || []).length,
        }))
        .sort((a, b) => b.count - a.count || a.id.localeCompare(b.id))
    for (const item of rankedEntities.slice(0, 30)) {
        if (!graph.addNode(item.id)) continue
        for (const articleId of articleIds) {
            const article = index.records.get(articleId)?.record
            if (!article) continue
            if (refs(article.entityTags).includes(item.id)) graph.addEdge(articleId, item.id, "entityTag")
            else if (refs(article.contributions).includes(item.id)) graph.addEdge(articleId, item.id, "contribution")
        }
    }

    const collaborators = new Map()
    for (const profileId of profileIds) {
        for (const signatureId of refs(index.records.get(profileId).record.signatures)) {
            if (signatureSet.has(signatureId)) continue
            const signature = index.records.get(signatureId)?.record
            const collaboratorId = signature ? refId(signature.author) : null
            if (collaboratorId && collaboratorId !== authorId) {
                collaborators.set(collaboratorId, (collaborators.get(collaboratorId) || 0) + 1)
            }
        }
    }
    const collaboratorTop = [...collaborators.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8)
    const years = []
    const venues = new Map()
    for (const profileId of profileIds) {
        const profile = index.records.get(profileId)?.record
        if (!profile) continue
        if (Number.isFinite(Number(profile.year)) && Number(profile.year) > 0) years.push(Number(profile.year))
        if (profile.publication) {
            const venue = String(profile.publication).trim()
            if (venue) venues.set(venue, (venues.get(venue) || 0) + 1)
        }
    }
    years.sort((a, b) => a - b)
    const citationCount = unique([...profileIds].flatMap(id => [
        ...(index.citationsIn.get(id) || []),
        ...(index.citationsOut.get(id) || []),
    ])).size
    const findings = []
    findings.push(finding(
        "author",
        "Author profile",
        `${subject.label} has ${articleIds.size} article${articleIds.size === 1 ? "" : "s"}, ${profileIds.size} profile${profileIds.size === 1 ? "" : "s"} and ${entityIds.size} linked entity${entityIds.size === 1 ? "" : "s"}${years.length ? ` (${years[0]}–${years[years.length - 1]})` : ""}.`,
        { recordIds: [subject.id, ...articleIds] },
    ))
    const topEntities = rankedEntities.filter(item => index.records.get(item.id)?.section === "entities").slice(0, 10)
    if (topEntities.length > 0) {
        findings.push(finding(
            "entities",
            "Recurring entities",
            topEntities.map(item => `${labelFor(index.records.get(item.id))} (${item.count})`).join("; "),
            { recordIds: topEntities.map(item => item.id) },
        ))
    }
    const problems = [...entityIds].filter(id => {
        const entry = index.records.get(id)
        return entry?.section === "entities" && ["problem", "definition"].includes(entry.record.kind)
    })
    if (problems.length > 0) {
        findings.push(finding(
            "problems",
            "Problems and definitions",
            problems.slice(0, 12).map(id => labelFor(index.records.get(id))).join("; "),
            { recordIds: problems.slice(0, 20) },
        ))
    }
    if (collaboratorTop.length > 0) {
        findings.push(finding(
            "authors",
            "Collaborators",
            collaboratorTop.map(([id, count]) => `${labelFor(index.records.get(id))} (${count} shared profile${count === 1 ? "" : "s"})`).join("; "),
            { recordIds: collaboratorTop.map(([id]) => id) },
        ))
    }
    const topVenues = [...venues.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5)
    if (topVenues.length > 0) {
        findings.push(finding("venues", "Venues", topVenues.map(([venue, count]) => `${venue} (${count})`).join("; ")))
    }
    const rankedArticles = [...articleIds]
        .map(id => ({ id, citations: index.articleCitationCount(id) }))
        .sort((a, b) => b.citations - a.citations)
        .slice(0, 5)
    if (rankedArticles.length > 0) {
        findings.push(finding(
            "citation",
            "Most-cited works",
            rankedArticles.map(item => `${labelFor(index.records.get(item.id))} (${item.citations})`).join("; "),
            { recordIds: rankedArticles.map(item => item.id) },
        ))
    }
    return finishOutcome(index, graph, findings.slice(0, MAX_FINDINGS), {
        articles: articleIds.size,
        profiles: profileIds.size,
        signatures: signatureIds.length,
        entities: entityIds.size,
        citations: citationCount,
        years,
        venues: venues.size,
    }, {
        focusIds: [subject.id, ...signatureIds, ...profileIds, ...articleIds, ...entityIds],
        focusArticles: [...articleIds],
        queryParts: queryPartsFor(index, subject, MODE_BY_ID.get("author_expertise"), [
            "author expertise works",
            ...[...articleIds].map(id => labelFor(index.records.get(id))).slice(0, 15),
            ...topEntities.map(item => labelFor(index.records.get(item.id))),
        ]),
    })
}

function scopeDomainsFor(index, subject) {
    if (!subject) return null
    if (subject.section !== "domains") return null
    return descendantDomains(index, subject.id)
}

function runResearchGaps(index, subject) {
    const finding = makeFindingBuilder()
    const scopeDomains = scopeDomainsFor(index, subject)
    const inScope = (entry) => {
        if (!scopeDomains) return true
        if (entry.section === "domains") return scopeDomains.has(entry.id)
        const domainId = refId(entry.record.subject)
        return !!domainId && scopeDomains.has(domainId)
    }
    const scopedEntries = [...index.records.values()].filter(entry => inScope(entry))
    const entityEntries = scopedEntries.filter(entry => entry.section === "entities")
    const problemEntries = entityEntries.filter(entry => entry.record.kind === "problem")
    const definitionEntries = entityEntries.filter(entry => entry.record.kind === "definition")
    const improvementEntries = entityEntries.filter(entry => entry.record.kind === "improvement")
    const contributionEntries = entityEntries.filter(entry => entry.record.kind === "contribution")

    const coveredEntities = new Set()
    for (const article of index.articles) {
        for (const entityId of refs(article.entityTags)) coveredEntities.add(entityId)
        for (const contributionId of refs(article.contributions)) {
            coveredEntities.add(contributionId)
            const contribution = index.records.get(contributionId)?.record
            if (!contribution) continue
            for (const id of refs(contribution.improvements)) coveredEntities.add(id)
            for (const id of refs(contribution.algorithms)) coveredEntities.add(id)
            for (const id of refs(contribution.objects)) coveredEntities.add(id)
            const solution = refId(contribution.solutionTo)
            if (solution) {
                coveredEntities.add(solution)
                const definition = index.records.get(solution)?.record
                if (definition) for (const problemId of refs(definition.refines)) coveredEntities.add(problemId)
            }
        }
    }
    const gaps = {
        unsolvedDefinitions: [],
        problemsWithoutDefinitions: [],
        improvementsWithoutOrigins: [],
        improvementsWithoutAdvances: [],
        contributionsWithoutArticles: [],
        uncoveredEntities: [],
    }
    for (const entry of definitionEntries) {
        if ((index.contributionsByDefinition.get(entry.id) || []).length === 0) gaps.unsolvedDefinitions.push(entry)
    }
    for (const entry of problemEntries) {
        if ((index.definitionsByProblem.get(entry.id) || []).length === 0) gaps.problemsWithoutDefinitions.push(entry)
    }
    for (const entry of improvementEntries) {
        if (refs(entry.record.origins).length === 0) gaps.improvementsWithoutOrigins.push(entry)
        if (refs(entry.record.advances).length === 0) gaps.improvementsWithoutAdvances.push(entry)
    }
    for (const entry of contributionEntries) {
        if ((index.articlesByContribution.get(entry.id) || []).length === 0) gaps.contributionsWithoutArticles.push(entry)
    }
    for (const entry of entityEntries) {
        if (!coveredEntities.has(entry.id)) gaps.uncoveredEntities.push(entry)
    }

    const findings = []
    const scopeLabel = subject ? ` in "${subject.label}"` : ""
    findings.push(finding(
        "gaps",
        "Research gap scan",
        `${problemEntries.length} problems, ${definitionEntries.length} definitions, ${improvementEntries.length} improvements and ${contributionEntries.length} contributions scanned${scopeLabel}.`,
        { recordIds: subject ? [subject.id] : [] },
    ))
    const addGapGroup = (category, title, entries, detail, severity = "warning", limit = 12) => {
        if (entries.length === 0) return
        findings.push(finding(
            "gap",
            `${title} (${entries.length})`,
            detail,
            { severity, recordIds: entries.map(entry => entry.id).slice(0, 40) },
        ))
        for (const entry of entries.slice(0, limit)) {
            findings.push(finding(
                category,
                title,
                labelFor(entry),
                { severity, recordIds: [entry.id] },
            ))
        }
    }
    addGapGroup("definition", "Unsolved definitions", gaps.unsolvedDefinitions, "Definitions with no contribution that solves them.")
    addGapGroup("problem", "Problems without definitions", gaps.problemsWithoutDefinitions, "Problems that have no refined definition.")
    addGapGroup("improvement", "Improvements without origins", gaps.improvementsWithoutOrigins, "Improvements missing their origin entity.")
    addGapGroup("improvement", "Improvements without advances", gaps.improvementsWithoutAdvances, "Improvements missing their advance target.")
    addGapGroup("contribution", "Contributions without articles", gaps.contributionsWithoutArticles, "Contributions not linked to any article.")
    addGapGroup("coverage", "Entities without article coverage", gaps.uncoveredEntities, "Entities not reachable from any article or linked contribution.", "info")

    const focusIds = unique([
        ...Object.values(gaps).flat().map(entry => entry.id),
        ...(subject ? [subject.id] : []),
    ])
    const stats = {
        scan: {
            problems: problemEntries.length,
            definitions: definitionEntries.length,
            improvements: improvementEntries.length,
            contributions: contributionEntries.length,
            entities: entityEntries.length,
        },
        gaps: Object.fromEntries(Object.entries(gaps).map(([key, entries]) => [key, entries.length])),
        totalGaps: Object.values(gaps).reduce((sum, entries) => sum + entries.length, 0),
    }
    return finishOutcome(index, null, findings.slice(0, MAX_FINDINGS), stats, {
        focusIds,
        queryParts: queryPartsFor(index, subject, MODE_BY_ID.get("research_gaps"), [
            "research gaps unsolved definitions missing origins advances article coverage",
            ...Object.values(gaps).flat().slice(0, 25).map(entry => labelFor(entry)),
        ]),
    })
}

function runEvidenceSearch(index, subject) {
    return finishOutcome(index, null, [], {}, {
        focusIds: subject ? [subject.id] : [],
        focusArticles: subject?.section === "articles" ? [subject.id] : [],
        queryParts: [],
    })
}

const HANDLERS = {
    problem_evolution: runProblemEvolution,
    definition_evolution: runDefinitionEvolution,
    entity_improvement_path: runEntityImprovementPath,
    problem_definitions_and_solutions: runProblemDefinitions,
    one_hop_neighbors: runOneHopNeighbors,
    problem_landscape: runProblemLandscape,
    entity_lineage: runEntityLineage,
    domain_overview: runDomainOverview,
    citation_context: runCitationContext,
    research_gaps: runResearchGaps,
    author_expertise: runAuthorExpertise,
    evidence_search: runEvidenceSearch,
}

function runMode(snapshot, { mode, subject: subjectInput, question: questionInput } = {}) {
    const definition = getModeDefinition(mode)
    const index = buildIndex(snapshot)
    const subject = resolveSubject(index, definition, subjectInput)
    const question = String(questionInput ?? "").trim()
    if (definition.questionRequired && !question) {
        throw new AnalysisError(`${definition.label} requires a question`, { code: "QUESTION_REQUIRED" })
    }
    const handler = HANDLERS[definition.id]
    if (!handler) throw new AnalysisError(`Analysis mode "${definition.id}" is not implemented`)
    const outcome = handler(index, subject, question)
    const stats = { ...outcome.stats }
    const warnings = [...(outcome.warnings || [])]
    if (stats.graphTruncated) warnings.push("The graph was truncated to keep the response manageable; findings and evidence still cover the full result.")
    return {
        mode: definition.id,
        label: definition.label,
        group: definition.group,
        description: definition.description,
        supportsGraph: definition.supportsGraph,
        subject,
        question: question || null,
        graph: outcome.graph,
        findings: outcome.findings || [],
        stats,
        focusIds: unique(outcome.focusIds || []),
        focusArticles: unique(outcome.focusArticles || []),
        queryParts: outcome.queryParts || [],
        warnings,
    }
}

function getSubjectOptions(snapshot, mode) {
    const definition = getModeDefinition(mode)
    if (definition.subjectTypes.length === 0) return []
    const index = buildIndex(snapshot)
    const any = definition.subjectTypes.includes("any")
    const options = []
    for (const entry of index.records.values()) {
        if (!any && !definition.subjectTypes.includes(typeFor(entry))) continue
        options.push({
            id: entry.record.id,
            label: labelFor(entry),
            type: typeFor(entry),
            section: entry.section,
            ...(entry.section === "entities" ? { kind: entry.record.kind || "entity" } : {}),
        })
    }
    options.sort((left, right) => left.label.localeCompare(right.label) || left.id.localeCompare(right.id))
    return options
}

module.exports = {
    MODE_DEFINITIONS,
    MAX_GRAPH_NODES,
    MAX_GRAPH_EDGES,
    listModes,
    getModeDefinition,
    runMode,
    getSubjectOptions,
    normalizeName,
    buildIndex,
    findSubjectEntry: (snapshot, id) => buildIndex(snapshot).records.get(id) || null,
}
