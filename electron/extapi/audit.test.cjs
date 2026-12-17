const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const { createAuditLog, sanitizeEntry } = require("./audit.cjs")

function tempFile() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kotomiref-extapi-audit-"))
    return { dir, file: path.join(dir, "api-audit.log") }
}

describe("external API audit log", () => {
    test("writes JSONL entries and returns the newest first", () => {
        const { dir, file } = tempFile()
        try {
            const audit = createAuditLog({ filePath: file })
            audit.record({ method: "GET", path: "/api/v1/health", status: 200, durationMs: 4 })
            audit.record({ method: "POST", path: "/api/v1/datasets/import", status: 422, durationMs: 12, error: "Invalid dataset" })
            const lines = fs.readFileSync(file, "utf-8").trim().split(/\r?\n/)
            expect(lines).toHaveLength(2)
            expect(JSON.parse(lines[0]).timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T/)

            const recent = audit.readRecent(10)
            expect(recent).toHaveLength(2)
            expect(recent[0].path).toBe("/api/v1/datasets/import")
            expect(recent[1].path).toBe("/api/v1/health")
            expect(audit.readRecent(1)).toHaveLength(1)
        } finally {
            fs.rmSync(dir, { recursive: true, force: true })
        }
    })

    test("drops queries and secrets, and never stores request bodies", () => {
        const entry = sanitizeEntry({
            type: "http",
            method: "POST",
            path: "/api/v1/library/search?q=secret%20query",
            token: "leaked-token",
            body: { token: "leaked-token" },
            remoteAddress: "::ffff:127.0.0.1",
            status: 200,
        })
        expect(entry.path).toBe("/api/v1/library/search")
        expect(entry.token).toBeUndefined()
        expect(entry.body).toBeUndefined()
        expect(entry.remoteAddress).toBe("127.0.0.1")
    })

    test("rotates the log when it exceeds the size budget", () => {
        const { dir, file } = tempFile()
        try {
            const audit = createAuditLog({ filePath: file, maxFileBytes: 300 })
            for (let index = 0; index < 8; index += 1) {
                audit.record({ method: "GET", path: `/api/v1/health/${index}`, status: 200, durationMs: 1 })
            }
            expect(fs.existsSync(file)).toBe(true)
            expect(fs.existsSync(`${file}.1`)).toBe(true)
            const recent = audit.readRecent(20)
            expect(recent.length).toBeGreaterThan(0)
            expect(recent.length).toBeLessThanOrEqual(8)
        } finally {
            fs.rmSync(dir, { recursive: true, force: true })
        }
    })
})
