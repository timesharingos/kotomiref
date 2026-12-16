const { createTables } = require("./init.cjs")
const { SqliteDbOps } = require("./dbops.cjs")
const {
    INITIAL_STATE_VERSION,
    STATE_VERSION_KEY,
    createMetaTable,
    ensureStateVersion,
    readStateVersion,
    writeStateVersion,
} = require("./stateversion.cjs")

// Prefer Node's built-in SQLite when available (no native rebuild needed), and
// fall back to the application's better-sqlite3 driver on older Node versions.
function openMemoryDatabase() {
    try {
        const { DatabaseSync } = require("node:sqlite")
        return new DatabaseSync(":memory:")
    } catch {
        const Database = require("better-sqlite3")
        return new Database(":memory:")
    }
}

describe("stateversion", () => {
    let db

    beforeEach(() => {
        db = openMemoryDatabase()
    })

    afterEach(() => {
        db.close()
    })

    test("adds the initial stateversion when none exists", () => {
        expect(ensureStateVersion(db)).toBe(INITIAL_STATE_VERSION)
        expect(readStateVersion(db)).toBe(INITIAL_STATE_VERSION)
    })

    test("creates the meta table for existing databases", () => {
        db.prepare("CREATE TABLE type (id TEXT PRIMARY KEY)").run()
        expect(ensureStateVersion(db)).toBe(INITIAL_STATE_VERSION)
        expect(db.prepare("SELECT COUNT(*) AS count FROM meta WHERE key = ?").get(STATE_VERSION_KEY).count).toBe(1)
    })

    test("upgrades an existing database without losing its data", () => {
        db.prepare(`
            CREATE TABLE type (
                id TEXT PRIMARY KEY NOT NULL,
                typeclass TEXT NOT NULL,
                typename TEXT NOT NULL,
                supertype TEXT,
                args TEXT
            )
        `).run()
        db.prepare("INSERT INTO type (id, typeclass, typename, supertype, args) VALUES (?, ?, ?, ?, ?)")
            .run("type_legacy", "primitive", "string", null, "null")

        createTables(db)
        expect(ensureStateVersion(db)).toBe(INITIAL_STATE_VERSION)
        expect(db.prepare("SELECT typename FROM type WHERE id = ?").get("type_legacy").typename).toBe("string")
        expect(readStateVersion(db)).toBe(INITIAL_STATE_VERSION)
    })

    test("does not overwrite an existing stateversion", () => {
        createMetaTable(db)
        writeStateVersion(db, "1.0.0-20990101")
        expect(ensureStateVersion(db)).toBe("1.0.0-20990101")
        expect(readStateVersion(db)).toBe("1.0.0-20990101")
    })

    test("rejects an empty stateversion", () => {
        createMetaTable(db)
        expect(() => writeStateVersion(db, "")).toThrow(TypeError)
        expect(readStateVersion(db)).toBeNull()
    })

    test("exposes stateversion through dbops", () => {
        createMetaTable(db)
        const dbops = new SqliteDbOps(db)
        expect(dbops.getStateVersion()).toBeNull()
        dbops.setStateVersion("0.2.0-test")
        expect(dbops.getStateVersion()).toBe("0.2.0-test")
    })
})
