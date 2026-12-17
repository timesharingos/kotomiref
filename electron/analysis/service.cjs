const { exportDataset } = require("../api/dataset/export.cjs")
const { AnalysisError } = require("./errors.cjs")
const {
    listModes,
    getModeDefinition,
    runMode,
    getSubjectOptions: selectSubjectOptions,
} = require("./modes.cjs")

const DEFAULT_EVIDENCE_LIMIT = 12
const MAX_EVIDENCE_LIMIT = 30
const MAX_CONTEXT_CHARS = 80000
const MAX_ANALYSIS_QUESTION_CHARS = 8000
const SECTION_ORDER = ["domains", "entities", "authors", "affiliations", "signatures", "articles", "profiles"]

function unique(values) {
    return [...new Set(values.filter(Boolean))]
}

function clampInteger(value, fallback, min, max) {
    if (value === undefined || value === null || value === "") return fallback
    const number = Number(value)
    if (!Number.isFinite(number)) return fallback
    return Math.min(max, Math.max(min, Math.trunc(number)))
}

function decodeBuffer(input) {
    if (!input) return null
    if (Buffer.isBuffer(input.data)) return input.data
    const encoded = input.contentBase64 ?? input.base64 ?? (typeof input.data === "string" ? input.data : null)
    if (typeof encoded !== "string") return null
    const withoutPrefix = encoded.replace(/^data:[^;]+;base64,/i, "").replace(/\s+/g, "")
    return Buffer.from(withoutPrefix, "base64")
}

function buildContext({
    mode,
    label,
    subject,
    question,
    graph,
    findings,
    evidence,
    stats,
    warnings,
}) {
    const lines = ["# Kotomiref analysis context", ""]
    lines.push(`- Mode: ${label || mode} (\`${mode}\`)`)
    if (subject) {
        lines.push(`- Subject: ${subject.label} (\`${subject.id}\`, ${subject.type})`)
        if (subject.description) lines.push(`- Subject description: ${subject.description}`)
    }
    if (question) lines.push(`- Question: ${question}`)
    if (stats && typeof stats === "object") {
        const summary = Object.entries(stats)
            .filter(([key, value]) => !["graphNodes", "graphEdges", "graphTruncated", "sections", "gaps", "scan", "byKind"].includes(key)
                && (typeof value === "number" || typeof value === "string" || typeof value === "boolean"))
            .slice(0, 12)
            .map(([key, value]) => `${key}: ${value}`)
        if (summary.length > 0) lines.push(`- Summary: ${summary.join("; ")}`)
    }
    lines.push("")
    if (Array.isArray(findings) && findings.length > 0) {
        lines.push("## Deterministic findings", "")
        for (const item of findings) {
            const refs = (item.recordIds || []).slice(0, 6).join(", ")
            lines.push(`- [${item.severity || "info"}] ${item.title}: ${item.detail}${refs ? ` (refs: ${refs})` : ""}`)
        }
        lines.push("")
    }
    if (graph && graph.nodes?.length > 0) {
        lines.push("## Graph", "")
        const nodes = graph.nodes.slice(0, 100)
        lines.push(`Nodes (${graph.nodes.length}${graph.nodes.length > nodes.length ? ", first 100 shown" : ""}):`)
        for (const node of nodes) {
            const description = node.description ? ` — ${node.description}` : ""
            lines.push(`- ${node.label} [${node.type}] (\`${node.id}\`)${description}`)
        }
        const edges = graph.edges.slice(0, 160)
        if (edges.length > 0) {
            const labels = new Map(graph.nodes.map(node => [node.id, node.label]))
            lines.push("")
            lines.push(`Relationships (${graph.edges.length}${graph.edges.length > edges.length ? ", first 160 shown" : ""}):`)
            for (const edge of edges) {
                lines.push(`- ${labels.get(edge.from) || edge.from} --${edge.type}--> ${labels.get(edge.to) || edge.to}`)
            }
        }
        lines.push("")
    }
    if (Array.isArray(evidence) && evidence.length > 0) {
        lines.push("## Evidence", "")
        for (const item of evidence) {
            lines.push(`### [${item.id}] ${item.title}`)
            lines.push(`- Source: \`${item.sourceId}\` (${item.section}, ${item.kind}); locator: ${item.locator}; score: ${item.score}; reasons: ${(item.reasons || []).join(", ")}`)
            const text = String(item.text || "").trim()
            lines.push("")
            lines.push(text.split("\n").map(line => `> ${line}`).join("\n"))
            lines.push("")
        }
    }
    lines.push("## Use of this context", "")
    lines.push("- Ground claims in the evidence items and cite them as [E1], [E2], ...; deterministic findings and graph edges are library-derived leads, not proof.")
    lines.push("- Distinguish recorded facts from interpretation; state uncertainty and evidence gaps instead of inventing details.")
    lines.push("- Evidence quoting is from library metadata, abstracts and locally available full text; URL-only articles may be represented by metadata/abstract only.")
    if (Array.isArray(warnings) && warnings.length > 0) {
        lines.push("")
        lines.push("## Warnings", "")
        for (const warning of warnings.slice(0, 12)) lines.push(`- ${warning}`)
    }
    let context = lines.join("\n")
    if (context.length > MAX_CONTEXT_CHARS) {
        context = `${context.slice(0, MAX_CONTEXT_CHARS)}\n\n[Context truncated at ${MAX_CONTEXT_CHARS} characters.]`
    }
    return context
}

