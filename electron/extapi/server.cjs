const http = require("node:http")
const crypto = require("node:crypto")
const path = require("node:path")
const { Readable } = require("node:stream")
const Busboy = require("busboy")
const {
    ExtApiError,
    badRequest,
    unauthorized,
    forbidden,
    payloadTooLarge,
    unsupportedMediaType,
} = require("./errors.cjs")
const { MAX_JSON_BYTES, MAX_UPLOAD_BYTES, MAX_MCP_BYTES } = require("./limits.cjs")

const CONTENT_TYPE_EXTENSIONS = {
    "application/pdf": ".pdf",
    "text/plain": ".txt",
    "text/markdown": ".md",
    "text/html": ".html",
    "application/xhtml+xml": ".html",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
}

function tokenMatches(provided, expected) {
    if (!provided || !expected) return false
    const left = Buffer.from(String(provided), "utf-8")
    const right = Buffer.from(String(expected), "utf-8")
    if (left.length !== right.length) return false
    return crypto.timingSafeEqual(left, right)
}

function bearerToken(req) {
    const raw = req.headers.authorization
    const value = Array.isArray(raw) ? raw[0] : raw
    if (typeof value !== "string") return ""
    const match = value.match(/^Bearer\s+(.+)$/i)
    return match ? match[1].trim() : ""
}

function firstHeader(value) {
    if (Array.isArray(value)) return value[0] || ""
    return value || ""
}

function parseLimit(value, fallback, min, max) {
    if (value === undefined || value === null || value === "") return fallback
    const number = Number(value)
    if (!Number.isFinite(number)) return fallback
    return Math.min(max, Math.max(min, Math.trunc(number)))
}

function parseSections(value) {
    if (!value) return undefined
    const parts = (Array.isArray(value) ? value.join(",") : String(value))
        .split(",")
        .map(part => part.trim())
        .filter(Boolean)
    return parts.length > 0 ? parts : undefined
}

function contentTypeExtension(contentType) {
    const mediaType = String(contentType || "").split(";")[0].trim().toLowerCase()
    return CONTENT_TYPE_EXTENSIONS[mediaType] || ""
}

function uploadName(value, fallback) {
    const raw = String(value || "").trim()
    if (!raw) return fallback
    return path.basename(raw.replace(/\\/g, "/")) || fallback
}

