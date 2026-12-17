const { getSampleDataset } = require("../api/dataset/sample.cjs")
const {
    listModes,
    runMode,
    getSubjectOptions,
    getModeDefinition,
    buildIndex,
    MAX_GRAPH_NODES,
} = require("./modes.cjs")

function clone(value) {
    return JSON.parse(JSON.stringify(value))
}

function gapDataset() {
    const dataset = clone(getSampleDataset())
    dataset.entities.push(
        {
            id: "problem:future",
            kind: "problem",
            name: "Future context problem",
            description: "A later problem in the evolution chain",
            subject: "domain:llm",
            evolution: ["problem:long-context"],
        },
        {
            id: "definition:next",
            kind: "definition",
            name: "Next definition",
            subject: "domain:llm",
            evolution: [],
        },
        {
            id: "definition:unsolved",
            kind: "definition",
            name: "Unsolved definition",
            description: "No contribution solves this definition",
            subject: "domain:llm",
            refines: ["problem:long-context"],
        },
        {
            id: "problem:no-def",
            kind: "problem",
            name: "Problem without definitions",
            subject: "domain:llm",
        },
        {
            id: "improvement:incomplete",
            kind: "improvement",
            name: "Incomplete improvement",
            subject: "domain:llm",
        },
        {
            id: "contribution:unlinked",
            kind: "contribution",
            name: "Unlinked contribution",
            subject: "domain:llm",
            improvements: ["improvement:sparse-attention"],
        },
        {
            id: "object:uncovered",
            kind: "object",
            name: "Uncovered object",
            subject: "domain:llm",
        },
    )
    dataset.entities.find(item => item.id === "definition:long-context-scenario").evolution = ["definition:next"]
    dataset.profiles.push({
        id: "profile:p5",
        kind: "profile",
        title: "Follow-up work on FlashAttention",
        publication: "Follow-up Venue",
        year: 2026,
        citations: ["profile:p3"],
    })
    return dataset
}

function edgeTypes(result) {
    return new Set((result.graph?.edges || []).map(edge => edge.type))
}

function nodeIds(result) {
    return new Set((result.graph?.nodes || []).map(node => node.id))
}

