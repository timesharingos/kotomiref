const SECTIONS = ["domains", "entities", "authors", "affiliations", "signatures", "articles", "profiles"]

const errorSchema = {
    type: "object",
    required: ["ok", "error"],
    properties: {
        ok: { const: false },
        error: { type: "string" },
        code: { type: "string" },
        errors: {
            type: "array",
            items: {
                type: "object",
                properties: {
                    path: { type: "string" },
                    message: { type: "string" },
                },
            },
        },
        warnings: { type: "array", items: {} },
    },
}

const recordSchema = {
    type: "object",
    description:
        "A record in the normalized dataset v2.0 shape. Use GET /api/v1/library/export or the Format & LLM tab for field-level examples. The id is the stable export id.",
    required: ["id"],
    properties: {
        id: { type: "string" },
        kind: { type: "string" },
        name: { type: "string" },
        title: { type: "string" },
    },
    additionalProperties: true,
}

const validationSchema = {
    type: "object",
    required: ["ok"],
    properties: {
        ok: { type: "boolean" },
        mode: { const: "merge" },
        errors: { type: "array", items: { type: "object" } },
        warnings: { type: "array", items: {} },
        summary: { type: "object" },
    },
}

function errorResponse(description) {
    return {
        description,
        content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
    }
}

function jsonResponse(description, schema = { type: "object" }) {
    return {
        description,
        content: { "application/json": { schema } },
    }
}