function createExtApiServer({
    service,
    analysisService = null,
    getConfig,
    audit,
    mcpHandler,
    getSkill,
    getOpenApi,
    version = "0.0.0",
} = {}) {
    if (!service) throw new Error("service is required")
    if (typeof getConfig !== "function") throw new Error("getConfig is required")

    let server = null
    let running = false
    let actualHost = null
    let actualPort = null
    let startedAt = null
    let lastError = null
    let transition = Promise.resolve()

    function serialize(task) {
        const next = transition.then(task, task)
        transition = next.catch(() => {})
        return next
    }

    function getInfo() {
        return {
            running,
            host: actualHost,
            port: actualPort,
            startedAt,
            error: lastError,
        }
    }

    async function stop() {
        return serialize(async () => {
            const current = server
            server = null
            running = false
            actualHost = null
            actualPort = null
            startedAt = null
            lastError = null
            if (!current) return
            await new Promise(resolve => {
                let settled = false
                const done = () => {
                    if (settled) return
                    settled = true
                    resolve()
                }
                try {
                    current.close(done)
                    if (typeof current.closeAllConnections === "function") current.closeAllConnections()
                    if (typeof current.closeIdleConnections === "function") current.closeIdleConnections()
                } catch {
                    done()
                }
                const timer = setTimeout(done, 2000)
                if (typeof timer.unref === "function") timer.unref()
            })
        })
    }

    async function start({ host, port } = {}) {
        return serialize(async () => {
            if (running && server) return { ...getInfo(), alreadyRunning: true }
            lastError = null
            const bindHost = String(host || "127.0.0.1")
            const bindPort = port === undefined ? 0 : Number(port)
            await new Promise((resolve, reject) => {
                let settled = false
                const fail = error => {
                    if (settled) return
                    settled = true
                    lastError = error?.message || String(error)
                    if (server) {
                        try {
                            server.close()
                        } catch {
                            // Ignore cleanup errors.
                        }
                        server = null
                    }
                    running = false
                    actualHost = null
                    actualPort = null
                    startedAt = null
                    reject(error)
                }
                const nextServer = http.createServer((req, res) => {
                    void handleRequest(req, res)
                })
                nextServer.on("clientError", (error, socket) => {
                    if (socket.writable) {
                        socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n")
                    }
                    lastError = error?.message || lastError
                })
                nextServer.once("error", fail)
                try {
                    nextServer.listen(bindPort, bindHost, () => {
                        if (settled) return
                        settled = true
                        const address = nextServer.address()
                        server = nextServer
                        running = true
                        actualHost = typeof address === "object" && address ? address.address : bindHost
                        actualPort = typeof address === "object" && address ? address.port : bindPort
                        startedAt = new Date().toISOString()
                        lastError = null
                        resolve()
                    })
                } catch (error) {
                    fail(error)
                }
            })
            return getInfo()
        })
    }

    async function readBody(req, limit, label = "Request body") {
        const declared = Number(firstHeader(req.headers["content-length"]) || 0)
        if (Number.isFinite(declared) && declared > limit) {
            throw payloadTooLarge(`${label} is too large (limit ${Math.floor(limit / 1024 / 1024)} MB)`)
        }
        const chunks = []
        let size = 0
        for await (const chunk of req) {
            size += chunk.length
            if (size > limit) {
                throw payloadTooLarge(`${label} is too large (limit ${Math.floor(limit / 1024 / 1024)} MB)`)
            }
            chunks.push(chunk)
        }
        return Buffer.concat(chunks)
    }

    async function readJson(req, limit = MAX_JSON_BYTES) {
        const buffer = await readBody(req, limit)
        if (buffer.length === 0) throw badRequest("A JSON request body is required")
        try {
            return JSON.parse(buffer.toString("utf-8"))
        } catch {
            throw badRequest("Request body must be valid JSON")
        }
    }

    async function readMultipart(req) {
        return new Promise((resolve, reject) => {
            let busboy
            try {
                busboy = Busboy({
                    headers: req.headers,
                    limits: {
                        files: 1,
                        fields: 12,
                        fieldSize: 4096,
                        fileSize: MAX_UPLOAD_BYTES,
                    },
                })
            } catch (error) {
                reject(badRequest(`Unable to read multipart upload: ${error.message}`))
                return
            }
            const fields = {}
            let file = null
            let fileTooLarge = false
            let fileLimitHit = false
            let failed = false
            busboy.on("field", (name, value) => {
                fields[name] = value
            })
            busboy.on("file", (_name, stream, info) => {
                const chunks = []
                file = {
                    fileName: uploadName(info?.filename, "upload"),
                    mimeType: info?.mimeType || "",
                    buffer: Buffer.alloc(0),
                }
                stream.on("limit", () => {
                    fileTooLarge = true
                    fileLimitHit = true
                })
                stream.on("data", chunk => {
                    if (fileTooLarge) return
                    chunks.push(chunk)
                })
                stream.on("end", () => {
                    if (!fileTooLarge) file.buffer = Buffer.concat(chunks)
                })
                stream.on("error", error => {
                    if (failed) return
                    failed = true
                    reject(badRequest(`Unable to read uploaded file: ${error.message}`))
                })
            })
            busboy.on("error", error => {
                if (failed) return
                failed = true
                reject(badRequest(`Unable to read multipart upload: ${error.message}`))
            })
            busboy.on("close", () => {
                if (failed) return
                if (fileLimitHit || fileTooLarge) {
                    reject(payloadTooLarge(`File is too large (limit ${Math.floor(MAX_UPLOAD_BYTES / 1024 / 1024)} MB)`))
                    return
                }
                resolve({ fields, file })
            })
            req.on("error", error => {
                if (failed) return
                failed = true
                reject(badRequest(`Upload failed: ${error.message}`))
            })
            req.pipe(busboy)
        })
    }

    async function readReportMultipart(req) {
        const body = await readBody(req, MAX_JSON_BYTES, "Report upload")
        return new Promise((resolve, reject) => {
            let busboy
            try {
                busboy = Busboy({
                    headers: req.headers,
                    limits: {
                        files: 22,
                        fields: 40,
                        fieldSize: 4 * 1024 * 1024,
                        fileSize: 25 * 1024 * 1024,
                    },
                })
            } catch (error) {
                reject(badRequest(`Unable to read report upload: ${error.message}`))
                return
            }
            const fields = {}
            const images = []
            let pdf = null
            let markdownFile = null
            let tooLarge = false
            let failed = false
            busboy.on("field", (name, value) => {
                fields[name] = value
            })
            busboy.on("file", (name, stream, info) => {
                const chunks = []
                let limitHit = false
                stream.on("limit", () => {
                    limitHit = true
                    tooLarge = true
                })
                stream.on("data", chunk => {
                    if (!limitHit) chunks.push(chunk)
                })
                stream.on("error", error => {
                    if (failed) return
                    failed = true
                    reject(badRequest(`Unable to read uploaded report file: ${error.message}`))
                })
                stream.on("end", () => {
                    if (limitHit) return
                    const data = Buffer.concat(chunks)
                    const fileName = uploadName(info?.filename, name === "pdf" ? "report.pdf" : `image-${images.length + 1}`)
                    if (name === "pdf") {
                        pdf = { name: fileName, data }
                    } else if (name === "report" || name === "markdown") {
                        markdownFile = data.toString("utf-8")
                    } else if (name === "images" || name === "image" || name === "file") {
                        images.push({ name: fileName, data })
                    }
                })
            })
            busboy.on("error", error => {
                if (failed) return
                failed = true
                reject(badRequest(`Unable to read report upload: ${error.message}`))
            })
            busboy.on("close", () => {
                if (failed) return
                if (tooLarge) {
                    reject(payloadTooLarge("A report file is too large (limit 25 MB per file)"))
                    return
                }
                resolve({ fields, images, pdf, markdownFile })
            })
            Readable.from(body).pipe(busboy)
        })
    }

    async function readReportInput(req) {
        const mediaType = String(firstHeader(req.headers["content-type"]) || "").split(";")[0].trim().toLowerCase()
        if (mediaType === "multipart/form-data") {
            const parsed = await readReportMultipart(req)
            return {
                ...parsed.fields,
                reportMarkdown: parsed.fields.reportMarkdown || parsed.fields.markdown || parsed.markdownFile || "",
                images: parsed.images,
                pdf: parsed.pdf || undefined,
            }
        }
        if (mediaType === "application/json" || mediaType === "") {
            return readJson(req)
        }
        throw unsupportedMediaType("Reports must be sent as JSON or multipart/form-data")
    }

    function requireAnalysis() {
        if (!analysisService) {
            throw new ExtApiError("Analysis service is not available", { status: 503, code: "service_unavailable" })
        }
        return analysisService
    }

    async function readSourceUpload(req, url) {
        const mediaType = String(firstHeader(req.headers["content-type"]) || "").split(";")[0].trim().toLowerCase()
        if (mediaType === "multipart/form-data") {
            const { fields, file } = await readMultipart(req)
            if (!file || !file.buffer || file.buffer.length === 0) {
                throw badRequest("A non-empty file part is required")
            }
            return {
                fileName: file.fileName,
                buffer: file.buffer,
                maxChars: fields.maxChars ?? url.searchParams.get("maxChars") ?? undefined,
            }
        }
        if (mediaType === "application/json") {
            const body = await readJson(req)
            if (!body || typeof body !== "object" || typeof body.contentBase64 !== "string" || !body.contentBase64) {
                throw badRequest("JSON uploads require name and contentBase64")
            }
            let buffer
            try {
                buffer = Buffer.from(body.contentBase64, "base64")
            } catch {
                throw badRequest("contentBase64 is not valid base64")
            }
            if (buffer.length === 0) throw badRequest("contentBase64 did not decode to any bytes")
            return {
                fileName: uploadName(body.name || body.fileName, `upload${contentTypeExtension(mediaType) || ""}`),
                buffer,
                maxChars: body.maxChars ?? url.searchParams.get("maxChars") ?? undefined,
            }
        }
        const buffer = await readBody(req, MAX_UPLOAD_BYTES, "Uploaded file")
        if (buffer.length === 0) throw badRequest("A non-empty file body is required")
        const fallbackName = `upload${contentTypeExtension(mediaType)}`
        return {
            fileName: uploadName(firstHeader(req.headers["x-filename"]) || url.searchParams.get("name"), fallbackName),
            buffer,
            maxChars: url.searchParams.get("maxChars") ?? undefined,
        }
    }

    async function relayMcp(req, res, url, pathname) {
        if (!mcpHandler || typeof mcpHandler.fetch !== "function") {
            throw new ExtApiError("MCP is not available on this server", { status: 503, code: "service_unavailable" })
        }
        const method = String(req.method || "GET").toUpperCase()
        const hasBody = !["GET", "HEAD"].includes(method)
        const buffer = hasBody ? await readBody(req, MAX_MCP_BYTES, "MCP request body") : null
        const headers = new Headers()
        for (const [key, value] of Object.entries(req.headers)) {
            if (["host", "connection", "content-length", "transfer-encoding"].includes(key)) continue
            if (Array.isArray(value)) {
                for (const item of value) headers.append(key, item)
            } else if (value !== undefined) {
                headers.set(key, value)
            }
        }
        const hostHeader = firstHeader(req.headers.host) || "localhost"
        const webRequest = new Request(`http://${hostHeader}${pathname}${url.search}`, {
            method,
            headers,
            ...(hasBody && buffer.length > 0 ? { body: buffer } : {}),
        })
        const response = await mcpHandler.fetch(webRequest, {
            authInfo: { clientId: "kotomiref-external-api", scopes: [] },
        })
        const responseBody = Buffer.from(await response.arrayBuffer())
        const responseHeaders = {}
        for (const [key, value] of response.headers.entries()) {
            if (["content-length", "transfer-encoding", "connection"].includes(key.toLowerCase())) continue
            responseHeaders[key] = value
        }
        responseHeaders["cache-control"] = "no-store"
        responseHeaders["x-content-type-options"] = "nosniff"
        res.writeHead(response.status, responseHeaders)
        res.end(responseBody)
        return response.status
    }

    async function handleRequest(req, res) {
        const started = Date.now()
        let status = 500
        let errorForLog = null
        let pathname = String(req.url || "/").split("?")[0]
        let buffered = false
        let url = null

        const sendJson = (code, payload, headers = {}) => {
            buffered = true
            status = code
            if (!res.headersSent) {
                res.writeHead(code, {
                    "content-type": "application/json; charset=utf-8",
                    "cache-control": "no-store",
                    "x-content-type-options": "nosniff",
                    ...headers,
                })
            }
            res.end(JSON.stringify(payload))
        }

        const sendAsset = (code, asset) => {
            buffered = true
            status = code
            if (!res.headersSent) {
                res.writeHead(code, {
                    "content-type": asset.mime || "application/octet-stream",
                    "content-length": asset.data.length,
                    "cache-control": "no-store",
                    "x-content-type-options": "nosniff",
                    "content-disposition": `inline; filename*=UTF-8''${encodeURIComponent(asset.name || "asset")}`,
                })
            }
            res.end(asset.data)
        }

        try {
            try {
                url = new URL(req.url || "/", "http://localhost")
                pathname = url.pathname || "/"
            } catch {
                throw badRequest("Invalid request URL")
            }
            if (pathname.length > 1) pathname = pathname.replace(/\/+$/, "")

            const config = getConfig() || {}
            const expectedToken = String(config.token || "")
            const providedToken = bearerToken(req)
            if (!tokenMatches(providedToken, expectedToken)) {
                throw unauthorized()
            }

            if (pathname === "/mcp") {
                status = await relayMcp(req, res, url, pathname)
                return
            }

            if (pathname === "/api/v1/health") {
                if (req.method !== "GET") {
                    sendJson(405, { ok: false, error: "Method not allowed", code: "method_not_allowed" }, { allow: "GET" })
                    return
                }
                sendJson(200, {
                    ...service.getHealth(),
                    service: "kotomiref",
                    version,
                    time: new Date().toISOString(),
                })
                return
            }

            if (pathname === "/api/v1/openapi.json") {
                if (req.method !== "GET") {
                    sendJson(405, { ok: false, error: "Method not allowed", code: "method_not_allowed" }, { allow: "GET" })
                    return
                }
                if (typeof getOpenApi !== "function") throw badRequest("OpenAPI is not available")
                sendJson(200, getOpenApi())
                return
            }

            if (pathname === "/api/v1/skill") {
                if (req.method !== "GET") {
                    sendJson(405, { ok: false, error: "Method not allowed", code: "method_not_allowed" }, { allow: "GET" })
                    return
                }
                if (typeof getSkill !== "function") throw badRequest("Skill is not available")
                sendJson(200, getSkill())
                return
            }

            if (pathname === "/api/v1/analysis/modes") {
                if (req.method !== "GET") {
                    sendJson(405, { ok: false, error: "Method not allowed", code: "method_not_allowed" }, { allow: "GET" })
                    return
                }
                sendJson(200, await requireAnalysis().getModes())
                return
            }

            if (pathname === "/api/v1/analysis/run") {
                if (req.method !== "POST") {
                    sendJson(405, { ok: false, error: "Method not allowed", code: "method_not_allowed" }, { allow: "POST" })
                    return
                }
                const body = await readJson(req)
                sendJson(200, await requireAnalysis().runAnalysis({
                    mode: body?.mode,
                    subject: body?.subject,
                    question: body?.question,
                    evidenceLimit: body?.evidenceLimit ?? body?.limit,
                }))
                return
            }

            if (pathname === "/api/v1/analysis/evidence") {
                if (req.method !== "POST") {
                    sendJson(405, { ok: false, error: "Method not allowed", code: "method_not_allowed" }, { allow: "POST" })
                    return
                }
                const body = await readJson(req)
                sendJson(200, await requireAnalysis().retrieveEvidence({
                    query: body?.query ?? body?.question,
                    subject: body?.subject,
                    limit: body?.limit,
                }))
                return
            }

            if (pathname === "/api/v1/analyses") {
                if (req.method === "GET") {
                    sendJson(200, await requireAnalysis().listReports({
                        query: url.searchParams.get("query") ?? url.searchParams.get("q") ?? "",
                        mode: url.searchParams.get("mode") ?? "",
                        tag: url.searchParams.get("tag") ?? "",
                        limit: parseLimit(url.searchParams.get("limit"), 50, 1, 200),
                        offset: parseLimit(url.searchParams.get("offset"), 0, 0, 100000),
                    }))
                    return
                }
                if (req.method === "POST") {
                    const input = await readReportInput(req)
                    sendJson(201, await requireAnalysis().createReport(input))
                    return
                }
                sendJson(405, { ok: false, error: "Method not allowed", code: "method_not_allowed" }, { allow: "GET, POST" })
                return
            }

            if (pathname.startsWith("/api/v1/analyses/")) {
                const rest = pathname.slice("/api/v1/analyses/".length)
                let segments
                try {
                    segments = rest.split("/").map(segment => decodeURIComponent(segment))
                } catch {
                    throw badRequest("Invalid analysis report path")
                }
                if (segments.length === 2 && segments[1] === "pdf") {
                    if (req.method !== "GET") {
                        sendJson(405, { ok: false, error: "Method not allowed", code: "method_not_allowed" }, { allow: "GET" })
                        return
                    }
                    sendAsset(200, await requireAnalysis().getPdf(segments[0]))
                    return
                }
                if (segments.length === 3 && segments[1] === "assets") {
                    if (req.method !== "GET") {
                        sendJson(405, { ok: false, error: "Method not allowed", code: "method_not_allowed" }, { allow: "GET" })
                        return
                    }
                    sendAsset(200, await requireAnalysis().getAsset(segments[0], segments[2]))
                    return
                }
                if (segments.length === 1) {
                    const id = segments[0]
                    if (req.method === "GET") {
                        sendJson(200, await requireAnalysis().getReport(id))
                        return
                    }
                    if (req.method === "DELETE") {
                        if (!getConfig()?.allowDeletes) {
                            throw forbidden("Allow deletes is disabled. Enable it in Settings → External AI API before deleting analysis reports through the API.")
                        }
                        sendJson(200, await requireAnalysis().deleteReport(id))
                        return
                    }
                    sendJson(405, { ok: false, error: "Method not allowed", code: "method_not_allowed" }, { allow: "GET, DELETE" })
                    return
                }
                throw new ExtApiError("Endpoint not found", { status: 404, code: "not_found" })
            }

            if (pathname === "/api/v1/library/stats") {
                if (req.method !== "GET") {
                    sendJson(405, { ok: false, error: "Method not allowed", code: "method_not_allowed" }, { allow: "GET" })
                    return
                }
                sendJson(200, await service.getStats())
                return
            }

            if (pathname === "/api/v1/library/catalog") {
                if (req.method !== "GET") {
                    sendJson(405, { ok: false, error: "Method not allowed", code: "method_not_allowed" }, { allow: "GET" })
                    return
                }
                sendJson(200, await service.getCatalog({
                    sections: parseSections(url.searchParams.getAll("sections")),
                    limit: parseLimit(url.searchParams.get("limit"), undefined, 1, 500),
                }))
                return
            }

            if (pathname === "/api/v1/library/search") {
                if (req.method !== "GET") {
                    sendJson(405, { ok: false, error: "Method not allowed", code: "method_not_allowed" }, { allow: "GET" })
                    return
                }
                const query = url.searchParams.get("q") ?? url.searchParams.get("query") ?? ""
                sendJson(200, await service.search({
                    query,
                    sections: parseSections(url.searchParams.getAll("sections")),
                    limit: parseLimit(url.searchParams.get("limit"), undefined, 1, 40),
                }))
                return
            }

            if (pathname === "/api/v1/library/records") {
                if (req.method !== "GET") {
                    sendJson(405, { ok: false, error: "Method not allowed", code: "method_not_allowed" }, { allow: "GET" })
                    return
                }
                const ids = url.searchParams.getAll("ids")
                    .flatMap(value => String(value).split(","))
                    .map(value => value.trim())
                    .filter(Boolean)
                if (ids.length === 0) throw badRequest("ids query parameter is required")
                sendJson(200, await service.getRecords(ids))
                return
            }

            const articleTextMatch = pathname.match(/^\/api\/v1\/library\/articles\/(.+)\/text$/)
            if (articleTextMatch) {
                if (req.method !== "GET") {
                    sendJson(405, { ok: false, error: "Method not allowed", code: "method_not_allowed" }, { allow: "GET" })
                    return
                }
                let articleId
                try {
                    articleId = decodeURIComponent(articleTextMatch[1])
                } catch {
                    throw badRequest("Article id is not valid URL encoding")
                }
                sendJson(200, await service.readArticle({
                    id: articleId,
                    maxChars: parseLimit(url.searchParams.get("maxChars"), undefined, 1000, 60000),
                }))
                return
            }

            if (pathname === "/api/v1/library/export") {
                if (req.method !== "GET") {
                    sendJson(405, { ok: false, error: "Method not allowed", code: "method_not_allowed" }, { allow: "GET" })
                    return
                }
                sendJson(200, await service.exportAsDataset({
                    format: url.searchParams.get("format") === "yaml" ? "yaml" : "json",
                }))
                return
            }

            if (pathname === "/api/v1/sources/fetch-url") {
                if (req.method !== "POST") {
                    sendJson(405, { ok: false, error: "Method not allowed", code: "method_not_allowed" }, { allow: "POST" })
                    return
                }
                const body = await readJson(req)
                sendJson(200, await service.fetchPublicUrl(body || {}))
                return
            }

            if (pathname === "/api/v1/sources/extract") {
                if (req.method !== "POST") {
                    sendJson(405, { ok: false, error: "Method not allowed", code: "method_not_allowed" }, { allow: "POST" })
                    return
                }
                const upload = await readSourceUpload(req, url)
                sendJson(200, await service.extractSource(upload))
                return
            }

            if (pathname === "/api/v1/datasets/validate") {
                if (req.method !== "POST") {
                    sendJson(405, { ok: false, error: "Method not allowed", code: "method_not_allowed" }, { allow: "POST" })
                    return
                }
                const body = await readJson(req)
                const dataset = body && typeof body === "object" && Object.prototype.hasOwnProperty.call(body, "dataset")
                    ? body.dataset
                    : body
                const result = await service.validateDataset(dataset)
                sendJson(result?.ok ? 200 : 422, result)
                return
            }

            if (pathname === "/api/v1/datasets/import") {
                if (req.method !== "POST") {
                    sendJson(405, { ok: false, error: "Method not allowed", code: "method_not_allowed" }, { allow: "POST" })
                    return
                }
                const body = await readJson(req)
                const dataset = body && typeof body === "object" && Object.prototype.hasOwnProperty.call(body, "dataset")
                    ? body.dataset
                    : body
                sendJson(200, await service.importMerge(dataset))
                return
            }

            if (pathname.startsWith("/api/v1/records/")) {
                const rest = pathname.slice("/api/v1/records/".length)
                if (!rest) throw badRequest("A record section is required")
                const slash = rest.indexOf("/")
                const rawSection = slash === -1 ? rest : rest.slice(0, slash)
                const rawId = slash === -1 ? "" : rest.slice(slash + 1)
                let section
                let id
                try {
                    section = decodeURIComponent(rawSection)
                    id = rawId ? decodeURIComponent(rawId) : ""
                } catch {
                    throw badRequest("Record section or id is not valid URL encoding")
                }
                if (!id) {
                    if (req.method === "GET") {
                        sendJson(200, await service.listRecords(section, {
                            limit: parseLimit(url.searchParams.get("limit"), undefined, 1, 500),
                            offset: parseLimit(url.searchParams.get("offset"), undefined, 0, Number.MAX_SAFE_INTEGER),
                        }))
                        return
                    }
                    if (req.method === "POST") {
                        const body = await readJson(req)
                        const result = await service.createRecord(section, body)
                        sendJson(201, result)
                        return
                    }
                    sendJson(405, { ok: false, error: "Method not allowed", code: "method_not_allowed" }, { allow: "GET, POST" })
                    return
                }
                if (req.method === "GET") {
                    sendJson(200, await service.getRecord(section, id))
                    return
                }
                if (req.method === "PUT" || req.method === "PATCH") {
                    const body = await readJson(req)
                    sendJson(200, await service.updateRecord(section, id, body))
                    return
                }
                if (req.method === "DELETE") {
                    sendJson(200, await service.deleteRecord(section, id))
                    return
                }
                sendJson(405, { ok: false, error: "Method not allowed", code: "method_not_allowed" }, { allow: "GET, PUT, PATCH, DELETE" })
                return
            }

            if (req.method === "OPTIONS") {
                sendJson(405, { ok: false, error: "CORS is not enabled for this server", code: "method_not_allowed" }, { allow: "GET, POST, PUT, PATCH, DELETE" })
                return
            }

            throw new ExtApiError("Endpoint not found", { status: 404, code: "not_found" })
        } catch (error) {
            if (error instanceof ExtApiError || (error && typeof error.code === "string" && Number.isInteger(error.status))) {
                errorForLog = error.message
                status = error.status
                if (res.headersSent) {
                    res.destroy()
                    return
                }
                const payload = {
                    ok: false,
                    error: error.message,
                    code: error.code,
                }
                if (error instanceof ExtApiError && error.details && typeof error.details === "object") {
                    Object.assign(payload, error.details)
                }
                const headers = {}
                if (error.status === 401) {
                    headers["www-authenticate"] = 'Bearer realm="kotomiref"'
                    headers.connection = "close"
                }
                sendJson(error.status, payload, headers)
                return
            }
            errorForLog = error?.message || String(error)
            console.error("External API request failed:", error)
            status = 500
            if (res.headersSent) {
                res.destroy()
                return
            }
            sendJson(500, {
                ok: false,
                error: error?.message || "Internal server error",
                code: "internal_error",
            })
        } finally {
            if (audit && typeof audit.record === "function") {
                try {
                    audit.record({
                        type: "http",
                        method: req.method,
                        path: pathname,
                        status,
                        durationMs: Date.now() - started,
                        remoteAddress: req.socket?.remoteAddress,
                        ...(errorForLog ? { error: errorForLog } : {}),
                    })
                } catch {
                    // Audit failures must not affect responses.
                }
            }
            if (!buffered && !res.writableEnded && !res.destroyed) {
                // The MCP relay writes its own response; this is a defensive
                // fallback for anything else that did not send one.
                try {
                    res.end()
                } catch {
                    // Ignore.
                }
            }
        }
    }

    return {
        start,
        stop,
        getInfo,
    }
}

module.exports = {
    createExtApiServer,
    tokenMatches,
    bearerToken,
}
