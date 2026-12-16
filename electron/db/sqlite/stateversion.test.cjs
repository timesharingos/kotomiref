const { SqliteDbOps } = require("./dbops.cjs")
const {
    CURRENT_STATE_VERSION,
    STATE_VERSION_KEY,
    compareStateVersions,
    createMetaTable,
    parseStateVersion,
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

    test("creates the meta table", () => {
        createMetaTable(db)
        expect(
            db.prepare(
                "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'meta'",
            ).get().name,
        ).toBe("meta")
    })

    test("writes and reads the stateversion", () => {
        createMetaTable(db)
        writeStateVersion(db, CURRENT_STATE_VERSION)
        expect(readStateVersion(db)).toBe(CURRENT_STATE_VERSION)
        expect(
            db.prepare("SELECT value FROM meta WHERE key = ?").get(STATE_VERSION_KEY).value,
        ).toBe(CURRENT_STATE_VERSION)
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

    test("parses stateversion parts", () => {
        expect(parseStateVersion("0.2.0-20261216")).toEqual({
            major: 0,
            minor: 2,
            patch: 0,
            prerelease: "20261216",
        })
        expect(parseStateVersion("not-a-version")).toBeNull()
    })

    test("orders older, equal and newer state versions", () => {
        expect(compareStateVersions("0.0.0", CURRENT_STATE_VERSION)).toBeLessThan(0)
        expect(compareStateVersions("0.1.0-rc1", CURRENT_STATE_VERSION)).toBeLessThan(0)
        expect(compareStateVersions(CURRENT_STATE_VERSION, CURRENT_STATE_VERSION)).toBe(0)
        expect(compareStateVersions("0.3.0", CURRENT_STATE_VERSION)).toBeGreaterThan(0)
        expect(compareStateVersions("0.2.0", CURRENT_STATE_VERSION)).toBeGreaterThan(0)
    })
})
