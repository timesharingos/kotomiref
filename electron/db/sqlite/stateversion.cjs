// Version of the database's data model. It is stored inside the database so
// that data and the model version that describes it always travel together
// (for example in backups and copies).
const STATE_VERSION_KEY = "stateversion"
const INITIAL_STATE_VERSION = "0.2.0-20261216"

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

/**
 * Establish the stateversion of a database.
 *
 * Databases created before stateversion existed have no record; they receive
 * INITIAL_STATE_VERSION. An existing stateversion is never overwritten here,
 * because future data-model migrations use it to decide what to upgrade.
 */
function ensureStateVersion(db) {
    createMetaTable(db)
    const current = readStateVersion(db)
    if (!current) {
        writeStateVersion(db, INITIAL_STATE_VERSION)
        return INITIAL_STATE_VERSION
    }
    return current
}

module.exports = {
    STATE_VERSION_KEY,
    INITIAL_STATE_VERSION,
    createMetaTable,
    readStateVersion,
    writeStateVersion,
    ensureStateVersion,
}
