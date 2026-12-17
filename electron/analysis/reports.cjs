const crypto = require("node:crypto")
const fsp = require("node:fs/promises")
const path = require("node:path")
const { AnalysisError } = require("./errors.cjs")

const MAX_MARKDOWN_BYTES = 2 * 1024 * 1024
const MAX_EVIDENCE_BYTES = 3 * 1024 * 1024
const MAX_IMAGE_BYTES = 12 * 1024 * 1024
const MAX_PDF_BYTES = 25 * 1024 * 1024
const MAX_IMAGES = 20
const MAX_TAGS = 20
const MAX_TAG_LENGTH = 60
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{5,80}$/

function unique(values) {
    return [...new Set(values)]
}

function detectImageMime(data) {
    if (!Buffer.isBuffer(data) || data.length < 12) return null
    if (data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47) return "image/png"
    if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return "image/jpeg"
    if (data.slice(0, 6).toString("ascii") === "GIF87a" || data.slice(0, 6).toString("ascii") === "GIF89a") return "image/gif"
    if (data.slice(0, 4).toString("ascii") === "RIFF" && data.slice(8, 12).toString("ascii") === "WEBP") return "image/webp"
    return null
}

function isPdf(data) {
    return Buffer.isBuffer(data) && data.length >= 5 && data.slice(0, 5).toString("ascii") === "%PDF-"
}

function extensionForMime(mime) {
    if (mime === "image/png") return ".png"
    if (mime === "image/jpeg") return ".jpg"
    if (mime === "image/gif") return ".gif"
    if (mime === "image/webp") return ".webp"
    if (mime === "application/pdf") return ".pdf"
    return ""
}

function safeAssetName(rawName, mime, usedNames) {
    const base = path.basename(String(rawName || "image"))
        .replace(/[^A-Za-z0-9._-]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 100) || "image"
    const extension = extensionForMime(mime)
    let candidate = base
    const lower = candidate.toLowerCase()
    if (extension && !lower.endsWith(extension) && !(mime === "image/jpeg" && lower.endsWith(".jpeg"))) {
        candidate += extension
    }
    let uniqueName = candidate
    let counter = 2
    while (usedNames.has(uniqueName.toLowerCase())) {
        const ext = path.extname(candidate)
        const stem = ext ? candidate.slice(0, -ext.length) : candidate
        uniqueName = `${stem}-${counter}${ext}`
        counter += 1
    }
    usedNames.add(uniqueName.toLowerCase())
    return uniqueName
}

function normalizeTags(value) {
    const source = Array.isArray(value) ? value : (typeof value === "string" ? value.split(",") : [])
    const tags = []
    for (const item of source) {
        const tag = String(item ?? "").trim().replace(/\s+/g, " ").slice(0, MAX_TAG_LENGTH)
        if (tag && !tags.includes(tag)) tags.push(tag)
        if (tags.length >= MAX_TAGS) break
    }
    return tags
}

