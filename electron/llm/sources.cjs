const fs = require("node:fs")
const fsp = require("node:fs/promises")
const path = require("node:path")
const net = require("node:net")
const dns = require("node:dns")
const { pathToFileURL } = require("node:url")

const DEFAULT_MAX_CHARS = 50000
const DEFAULT_MAX_PAGES = 200
const MAX_REDIRECTS = 5
const MAX_DOWNLOAD_BYTES = 25 * 1024 * 1024
const DEFAULT_TIMEOUT_MS = 20000
const DEFAULT_USER_AGENT = "Kotomiref/0.1.0 (literature manager; LLM ingest)"
const CROSSREF_BASE_URL = "https://api.crossref.org"
const DOI_PATTERN = /^10\.\d{4,9}\/\S+$/i

const TEXT_EXTENSIONS = new Set([
    ".txt", ".md", ".markdown", ".json", ".xml", ".csv", ".log", ".yaml", ".yml",
])
const HTML_EXTENSIONS = new Set([".html", ".htm"])
const HTTP_TIMEOUT_MESSAGE = "Request timed out"

function abortError(message = "Operation cancelled") {
    const error = new Error(message)
    error.name = "AbortError"
    return error
}

function truncateText(value, maxChars = DEFAULT_MAX_CHARS) {
    const text = String(value ?? "")
    if (!Number.isFinite(maxChars) || maxChars <= 0 || text.length <= maxChars) {
        return { text, truncated: false, characters: text.length }
    }
    return {
        text: text.slice(0, maxChars),
        truncated: true,
        characters: text.length,
    }
}

function decodeHtmlEntities(value) {
    const named = {
        nbsp: " ",
        amp: "&",
        lt: "<",
        gt: ">",
        quot: "\"",
        apos: "'",
        mdash: "—",
        ndash: "–",
        hellip: "…",
        copy: "©",
        reg: "®",
    }
    return String(value ?? "")
        .replace(/&#x([0-9a-f]+);/gi, (match, hex) => {
            const code = Number.parseInt(hex, 16)
            return Number.isFinite(code) ? String.fromCodePoint(code) : match
        })
        .replace(/&#(\d+);/g, (match, decimal) => {
            const code = Number.parseInt(decimal, 10)
            return Number.isFinite(code) ? String.fromCodePoint(code) : match
        })
        .replace(/&([a-z]+);/gi, (match, name) => named[name.toLowerCase()] ?? match)
}

