const { createMcpHandler, McpServer } = require("@modelcontextprotocol/server")
const { z } = require("zod")
const { SECTIONS } = require("../api/dataset/common.cjs")
const { ExtApiError } = require("./errors.cjs")
const { MAX_MCP_BYTES } = require("./limits.cjs")

const INSTRUCTIONS = [
    "Kotomiref is a personal literature knowledge library.",
    "Start with get_library_catalog or search_library; use get_library_records and read_library_article for detail before relying on an id.",
    "For multi-record ingestion, call validate_dataset first and then import_dataset. Import is merge-only; replace is not available.",
    "For a single record, use create_record/update_record/delete_record when the corresponding write switches are enabled.",
    "For analysis, use list_analysis_modes and run_analysis (or evidence_search/retrieve_evidence) to retrieve graph findings and RAG evidence; cite evidence ids such as [E1] in reports.",
    "RAG analysis queries are read-only and are not saved automatically. To keep a report, submit Markdown (optionally with images) or a PDF through save_analysis_report.",
    "Deleting analysis reports through MCP requires Allow deletes; users can also delete them from the Analysis page.",
    "Never invent ids for merge references; use ids returned by catalog/search/records.",
    "Local article paths cannot be set or changed through this API; only http(s) URLs or unchanged existing paths are accepted.",
    "If a write is rejected with 403, ask the user to enable the matching switch in Settings → External AI API.",
    "Never echo the API token.",
].join(" ")

function errorPayload(error) {
    const payload = {
        ok: false,
        error: error?.message || String(error),
    }
    if (error instanceof ExtApiError) {
        payload.code = error.code
        if (error.details && typeof error.details === "object") {
            Object.assign(payload, error.details)
        }
    } else if (error?.code) {
        payload.code = error.code
        if (Number.isInteger(error.status)) payload.status = error.status
    }
    return payload
}

function textBlocks(metadata, text) {
    return [
        { type: "text", text: JSON.stringify(metadata) },
        { type: "text", text: String(text ?? "") },
    ]
}

function stripText(result) {
    const { text, ...metadata } = result || {}
    return { metadata, text }
}

function createToolRegistrar(server, audit) {
    return async function register(name, { description, inputSchema, annotations, handler }) {
        server.registerTool(
            name,
            {
                description,
                inputSchema,
                ...(annotations ? { annotations } : {}),
            },
            async (args) => {
                const started = Date.now()
                let payload
                let ok = true
                try {
                    payload = await handler(args || {})
                    if (payload && payload.ok === false) ok = false
                } catch (error) {
                    ok = false
                    payload = errorPayload(error)
                }
                if (audit && typeof audit.record === "function") {
                    try {
                        audit.record({
                            type: "tool",
                            tool: name,
                            ok,
                            durationMs: Date.now() - started,
                            error: ok ? undefined : payload?.error,
                        })
                    } catch {
                        // Logging must not affect the tool result.
                    }
                }
                if (payload && Array.isArray(payload.__content)) {
                    return {
                        content: payload.__content,
                        ...(ok ? {} : { isError: true }),
                    }
                }
                return {
                    content: [{ type: "text", text: JSON.stringify(payload) }],
                    ...(ok ? {} : { isError: true }),
                }
            },
        )
    }
}

