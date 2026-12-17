const {
    FORMAT,
    FORMAT_VERSION,
    SECTIONS,
    isPlainObject,
    serializeDataset,
} = require("../api/dataset/common.cjs")
const { exportDataset } = require("../api/dataset/export.cjs")
const { previewDataset, importDataset } = require("../api/dataset/import.cjs")
const { parseDatasetText } = require("../api/dataset/validate.cjs")
const { buildLibraryTargets } = require("../api/dataset/library.cjs")
const { createLibraryToolkit } = require("../llm/tools.cjs")
const { fetchReadableUrl, extractTextFromBuffer } = require("../llm/sources.cjs")
const { deleteProfileRecord, deleteSignatureRecord } = require("../api/article.cjs")
const { computeCitationStats } = require("../api/citation.cjs")
const {
    ExtApiError,
    badRequest,
    forbidden,
    notFound,
    conflict,
    payloadTooLarge,
    unprocessable,
    serviceUnavailable,
} = require("./errors.cjs")
const { MAX_UPLOAD_BYTES } = require("./limits.cjs")

const MAX_RECORD_LIST_LIMIT = 500
const DEFAULT_RECORD_LIST_LIMIT = 100
const DEFAULT_MCP_READ_CHARS = 50000
const MAX_READ_CHARS = 60000

const SECTION_ALIASES = {
    domain: "domains",
    domains: "domains",
    entity: "entities",
    entities: "entities",
    author: "authors",
    authors: "authors",
    affiliation: "affiliations",
    affiliations: "affiliations",
    signature: "signatures",
    signatures: "signatures",
    article: "articles",
    articles: "articles",
    profile: "profiles",
    profiles: "profiles",
}

const PERMISSION_LABELS = {
    allowMergeImport: "Allow merge import",
    allowRecordCrud: "Allow record CRUD",
    allowDeletes: "Allow deletes",
}

function normalizeSection(value) {
    const section = SECTION_ALIASES[String(value ?? "").trim().toLowerCase()]
    if (!section || !SECTIONS.includes(section)) {
        throw badRequest(`Unknown section "${value}". Valid sections: ${SECTIONS.join(", ")}`)
    }
    return section
}

function toInteger(value, fallback, min, max) {
    if (value === undefined || value === null || value === "") return fallback
    const number = Number(value)
    if (!Number.isFinite(number)) return fallback
    return Math.min(max, Math.max(min, Math.trunc(number)))
}

function errorList(error) {
    if (Array.isArray(error?.errors)) return error.errors
    return [{ path: "$", message: error?.message || String(error) }]
}

function parseIncomingDataset(input) {
    if (typeof input === "string") {
        try {
            return { data: parseDatasetText(input).data }
        } catch (error) {
            return { error, errors: errorList(error), warnings: Array.isArray(error?.warnings) ? error.warnings : [] }
        }
    }
    if (!isPlainObject(input)) {
        return {
            error: new Error("dataset must be a JSON object or a JSON/YAML string"),
            errors: [{ path: "dataset", message: "dataset must be a JSON object or a JSON/YAML string" }],
            warnings: [],
        }
    }
    return { data: input }
}

