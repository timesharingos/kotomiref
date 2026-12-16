const fs = require("node:fs")
const path = require("node:path")
const { SECTIONS, refId } = require("../api/dataset/common.cjs")
const { buildCatalogFromExportData } = require("../api/dataset/library.cjs")
const {
    extractTextFromFile,
    fetchReadableUrl,
} = require("./sources.cjs")

const SECTION_SET = new Set(SECTIONS)
const DEFAULT_CATALOG_LIMIT = 100
const DEFAULT_SEARCH_LIMIT = 15
const DEFAULT_READ_CHARS = 50000
const MAX_TOOL_ERRORS = 30
const MAX_TOOL_WARNINGS = 15

const TOOL_DEFINITIONS = [
    {
        type: "function",
        function: {
            name: "get_library_catalog",
            description:
                "List existing library objects as a compact catalog of ids and display fields. Start here to see what profiles, entities, domains, authors, affiliations, signatures and articles already exist. Sections may be truncated; use search_library for targeted discovery.",
            parameters: {
                type: "object",
                properties: {
                    sections: {
                        type: "array",
                        items: { type: "string", enum: SECTIONS },
                        description: "Optional subset of sections to return.",
                    },
                    limit: {
                        type: "integer",
                        minimum: 1,
                        maximum: 500,
                        description: "Maximum items per section (default 100).",
                    },
                },
                additionalProperties: false,
            },
        },
    },
    {
        type: "function",
        function: {
            name: "search_library",
            description:
                "Search the existing library by keywords across names, titles, descriptions, abstracts, authors, venues, DOIs and related object names. All whitespace-separated terms must match. Returns compact matches with ids and snippets.",
            parameters: {
                type: "object",
                properties: {
                    query: { type: "string", description: "Search terms, e.g. an author, title, venue or concept." },
                    sections: {
                        type: "array",
                        items: { type: "string", enum: SECTIONS },
                        description: "Optional subset of sections to search.",
                    },
                    limit: {
                        type: "integer",
                        minimum: 1,
                        maximum: 40,
                        description: "Maximum results (default 15).",
                    },
                },
                required: ["query"],
                additionalProperties: false,
            },
        },
    },
    {
        type: "function",
        function: {
            name: "get_library_records",
            description:
                "Fetch full existing library records by id. Use this after catalog/search to inspect relations, metadata, provenance, abstracts and exact ids before referencing or updating an object. Requesting more than 20 ids is not allowed.",
            parameters: {
                type: "object",
                properties: {
                    ids: {
                        type: "array",
                        items: { type: "string" },
                        minItems: 1,
                        maxItems: 20,
                        description: "Record ids from catalog/search or ids found inside referenced records.",
                    },
                },
                required: ["ids"],
                additionalProperties: false,
            },
        },
    },
    {
        type: "function",
        function: {
            name: "read_library_article",
            description:
                "Read the full text of an existing library article. Pass an article id, or a profile id to resolve the article that owns that profile. If the library has a local PDF/text/Markdown/DOCX file for the article, its text is extracted; otherwise metadata and abstracts are returned with a note.",
            parameters: {
                type: "object",
                properties: {
                    id: { type: "string", description: "Article id or profile id." },
                    maxChars: {
                        type: "integer",
                        minimum: 1000,
                        maximum: 60000,
                        description: "Maximum characters to return (default 50000).",
                    },
                },
                required: ["id"],
                additionalProperties: false,
            },
        },
    },
    {
        type: "function",
        function: {
            name: "fetch_url",
            description:
                "Fetch a public http(s) URL or DOI and return readable text. Handles HTML pages, plain text, JSON and PDFs. Use for paper pages, arXiv, DOI landing pages or publisher metadata. Private/local URLs are blocked. Publisher pages may fail or return little text; if so, ask the user to paste the content instead of guessing.",
            parameters: {
                type: "object",
                properties: {
                    url: { type: "string", description: "Public http(s) URL or DOI (e.g. 10.1000/example)." },
                    maxChars: {
                        type: "integer",
                        minimum: 1000,
                        maximum: 60000,
                        description: "Maximum characters to return (default 30000).",
                    },
                },
                required: ["url"],
                additionalProperties: false,
            },
        },
    },
    {
        type: "function",
        function: {
            name: "validate_dataset",
            description:
                "Dry-run validate a candidate merge-mode dataset against the current library and format rules. Never writes to the database. Returns validation errors, warnings and predicted counts. Use this to self-check before calling submit_dataset.",
            parameters: {
                type: "object",
                properties: {
                    dataset: {
                        type: "object",
                        description: "Complete Kotomiref dataset object to validate.",
                    },
                },
                required: ["dataset"],
                additionalProperties: false,
            },
        },
    },
    {
        type: "function",
        function: {
            name: "submit_dataset",
            description:
                "Submit the final merge-mode dataset candidate for human review. Validation runs first; if valid, the agent run finishes and the candidate is shown to the user for editing and confirmation import. It never writes to the database. If validation fails, fix the reported errors and call submit_dataset again.",
            parameters: {
                type: "object",
                properties: {
                    dataset: {
                        type: "object",
                        description: "Final complete Kotomiref dataset object.",
                    },
                },
                required: ["dataset"],
                additionalProperties: true,
            },
        },
    },
]