function createExtApiMcpHandler({
    service,
    analysis,
    audit,
    version = "0.0.0",
} = {}) {
    if (!service) throw new Error("service is required")

    const handler = createMcpHandler(() => {
        const server = new McpServer(
            { name: "kotomiref", version },
            { instructions: INSTRUCTIONS },
        )
        const register = createToolRegistrar(server, audit)

        const sectionSchema = z.enum(SECTIONS)
        const datasetSchema = z.record(z.string(), z.unknown())
        const recordSchema = z.record(z.string(), z.unknown())
        const readAnnotations = { readOnlyHint: true, openWorldHint: false }
        const sourceAnnotations = { readOnlyHint: true, openWorldHint: true }

        register("get_library_catalog", {
            description:
                "List existing library objects as a compact catalog of ids and display fields. Start here to see what profiles, entities, domains, authors, affiliations, signatures and articles already exist. Sections may be truncated; use search_library for targeted discovery.",
            inputSchema: z.object({
                sections: z.array(sectionSchema).optional(),
                limit: z.number().int().min(1).max(500).optional(),
            }),
            annotations: readAnnotations,
            handler: args => service.getCatalog(args),
        })

        register("search_library", {
            description:
                "Search the existing library by keywords across names, titles, descriptions, abstracts, authors, venues, DOIs and related object names. All whitespace-separated terms must match. Returns compact matches with ids and snippets.",
            inputSchema: z.object({
                query: z.string().min(1),
                sections: z.array(sectionSchema).optional(),
                limit: z.number().int().min(1).max(40).optional(),
            }),
            annotations: readAnnotations,
            handler: args => service.search(args),
        })

        register("get_library_records", {
            description:
                "Fetch full existing library records by id. Use this after catalog/search to inspect relations, metadata, provenance, abstracts and exact ids before referencing or updating an object. Requesting more than 20 ids is not allowed.",
            inputSchema: z.object({
                ids: z.array(z.string().min(1)).min(1).max(20),
            }),
            annotations: readAnnotations,
            handler: args => service.getRecords(args.ids),
        })

        register("read_library_article", {
            description:
                "Read the full text of an existing library article. Pass an article id, or a profile id to resolve the article that owns that profile. If the library has a local PDF/text/Markdown/DOCX file for the article, its text is extracted; otherwise metadata and abstracts are returned with a note. Returns metadata plus the text as a second content block.",
            inputSchema: z.object({
                id: z.string().min(1),
                maxChars: z.number().int().min(1000).max(60000).optional(),
            }),
            annotations: readAnnotations,
            handler: async args => {
                const result = await service.readArticle(args)
                const { metadata, text } = stripText(result)
                return { ...metadata, __content: textBlocks(metadata, text) }
            },
        })

        register("fetch_url", {
            description:
                "Fetch a public http(s) URL or DOI and return readable text. Handles HTML pages, plain text, JSON and PDFs. Private/local URLs are blocked. Publisher pages may fail or return little text; if so, ask the user to provide the content instead of guessing. Returns metadata plus the text as a second content block.",
            inputSchema: z.object({
                url: z.string().min(1),
                maxChars: z.number().int().min(1000).max(60000).optional(),
            }),
            annotations: sourceAnnotations,
            handler: async args => {
                const result = await service.fetchPublicUrl(args)
                const { metadata, text } = stripText(result)
                return { ...metadata, __content: textBlocks(metadata, text) }
            },
        })

        register("extract_source", {
            description:
                "Extract text from a PDF, TXT, Markdown, DOCX or HTML file supplied as base64. The file is processed temporarily and is not saved in the library. Returns metadata plus extracted text as a second content block. For local-file uploads from a script, the REST endpoint /api/v1/sources/extract is usually easier.",
            inputSchema: z.object({
                name: z.string().min(1),
                contentBase64: z.string().min(1),
                maxChars: z.number().int().min(1000).max(60000).optional(),
            }),
            annotations: { readOnlyHint: true, openWorldHint: false },
            handler: async args => {
                const buffer = Buffer.from(args.contentBase64, "base64")
                if (buffer.length === 0) throw new Error("contentBase64 did not decode to any bytes")
                const result = await service.extractSource({
                    fileName: args.name,
                    buffer,
                    maxChars: args.maxChars,
                })
                const { metadata, text } = stripText(result)
                return { ...metadata, __content: textBlocks(metadata, text) }
            },
        })

        register("get_library_stats", {
            description:
                "Return the current stateVersion, per-section library summary and citation statistics.",
            inputSchema: z.object({}),
            annotations: readAnnotations,
            handler: () => service.getStats(),
        })

        register("export_dataset", {
            description:
                "Export the full library as a dataset (JSON or YAML). Returns a metadata content block plus the serialized dataset as a second content block.",
            inputSchema: z.object({
                format: z.enum(["json", "yaml"]).optional(),
            }),
            annotations: readAnnotations,
            handler: async args => {
                const result = await service.exportAsDataset(args)
                const metadata = {
                    ok: true,
                    format: result.format,
                    stateVersion: result.stateVersion,
                    summary: result.summary,
                }
                return { ...metadata, __content: textBlocks(metadata, result.text) }
            },
        })

        register("validate_dataset", {
            description:
                "Dry-run validate a merge-mode dataset against the current library and format rules. Never writes to the database. Checks the same rules as dataset import and external-API path safety. Returns validation errors, warnings and predicted counts.",
            inputSchema: z.object({ dataset: datasetSchema }),
            annotations: readAnnotations,
            handler: args => service.validateDataset(args.dataset),
        })

        register("import_dataset", {
            description:
                "Import a merge-mode dataset after validating it against the current library. Requires Allow merge import in Settings → External AI API. Replace mode is not available. Returns the import summary and validation warnings.",
            inputSchema: z.object({ dataset: datasetSchema }),
            annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
            handler: args => service.importMerge(args.dataset),
        })

        register("list_records", {
            description:
                "List records in one dataset section. Useful for CRUD workflows; catalog and search are usually more convenient for discovery.",
            inputSchema: z.object({
                section: sectionSchema,
                limit: z.number().int().min(1).max(500).optional(),
                offset: z.number().int().min(0).optional(),
            }),
            annotations: readAnnotations,
            handler: args => service.listRecords(args.section, args),
        })

        register("create_record", {
            description:
                "Create a single record (domains, entities, authors, affiliations, signatures, articles or profiles) using the dataset v2.0 record shape. Requires Allow record CRUD. The record must have a new id; references may point to existing library records. Use dataset import for multi-record changes.",
            inputSchema: z.object({
                section: sectionSchema,
                record: recordSchema,
            }),
            annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
            handler: args => service.createRecord(args.section, args.record),
        })

        register("update_record", {
            description:
                "Update a single record by id. Requires Allow record CRUD. Provided fields are merged over the current record; arrays such as profiles/citations/signatures are replaced as whole lists. Local article paths may only stay unchanged.",
            inputSchema: z.object({
                section: sectionSchema,
                id: z.string().min(1),
                record: recordSchema,
            }),
            annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
            handler: args => service.updateRecord(args.section, args.id, args.record),
        })

        register("delete_record", {
            description:
                "Delete a single record by id. Requires both Allow record CRUD and Allow deletes. Articles may remove orphan self profiles; profiles/signatures that are still referenced are rejected.",
            inputSchema: z.object({
                section: sectionSchema,
                id: z.string().min(1),
            }),
            annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
            handler: args => service.deleteRecord(args.section, args.id),
        })

        const requireAnalysis = () => {
            if (!analysis) {
                throw new ExtApiError("Analysis service is not available", { status: 503, code: "service_unavailable" })
            }
            return analysis
        }

        register("list_analysis_modes", {
            description:
                "List Kotomiref's analysis query modes (graph modes, analysis modes and RAG evidence search) with subject requirements and whether embedding rerank is configured.",
            inputSchema: z.object({}),
            annotations: readAnnotations,
            handler: () => requireAnalysis().getModes(),
        })

        register("run_analysis", {
            description:
                "Run a read-only analysis mode on the library: e.g. problem_landscape, entity_lineage, domain_overview, citation_context, research_gaps, author_expertise, evidence_search, or the legacy graph modes. Returns deterministic findings, a graph (when supported), ranked RAG evidence with ids E1..En, retrieval stats and a Markdown context block. RAG queries are not saved as history.",
            inputSchema: z.object({
                mode: z.string().min(1),
                subject: z.string().min(1).optional(),
                question: z.string().max(8000).optional(),
                evidenceLimit: z.number().int().min(1).max(30).optional(),
            }),
            annotations: { readOnlyHint: true, openWorldHint: true },
            handler: async args => {
                const result = await requireAnalysis().runAnalysis(args)
                const { context, ...metadata } = result
                return { ...metadata, __content: textBlocks(metadata, context || "") }
            },
        })

        register("retrieve_evidence", {
            description:
                "Run the RAG evidence retriever directly for a question, optionally scoped by a subject record id. Returns ranked passages/abstracts/records with evidence ids E1..En, scores and a Markdown context block. Read-only and not saved as history.",
            inputSchema: z.object({
                query: z.string().min(1).max(8000),
                subject: z.string().min(1).optional(),
                limit: z.number().int().min(1).max(30).optional(),
            }),
            annotations: { readOnlyHint: true, openWorldHint: true },
            handler: async args => {
                const result = await requireAnalysis().retrieveEvidence(args)
                const { context, ...metadata } = result
                return { ...metadata, __content: textBlocks(metadata, context || "") }
            },
        })

        register("save_analysis_report", {
            description:
                "Persist an analysis report in Kotomiref's Analysis history. Provide reportMarkdown and/or a PDF (base64). Markdown reports may reference uploaded images as assets/<filename> (or just <filename>); images are PNG/JPEG/GIF/WebP and optional pdf is a PDF file. RAG queries are not auto-saved; call this explicitly with the final report and optional evidence. Returns the stored report summary and id.",
            inputSchema: z.object({
                title: z.string().min(1).max(300),
                mode: z.string().max(80).optional(),
                modeLabel: z.string().max(120).optional(),
                subject: z.string().max(300).optional(),
                subjectLabel: z.string().max(300).optional(),
                question: z.string().max(4000).optional(),
                tags: z.array(z.string()).max(20).optional(),
                reportMarkdown: z.string().optional(),
                images: z.array(z.object({
                    name: z.string().min(1),
                    contentBase64: z.string().min(1),
                })).max(20).optional(),
                pdf: z.object({
                    name: z.string().optional(),
                    contentBase64: z.string().min(1),
                }).optional(),
                evidence: z.any().optional(),
            }),
            annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
            handler: args => requireAnalysis().createReport(args),
        })

        register("list_analysis_reports", {
            description:
                "List saved analysis reports in newest-first order. Supports a text query across title/tags/mode/subject/question/Markdown, plus mode and tag filters.",
            inputSchema: z.object({
                query: z.string().optional(),
                mode: z.string().optional(),
                tag: z.string().optional(),
                limit: z.number().int().min(1).max(200).optional(),
                offset: z.number().int().min(0).optional(),
            }),
            annotations: readAnnotations,
            handler: args => requireAnalysis().listReports(args),
        })

        register("get_analysis_report", {
            description:
                "Fetch one saved analysis report by id, including its Markdown, stored evidence and asset metadata/URLs.",
            inputSchema: z.object({ id: z.string().min(1) }),
            annotations: readAnnotations,
            handler: args => requireAnalysis().getReport(args.id),
        })

        register("delete_analysis_report", {
            description:
                "Delete a saved analysis report by id. Requires Allow deletes in Settings → External AI API; users can also delete reports from the Analysis page.",
            inputSchema: z.object({ id: z.string().min(1) }),
            annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
            handler: async args => {
                const permissions = typeof service.getPermissions === "function" ? service.getPermissions() : {}
                if (!permissions.allowDeletes) {
                    throw new ExtApiError(
                        "Allow deletes is disabled. Enable it in Settings → External AI API before deleting analysis reports through the API.",
                        { status: 403, code: "forbidden" },
                    )
                }
                return requireAnalysis().deleteReport(args.id)
            },
        })

        return server
    }, {
        legacy: "stateless",
        maxRequestBodySize: MAX_MCP_BYTES,
    })

    return handler
}

module.exports = {
    createExtApiMcpHandler,
    INSTRUCTIONS,
}
