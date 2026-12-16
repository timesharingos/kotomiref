// Version of the database's data model. It is stored inside the database so
// that data and the model version that describes it always travel together
// (for example in backups and copies).
const STATE_VERSION_KEY = "stateversion"
const CURRENT_STATE_VERSION = "0.2.0-20261216"
// Kept as an alias for callers that used the previous name.
const INITIAL_STATE_VERSION = CURRENT_STATE_VERSION

function createMetaTable(db) {
    db.prepare(`
        CREATE TABLE IF NOT EXISTS meta (
            key TEXT PRIMARY KEY NOT NULL,
            value TEXT NOT NULL
        )
    `).run()
}

function readStateVersion(db) {
    const row = db.prepare("SELECT value FROM meta WHERE key = ?").get(STATE_VERSION_KEY)
    return row ? row.value : null
}

function writeStateVersion(db, version) {
    if (typeof version !== "string" || version.length === 0) {
        throw new TypeError("stateversion must be a non-empty string")
    }
    db.prepare(`
        INSERT INTO meta (key, value)
        VALUES (?, ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(STATE_VERSION_KEY, version)
}

function parseStateVersion(version) {
    if (typeof version !== "string") return null
    const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(version.trim())
    if (!match) return null
    return {
        major: Number(match[1]),
        minor: Number(match[2]),
        patch: Number(match[3]),
        prerelease: match[4] ?? "",
    }
}

function comparePrerelease(a, b) {
    if (a === b) return 0
    if (!a) return 1
    if (!b) return -1

    const aParts = a.split(".")
    const bParts = b.split(".")
    const length = Math.max(aParts.length, bParts.length)
    for (let i = 0; i < length; i++) {
        const aPart = aParts[i]
        const bPart = bParts[i]
        if (aPart === undefined) return -1
        if (bPart === undefined) return 1
        if (aPart === bPart) continue

        const aNumeric = /^\d+$/.test(aPart)
        const bNumeric = /^\d+$/.test(bPart)
        if (aNumeric && bNumeric) return Number(aPart) - Number(bPart)
        if (aNumeric !== bNumeric) return aNumeric ? -1 : 1
        return aPart < bPart ? -1 : 1
    }
    return 0
}

/**
 * Compare two data-model state versions. Returns a negative number when a < b,
 * zero when equal, and a positive number when a > b.
 */
function compareStateVersions(a, b) {
    const left = parseStateVersion(a)
    const right = parseStateVersion(b)
    if (!left || !right) {
        throw new TypeError(`Invalid stateversion: ${!left ? a : b}`)
    }
    if (left.major !== right.major) return left.major - right.major
    if (left.minor !== right.minor) return left.minor - right.minor
    if (left.patch !== right.patch) return left.patch - right.patch
    return comparePrerelease(left.prerelease, right.prerelease)
}

module.exports = {
    STATE_VERSION_KEY,
    CURRENT_STATE_VERSION,
    INITIAL_STATE_VERSION,
    createMetaTable,
    readStateVersion,
    writeStateVersion,
    parseStateVersion,
    compareStateVersions,
}
