const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const {
    createExtApiConfigStore,
    isLoopbackHost,
    normalizeHost,
    normalizePort,
    DEFAULT_HOST,
    DEFAULT_PORT,
} = require("./configStore.cjs")

function fakeSafeStorage({ available = true, throwOnEncrypt = false } = {}) {
    return {
        isEncryptionAvailable: () => available,
        encryptString: value => {
            if (throwOnEncrypt) throw new Error("keyring is locked")
            return Buffer.from(`enc:${Buffer.from(value, "utf-8").toString("base64")}`, "utf-8")
        },
        decryptString: buffer => {
            const text = Buffer.from(buffer).toString("utf-8")
            if (!text.startsWith("enc:")) throw new Error("invalid ciphertext")
            return Buffer.from(text.slice(4), "base64").toString("utf-8")
        },
    }
}

function tempDir() {
    return fs.mkdtempSync(path.join(os.tmpdir(), "kotomiref-extapi-config-"))
}

describe("external API config store", () => {
    let dirs = []
    afterEach(() => {
        for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true })
        dirs = []
    })

    test("defaults off on localhost:38471 and generates a persisted token", () => {
        const dir = tempDir()
        dirs.push(dir)
        const store = createExtApiConfigStore({ userDataDir: dir, safeStorage: fakeSafeStorage() })
        const first = store.getPublicConfig()
        expect(first).toMatchObject({
            enabled: false,
            host: DEFAULT_HOST,
            port: DEFAULT_PORT,
            allowMergeImport: false,
            allowRecordCrud: false,
            allowDeletes: false,
            encryptionAvailable: true,
            tokenStorage: "encrypted",
        })
        expect(first.token.length).toBeGreaterThan(20)
        expect(fs.existsSync(store.tokenPath)).toBe(true)
        expect(fs.readFileSync(store.tokenPath, "utf-8")).not.toContain(first.token)
        expect(fs.readFileSync(store.tokenPath, "utf-8")).toContain("enc:")

        const reloaded = createExtApiConfigStore({ userDataDir: dir, safeStorage: fakeSafeStorage() }).getPublicConfig()
        expect(reloaded.token).toBe(first.token)
        expect(fs.existsSync(store.configPath)).toBe(false)
    })

    test("saves server flags and validates host/port", () => {
        const dir = tempDir()
        dirs.push(dir)
        const store = createExtApiConfigStore({ userDataDir: dir, safeStorage: fakeSafeStorage() })
        const saved = store.saveConfig({
            enabled: true,
            host: "0.0.0.0",
            port: 40000,
            allowMergeImport: true,
            allowRecordCrud: true,
            allowDeletes: true,
        })
        expect(saved.config).toMatchObject({
            enabled: true,
            host: "0.0.0.0",
            port: 40000,
            allowMergeImport: true,
            allowRecordCrud: true,
            allowDeletes: true,
        })
        expect(saved.warning).toBeNull()
        const persisted = JSON.parse(fs.readFileSync(store.configPath, "utf-8"))
        expect(persisted.token).toBeUndefined()

        expect(() => store.saveConfig({ host: "http://example.test" })).toThrow(/Host/)
        expect(() => store.saveConfig({ host: "bad host" })).toThrow(/Host/)
        expect(() => store.saveConfig({ port: 0 })).toThrow(/Port/)
        expect(() => store.saveConfig({ port: 70000 })).toThrow(/Port/)
        expect(() => store.saveConfig({ port: "not-a-port" })).toThrow(/Port/)
    })

    test("regenerates the token and keeps it across reloads", () => {
        const dir = tempDir()
        dirs.push(dir)
        const store = createExtApiConfigStore({ userDataDir: dir, safeStorage: fakeSafeStorage() })
        const first = store.getPublicConfig().token
        const regenerated = store.regenerateToken()
        expect(regenerated.config.token).not.toBe(first)
        expect(regenerated.warning).toBeNull()
        const reloaded = createExtApiConfigStore({ userDataDir: dir, safeStorage: fakeSafeStorage() }).getPublicConfig()
        expect(reloaded.token).toBe(regenerated.config.token)
    })

    test("keeps the token in memory when OS encryption is unavailable", () => {
        const dir = tempDir()
        dirs.push(dir)
        const store = createExtApiConfigStore({
            userDataDir: dir,
            safeStorage: fakeSafeStorage({ available: false }),
        })
        const first = store.getPublicConfig()
        expect(first.encryptionAvailable).toBe(false)
        expect(first.tokenStorage).toBe("memory")
        expect(first.warning).toMatch(/OS encryption is unavailable/)
        expect(fs.existsSync(store.tokenPath)).toBe(false)
        expect(store.getPublicConfig().token).toBe(first.token)

        const second = createExtApiConfigStore({
            userDataDir: dir,
            safeStorage: fakeSafeStorage({ available: false }),
        }).getPublicConfig()
        expect(second.token).not.toBe(first.token)
    })

    test("never falls back to plaintext when encryption throws", () => {
        const dir = tempDir()
        dirs.push(dir)
        const store = createExtApiConfigStore({
            userDataDir: dir,
            safeStorage: fakeSafeStorage({ available: true, throwOnEncrypt: true }),
        })
        const config = store.getPublicConfig()
        expect(config.tokenStorage).toBe("memory")
        expect(config.warning).toMatch(/OS encryption failed/)
        expect(fs.existsSync(store.tokenPath)).toBe(false)
        expect(config.token.length).toBeGreaterThan(20)
    })

    test("normalizes bind hosts and classifies loopback addresses", () => {
        expect(normalizeHost(" localhost ")).toBe("localhost")
        expect(normalizeHost("*")).toBe("0.0.0.0")
        expect(normalizeHost("[::1]")).toBe("::1")
        expect(normalizePort("38471")).toBe(38471)
        expect(isLoopbackHost("127.0.0.1")).toBe(true)
        expect(isLoopbackHost("127.0.0.2")).toBe(true)
        expect(isLoopbackHost("localhost")).toBe(true)
        expect(isLoopbackHost("::1")).toBe(true)
        expect(isLoopbackHost("0.0.0.0")).toBe(false)
        expect(isLoopbackHost("192.168.1.10")).toBe(false)
    })
})