function createAnalysisService({
    dbProvider = (fn) => require("../config/default.cjs").invokeDb(fn),
    rag,
    reports,
    version = "0.0.0",
    embeddingStatusProvider = null,
    now = () => Date.now(),
    logger = null,
} = {}) {
    if (!rag) throw new Error("Analysis service requires a RAG engine")
    if (!reports) throw new Error("Analysis service requires a report store")

    function getSnapshot() {
        return dbProvider((db) => {
            if (!db) {
                throw new AnalysisError("The Kotomiref database is not initialized yet. Try again in a moment.", {
                    code: "DATABASE_NOT_READY",
                    status: 503,
                })
            }
            return exportDataset(db).data
        })
    }

    function findRecordLabel(snapshot, id) {
        if (!id) return null
        for (const section of SECTION_ORDER) {
            const record = (snapshot?.[section] || []).find(item => item?.id === id)
            if (record) return record.name || record.title || record.id
        }
        return null
    }

    function trimQuestion(value) {
        const question = String(value ?? "").trim()
        if (question.length > MAX_ANALYSIS_QUESTION_CHARS) {
            throw new AnalysisError(`Question is too long (max ${MAX_ANALYSIS_QUESTION_CHARS} characters)`, {
                code: "QUESTION_TOO_LONG",
            })
        }
        return question
    }

    function evidenceLimitFrom(value) {
        const limit = clampInteger(value, DEFAULT_EVIDENCE_LIMIT, 1, MAX_EVIDENCE_LIMIT)
        return limit
    }

    async function runAnalysis({ mode, subject, question, evidenceLimit, limit } = {}) {
        const definition = getModeDefinition(mode)
        const snapshot = getSnapshot()
        const trimmedQuestion = trimQuestion(question)
        const maxEvidence = evidenceLimitFrom(evidenceLimit ?? limit)
        const outcome = runMode(snapshot, {
            mode: definition.id,
            subject,
            question: trimmedQuestion,
        })
        const warnings = [...(outcome.warnings || [])]
        let evidence = []
        let retrieval = {
            strategy: "unavailable",
            embeddingModel: null,
            embeddingUsed: false,
            embeddingCandidates: 0,
            queryTerms: [],
            matchedTerms: 0,
            corpus: null,
            evidenceCount: 0,
        }
        try {
            const result = await rag.retrieveEvidence({
                snapshot,
                query: trimmedQuestion,
                queryParts: outcome.queryParts || [],
                focusIds: outcome.focusIds || [],
                focusArticles: outcome.focusArticles || [],
                limit: maxEvidence,
            })
            evidence = result.evidence || []
            retrieval = result.retrieval || retrieval
            warnings.push(...(result.warnings || []))
        } catch (error) {
            logger?.warn?.("[analysis] evidence retrieval failed", error)
            warnings.push(`Evidence retrieval failed; the analysis mode result is shown without evidence (${error.message}).`)
        }
        const finalWarnings = unique(warnings)
        const stats = {
            ...outcome.stats,
            evidenceCount: evidence.length,
        }
        const subjectInfo = outcome.subject
        const context = buildContext({
            mode: outcome.mode,
            label: outcome.label,
            subject: subjectInfo,
            question: trimmedQuestion,
            graph: outcome.graph,
            findings: outcome.findings,
            evidence,
            stats,
            warnings: finalWarnings,
        })
        return {
            ok: true,
            mode: outcome.mode,
            label: outcome.label,
            group: outcome.group,
            description: outcome.description,
            supportsGraph: outcome.supportsGraph,
            subject: subjectInfo,
            question: trimmedQuestion || null,
            graph: outcome.graph,
            findings: outcome.findings,
            evidence,
            stats,
            retrieval,
            context,
            warnings: finalWarnings,
            generatedAt: new Date(now()).toISOString(),
            version,
        }
    }

    async function retrieveEvidence({ query, subject, limit } = {}) {
        const searchQuery = trimQuestion(query)
        if (!searchQuery) {
            throw new AnalysisError("A query is required for evidence search", { code: "QUESTION_REQUIRED" })
        }
        const snapshot = getSnapshot()
        let subjectInfo = null
        if (subject) {
            for (const section of SECTION_ORDER) {
                const record = (snapshot?.[section] || []).find(item => item?.id === subject)
                if (record) {
                    subjectInfo = {
                        id: record.id,
                        label: record.name || record.title || record.id,
                        section,
                        type: section === "entities" ? (record.kind || "entity") : section.replace(/s$/, ""),
                    }
                    break
                }
            }
            if (!subjectInfo) {
                throw new AnalysisError(`No record found for subject "${subject}"`, { code: "SUBJECT_NOT_FOUND" })
            }
        }
        const maxEvidence = evidenceLimitFrom(limit)
        const focusIds = subjectInfo ? [subjectInfo.id] : []
        const focusArticles = subjectInfo?.section === "articles" ? [subjectInfo.id] : []
        const result = await rag.retrieveEvidence({
            snapshot,
            query: searchQuery,
            queryParts: [],
            focusIds,
            focusArticles,
            limit: maxEvidence,
        })
        const warnings = unique(result.warnings || [])
        const context = buildContext({
            mode: "evidence_search",
            label: "Evidence Search (RAG)",
            subject: subjectInfo,
            question: searchQuery,
            graph: null,
            findings: [],
            evidence: result.evidence || [],
            stats: { evidenceCount: (result.evidence || []).length },
            warnings,
        })
        return {
            ok: true,
            mode: "evidence_search",
            query: searchQuery,
            subject: subjectInfo,
            evidence: result.evidence || [],
            retrieval: result.retrieval,
            context,
            warnings,
            generatedAt: new Date(now()).toISOString(),
            version,
        }
    }

    async function getModes() {
        let embedding = { configured: false, model: null }
        try {
            if (typeof embeddingStatusProvider === "function") {
                embedding = await embeddingStatusProvider()
            }
        } catch {
            // Status reporting must not block mode listing.
        }
        return {
            ok: true,
            modes: listModes(),
            embedding,
            version,
        }
    }

    async function getStatus() {
        let embedding = { configured: false, model: null }
        try {
            if (typeof embeddingStatusProvider === "function") {
                embedding = await embeddingStatusProvider()
            }
        } catch {
            // Ignore configuration errors when reporting status.
        }
        return {
            ok: true,
            version,
            embedding,
            reportsDir: reports.reportsDir,
            cacheDir: rag.cacheDir,
            modes: listModes().length,
        }
    }

    async function subjectOptions(mode) {
        const snapshot = getSnapshot()
        return { ok: true, mode: getModeDefinition(mode).id, options: selectSubjectOptions(snapshot, mode) }
    }

    async function normalizeReportInput(input = {}) {
        let modeId = typeof input.mode === "string" && input.mode.trim() ? input.mode.trim() : null
        let modeLabel = typeof input.modeLabel === "string" && input.modeLabel.trim() ? input.modeLabel.trim() : null
        if (modeId) {
            try {
                const definition = getModeDefinition(modeId)
                modeId = definition.id
                modeLabel = modeLabel || definition.label
            } catch {
                // Reports may use a custom mode label; keep the supplied value.
            }
        }
        const subject = typeof input.subject === "string" ? input.subject.trim() : null
        let subjectLabel = typeof input.subjectLabel === "string" && input.subjectLabel.trim()
            ? input.subjectLabel.trim()
            : null
        if (subject && !subjectLabel) {
            try {
                subjectLabel = findRecordLabel(getSnapshot(), subject)
            } catch {
                subjectLabel = null
            }
        }
        let evidence = input.evidence
        if (typeof evidence === "string" && evidence.trim()) {
            try {
                evidence = JSON.parse(evidence)
            } catch (error) {
                throw new AnalysisError(`evidence must be valid JSON when supplied as text (${error.message})`, {
                    code: "REPORT_EVIDENCE_INVALID",
                })
            }
        }
        const images = (Array.isArray(input.images) ? input.images : []).map(image => ({
            name: image?.name,
            data: decodeBuffer(image),
        }))
        const pdfInput = input.pdf && typeof input.pdf === "object" ? input.pdf : null
        const pdf = pdfInput ? { name: pdfInput.name, data: decodeBuffer(pdfInput) } : null
        let tags = input.tags
        if (typeof tags === "string" && tags.trim().startsWith("[")) {
            try {
                tags = JSON.parse(tags)
            } catch {
                // Let the report store treat it as a plain comma-separated string.
            }
        }
        return {
            title: input.title,
            mode: modeId,
            modeLabel,
            subject,
            subjectLabel,
            question: typeof input.question === "string" ? input.question.trim() : null,
            tags,
            reportMarkdown: input.reportMarkdown ?? input.markdown ?? input.report ?? "",
            evidence,
            images,
            pdf,
        }
    }

    async function createReport(input = {}) {
        const normalized = await normalizeReportInput(input)
        const result = await reports.createReport(normalized)
        return {
            ok: true,
            id: result.report.id,
            report: result.summary,
        }
    }

    async function listReports(options = {}) {
        const result = await reports.listReports(options)
        return { ok: true, ...result }
    }

    async function getReport(id) {
        const report = await reports.getReport(id)
        const images = (report.images || []).map(image => ({
            ...image,
            url: `/api/v1/analyses/${encodeURIComponent(report.id)}/assets/${encodeURIComponent(image.name)}`,
        }))
        const pdf = report.pdf
            ? { ...report.pdf, url: `/api/v1/analyses/${encodeURIComponent(report.id)}/pdf` }
            : null
        return {
            ok: true,
            report: {
                ...report,
                images,
                pdf,
            },
        }
    }

    async function getReportForUi(id) {
        const report = await reports.getReportForUi(id)
        return { ok: true, report }
    }

    async function deleteReport(id) {
        return { ok: true, ...(await reports.deleteReport(id)) }
    }

    async function getAsset(id, name) {
        return reports.getAsset(id, name)
    }

    async function getPdf(id) {
        return reports.getPdf(id)
    }

    return {
        version,
        getSnapshot,
        runAnalysis,
        retrieveEvidence,
        getModes,
        getStatus,
        subjectOptions,
        createReport,
        listReports,
        getReport,
        getReportForUi,
        deleteReport,
        getAsset,
        getPdf,
    }
}

module.exports = {
    createAnalysisService,
    buildContext,
    DEFAULT_EVIDENCE_LIMIT,
    MAX_EVIDENCE_LIMIT,
    MAX_CONTEXT_CHARS,
}
