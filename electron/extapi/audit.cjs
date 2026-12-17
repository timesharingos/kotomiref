const fs = require("node:fs")
const path = require("node:path")

const DEFAULT_MAX_FILE_BYTES = 5 * 1024 * 1024
const DEFAULT_TAIL_BYTES = 512 * 1024

const ALLOWED_FIELDS = [
    "type",
    "method",
    "path",
    "status",
    "durationMs",
    "remoteAddress",
    "tool",
    "ok",
    "error",
    "section",
    "id",
    "action",
]

function truncate(value, max) {
    const text = String(value ?? "")
    return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

function sanitizeEntry(entry = {}) {
    const safe = {}
    for (const key of ALLOWED_FIELDS) {
        if (entry[key] === undefined) continue
        if (key === "error") safe.error = truncate(entry.error, 500)
        else if (key === "path") safe.path = truncate(String(entry.path).split("?")[0].split("#")[0], 300)
        else if (key === "tool" || key === "action" || key === "section" || key === "id") {
            safe[key] = truncate(entry[key], 200)
        } else if (key === "durationMs" || key === "status") {
            const number = Number(entry[key])
            safe[key] = Number.isFinite(number) ? number : null
        } else if (key === "remoteAddress") {
            const address = String(entry[key] ?? "").replace(/^::ffff:/i, "")
            safe.remoteAddress = truncate(address, 80)
        } else if (key === "ok") {
            safe.ok = !!entry[key]
        } else {
            safe[key] = entry[key]
        }
    }
    return safe
}

function createAuditLog({
    filePath,
    logger,
    maxFileBytes = DEFAULT_MAX_FILE_BYTES,
    tailBytes = DEFAULT_TAIL_BYTES,
} = {}) {
    if (!filePath) throw new Error("Audit log filePath is required")
    const dir = path.dirname(filePath)

    function rotateIfNeeded(nextLength) {
        try {
            if (!fs.existsSync(filePath)) return
            const size = fs.statSync(filePath).size
            if (size + nextLength <= maxFileBytes) return
            const previous = `${filePath}.1`
            if (fs.existsSync(previous)) fs.unlinkSync(previous)
            fs.renameSync(filePath, previous)
        } catch {
            // A logging failure must never break an API request.
        }
    }

    function record(entry = {}) {
        const safe = sanitizeEntry({ type: "http", ...entry })
        safe.timestamp = new Date().toISOString()
        const line = `${JSON.stringify(safe)}\n`
        try {
            fs.mkdirSync(dir, { recursive: true })
            rotateIfNeeded(Buffer.byteLength(line))
            fs.appendFileSync(filePath, line, "utf-8")
        } catch {
            // Keep serving requests even if the log file is unavailable.
        }
        if (typeof logger === "function") {
            try {
                logger(safe)
            } catch {
                // Ignore logger failures.
            }
        }
        return safe
    }

    function readRecent(limit = 50) {
        const max = Math.min(Math.max(Number(limit) || 50, 1), 500)
        if (!fs.existsSync(filePath)) return []
        try {
            const size = fs.statSync(filePath).size
            const start = Math.max(0, size - tailBytes)
            const length = size - start
            if (length <= 0) return []
            const buffer = Buffer.alloc(length)
            const fd = fs.openSync(filePath, "r")
            try {
                fs.readSync(fd, buffer, 0, length, start)
            } finally {
                fs.closeSync(fd)
            }
            const lines = buffer.toString("utf-8").split(/\r?\n/).filter(Boolean)
            const entries = []
            for (let index = lines.length - 1; index >= 0 && entries.length < max; index -= 1) {
                try {
                    entries.push(JSON.parse(lines[index]))
                } catch {
                    // Ignore a torn first line from a tail read.
                }
            }
            return entries
        } catch {
            return []
        }
    }

    return {
        filePath,
        record,
        readRecent,
    }
}

module.exports = {
    createAuditLog,
    sanitizeEntry,
    DEFAULT_MAX_FILE_BYTES,
}