function createAnalysisReportStore({ reportsDir, logger = null, now = () => Date.now() } = {}) {
    if (!reportsDir) throw new Error("reportsDir is required")

    function reportDir(id) {
        if (!ID_PATTERN.test(String(id || ""))) {
            throw new AnalysisError("Invalid analysis report id", { code: "INVALID_REPORT_ID" })
        }
        return path.join(reportsDir, id)
    }

    function metaPath(id) { return path.join(reportDir(id), "meta.json") }
    function markdownPath(id) { return path.join(reportDir(id), "report.md") }
    function evidencePath(id) { return path.join(reportDir(id), "evidence.json") }
    function pdfPath(id) { return path.join(reportDir(id), "report.pdf") }
    function assetsDir(id) { return path.join(reportDir(id), "assets") }

    async function readMeta(id) {
        const filePath = metaPath(id)
        try {
            return JSON.parse(await fsp.readFile(filePath, "utf-8"))
        } catch {
            return null
        }
    }

    function summaryOf(meta) {
        return {
            id: meta.id,
            title: meta.title,
            mode: meta.mode || null,
            modeLabel: meta.modeLabel || null,
            subject: meta.subject || null,
            subjectLabel: meta.subjectLabel || null,
            question: meta.question || null,
            tags: meta.tags || [],
            createdAt: meta.createdAt,
            updatedAt: meta.updatedAt,
            hasMarkdown: !!meta.hasMarkdown,
            hasPdf: !!meta.hasPdf,
            images: (meta.images || []).map(image => ({ name: image.name, mime: image.mime, size: image.size })),
            imageCount: (meta.images || []).length,
            pdfName: meta.pdf?.name || null,
            pdfSize: meta.pdf?.size || null,
            evidenceCount: Number.isInteger(meta.evidenceCount) ? meta.evidenceCount : 0,
        }
    }

    async function createReport(input = {}) {
        const title = String(input.title ?? "").trim()
        if (!title) throw new AnalysisError("Report title is required", { code: "REPORT_TITLE_REQUIRED" })
        if (title.length > 300) throw new AnalysisError("Report title must be at most 300 characters", { code: "REPORT_TITLE_TOO_LONG" })
        const markdown = typeof input.reportMarkdown === "string" ? input.reportMarkdown : ""
        if (Buffer.byteLength(markdown, "utf-8") > MAX_MARKDOWN_BYTES) {
            throw new AnalysisError("Report Markdown is too large (max 2 MB)", { code: "REPORT_MARKDOWN_TOO_LARGE" })
        }
        const rawImages = Array.isArray(input.images) ? input.images : []
        if (rawImages.length > MAX_IMAGES) {
            throw new AnalysisError(`At most ${MAX_IMAGES} report images may be attached`, { code: "REPORT_TOO_MANY_IMAGES" })
        }
        const rawPdf = input.pdf && input.pdf.data ? input.pdf : null
        if (!markdown.trim() && !rawPdf) {
            throw new AnalysisError("A report must contain Markdown or a PDF", { code: "REPORT_EMPTY" })
        }
        const tags = normalizeTags(input.tags)
        let evidence = input.evidence
        if (evidence !== undefined && evidence !== null) {
            if (typeof evidence !== "object") {
                throw new AnalysisError("evidence must be an array or object", { code: "REPORT_EVIDENCE_INVALID" })
            }
            if (Buffer.byteLength(JSON.stringify(evidence), "utf-8") > MAX_EVIDENCE_BYTES) {
                throw new AnalysisError("Report evidence is too large (max 3 MB)", { code: "REPORT_EVIDENCE_TOO_LARGE" })
            }
        } else {
            evidence = undefined
        }

        const images = []
        const usedNames = new Set()
        for (const image of rawImages) {
            const data = image?.data
            if (!Buffer.isBuffer(data)) {
                throw new AnalysisError("Each report image must provide binary data", { code: "REPORT_IMAGE_INVALID" })
            }
            if (data.length === 0) throw new AnalysisError("Report images must not be empty", { code: "REPORT_IMAGE_EMPTY" })
            if (data.length > MAX_IMAGE_BYTES) {
                throw new AnalysisError(`Report image is too large (max ${MAX_IMAGE_BYTES / (1024 * 1024)} MB)`, { code: "REPORT_IMAGE_TOO_LARGE" })
            }
            const mime = detectImageMime(data)
            if (!mime) {
                throw new AnalysisError("Only PNG, JPEG, GIF and WebP report images are supported", { code: "REPORT_IMAGE_UNSUPPORTED" })
            }
            images.push({
                name: safeAssetName(image.name, mime, usedNames),
                originalName: String(image.name || "").slice(0, 200),
                mime,
                size: data.length,
                data,
            })
        }
        let pdf = null
        if (rawPdf) {
            if (!Buffer.isBuffer(rawPdf.data)) {
                throw new AnalysisError("PDF report must provide binary data", { code: "REPORT_PDF_INVALID" })
            }
            if (!isPdf(rawPdf.data)) throw new AnalysisError("Uploaded PDF does not have a valid PDF header", { code: "REPORT_PDF_UNSUPPORTED" })
            if (rawPdf.data.length > MAX_PDF_BYTES) {
                throw new AnalysisError(`PDF report is too large (max ${MAX_PDF_BYTES / (1024 * 1024)} MB)`, { code: "REPORT_PDF_TOO_LARGE" })
            }
            pdf = {
                name: safeAssetName(rawPdf.name || "report.pdf", "application/pdf", new Set()),
                originalName: String(rawPdf.name || "report.pdf").slice(0, 200),
                mime: "application/pdf",
                size: rawPdf.data.length,
                data: rawPdf.data,
            }
        }

        const id = `analysis-${now().toString(36)}-${crypto.randomBytes(5).toString("hex")}`
        const createdAt = new Date(now()).toISOString()
        const meta = {
            id,
            title,
            mode: typeof input.mode === "string" ? input.mode.trim().slice(0, 80) : null,
            modeLabel: typeof input.modeLabel === "string" ? input.modeLabel.trim().slice(0, 120) : null,
            subject: typeof input.subject === "string" ? input.subject.trim().slice(0, 300) : null,
            subjectLabel: typeof input.subjectLabel === "string" ? input.subjectLabel.trim().slice(0, 300) : null,
            question: typeof input.question === "string" ? input.question.trim().slice(0, 4000) : null,
            tags,
            createdAt,
            updatedAt: createdAt,
            hasMarkdown: !!markdown.trim(),
            hasPdf: !!pdf,
            images: images.map(({ name, originalName, mime, size }) => ({ name, originalName, mime, size })),
            pdf: pdf ? { name: pdf.name, originalName: pdf.originalName, mime: pdf.mime, size: pdf.size } : null,
            evidenceCount: Array.isArray(evidence) ? evidence.length : 0,
        }

        const dir = reportDir(id)
        try {
            await fsp.mkdir(assetsDir(id), { recursive: true })
            await fsp.writeFile(path.join(dir, "meta.json"), JSON.stringify(meta, null, 2), "utf-8")
            if (meta.hasMarkdown) await fsp.writeFile(markdownPath(id), markdown, "utf-8")
            for (const image of images) {
                await fsp.writeFile(path.join(assetsDir(id), image.name), image.data)
            }
            if (pdf) await fsp.writeFile(pdfPath(id), pdf.data)
            if (evidence !== undefined) {
                await fsp.writeFile(evidencePath(id), JSON.stringify(evidence), "utf-8")
            }
        } catch (error) {
            await fsp.rm(dir, { recursive: true, force: true }).catch(() => {})
            logger?.warn?.("[analysis] failed to store report", error)
            throw new AnalysisError(`Failed to store analysis report: ${error.message}`, { code: "REPORT_STORE_FAILED", status: 500 })
        }
        return { report: await getReport(id), summary: summaryOf(meta) }
    }

    async function listReports({ query = "", mode = "", tag = "", limit = 100, offset = 0 } = {}) {
        let entries
        try {
            entries = await fsp.readdir(reportsDir, { withFileTypes: true })
        } catch {
            return { total: 0, items: [], limit, offset }
        }
        const q = String(query ?? "").trim().toLowerCase()
        const modeFilter = String(mode ?? "").trim()
        const tagFilter = String(tag ?? "").trim().toLowerCase()
        const items = []
        for (const entry of entries) {
            if (!entry.isDirectory() || !ID_PATTERN.test(entry.name)) continue
            const meta = await readMeta(entry.name)
            if (!meta) continue
            if (modeFilter && meta.mode !== modeFilter) continue
            if (tagFilter && !(meta.tags || []).some(item => item.toLowerCase() === tagFilter)) continue
            if (q) {
                let markdown = ""
                try {
                    if (meta.hasMarkdown) markdown = await fsp.readFile(markdownPath(entry.name), "utf-8")
                } catch {
                    markdown = ""
                }
                const haystack = [
                    meta.title, meta.mode, meta.modeLabel, meta.subject, meta.subjectLabel,
                    meta.question, ...(meta.tags || []), markdown,
                ].filter(Boolean).join("\n").toLowerCase()
                if (!haystack.includes(q)) continue
            }
            items.push(summaryOf(meta))
        }
        items.sort((left, right) => String(right.createdAt).localeCompare(String(left.createdAt)))
        const safeLimit = Math.max(1, Math.min(200, Number(limit) || 100))
        const safeOffset = Math.max(0, Number(offset) || 0)
        return {
            total: items.length,
            items: items.slice(safeOffset, safeOffset + safeLimit),
            limit: safeLimit,
            offset: safeOffset,
        }
    }

    async function getReport(id) {
        const meta = await readMeta(id)
        if (!meta) throw new AnalysisError(`Analysis report "${id}" was not found`, { code: "REPORT_NOT_FOUND", status: 404 })
        let reportMarkdown = ""
        if (meta.hasMarkdown) {
            try {
                reportMarkdown = await fsp.readFile(markdownPath(id), "utf-8")
            } catch {
                reportMarkdown = ""
            }
        }
        let evidence = null
        if (meta.evidenceCount > 0) {
            try {
                evidence = JSON.parse(await fsp.readFile(evidencePath(id), "utf-8"))
            } catch {
                evidence = null
            }
        }
        return {
            ...meta,
            reportMarkdown,
            evidence,
        }
    }

    async function getReportForUi(id) {
        const report = await getReport(id)
        const assets = {}
        for (const image of report.images || []) {
            try {
                const data = await fsp.readFile(path.join(assetsDir(id), image.name))
                assets[image.name] = `data:${image.mime};base64,${data.toString("base64")}`
            } catch {
                // Missing asset: leave it unresolved in the Markdown renderer.
            }
        }
        let pdfDataUrl = null
        if (report.pdf) {
            try {
                const data = await fsp.readFile(pdfPath(id))
                pdfDataUrl = `data:application/pdf;base64,${data.toString("base64")}`
            } catch {
                pdfDataUrl = null
            }
        }
        return { ...report, assetDataUrls: assets, pdfDataUrl }
    }

    async function getAsset(id, name) {
        const report = await getReport(id)
        const image = (report.images || []).find(item => item.name === name)
        if (!image) throw new AnalysisError("Report image was not found", { code: "REPORT_ASSET_NOT_FOUND", status: 404 })
        const data = await fsp.readFile(path.join(assetsDir(id), image.name))
        return { name: image.name, mime: image.mime, data }
    }

    async function getPdf(id) {
        const report = await getReport(id)
        if (!report.pdf) throw new AnalysisError("This report has no PDF", { code: "REPORT_PDF_NOT_FOUND", status: 404 })
        const data = await fsp.readFile(pdfPath(id))
        return { name: report.pdf.name, mime: "application/pdf", data }
    }

    async function deleteReport(id) {
        const meta = await readMeta(id)
        if (!meta) throw new AnalysisError(`Analysis report "${id}" was not found`, { code: "REPORT_NOT_FOUND", status: 404 })
        await fsp.rm(reportDir(id), { recursive: true, force: true })
        return { id, deleted: true }
    }

    return {
        reportsDir,
        createReport,
        listReports,
        getReport,
        getReportForUi,
        getAsset,
        getPdf,
        deleteReport,
        summaryOf,
    }
}

module.exports = {
    createAnalysisReportStore,
    MAX_MARKDOWN_BYTES,
    MAX_EVIDENCE_BYTES,
    MAX_IMAGE_BYTES,
    MAX_PDF_BYTES,
    MAX_IMAGES,
    detectImageMime,
    isPdf,
    normalizeTags,
    safeAssetName,
}