describe("analysis query modes", () => {
    test("lists legacy graph modes, new analysis modes and evidence search", () => {
        const modes = listModes()
        expect(modes.map(mode => mode.id)).toEqual([
            "problem_evolution",
            "definition_evolution",
            "entity_improvement_path",
            "problem_definitions_and_solutions",
            "one_hop_neighbors",
            "problem_landscape",
            "entity_lineage",
            "domain_overview",
            "citation_context",
            "research_gaps",
            "author_expertise",
            "evidence_search",
        ])
        expect(getModeDefinition("problemLandscape").id).toBe("problem_landscape")
        expect(() => getModeDefinition("no_such_mode")).toThrow(/Unknown analysis mode/)
        expect(modes.find(mode => mode.id === "problem_landscape").subjectTypes).toEqual(["problem"])
        expect(modes.find(mode => mode.id === "research_gaps").requiresSubject).toBe(false)
        expect(modes.find(mode => mode.id === "evidence_search").questionRequired).toBe(true)
    })

    test("follows problem and definition evolution chains", () => {
        const dataset = gapDataset()
        const problem = runMode(dataset, { mode: "problem_evolution", subject: "problem:future" })
        expect([...nodeIds(problem)]).toEqual(expect.arrayContaining(["problem:future", "problem:long-context"]))
        expect(edgeTypes(problem).has("evolution")).toBe(true)
        expect(problem.graph.edges).toEqual(expect.arrayContaining([
            { from: "problem:future", to: "problem:long-context", type: "evolution" },
        ]))

        const definition = runMode(dataset, { mode: "definition_evolution", subject: "definition:long-context-scenario" })
        expect([...nodeIds(definition)]).toEqual(expect.arrayContaining([
            "definition:long-context-scenario",
            "definition:next",
        ]))
        expect(definition.graph.edges).toEqual(expect.arrayContaining([
            { from: "definition:long-context-scenario", to: "definition:next", type: "evolution" },
        ]))

        const leaf = runMode(dataset, { mode: "problem_evolution", subject: "problem:long-context" })
        expect(leaf.graph.nodes).toHaveLength(1)
        expect(leaf.findings[0].title).toBe("No evolution links")
    })

    test("maps a problem landscape and flags unsolved definitions", () => {
        const result = runMode(gapDataset(), { mode: "problem_landscape", subject: "problem:long-context" })
        expect([...nodeIds(result)]).toEqual(expect.arrayContaining([
            "problem:long-context",
            "definition:long-context-scenario",
            "definition:unsolved",
            "contribution:sparse-attention-8k",
            "improvement:sparse-attention",
            "algorithm:flash-attention",
            "object:transformer",
            "article:sparse-attention",
            "article:flash-attention",
        ]))
        expect([...edgeTypes(result)]).toEqual(expect.arrayContaining(["refines", "solutionTo", "improvement", "algorithm", "object", "entityTag"]))
        expect(result.stats.unsolvedDefinitions).toBe(1)
        expect(result.findings.some(item => item.title === "Unsolved definitions")).toBe(true)
        expect(result.findings.some(item => item.recordIds?.includes("definition:unsolved"))).toBe(true)
    })

    test("traces entity lineage and legacy improvement path", () => {
        const dataset = gapDataset()
        const lineage = runMode(dataset, { mode: "entity_lineage", subject: "object:transformer" })
        expect([...nodeIds(lineage)]).toEqual(expect.arrayContaining([
            "object:transformer",
            "improvement:sparse-attention",
            "contribution:sparse-attention-8k",
            "article:sparse-attention",
            "article:flash-attention",
        ]))
        expect(lineage.graph.edges).toEqual(expect.arrayContaining([
            { from: "improvement:sparse-attention", to: "object:attention", type: "advance" },
            { from: "object:transformer", to: "improvement:sparse-attention", type: "origin" },
        ]))
        expect(lineage.stats.improvements).toBe(1)
        expect(lineage.stats.years).toEqual(expect.arrayContaining([2025, 2026]))
        expect(lineage.findings.some(item => item.category === "timeline")).toBe(true)

        const legacy = runMode(dataset, { mode: "entity_improvement_path", subject: "object:transformer" })
        expect([...nodeIds(legacy)]).not.toContain("improvement:sparse-attention")
        const legacyOnAdvance = runMode(dataset, { mode: "entity_improvement_path", subject: "object:attention" })
        expect([...nodeIds(legacyOnAdvance)]).toEqual(expect.arrayContaining([
            "object:attention",
            "improvement:sparse-attention",
            "object:transformer",
        ]))
        expect(legacyOnAdvance.graph.edges).toEqual(expect.arrayContaining([
            { from: "improvement:sparse-attention", to: "object:attention", type: "advance" },
            { from: "object:transformer", to: "improvement:sparse-attention", type: "origin" },
        ]))
    })

    test("summarizes a domain, including subdomains, entities, articles and authors", () => {
        const dataset = gapDataset()
        const llm = runMode(dataset, { mode: "domain_overview", subject: "domain:llm" })
        expect(llm.stats.domains).toBe(1)
        expect(llm.stats.articles).toBe(2)
        expect(llm.stats.byKind.improvement).toBe(2)
        expect(llm.findings.some(item => item.category === "authors")).toBe(true)
        expect(nodeIds(llm).has("article:sparse-attention")).toBe(true)

        const nlp = runMode(dataset, { mode: "domain_overview", subject: "domain:nlp" })
        expect(nlp.stats.domains).toBe(2)
        expect([...nodeIds(nlp)]).toEqual(expect.arrayContaining(["domain:nlp", "domain:llm"]))
        expect(nlp.graph.edges).toEqual(expect.arrayContaining([{ from: "domain:llm", to: "domain:nlp", type: "parent" }]))
    })

    test("inspects citation context, co-citation, coupling and shared entities", () => {
        const dataset = gapDataset()
        const profile = runMode(dataset, { mode: "citation_context", subject: "profile:p3" })
        expect(profile.stats.incoming).toBe(3)
        expect(profile.stats.libraryCitations).toBe(3)
        expect([...nodeIds(profile)]).toEqual(expect.arrayContaining(["profile:p3", "profile:p1", "profile:p2", "article:sparse-attention"]))
        expect(profile.findings.some(item => item.title === "Citing works")).toBe(true)

        const article = runMode(dataset, { mode: "citation_context", subject: "article:sparse-attention" })
        expect(article.stats.outgoing).toBe(2)
        expect(article.stats.sharedEntities).toBe(0)
        expect(article.findings.some(item => item.title === "Co-cited profiles")).toBe(true)
        expect(article.findings.some(item => item.title === "Bibliographic coupling")).toBe(true)
        expect([...nodeIds(article)]).toEqual(expect.arrayContaining(["article:sparse-attention", "profile:p1", "profile:p2", "profile:p3", "profile:p4", "article:flash-attention"]))
    })

    test("summarizes author and signature expertise", () => {
        const dataset = gapDataset()
        const author = runMode(dataset, { mode: "author_expertise", subject: "author:alice" })
        expect(author.stats.articles).toBe(2)
        expect(author.stats.signatures).toBe(2)
        expect(author.stats.profiles).toBe(3)
        expect([...nodeIds(author)]).toEqual(expect.arrayContaining(["author:alice", "article:sparse-attention", "article:flash-attention", "object:transformer"]))
        expect(author.findings.some(item => item.title === "Recurring entities")).toBe(true)
        expect(author.findings.some(item => item.title === "Collaborators")).toBe(true)

        const signature = runMode(dataset, { mode: "author_expertise", subject: "signature:alice@lab" })
        expect(signature.stats.signatures).toBe(1)
        expect(signature.stats.articles).toBe(2)
    })

    test("detects research gaps globally and within a domain", () => {
        const dataset = gapDataset()
        const global = runMode(dataset, { mode: "research_gaps" })
        expect(global.graph).toBeNull()
        expect(global.stats.gaps.unsolvedDefinitions).toBe(2)
        expect(global.stats.gaps.problemsWithoutDefinitions).toBe(2)
        expect(global.stats.gaps.improvementsWithoutOrigins).toBe(1)
        expect(global.stats.gaps.improvementsWithoutAdvances).toBe(1)
        expect(global.stats.gaps.contributionsWithoutArticles).toBe(1)
        for (const expected of ["definition:unsolved", "problem:no-def", "improvement:incomplete", "contribution:unlinked"]) {
            expect(global.findings.some(item => item.recordIds?.includes(expected))).toBe(true)
        }
        expect(global.findings.some(item => item.recordIds?.includes("object:uncovered"))).toBe(true)
        expect(global.stats.totalGaps).toBeGreaterThanOrEqual(6)

        const scoped = runMode(dataset, { mode: "research_gaps", subject: "domain:llm" })
        expect(scoped.stats.gaps).toEqual(global.stats.gaps)
        const nlp = runMode(dataset, { mode: "research_gaps", subject: "domain:nlp" })
        expect(nlp.stats.gaps).toEqual(global.stats.gaps)
    })

    test("supports problem definitions, one-hop neighbors and RAG evidence placeholder", () => {
        const dataset = gapDataset()
        const definitions = runMode(dataset, { mode: "problem_definitions_and_solutions", subject: "problem:long-context" })
        expect([...nodeIds(definitions)]).toEqual(expect.arrayContaining([
            "problem:long-context",
            "definition:long-context-scenario",
            "contribution:sparse-attention-8k",
        ]))
        expect(definitions.graph.edges).toEqual(expect.arrayContaining([
            { from: "definition:long-context-scenario", to: "problem:long-context", type: "refines" },
            { from: "contribution:sparse-attention-8k", to: "definition:long-context-scenario", type: "solutionTo" },
        ]))

        const neighbors = runMode(dataset, { mode: "one_hop_neighbors", subject: "object:transformer" })
        expect([...nodeIds(neighbors)]).toEqual(expect.arrayContaining([
            "object:transformer",
            "article:sparse-attention",
            "improvement:sparse-attention",
        ]))
        expect(neighbors.stats.neighbors).toBeGreaterThan(3)

        const rag = runMode(dataset, { mode: "evidence_search", question: "what is sparse attention?" })
        expect(rag.graph).toBeNull()
        expect(rag.findings).toEqual([])
        expect(rag.queryParts).toEqual([])
    })

    test("validates subjects and required questions", () => {
        const dataset = getSampleDataset()
        expect(() => runMode(dataset, { mode: "problem_landscape" })).toThrow(/requires a subject/)
        expect(() => runMode(dataset, { mode: "problem_landscape", subject: "problem:missing" })).toThrow(/No record found/)
        expect(() => runMode(dataset, { mode: "domain_overview", subject: "problem:long-context" })).toThrow(/not valid/)
        expect(() => runMode(dataset, { mode: "research_gaps", subject: "problem:long-context" })).toThrow(/not valid/)
        expect(() => runMode(dataset, { mode: "evidence_search" })).toThrow(/requires a question/)
    })

    test("offers subject options by mode", () => {
        const dataset = getSampleDataset()
        expect(getSubjectOptions(dataset, "problem_landscape").map(item => item.id)).toEqual(["problem:long-context"])
        expect(getSubjectOptions(dataset, "domain_overview").map(item => item.id)).toEqual(["domain:llm", "domain:nlp"])
        expect(getSubjectOptions(dataset, "citation_context").map(item => item.id)).toEqual(expect.arrayContaining(["article:sparse-attention", "profile:p1"]))
        expect(getSubjectOptions(dataset, "author_expertise").map(item => item.id)).toEqual(expect.arrayContaining(["author:alice", "signature:alice@lab"]))
        expect(getSubjectOptions(dataset, "evidence_search")).toEqual([])
        expect(getSubjectOptions(dataset, "one_hop_neighbors").length).toBeGreaterThan(10)
    })

    test("caps very large graphs while keeping the result structure", () => {
        const dataset = clone(getSampleDataset())
        const entities = dataset.entities
        for (let index = 0; index < MAX_GRAPH_NODES + 30; index += 1) {
            entities.push({
                id: `object:extra-${index}`,
                kind: "object",
                name: `Extra ${index}`,
                subject: "domain:llm",
                relations: ["object:transformer"],
            })
        }
        const result = runMode(dataset, { mode: "domain_overview", subject: "domain:llm" })
        expect(result.graph.nodes.length).toBeLessThanOrEqual(MAX_GRAPH_NODES)
        expect(result.stats.graphTruncated).toBe(true)
        expect(result.warnings.some(item => /truncated/.test(item))).toBe(true)
        expect(buildIndex(dataset).records.has("object:extra-0")).toBe(true)
    })
})