function buildOpenApi({ version = "0.0.0" } = {}) {
    const sectionParam = {
        name: "section",
        in: "path",
        required: true,
        schema: { type: "string", enum: SECTIONS },
        description: "Dataset section. Singular aliases such as article are accepted by the server.",
    }
    const idParam = {
        name: "id",
        in: "path",
        required: true,
        schema: { type: "string" },
        description: "Stable export id from the catalog, search, records or export endpoints.",
    }
    const recordBody = {
        required: true,
        content: {
            "application/json": {
                schema: {
                    type: "object",
                    description: "Either the record object itself or { \"record\": <record> }.",
                    properties: { record: { $ref: "#/components/schemas/Record" } },
                    additionalProperties: true,
                },
            },
        },
    }
    const datasetBody = {
        required: true,
        content: {
            "application/json": {
                schema: {
                    type: "object",
                    description:
                        "A complete kotomiref.dataset v2.0 object, or { \"dataset\": <dataset> }. Import is merge-only and validates before writing.",
                    properties: { dataset: { type: "object" } },
                    additionalProperties: true,
                },
            },
        },
    }
    const auth = [{ bearerAuth: [] }]
    const error = errorResponse("Error")

    return {
        openapi: "3.1.0",
        info: {
            title: "Kotomiref External AI API",
            version,
            description:
                "REST API for the Kotomiref literature library. All endpoints require `Authorization: Bearer <token>`. Write operations are governed by independent Allow merge import, Allow record CRUD and Allow deletes switches in Settings → External AI API. Raw MCP Streamable HTTP is available at `/mcp`; Agent Skills and this OpenAPI document can be fetched with the same bearer token.",
        },
        servers: [{ url: "/" }],
        security: auth,
        tags: [
            { name: "System" },
            { name: "Library" },
            { name: "Sources" },
            { name: "Datasets" },
            { name: "Records" },
            { name: "Skill" },
            { name: "MCP" },
        ],
        paths: {
            "/mcp": {
                post: {
                    tags: ["MCP"],
                    operationId: "mcpStreamableHttp",
                    summary: "MCP Streamable HTTP endpoint",
                    description:
                        "JSON-RPC 2.0 endpoint for MCP clients. Supports both 2025-era stateless Streamable HTTP and the 2026-07-28 protocol revision. Use tools/list to discover tools and tools/call to invoke them. The same Bearer token is required.",
                    requestBody: {
                        required: true,
                        content: { "application/json": { schema: { type: "object" } } },
                    },
                    responses: {
                        "200": { description: "JSON-RPC response (JSON or text/event-stream)." },
                        "202": { description: "Notification accepted." },
                        "401": error,
                    },
                },
            },
            "/api/v1/health": {
                get: {
                    tags: ["System"],
                    operationId: "getHealth",
                    summary: "Server and database health",
                    responses: { "200": jsonResponse("Health"), "401": error },
                },
            },
            "/api/v1/openapi.json": {
                get: {
                    tags: ["System"],
                    operationId: "getOpenApi",
                    summary: "This OpenAPI document",
                    responses: { "200": jsonResponse("OpenAPI document"), "401": error },
                },
            },
            "/api/v1/skill": {
                get: {
                    tags: ["Skill"],
                    operationId: "getSkill",
                    summary: "Kotomiref Agent Skill bundle",
                    description:
                        "Returns the SKILL.md and references files plus installation locations for Claude Code, Codex CLI and Gemini CLI.",
                    responses: { "200": jsonResponse("Skill manifest"), "401": error },
                },
            },
            "/api/v1/library/stats": {
                get: {
                    tags: ["Library"],
                    operationId: "getLibraryStats",
                    summary: "Library summary and citation statistics",
                    responses: { "200": jsonResponse("Statistics"), "401": error },
                },
            },
            "/api/v1/library/catalog": {
                get: {
                    tags: ["Library"],
                    operationId: "getLibraryCatalog",
                    summary: "Compact catalog of existing library objects",
                    parameters: [
                        {
                            name: "sections",
                            in: "query",
                            schema: { type: "string" },
                            description: "Comma-separated subset of sections; default all.",
                        },
                        {
                            name: "limit",
                            in: "query",
                            schema: { type: "integer", minimum: 1, maximum: 500 },
                            description: "Maximum items per section (default 100).",
                        },
                    ],
                    responses: { "200": jsonResponse("Catalog"), "401": error },
                },
            },
            "/api/v1/library/search": {
                get: {
                    tags: ["Library"],
                    operationId: "searchLibrary",
                    summary: "Search existing library objects",
                    parameters: [
                        { name: "q", in: "query", required: true, schema: { type: "string" } },
                        { name: "sections", in: "query", schema: { type: "string" } },
                        { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 40 } },
                    ],
                    responses: { "200": jsonResponse("Search results"), "400": error, "401": error },
                },
            },
            "/api/v1/library/records": {
                get: {
                    tags: ["Library"],
                    operationId: "getLibraryRecords",
                    summary: "Fetch full records by id",
                    parameters: [
                        {
                            name: "ids",
                            in: "query",
                            required: true,
                            schema: { type: "string" },
                            description: "Comma-separated ids (up to 20); repeated ids parameters are also accepted.",
                        },
                    ],
                    responses: { "200": jsonResponse("Records"), "400": error, "401": error },
                },
            },
            "/api/v1/library/articles/{id}/text": {
                get: {
                    tags: ["Library"],
                    operationId: "readLibraryArticle",
                    summary: "Read the full text of a library article",
                    parameters: [
                        idParam,
                        {
                            name: "maxChars",
                            in: "query",
                            schema: { type: "integer", minimum: 1000, maximum: 60000 },
                        },
                    ],
                    responses: { "200": jsonResponse("Article text or metadata fallback"), "400": error, "401": error },
                },
            },
            "/api/v1/library/export": {
                get: {
                    tags: ["Library"],
                    operationId: "exportLibrary",
                    summary: "Export the full library dataset",
                    parameters: [
                        {
                            name: "format",
                            in: "query",
                            schema: { type: "string", enum: ["json", "yaml"], default: "json" },
                        },
                    ],
                    responses: { "200": jsonResponse("Serialized dataset with summary"), "401": error },
                },
            },
            "/api/v1/sources/fetch-url": {
                post: {
                    tags: ["Sources"],
                    operationId: "fetchUrl",
                    summary: "Fetch a public URL or DOI as readable text",
                    description:
                        "Uses the same SSRF-protected reader as AI Ingest: localhost and private addresses are blocked. Publisher pages may fail or be thin; DOI records fall back to Crossref metadata.",
                    requestBody: {
                        required: true,
                        content: {
                            "application/json": {
                                schema: {
                                    type: "object",
                                    required: ["url"],
                                    properties: {
                                        url: { type: "string" },
                                        maxChars: { type: "integer", minimum: 1000, maximum: 60000 },
                                    },
                                },
                            },
                        },
                    },
                    responses: { "200": jsonResponse("Fetched text"), "400": error, "401": error, "502": error },
                },
            },
            "/api/v1/sources/extract": {
                post: {
                    tags: ["Sources"],
                    operationId: "extractSource",
                    summary: "Extract text from an uploaded PDF/TXT/Markdown/DOCX/HTML file",
                    description:
                        "Temporary extraction only; the uploaded file is not saved to the library. Accepts multipart/form-data with a `file` field, a raw file body with X-Filename, or JSON { name, contentBase64, maxChars }.",
                    requestBody: {
                        required: true,
                        content: {
                            "multipart/form-data": {
                                schema: {
                                    type: "object",
                                    properties: { file: { type: "string", format: "binary" }, maxChars: { type: "integer" } },
                                },
                            },
                            "application/octet-stream": { schema: { type: "string", format: "binary" } },
                            "application/json": {
                                schema: {
                                    type: "object",
                                    required: ["name", "contentBase64"],
                                    properties: {
                                        name: { type: "string" },
                                        contentBase64: { type: "string", contentEncoding: "base64" },
                                        maxChars: { type: "integer" },
                                    },
                                },
                            },
                        },
                    },
                    responses: { "200": jsonResponse("Extracted text"), "400": error, "401": error, "413": error },
                },
            },
            "/api/v1/datasets/validate": {
                post: {
                    tags: ["Datasets"],
                    operationId: "validateDataset",
                    summary: "Dry-run validate a merge-mode dataset",
                    requestBody: datasetBody,
                    responses: {
                        "200": jsonResponse("Valid dataset", { $ref: "#/components/schemas/ValidationResult" }),
                        "401": error,
                        "422": jsonResponse("Validation failed", { $ref: "#/components/schemas/ValidationResult" }),
                    },
                },
            },
            "/api/v1/datasets/import": {
                post: {
                    tags: ["Datasets"],
                    operationId: "importDataset",
                    summary: "Import a merge-mode dataset",
                    description:
                        "Requires Allow merge import. The dataset is validated and applied atomically; replace mode is not available. Local article paths may only round-trip unchanged.",
                    requestBody: datasetBody,
                    responses: {
                        "200": jsonResponse("Imported"),
                        "401": error,
                        "403": error,
                        "422": jsonResponse("Validation failed"),
                    },
                },
            },
            "/api/v1/records/{section}": {
                get: {
                    tags: ["Records"],
                    operationId: "listRecords",
                    summary: "List dataset records in a section",
                    parameters: [
                        sectionParam,
                        { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 500 } },
                        { name: "offset", in: "query", schema: { type: "integer", minimum: 0 } },
                    ],
                    responses: { "200": jsonResponse("Records"), "400": error, "401": error },
                },
                post: {
                    tags: ["Records"],
                    operationId: "createRecord",
                    summary: "Create a single record",
                    description:
                        "Requires Allow record CRUD. The record must contain a new id. References may point to existing library records in merge mode; create dependency records first or use dataset import for multi-record changes.",
                    parameters: [sectionParam],
                    requestBody: recordBody,
                    responses: {
                        "201": jsonResponse("Created"),
                        "400": error,
                        "401": error,
                        "403": error,
                        "409": error,
                        "422": error,
                    },
                },
            },
            "/api/v1/records/{section}/{id}": {
                get: {
                    tags: ["Records"],
                    operationId: "getRecord",
                    summary: "Get one record",
                    parameters: [sectionParam, idParam],
                    responses: { "200": jsonResponse("Record"), "401": error, "404": error },
                },
                put: {
                    tags: ["Records"],
                    operationId: "updateRecord",
                    summary: "Update a record",
                    description:
                        "Requires Allow record CRUD. Provided fields are merged over the current record; arrays are replaced as complete lists. Local article paths may only stay unchanged.",
                    parameters: [sectionParam, idParam],
                    requestBody: recordBody,
                    responses: {
                        "200": jsonResponse("Updated"),
                        "400": error,
                        "401": error,
                        "403": error,
                        "404": error,
                        "422": error,
                    },
                },
                patch: {
                    tags: ["Records"],
                    operationId: "patchRecord",
                    summary: "Partially update a record",
                    description: "Same merge semantics as PUT; only provided fields change.",
                    parameters: [sectionParam, idParam],
                    requestBody: recordBody,
                    responses: {
                        "200": jsonResponse("Updated"),
                        "400": error,
                        "401": error,
                        "403": error,
                        "404": error,
                        "422": error,
                    },
                },
                delete: {
                    tags: ["Records"],
                    operationId: "deleteRecord",
                    summary: "Delete a record",
                    description:
                        "Requires both Allow record CRUD and Allow deletes. Articles may cascade to orphan self profiles; profiles and signatures that are still referenced are rejected.",
                    parameters: [sectionParam, idParam],
                    responses: {
                        "200": jsonResponse("Deleted"),
                        "401": error,
                        "403": error,
                        "404": error,
                        "409": error,
                    },
                },
            },
        },
        components: {
            securitySchemes: {
                bearerAuth: {
                    type: "http",
                    scheme: "bearer",
                    description: "API token shown in Settings → External AI API.",
                },
            },
            schemas: {
                Error: errorSchema,
                Record: recordSchema,
                ValidationResult: validationSchema,
            },
        },
    }
}

module.exports = {
    buildOpenApi,
    SECTIONS,
}