function createExtApiService({
    dbProvider = (fn) => require("../config/default.cjs").invokeDb(fn),
    configProvider = () => ({}),
    resolveArticlePath,
    fetchUrl = fetchReadableUrl,
    extractBuffer = extractTextFromBuffer,
    deleteHandler,
    version = "0.0.0",
} = {}) {
    function withDb(fn) {
        return dbProvider((db) => {
            if (!db) throw serviceUnavailable("The Kotomiref database is not initialized yet. Try again in a moment.")
            return fn(db)
        })
    }

    function getPermissions() {
        try {
            const config = configProvider() || {}
            return {
                allowMergeImport: config.allowMergeImport === true,
                allowRecordCrud: config.allowRecordCrud === true,
                allowDeletes: config.allowDeletes === true,
            }
        } catch {
            return { allowMergeImport: false, allowRecordCrud: false, allowDeletes: false }
        }
    }

    function requirePermission(flag) {
        if (getPermissions()[flag]) return
        throw forbidden(
            `${PERMISSION_LABELS[flag] || flag} is disabled. Enable it in Settings → External AI API before using this operation.`,
            { permission: flag },
        )
    }

    function getSnapshot(db) {
        return exportDataset(db).data
    }

    function makeToolkit(db) {
        const snapshot = getSnapshot(db)
        const toolkit = createLibraryToolkit({
            snapshot,
            stateVersion: snapshot.stateVersion,
            resolveArticlePath,
            validateCandidate: async (dataset) => withDb(current => previewDataset(
                current,
                JSON.stringify(dataset),
                { mode: "merge" },
            )),
        })
        return { snapshot, toolkit }
    }

    async function runReadTool(name, args) {
        const { toolkit } = withDb(db => makeToolkit(db))
        const result = await toolkit.execute(name, args)
        if (!result.ok) {
            const message = result.content?.error || result.summary || `${name} failed`
            throw badRequest(message, result.content)
        }
        return result.content
    }

    function buildRecordDataset(snapshot, section, record) {
        return {
            format: FORMAT,
            formatVersion: FORMAT_VERSION,
            stateVersion: snapshot.stateVersion,
            id: `external-api-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            createdAt: new Date().toISOString(),
            producer: {
                name: "kotomiref-external-api",
                version,
            },
            [section]: [record],
        }
    }

    /**
     * External writers may use http(s) article paths (which are fetched
     * through the SSRF-protected reader), but must not point an article at an
     * arbitrary local file. Existing local paths are allowed to round-trip
     * unchanged; local attachments are managed from the desktop UI.
     */
    function articlePathErrors(db, dataset) {
        const incoming = Array.isArray(dataset?.articles) ? dataset.articles : []
        if (incoming.length === 0) return []
        const current = exportDataset(db).data
        const byId = new Map((current.articles || []).map(article => [article.id, article]))
        const errors = []
        incoming.forEach((article, index) => {
            if (!isPlainObject(article)) return
            const articlePath = article.path
            if (articlePath === undefined || articlePath === null || articlePath === "") return
            if (typeof articlePath !== "string") return
            if (/^https?:\/\//i.test(articlePath.trim())) return
            const existing = byId.get(article.id)
            if (existing && existing.path === articlePath) return
            errors.push({
                path: `articles[${index}].path`,
                message: "Local article paths cannot be set through the external API. Attach local files in the Kotomiref UI, or keep an existing local path unchanged. Only http(s) URLs are accepted for new or changed paths.",
            })
        })
        return errors
    }

    function datasetFromInput(input) {
        if (isPlainObject(input) && isPlainObject(input.dataset)) return input.dataset
        if (typeof input === "string") return input
        return input
    }

    async function getStats() {
        return withDb(db => {
            const { data, summary } = exportDataset(db)
            let citationStats = null
            try {
                citationStats = computeCitationStats(db)
            } catch {
                citationStats = null
            }
            return {
                ok: true,
                stateVersion: data.stateVersion,
                summary,
                citationStats,
            }
        })
    }

    async function getStateVersion() {
        return withDb(db => db.dbops.getStateVersion())
    }

    function getHealth() {
        try {
            const stateVersion = withDb(db => db.dbops.getStateVersion())
            return { ok: true, dbReady: true, stateVersion }
        } catch (error) {
            return { ok: true, dbReady: false, stateVersion: null, note: error.message || String(error) }
        }
    }

    async function getCatalog(args = {}) {
        return runReadTool("get_library_catalog", args)
    }

    async function search(args = {}) {
        return runReadTool("search_library", {
            query: args.query,
            sections: args.sections,
            limit: args.limit,
        })
    }

    async function getRecords(ids) {
        return runReadTool("get_library_records", { ids })
    }

    async function readArticle(args = {}) {
        return runReadTool("read_library_article", {
            id: args.id,
            maxChars: args.maxChars,
        })
    }

    async function fetchPublicUrl(args = {}) {
        const target = String(args.url ?? "").trim()
        if (!target) throw badRequest("url is required")
        const maxChars = toInteger(args.maxChars, 30000, 1000, MAX_READ_CHARS)
        try {
            const fetched = await fetchUrl(target, { maxChars })
            return { ok: true, ...fetched }
        } catch (error) {
            throw new ExtApiError(error.message || String(error), {
                status: 502,
                code: "fetch_failed",
            })
        }
    }

    async function extractSource(args = {}) {
        const fileName = String(args.fileName || args.name || "upload").trim() || "upload"
        const buffer = Buffer.isBuffer(args.buffer) ? args.buffer : null
        if (!buffer) throw badRequest("A file upload is required")
        if (buffer.length > MAX_UPLOAD_BYTES) {
            throw payloadTooLarge(`File is too large (limit ${Math.floor(MAX_UPLOAD_BYTES / 1024 / 1024)} MB)`)
        }
        const maxChars = toInteger(args.maxChars, DEFAULT_MCP_READ_CHARS, 1000, MAX_READ_CHARS)
        try {
            const extracted = await extractBuffer(buffer, fileName, { maxChars })
            return {
                ok: true,
                fileName: extracted.fileName || fileName,
                format: extracted.format,
                text: extracted.text || "",
                truncated: !!extracted.truncated,
                characters: extracted.characters ?? (extracted.text || "").length,
                ...(extracted.title ? { title: extracted.title } : {}),
                ...(extracted.pages !== undefined ? { pages: extracted.pages } : {}),
            }
        } catch (error) {
            throw badRequest(error.message || String(error))
        }
    }

    async function exportAsDataset(options = {}) {
        const format = options.format === "yaml" ? "yaml" : "json"
        return withDb(db => {
            const { data, summary } = exportDataset(db)
            return {
                ok: true,
                format,
                stateVersion: data.stateVersion,
                summary,
                text: serializeDataset(data, format),
            }
        })
    }

    async function validateDataset(input) {
        const parsed = parseIncomingDataset(datasetFromInput(input))
        if (parsed.error) {
            return {
                ok: false,
                errors: parsed.errors,
                warnings: parsed.warnings || [],
            }
        }
        return withDb(db => {
            const pathErrors = articlePathErrors(db, parsed.data)
            if (pathErrors.length > 0) {
                return {
                    ok: false,
                    errors: pathErrors,
                    warnings: [],
                }
            }
            return previewDataset(db, JSON.stringify(parsed.data), { mode: "merge" })
        })
    }

    async function importMerge(input) {
        requirePermission("allowMergeImport")
        const parsed = parseIncomingDataset(datasetFromInput(input))
        if (parsed.error) {
            throw unprocessable("Dataset could not be parsed", {
                errors: parsed.errors,
                warnings: parsed.warnings || [],
            })
        }
        return withDb(db => {
            const pathErrors = articlePathErrors(db, parsed.data)
            if (pathErrors.length > 0) {
                throw unprocessable("Dataset failed external-API safety checks", {
                    errors: pathErrors,
                    warnings: [],
                })
            }
            const result = importDataset(db, JSON.stringify(parsed.data), { mode: "merge" })
            if (!result.ok) {
                throw unprocessable("Dataset validation failed", {
                    errors: result.errors || [],
                    warnings: result.warnings || [],
                })
            }
            return result
        })
    }

    async function listRecords(sectionInput, options = {}) {
        const section = normalizeSection(sectionInput)
        const limit = toInteger(options.limit, DEFAULT_RECORD_LIST_LIMIT, 1, MAX_RECORD_LIST_LIMIT)
        const offset = toInteger(options.offset, 0, 0, Number.MAX_SAFE_INTEGER)
        return withDb(db => {
            const data = exportDataset(db).data
            const all = Array.isArray(data[section]) ? data[section] : []
            return {
                ok: true,
                section,
                total: all.length,
                limit,
                offset,
                records: all.slice(offset, offset + limit),
            }
        })
    }

    async function getRecord(sectionInput, id) {
        const section = normalizeSection(sectionInput)
        const recordId = String(id ?? "").trim()
        if (!recordId) throw badRequest("Record id is required")
        return withDb(db => {
            const data = exportDataset(db).data
            const record = (data[section] || []).find(item => item.id === recordId)
            if (!record) throw notFound(`No ${section} record found for id "${recordId}"`)
            return { ok: true, section, record }
        })
    }

    function recordInput(input) {
        if (isPlainObject(input) && isPlainObject(input.record)) return input.record
        return input
    }

    async function createRecord(sectionInput, input) {
        requirePermission("allowRecordCrud")
        const section = normalizeSection(sectionInput)
        const record = recordInput(input)
        if (!isPlainObject(record)) throw badRequest("record must be a JSON object")
        if (typeof record.id !== "string" || !record.id.trim()) {
            throw badRequest("record.id is required and must be a non-empty string")
        }
        return withDb(db => {
            const snapshot = getSnapshot(db)
            if ((snapshot[section] || []).some(item => item.id === record.id)) {
                throw conflict(`A ${section} record with id "${record.id}" already exists`)
            }
            const pathErrors = articlePathErrors(db, { articles: section === "articles" ? [record] : [] })
            if (pathErrors.length > 0) throw badRequest(pathErrors[0].message)
            const result = importDataset(db, JSON.stringify(buildRecordDataset(snapshot, section, record)), { mode: "merge" })
            if (!result.ok) {
                throw unprocessable("Record validation failed", {
                    errors: result.errors || [],
                    warnings: result.warnings || [],
                })
            }
            const after = exportDataset(db).data
            const saved = (after[section] || []).find(item => item.id === record.id)
            if (!saved) {
                throw new ExtApiError("The record was written but could not be read back by id", {
                    status: 500,
                    code: "internal_error",
                })
            }
            return { ok: true, section, created: true, record: saved, summary: result.summary }
        })
    }

    async function updateRecord(sectionInput, id, input) {
        requirePermission("allowRecordCrud")
        const section = normalizeSection(sectionInput)
        const recordId = String(id ?? "").trim()
        if (!recordId) throw badRequest("Record id is required")
        const changes = recordInput(input)
        if (!isPlainObject(changes)) throw badRequest("record must be a JSON object")
        if (changes.id !== undefined && String(changes.id) !== recordId) {
            throw badRequest("record.id must match the id in the URL")
        }
        return withDb(db => {
            const snapshot = getSnapshot(db)
            const existing = (snapshot[section] || []).find(item => item.id === recordId)
            if (!existing) throw notFound(`No ${section} record found for id "${recordId}"`)
            const merged = { ...existing, ...changes, id: recordId }
            const pathErrors = articlePathErrors(db, { articles: section === "articles" ? [merged] : [] })
            if (pathErrors.length > 0) throw badRequest(pathErrors[0].message)
            const result = importDataset(db, JSON.stringify(buildRecordDataset(snapshot, section, merged)), { mode: "merge" })
            if (!result.ok) {
                throw unprocessable("Record validation failed", {
                    errors: result.errors || [],
                    warnings: result.warnings || [],
                })
            }
            const after = exportDataset(db).data
            const saved = (after[section] || []).find(item => item.id === recordId)
            if (!saved) {
                throw new ExtApiError("The record was written but could not be read back by id", {
                    status: 500,
                    code: "internal_error",
                })
            }
            return { ok: true, section, updated: true, record: saved, summary: result.summary }
        })
    }

    async function deleteRecord(sectionInput, id) {
        requirePermission("allowRecordCrud")
        requirePermission("allowDeletes")
        const section = normalizeSection(sectionInput)
        const recordId = String(id ?? "").trim()
        if (!recordId) throw badRequest("Record id is required")
        const target = withDb(db => buildLibraryTargets(db).get(recordId))
        if (!target || target.section !== section) {
            throw notFound(`No ${section} record found for id "${recordId}"`)
        }

        const runDeleteHandler = async (channel, ...args) => {
            if (typeof deleteHandler !== "function") {
                throw serviceUnavailable("The external API deletion handler is not configured")
            }
            const result = await deleteHandler(channel, ...args)
            if (result && result.success === false) {
                throw conflict(result.error || "Delete failed")
            }
            return result
        }

        try {
            if (section === "domains") {
                const level = target.record?.level
                await runDeleteHandler(level === "sub" ? "domain:deleteSub" : "domain:deleteMain", target.nodeId)
            } else if (section === "entities") {
                if (target.evoNodeId && target.evoNodeId !== target.nodeId) {
                    await runDeleteHandler("entity:deleteEntity", target.evoNodeId)
                }
                await runDeleteHandler("entity:deleteNode", target.nodeId)
            } else if (section === "authors") {
                await runDeleteHandler("author:delete", target.nodeId)
            } else if (section === "affiliations") {
                await runDeleteHandler("affiliation:delete", target.nodeId)
            } else if (section === "articles") {
                await runDeleteHandler("article:delete", target.nodeId)
            } else if (section === "profiles") {
                withDb(db => deleteProfileRecord(db, target.nodeId))
            } else if (section === "signatures") {
                withDb(db => deleteSignatureRecord(db, target.nodeId))
            } else {
                throw badRequest(`Deleting ${section} records is not supported`)
            }
        } catch (error) {
            if (error instanceof ExtApiError) throw error
            throw conflict(error.message || String(error))
        }

        return { ok: true, section, id: recordId, deleted: true }
    }

    return {
        version,
        getPermissions,
        getHealth,
        getStateVersion,
        getStats,
        getCatalog,
        search,
        getRecords,
        readArticle,
        fetchPublicUrl,
        extractSource,
        exportAsDataset,
        validateDataset,
        importMerge,
        listRecords,
        getRecord,
        createRecord,
        updateRecord,
        deleteRecord,
    }
}

module.exports = {
    createExtApiService,
    normalizeSection,
    MAX_UPLOAD_BYTES,
    MAX_READ_CHARS,
    PERMISSION_LABELS,
    SECTION_ALIASES,
}