function htmlToText(html) {
    const raw = String(html ?? "")
    const titleMatch = raw.match(/<title[^>]*>([\s\S]*?)<\/title>/i)
    const title = titleMatch
        ? decodeHtmlEntities(titleMatch[1].replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim()
        : ""

    let text = raw
        .replace(/<!--[\s\S]*?-->/g, " ")
        .replace(/<(script|style|noscript|svg|template|canvas)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(/<hr\s*\/?>/gi, "\n")
        .replace(/<\/(p|div|section|article|main|header|footer|aside|li|ul|ol|tr|table|h[1-6]|blockquote|pre)>/gi, "\n")
        .replace(/<(p|div|section|article|main|header|footer|aside|li|ul|ol|tr|table|h[1-6]|blockquote|pre)\b[^>]*>/gi, "\n")
        .replace(/<[^>]+>/g, " ")

    text = decodeHtmlEntities(text)
        .replace(/\r/g, "")
        .replace(/[ \t\f\v]+/g, " ")
        .replace(/ *\n */g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim()

    return { title, text }
}

function isPrivateAddress(address) {
    const raw = String(address ?? "").trim().toLowerCase().replace(/^\[|\]$/g, "")
    const zoneIndex = raw.indexOf("%")
    const value = zoneIndex >= 0 ? raw.slice(0, zoneIndex) : raw

    if (net.isIPv4(value)) {
        const octets = value.split(".").map(part => Number(part))
        const [a, b] = octets
        if (a === 0 || a === 10 || a === 127) return true
        if (a === 100 && b >= 64 && b <= 127) return true
        if (a === 169 && b === 254) return true
        if (a === 172 && b >= 16 && b <= 31) return true
        if (a === 192 && b === 168) return true
        if (a === 192 && b === 0 && octets[2] === 0) return true
        if (a === 192 && b === 0 && octets[2] === 2) return true
        if (a === 198 && (b === 18 || b === 19)) return true
        if (a === 198 && b === 51 && octets[2] === 100) return true
        if (a === 203 && b === 0 && octets[2] === 113) return true
        if (a >= 224) return true
        return false
    }

    if (net.isIPv6(value)) {
        if (value === "::" || value === "::1") return true
        if (/^f[cd][0-9a-f]{2}:/.test(value)) return true
        if (/^fe[89ab][0-9a-f]:/.test(value)) return true
        if (/^ff[0-9a-f]{2}:/.test(value)) return true
        if (/^2001:db8:/.test(value)) return true
        if (value.startsWith("::ffff:")) {
            const mapped = value.slice("::ffff:".length)
            if (net.isIPv4(mapped)) return isPrivateAddress(mapped)
        }
        return false
    }

    return false
}

function normalizeDoi(input) {
    let value = String(input ?? "").trim()
    if (/^doi:\s*/i.test(value)) value = value.replace(/^doi:\s*/i, "")
    value = value.replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, "")
    return DOI_PATTERN.test(value) ? value : null
}

function encodeDoiPath(doi) {
    return doi.split("/").map(part => encodeURIComponent(part)).join("/")
}

function extractDoiFromUrl(urlValue) {
    try {
        const parsed = new URL(urlValue)
        if (parsed.hostname.toLowerCase() === "doi.org" || parsed.hostname.toLowerCase() === "dx.doi.org") {
            try {
                return normalizeDoi(decodeURIComponent(parsed.pathname.replace(/^\/+/, "")))
            } catch {
                return null
            }
        }
    } catch {
        // Ignore malformed URLs here; caller reports the URL error.
    }
    return null
}

function normalizeUrlOrDoi(input) {
    const value = String(input ?? "").trim()
    if (!value) throw new Error("URL or DOI is required")
    const rawDoi = normalizeDoi(value)
    if (rawDoi) {
        return {
            url: `https://doi.org/${encodeDoiPath(rawDoi)}`,
            doi: rawDoi,
        }
    }
    let parsed
    try {
        parsed = new URL(value)
    } catch {
        throw new Error("Input must be a valid http(s) URL or DOI")
    }
    if (!["http:", "https:"].includes(parsed.protocol)) {
        throw new Error("Only http:// and https:// URLs are allowed")
    }
    return {
        url: parsed.toString(),
        doi: extractDoiFromUrl(parsed.toString()),
    }
}

async function assertPublicUrl(urlValue, { lookupImpl = dns.promises.lookup, allowPrivate = false } = {}) {
    let parsed
    try {
        parsed = new URL(urlValue)
    } catch {
        throw new Error("Invalid URL")
    }
    if (!["http:", "https:"].includes(parsed.protocol)) {
        throw new Error("Only http:// and https:// URLs are allowed")
    }
    if (parsed.username || parsed.password) {
        throw new Error("URLs with embedded credentials are not allowed")
    }
    if (allowPrivate) return parsed

    const host = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase()
    if (!host) throw new Error("URL must include a hostname")
    if (host === "localhost" || host.endsWith(".localhost")) {
        throw new Error("Local/private URLs are not allowed")
    }
    if (net.isIP(host)) {
        if (isPrivateAddress(host)) throw new Error("Local/private URLs are not allowed")
        return parsed
    }

    let addresses
    try {
        addresses = await lookupImpl(host, { all: true })
    } catch {
        throw new Error(`Unable to resolve host "${host}"`)
    }
    const list = Array.isArray(addresses) ? addresses : [addresses]
    if (list.length === 0) throw new Error(`Unable to resolve host "${host}"`)
    if (list.some(entry => isPrivateAddress(entry?.address ?? entry))) {
        throw new Error("Local/private URLs are not allowed")
    }
    return parsed
}

function requestSignal(signal, timeoutMs) {
    const controller = new AbortController()
    let timedOut = false
    const timer = setTimeout(() => {
        timedOut = true
        controller.abort()
    }, timeoutMs)
    const onAbort = () => controller.abort()
    if (signal) {
        if (signal.aborted) controller.abort()
        else signal.addEventListener("abort", onAbort, { once: true })
    }
    return {
        signal: controller.signal,
        cleanup: () => {
            clearTimeout(timer)
            if (signal) signal.removeEventListener("abort", onAbort)
        },
        timedOut: () => timedOut,
    }
}

async function fetchWithSafeRedirects(initialUrl, {
    fetchImpl = globalThis.fetch,
    lookupImpl = dns.promises.lookup,
    allowPrivate = false,
    signal,
    headers = {},
    timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
    if (typeof fetchImpl !== "function") throw new Error("Fetch is not available in this runtime")
    let current = initialUrl
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
        await assertPublicUrl(current, { lookupImpl, allowPrivate })
        const request = requestSignal(signal, timeoutMs)
        let response
        try {
            response = await fetchImpl(current, {
                method: "GET",
                redirect: "manual",
                headers,
                signal: request.signal,
            })
        } catch (error) {
            if (request.timedOut()) throw new Error(HTTP_TIMEOUT_MESSAGE)
            if (signal?.aborted) throw abortError()
            throw error
        } finally {
            request.cleanup()
        }
        if ([301, 302, 303, 307, 308].includes(response.status)) {
            const location = response.headers?.get?.("location")
            if (!location) throw new Error(`HTTP ${response.status} redirect without a Location header`)
            let next
            try {
                next = new URL(location, current).toString()
            } catch {
                throw new Error("Invalid redirect URL")
            }
            current = next
            continue
        }
        return { response, finalUrl: current }
    }
    throw new Error("Too many redirects")
}

async function extractPdfText(buffer, {
    maxChars = DEFAULT_MAX_CHARS,
    maxPages = DEFAULT_MAX_PAGES,
    signal,
} = {}) {
    // pdfjs-dist ships ESM only. Dynamic import works in Electron main and in
    // Jest when run with --experimental-vm-modules (see npm test).
    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs")
    const pdfjsRoot = path.resolve(
        path.dirname(require.resolve("pdfjs-dist/legacy/build/pdf.mjs")),
        "..",
        "..",
    )
    const data = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength)
    const document = await pdfjs.getDocument({
        data,
        isEvalSupported: false,
        useWorkerFetch: false,
        useSystemFonts: false,
        verbosity: 0,
        standardFontDataUrl: `${pathToFileURL(path.join(pdfjsRoot, "standard_fonts")).href}/`,
        cMapUrl: `${pathToFileURL(path.join(pdfjsRoot, "cmaps")).href}/`,
        cMapPacked: true,
    }).promise
    try {
        const pageCount = Math.min(document.numPages, maxPages)
        let text = ""
        let stoppedEarly = false
        for (let pageNumber = 1; pageNumber <= pageCount; pageNumber += 1) {
            if (signal?.aborted) throw abortError()
            const page = await document.getPage(pageNumber)
            const content = await page.getTextContent()
            const pageText = content.items
                .map(item => (typeof item.str === "string" ? item.str : ""))
                .join(" ")
                .replace(/[ \t]+/g, " ")
                .trim()
            if (pageText) text += `${text ? "\n\n" : ""}${pageText}`
            page.cleanup()
            if (text.length >= maxChars) {
                stoppedEarly = true
                break
            }
        }
        const truncatedResult = truncateText(text, maxChars)
        return {
            text: truncatedResult.text,
            format: "pdf",
            truncated: truncatedResult.truncated || stoppedEarly || document.numPages > pageCount,
            characters: truncatedResult.characters,
            pages: document.numPages,
        }
    } finally {
        await document.destroy().catch(() => {})
    }
}

function extractTextFromHtmlBuffer(buffer, maxChars) {
    const { title, text } = htmlToText(buffer.toString("utf-8"))
    const result = truncateText(text, maxChars)
    return {
        title,
        text: result.text,
        format: "html",
        truncated: result.truncated,
        characters: result.characters,
    }
}

async function extractTextFromBuffer(buffer, fileName, {
    maxChars = DEFAULT_MAX_CHARS,
    maxPages = DEFAULT_MAX_PAGES,
} = {}) {
    if (!Buffer.isBuffer(buffer)) throw new Error("File content must be a Buffer")
    const safeName = String(fileName || "upload").trim() || "upload"
    const extension = path.extname(safeName).toLowerCase()
    if (extension === ".pdf" || buffer.subarray(0, 5).toString("latin1") === "%PDF-") {
        const result = await extractPdfText(buffer, { maxChars, maxPages })
        return { ...result, fileName: safeName }
    }
    if (extension === ".docx") {
        const mammoth = require("mammoth")
        const extracted = await mammoth.extractRawText({ buffer })
        const result = truncateText(extracted.value || "", maxChars)
        return {
            text: result.text,
            format: "docx",
            truncated: result.truncated,
            characters: result.characters,
            fileName: safeName,
        }
    }
    if (HTML_EXTENSIONS.has(extension)) {
        const result = extractTextFromHtmlBuffer(buffer, maxChars)
        return { ...result, fileName: safeName }
    }
    if (TEXT_EXTENSIONS.has(extension) || extension === "") {
        const result = truncateText(buffer.toString("utf-8"), maxChars)
        return {
            text: result.text,
            format: "text",
            truncated: result.truncated,
            characters: result.characters,
            fileName: safeName,
        }
    }
    if (extension === ".doc") {
        throw new Error("Legacy .doc files are not supported; convert to .docx or .pdf first")
    }
    throw new Error(`Unsupported local file type "${extension || "unknown"}"`)
}

async function extractTextFromFile(filePath, {
    maxChars = DEFAULT_MAX_CHARS,
    maxPages = DEFAULT_MAX_PAGES,
} = {}) {
    const buffer = await fsp.readFile(filePath)
    return extractTextFromBuffer(buffer, path.basename(filePath), { maxChars, maxPages })
}

function stripJats(value) {
    return htmlToText(String(value ?? "")).text
}

async function fetchDoiMetadata(doi, {
    fetchImpl,
    lookupImpl,
    allowPrivate,
    signal,
    timeoutMs,
    crossrefBaseUrl = CROSSREF_BASE_URL,
} = {}) {
    const base = String(crossrefBaseUrl).replace(/\/+$/, "")
    const target = `${base}/works/${encodeDoiPath(doi)}`
    const { response, finalUrl } = await fetchWithSafeRedirects(target, {
        fetchImpl,
        lookupImpl,
        allowPrivate,
        signal,
        timeoutMs,
        headers: {
            Accept: "application/json",
            "User-Agent": DEFAULT_USER_AGENT,
        },
    })
    if (!response.ok) throw new Error(`Crossref request failed with HTTP ${response.status}`)
    const payload = await response.json()
    const message = payload?.message || {}
    const title = Array.isArray(message.title) ? message.title[0] : (message.title || "")
    const authors = Array.isArray(message.author)
        ? message.author
            .map(author => [author.given, author.family].filter(Boolean).join(" "))
            .filter(Boolean)
        : []
    const venue = Array.isArray(message["container-title"])
        ? message["container-title"][0]
        : (message["container-title"] || "")
    const issued = message.issued?.["date-parts"]?.[0] || []
    const year = issued[0] ?? ""
    const abstract = message.abstract ? stripJats(message.abstract) : ""
    const lines = []
    if (title) lines.push(`Title: ${title}`)
    if (authors.length) lines.push(`Authors: ${authors.join(", ")}`)
    if (venue) lines.push(`Venue: ${venue}`)
    if (year) lines.push(`Year: ${year}`)
    if (message.DOI) lines.push(`DOI: ${message.DOI}`)
    if (abstract) lines.push(`Abstract: ${abstract}`)
    if (message.URL) lines.push(`URL: ${message.URL}`)
    return {
        title,
        text: lines.join("\n"),
        finalUrl,
        format: "doi-metadata",
    }
}

async function fetchReadableUrl(input, {
    maxChars = 30000,
    maxPages = 60,
    signal,
    fetchImpl = globalThis.fetch,
    lookupImpl = dns.promises.lookup,
    allowPrivate = false,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    crossrefBaseUrl = CROSSREF_BASE_URL,
} = {}) {
    const normalized = normalizeUrlOrDoi(input)
    const headers = {
        Accept: "text/html,application/xhtml+xml,application/pdf,application/json,text/plain;q=0.9,*/*;q=0.5",
        "User-Agent": DEFAULT_USER_AGENT,
    }
    let primary = null
    let primaryError = null
    try {
        const { response, finalUrl } = await fetchWithSafeRedirects(normalized.url, {
            fetchImpl,
            lookupImpl,
            allowPrivate,
            signal,
            timeoutMs,
            headers,
        })
        if (!response.ok) throw new Error(`HTTP ${response.status} ${response.statusText || ""}`.trim())
        const contentType = String(response.headers?.get?.("content-type") || "").toLowerCase()
        const contentLength = Number(response.headers?.get?.("content-length") || 0)
        if (contentLength > MAX_DOWNLOAD_BYTES) {
            throw new Error("Remote file is too large to read")
        }
        const finalPath = (() => {
            try { return new URL(finalUrl).pathname.toLowerCase() } catch { return "" }
        })()
        const looksPdf = contentType.includes("application/pdf") || finalPath.endsWith(".pdf")
        if (looksPdf) {
            const buffer = Buffer.from(await response.arrayBuffer())
            if (buffer.length > MAX_DOWNLOAD_BYTES) throw new Error("Remote file is too large to read")
            const extracted = await extractPdfText(buffer, {
                maxChars,
                maxPages,
                signal,
            })
            primary = {
                ...extracted,
                title: "",
                contentType,
                finalUrl,
                doi: normalized.doi || extractDoiFromUrl(finalUrl),
            }
        } else {
            const buffer = Buffer.from(await response.arrayBuffer())
            if (buffer.length > MAX_DOWNLOAD_BYTES) throw new Error("Remote file is too large to read")
            if (contentType.includes("text/html") || contentType.includes("application/xhtml+xml") || contentType === "") {
                const extracted = extractTextFromHtmlBuffer(buffer, maxChars)
                primary = {
                    ...extracted,
                    contentType,
                    finalUrl,
                    doi: normalized.doi || extractDoiFromUrl(finalUrl),
                }
            } else if (contentType.includes("application/json")) {
                let text = buffer.toString("utf-8")
                try {
                    text = JSON.stringify(JSON.parse(text), null, 2)
                } catch {
                    // Keep the raw text if the server mislabeled it.
                }
                const result = truncateText(text, maxChars)
                primary = {
                    title: "",
                    text: result.text,
                    format: "json",
                    truncated: result.truncated,
                    characters: result.characters,
                    contentType,
                    finalUrl,
                    doi: normalized.doi || extractDoiFromUrl(finalUrl),
                }
            } else if (contentType.startsWith("text/")) {
                const result = truncateText(buffer.toString("utf-8"), maxChars)
                primary = {
                    title: "",
                    text: result.text,
                    format: "text",
                    truncated: result.truncated,
                    characters: result.characters,
                    contentType,
                    finalUrl,
                    doi: normalized.doi || extractDoiFromUrl(finalUrl),
                }
            } else if (buffer.subarray(0, 5).toString("latin1") === "%PDF-") {
                const extracted = await extractPdfText(buffer, { maxChars, maxPages, signal })
                primary = {
                    ...extracted,
                    title: "",
                    contentType,
                    finalUrl,
                    doi: normalized.doi || extractDoiFromUrl(finalUrl),
                }
            } else {
                throw new Error(`Unsupported remote content type "${contentType || "unknown"}"`)
            }
        }
    } catch (error) {
        primaryError = error
    }

    const doi = normalized.doi
        || primary?.doi
        || (primary?.finalUrl ? extractDoiFromUrl(primary.finalUrl) : null)
    const primaryLooksThin = !primary || (primary.text || "").trim().length < 600
    if (doi && primaryLooksThin) {
        try {
            const metadata = await fetchDoiMetadata(doi, {
                fetchImpl,
                lookupImpl,
                allowPrivate,
                signal,
                timeoutMs,
                crossrefBaseUrl,
            })
            const combinedText = metadata.text
                ? (primary?.text ? `${metadata.text}\n\nLanding page text:\n${primary.text}` : metadata.text)
                : (primary?.text || "")
            const result = truncateText(combinedText, maxChars)
            return {
                input: String(input),
                url: normalized.url,
                finalUrl: primary?.finalUrl || metadata.finalUrl || normalized.url,
                doi,
                title: metadata.title || primary?.title || "",
                contentType: primary?.contentType || "application/json",
                format: primary ? "doi-metadata+landing" : "doi-metadata",
                text: result.text,
                truncated: result.truncated || Boolean(primary?.truncated),
                characters: result.characters,
                source: "crossref",
            }
        } catch (metadataError) {
            if (primary) {
                return {
                    input: String(input),
                    url: normalized.url,
                    finalUrl: primary.finalUrl,
                    doi,
                    title: primary.title || "",
                    contentType: primary.contentType || "",
                    format: primary.format,
                    text: primary.text,
                    truncated: primary.truncated || false,
                    characters: primary.characters || primary.text.length,
                    source: "landing",
                    warning: `DOI metadata fallback failed: ${metadataError.message}`,
                }
            }
            throw new Error(
                `Landing page failed (${primaryError?.message || "no content"}); DOI metadata fallback failed (${metadataError.message})`,
            )
        }
    }

    if (!primary) throw primaryError || new Error("Unable to fetch URL")
    return {
        input: String(input),
        url: normalized.url,
        finalUrl: primary.finalUrl,
        doi: doi || null,
        title: primary.title || "",
        contentType: primary.contentType || "",
        format: primary.format,
        text: primary.text,
        truncated: primary.truncated || false,
        characters: primary.characters || primary.text.length,
        source: "landing",
    }
}

module.exports = {
    abortError,
    truncateText,
    decodeHtmlEntities,
    htmlToText,
    isPrivateAddress,
    normalizeDoi,
    normalizeUrlOrDoi,
    assertPublicUrl,
    fetchWithSafeRedirects,
    fetchDoiMetadata,
    fetchReadableUrl,
    extractPdfText,
    extractTextFromBuffer,
    extractTextFromFile,
    DEFAULT_MAX_CHARS,
    DEFAULT_MAX_PAGES,
}