function textOf(value, max = 240) {
    const text = String(value ?? "").replace(/\s+/g, " ").trim()
    return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

function buildSearchContext(snapshot) {
    const records = new Map()
    const sections = {}
    for (const section of SECTIONS) {
        const items = Array.isArray(snapshot[section]) ? snapshot[section] : []
        sections[section] = items
        for (const record of items) {
            if (record && typeof record.id === "string") {
                records.set(record.id, { section, record })
            }
        }
    }

    function nameOf(id) {
        const entry = records.get(id)
        if (!entry) return ""
        const { record } = entry
        return record.name || record.title || ""
    }

    function namesOf(refs) {
        if (!Array.isArray(refs)) return ""
        return refs.map(ref => nameOf(refId(ref))).filter(Boolean).join(" ")
    }

    const signatureName = id => records.get(id)?.record?.name || ""
    const profileTitle = id => records.get(id)?.record?.title || ""
    const authorName = id => records.get(id)?.record?.name || ""
    const affiliationName = id => records.get(id)?.record?.name || ""

    const entries = []
    const sectionOrder = new Map(SECTIONS.map((section, index) => [section, index]))

    for (const section of SECTIONS) {
        for (const record of sections[section]) {
            if (!record || typeof record.id !== "string") continue
            let haystack = ""
            let label = record.name || record.title || ""
            let snippet = ""
            if (section === "domains") {
                haystack = [
                    record.id, record.level, record.name, record.description,
                    nameOf(refId(record.parent)),
                ].filter(Boolean).join(" ")
                snippet = [record.level, textOf(record.description)].filter(Boolean).join(" · ")
            } else if (section === "entities") {
                haystack = [
                    record.id, record.kind, record.name, record.description,
                    nameOf(refId(record.subject)),
                    namesOf(record.aliases), namesOf(record.parents), namesOf(record.relations),
                    record.metric, record.metricResultString,
                ].filter(Boolean).join(" ")
                snippet = [record.kind, textOf(record.description || record.metric)].filter(Boolean).join(" · ")
            } else if (section === "authors") {
                haystack = [record.id, record.name, namesOf(record.affiliations)].filter(Boolean).join(" ")
                snippet = textOf(namesOf(record.affiliations))
            } else if (section === "affiliations") {
                haystack = [record.id, record.name, nameOf(refId(record.parent))].filter(Boolean).join(" ")
                snippet = textOf(record.parent ? `Parent: ${nameOf(refId(record.parent))}` : "")
            } else if (section === "signatures") {
                const author = authorName(refId(record.author))
                const affiliation = affiliationName(refId(record.affiliation))
                haystack = [record.id, record.name, author, affiliation].filter(Boolean).join(" ")
                snippet = [author, affiliation].filter(Boolean).join(" · ")
            } else if (section === "articles") {
                const profileTitles = (record.profiles || []).map(ref => profileTitle(refId(ref)))
                haystack = [
                    record.id, record.title, record.path, ...profileTitles,
                    namesOf(record.entityTags), namesOf(record.contributions),
                ].filter(Boolean).join(" ")
                snippet = textOf(profileTitles.join("; "))
            } else if (section === "profiles") {
                const signatureNames = (record.signatures || []).map(ref => signatureName(refId(ref)))
                const citationTitles = (record.citations || []).map(ref => profileTitle(refId(ref)))
                haystack = [
                    record.id, record.title, record.index, record.publication,
                    record.doi, record.abstract, ...signatureNames, ...citationTitles,
                ].filter(Boolean).join(" ")
                snippet = [record.publication, record.year, record.doi, textOf(record.abstract)]
                    .filter(value => value !== undefined && value !== null && value !== "")
                    .join(" · ")
            }
            entries.push({
                section,
                record,
                label: String(label || record.id),
                haystack: haystack.toLowerCase(),
                snippet,
                order: sectionOrder.get(section) ?? 99,
            })
        }
    }
    return { entries, sections, records }
}

function compactSearchItem(entry) {
    const { section, record } = entry
    if (section === "profiles") {
        const item = { section, id: record.id }
        if (record.title) item.title = record.title
        if (record.publication) item.publication = record.publication
        if (record.year !== undefined) item.year = record.year
        if (record.doi) item.doi = record.doi
        if (entry.snippet) item.snippet = entry.snippet
        return item
    }
    if (section === "entities") {
        return {
            section,
            id: record.id,
            kind: record.kind,
            name: record.name,
            ...(entry.snippet ? { snippet: entry.snippet } : {}),
        }
    }
    if (section === "domains") {
        return {
            section,
            id: record.id,
            level: record.level,
            name: record.name,
            ...(entry.snippet ? { snippet: entry.snippet } : {}),
        }
    }
    if (section === "articles") {
        return {
            section,
            id: record.id,
            title: record.title,
            ...(entry.snippet ? { snippet: entry.snippet } : {}),
        }
    }
    return {
        section,
        id: record.id,
        name: record.name,
        ...(entry.snippet ? { snippet: entry.snippet } : {}),
    }
}

function normalizeInputText(value, maxLength = 500) {
    return textOf(value, maxLength)
}

function toInteger(value, fallback, min, max) {
    if (value === undefined || value === null || value === "") return fallback
    const parsed = Number(value)
    if (!Number.isFinite(parsed)) return fallback
    return Math.min(max, Math.max(min, Math.trunc(parsed)))
}

function resolveLocalArticlePath(value) {
    if (!value || typeof value !== "string") return null
    if (/^https?:\/\//i.test(value)) return { type: "url", value }
    const candidates = [value]
    if (!path.isAbsolute(value)) candidates.push(path.resolve(process.cwd(), value))
    for (const candidate of candidates) {
        try {
            if (fs.existsSync(candidate)) return { type: "file", value: candidate }
        } catch {
            // Try the next candidate.
        }
    }
    return null
}

function fallbackArticleText(article, profiles) {
    const lines = []
    const title = article?.title || profiles[0]?.title || ""
    if (title) lines.push(`Title: ${title}`)
    if (article?.path) lines.push(`Path: ${article.path}`)
    for (const profile of profiles) {
        const meta = [profile.publication, profile.year, profile.doi].filter(Boolean).join(" · ")
        if (meta) lines.push(`Profile ${profile.id}: ${meta}`)
        if (profile.abstract) lines.push(`Abstract: ${profile.abstract}`)
    }
    return lines.join("\n")
}

function makeValidationPayload(validation) {
    if (!validation || typeof validation !== "object") {
        return { ok: false, errors: [{ path: "$", message: "Validator returned no result" }], warnings: [] }
    }
    const errors = Array.isArray(validation.errors) ? validation.errors : []
    const warnings = Array.isArray(validation.warnings) ? validation.warnings : []
    const payload = {
        ok: validation.ok === true,
        errorCount: errors.length,
        warningCount: warnings.length,
        errors: errors.slice(0, MAX_TOOL_ERRORS),
        warnings: warnings.slice(0, MAX_TOOL_WARNINGS),
    }
    if (errors.length > MAX_TOOL_ERRORS) {
        payload.note = `Only the first ${MAX_TOOL_ERRORS} errors are shown.`
    }
    if (validation.summary) payload.summary = validation.summary
    return payload
}

function validationSummary(validation) {
    if (!validation) return "No validation result"
    if (validation.ok) {
        const records = validation.summary?.records
        if (records) {
            return `Valid merge dataset: ${records.created} create, ${records.updated} update`
        }
        return "Valid merge dataset"
    }
    const errors = Array.isArray(validation.errors) ? validation.errors : []
    const first = errors[0]?.message || "unknown validation error"
    return `Invalid dataset (${errors.length} error${errors.length === 1 ? "" : "s"}): ${textOf(first, 160)}`
}

function parseDatasetArg(value) {
    if (typeof value === "string") {
        try {
            const parsed = JSON.parse(value)
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed
        } catch {
            return null
        }
        return null
    }
    return value && typeof value === "object" && !Array.isArray(value) ? value : null
}

/**
 * Build the tool executor for one agent run. The snapshot is the exported
 * library taken before the run; validateCandidate is a side-effect-free dry
 * run against the current database.
 */
function createLibraryToolkit({
    snapshot,
    validateCandidate,
    stateVersion = snapshot?.stateVersion || "",
    extractFile = extractTextFromFile,
    fetchUrl = fetchReadableUrl,
    resolveArticlePath = resolveLocalArticlePath,
} = {}) {
    if (!snapshot || typeof snapshot !== "object") throw new Error("A library snapshot is required")
    if (typeof validateCandidate !== "function") throw new Error("validateCandidate is required")
    const searchContext = buildSearchContext(snapshot)
    const catalog = buildCatalogFromExportData(snapshot)

    async function executeGetCatalog(args = {}) {
        const requested = Array.isArray(args.sections) && args.sections.length > 0
            ? args.sections
            : [...SECTIONS]
        const invalid = requested.filter(section => !SECTION_SET.has(section))
        if (invalid.length > 0) {
            return {
                ok: false,
                content: { ok: false, error: `Unknown section(s): ${invalid.join(", ")}. Valid: ${SECTIONS.join(", ")}` },
                summary: `Unknown section(s): ${invalid.join(", ")}`,
            }
        }
        const limit = toInteger(args.limit, DEFAULT_CATALOG_LIMIT, 1, 500)
        const sections = {}
        const truncatedSections = []
        for (const section of requested) {
            const all = catalog.data[section] || []
            sections[section] = all.slice(0, limit)
            if (all.length > limit) truncatedSections.push(section)
        }
        const content = {
            ok: true,
            stateVersion,
            counts: catalog.counts,
            limitPerSection: limit,
            sections,
            truncatedSections,
        }
        if (truncatedSections.length > 0) {
            content.note = "Some sections were truncated; use search_library or raise limit to inspect more."
        }
        return {
            ok: true,
            content,
            summary: `Catalog: ${requested.map(section => `${section} ${catalog.counts[section] ?? 0}`).join(", ")}`,
        }
    }

    async function executeSearch(args = {}) {
        const query = String(args.query ?? "").trim()
        if (!query) {
            return {
                ok: false,
                content: { ok: false, error: "query is required" },
                summary: "search_library: query is required",
            }
        }
        const requested = Array.isArray(args.sections) && args.sections.length > 0
            ? args.sections
            : [...SECTIONS]
        const invalid = requested.filter(section => !SECTION_SET.has(section))
        if (invalid.length > 0) {
            return {
                ok: false,
                content: { ok: false, error: `Unknown section(s): ${invalid.join(", ")}` },
                summary: `Unknown section(s): ${invalid.join(", ")}`,
            }
        }
        const allowed = new Set(requested)
        const terms = query.toLowerCase().split(/\s+/).filter(Boolean)
        const limit = toInteger(args.limit, DEFAULT_SEARCH_LIMIT, 1, 40)
        const matches = []
        for (const entry of searchContext.entries) {
            if (!allowed.has(entry.section)) continue
            if (!terms.every(term => entry.haystack.includes(term))) continue
            const label = `${entry.label} ${entry.record.id}`.toLowerCase()
            let score = 0
            for (const term of terms) {
                if (label.includes(term)) score += 10
                if (entry.haystack.includes(term)) score += 1
            }
            matches.push({ entry, score })
        }
        matches.sort((left, right) => {
            if (right.score !== left.score) return right.score - left.score
            if (left.entry.order !== right.entry.order) return left.entry.order - right.entry.order
            return left.entry.label.localeCompare(right.entry.label)
        })
        const results = matches.slice(0, limit).map(match => compactSearchItem(match.entry))
        const content = {
            ok: true,
            query,
            total: matches.length,
            results,
            truncated: matches.length > results.length,
        }
        return {
            ok: true,
            content,
            summary: `${matches.length} match${matches.length === 1 ? "" : "es"} for "${textOf(query, 80)}"`,
        }
    }

    async function executeGetRecords(args = {}) {
        const ids = Array.isArray(args.ids)
            ? args.ids
            : (typeof args.ids === "string" ? [args.ids] : [])
        const uniqueIds = [...new Set(ids.map(value => String(value ?? "").trim()).filter(Boolean))]
        if (uniqueIds.length === 0) {
            return {
                ok: false,
                content: { ok: false, error: "ids must be a non-empty array" },
                summary: "get_library_records: ids are required",
            }
        }
        if (uniqueIds.length > 20) {
            return {
                ok: false,
                content: { ok: false, error: "At most 20 ids may be requested at once" },
                summary: "get_library_records: too many ids",
            }
        }
        const items = []
        const missing = []
        for (const id of uniqueIds) {
            const entry = searchContext.records.get(id)
            if (!entry) missing.push(id)
            else items.push({ section: entry.section, record: entry.record })
        }
        const content = { ok: true, items, missing }
        return {
            ok: true,
            content,
            summary: `${items.length} record${items.length === 1 ? "" : "s"}${missing.length ? `, ${missing.length} missing` : ""}`,
        }
    }

    async function executeReadArticle(args = {}, context = {}) {
        const id = String(args.id ?? args.articleId ?? args.profileId ?? "").trim()
        if (!id) {
            return {
                ok: false,
                content: { ok: false, error: "id is required (article id or profile id)" },
                summary: "read_library_article: id is required",
            }
        }
        const maxChars = toInteger(args.maxChars, DEFAULT_READ_CHARS, 1000, 60000)
        const found = searchContext.records.get(id)
        let article = null
        let profile = null
        if (found?.section === "articles") {
            article = found.record
        } else if (found?.section === "profiles") {
            profile = found.record
            article = (snapshot.articles || []).find(candidate =>
                (candidate.profiles || []).some(ref => refId(ref) === id),
            ) || null
        }
        if (!article && !profile) {
            return {
                ok: false,
                content: { ok: false, error: `No article or profile found for id "${id}"` },
                summary: `No article/profile found for id "${textOf(id, 80)}"`,
            }
        }
        const profileIds = article
            ? (article.profiles || []).map(ref => refId(ref))
            : [id]
        const profiles = profileIds
            .map(profileId => searchContext.records.get(profileId)?.record)
            .filter(Boolean)
            .map(item => ({
                id: item.id,
                title: item.title || "",
                publication: item.publication || "",
                year: item.year,
                doi: item.doi || "",
                abstract: item.abstract || "",
            }))
        if (profile && !profiles.some(item => item.id === profile.id)) {
            profiles.push({
                id: profile.id,
                title: profile.title || "",
                publication: profile.publication || "",
                year: profile.year,
                doi: profile.doi || "",
                abstract: profile.abstract || "",
            })
        }
        const title = article?.title || profile?.title || ""
        const base = {
            ok: true,
            articleId: article?.id || null,
            profileId: profile?.id || null,
            title,
            path: article?.path || "",
            profiles,
        }

        let resolved = null
        if (article?.path) {
            try {
                resolved = await resolveArticlePath(article.path)
            } catch (error) {
                resolved = null
                base.warning = `Could not resolve article path: ${error.message}`
            }
        }
        if (resolved?.type === "url") {
            try {
                const fetched = await fetchUrl(resolved.value, { maxChars, signal: context.signal })
                const content = {
                    ...base,
                    source: "url",
                    finalUrl: fetched.finalUrl || resolved.value,
                    text: fetched.text || "",
                    truncated: !!fetched.truncated,
                    characters: fetched.characters || (fetched.text || "").length,
                }
                return {
                    ok: true,
                    content,
                    summary: `Read ${content.characters} chars from URL for "${textOf(title, 80)}"`,
                }
            } catch (error) {
                base.warning = `URL read failed: ${error.message}`
            }
        } else if (resolved?.type === "file") {
            try {
                const extracted = await extractFile(resolved.value, { maxChars })
                const content = {
                    ...base,
                    source: extracted.format || "file",
                    fileName: extracted.fileName || path.basename(resolved.value),
                    text: extracted.text || "",
                    truncated: !!extracted.truncated,
                    characters: extracted.characters || (extracted.text || "").length,
                }
                return {
                    ok: true,
                    content,
                    summary: `Read ${content.characters} chars from ${content.source.toUpperCase()} for "${textOf(title, 80)}"`,
                }
            } catch (error) {
                base.warning = `Local file extraction failed: ${error.message}`
            }
        } else if (article?.path) {
            base.warning = `Local file not found for path "${article.path}"`
        }

        const fallback = fallbackArticleText(article, profiles)
        const content = {
            ...base,
            source: "metadata",
            text: fallback,
            truncated: false,
            characters: fallback.length,
            note: "No readable local full text was available; metadata and abstracts are returned instead.",
        }
        return {
            ok: true,
            content,
            summary: `No local full text; returned metadata/abstracts for "${textOf(title, 80)}"`,
        }
    }

    async function executeFetchUrl(args = {}, context = {}) {
        const target = String(args.url ?? "").trim()
        if (!target) {
            return {
                ok: false,
                content: { ok: false, error: "url is required" },
                summary: "fetch_url: url is required",
            }
        }
        const maxChars = toInteger(args.maxChars, 30000, 1000, 60000)
        try {
            const fetched = await fetchUrl(target, { maxChars, signal: context.signal })
            const content = {
                ok: true,
                input: fetched.input ?? target,
                url: fetched.url,
                finalUrl: fetched.finalUrl,
                doi: fetched.doi || null,
                title: fetched.title || "",
                contentType: fetched.contentType || "",
                format: fetched.format,
                source: fetched.source,
                text: fetched.text || "",
                truncated: !!fetched.truncated,
                characters: fetched.characters || (fetched.text || "").length,
            }
            if (fetched.warning) content.warning = fetched.warning
            return {
                ok: true,
                content,
                summary: `Fetched ${content.characters} chars${content.title ? ` from "${textOf(content.title, 80)}"` : ""}`,
            }
        } catch (error) {
            return {
                ok: false,
                content: { ok: false, error: error.message, url: target },
                summary: `fetch_url failed: ${textOf(error.message, 160)}`,
            }
        }
    }

    async function runValidation(dataset) {
        try {
            return await validateCandidate(dataset)
        } catch (error) {
            return {
                ok: false,
                errors: [{ path: "$", message: error.message || String(error) }],
                warnings: [],
            }
        }
    }

    async function executeValidate(args = {}) {
        const dataset = parseDatasetArg(args.dataset)
        if (!dataset) {
            const content = {
                ok: false,
                errorCount: 1,
                errors: [{ path: "dataset", message: "dataset must be a JSON object" }],
                warnings: [],
            }
            return { ok: false, content, summary: "validate_dataset: dataset must be an object" }
        }
        const validation = await runValidation(dataset)
        const content = makeValidationPayload(validation)
        return {
            ok: validation.ok === true,
            content,
            summary: validationSummary(validation),
        }
    }

    async function executeSubmit(args = {}) {
        const dataset = parseDatasetArg(args.dataset)
        if (!dataset) {
            const content = {
                ok: false,
                errorCount: 1,
                errors: [{ path: "dataset", message: "dataset must be a JSON object" }],
                warnings: [],
            }
            return {
                ok: false,
                submitted: false,
                content,
                summary: "submit_dataset: dataset must be an object",
            }
        }
        const validation = await runValidation(dataset)
        const content = makeValidationPayload(validation)
        if (validation.ok === true) {
            return {
                ok: true,
                submitted: true,
                dataset,
                validation,
                content,
                summary: validationSummary(validation),
            }
        }
        return {
            ok: false,
            submitted: false,
            validation,
            content,
            summary: validationSummary(validation),
        }
    }

    async function execute(name, args = {}, context = {}) {
        switch (name) {
            case "get_library_catalog":
                return executeGetCatalog(args)
            case "search_library":
                return executeSearch(args)
            case "get_library_records":
                return executeGetRecords(args)
            case "read_library_article":
                return executeReadArticle(args, context)
            case "fetch_url":
                return executeFetchUrl(args, context)
            case "validate_dataset":
                return executeValidate(args)
            case "submit_dataset":
                return executeSubmit(args)
            default:
                return {
                    ok: false,
                    content: { ok: false, error: `Unknown tool "${name}"` },
                    summary: `Unknown tool "${name}"`,
                }
        }
    }

    return {
        definitions: TOOL_DEFINITIONS,
        execute,
        snapshot,
    }
}

module.exports = {
    TOOL_DEFINITIONS,
    createLibraryToolkit,
    // Exported for focused tests.
    buildSearchContext,
    makeValidationPayload,
    resolveLocalArticlePath,
}
