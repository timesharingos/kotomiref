const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const { createLlmConfigStore } = require("./configStore.cjs")

function makeSafeStorage(available = true) {
    return {
        isEncryptionAvailable: () => available,
        encryptString: (value) => Buffer.from(`safe:${value}`, "utf-8"),
        decryptString: (buffer) => buffer.toString("utf-8").replace(/^safe:/, ""),
    }
}

function withStore(run, { available = true } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kotomiref-llm-config-"))
    try {
        const store = createLlmConfigStore({
            userDataDir: dir,
            safeStorage: makeSafeStorage(available),
        })
        run(store, dir)
    } finally {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
}

describe("LLM config store", () => {
    test("starts unconfigured with encryption availability reported", () => {
        withStore((store) => {
            expect(store.getPublicConfig()).toEqual({
                protocol: "openai-compatible",
                baseUrl: "",
                model: "",
                embeddingModel: "",
                maxToolRounds: 16,
                hasApiKey: false,
                encryptionAvailable: true,
                configured: false,
            })
        })
    })

    test("encrypts the API key and never exposes it in the public config", () => {
        withStore((store, dir) => {
            const saved = store.saveConfig({
                baseUrl: "https://api.example.test/v1/",
                model: "test-model",
                embeddingModel: "text-embedding-test",
                apiKey: "secret-key",
                maxToolRounds: 9,
            })
            expect(saved.warning).toBeNull()
            expect(saved.config).toMatchObject({
                baseUrl: "https://api.example.test/v1",
                model: "test-model",
                embeddingModel: "text-embedding-test",
                hasApiKey: true,
                configured: true,
                maxToolRounds: 9,
            })
            expect(saved.config).not.toHaveProperty("apiKey")

            const raw = fs.readFileSync(store.secretPath, "utf-8")
            expect(raw).toBe("safe:secret-key")
            expect(raw).not.toBe("secret-key")

            const resolved = store.getResolvedConfig()
            expect(resolved.apiKey).toBe("secret-key")
        })
    })

    test("keeps an existing key when saving other fields and clears it explicitly", () => {
        withStore((store) => {
            store.saveConfig({
                baseUrl: "https://api.example.test/v1",
                model: "first-model",
                apiKey: "secret-key",
            })
            const saved = store.saveConfig({
                baseUrl: "https://api.example.test/v1",
                model: "second-model",
            })
            expect(saved.config.hasApiKey).toBe(true)
            expect(store.getResolvedConfig().apiKey).toBe("secret-key")
            expect(store.getResolvedConfig().model).toBe("second-model")

            const cleared = store.saveConfig({
                baseUrl: "https://api.example.test/v1",
                model: "second-model",
                clearApiKey: true,
            })
            expect(cleared.config.hasApiKey).toBe(false)
            expect(store.getResolvedConfig().apiKey).toBe("")
            expect(fs.existsSync(store.secretPath)).toBe(false)
        })
    })

    test("does not write plaintext keys when OS encryption is unavailable", () => {
        withStore((store) => {
            const saved = store.saveConfig({
                baseUrl: "http://localhost:11434/v1",
                model: "local-model",
                apiKey: "temporary-key",
            })
            expect(saved.warning).toMatch(/kept in memory for this session only/)
            expect(saved.config.hasApiKey).toBe(true)
            expect(saved.config.encryptionAvailable).toBe(false)
            expect(fs.existsSync(store.secretPath)).toBe(false)
            expect(store.getResolvedConfig().apiKey).toBe("temporary-key")
        }, { available: false })
    })

    test("falls back to a session key when safeStorage throws while encrypting", () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kotomiref-llm-config-"))
        try {
            const store = createLlmConfigStore({
                userDataDir: dir,
                safeStorage: {
                    isEncryptionAvailable: () => true,
                    encryptString: () => {
                        throw new Error("keyring is locked")
                    },
                    decryptString: () => "",
                },
            })
            const saved = store.saveConfig({
                baseUrl: "https://api.example.test/v1",
                model: "test-model",
                apiKey: "secret-key",
            })
            expect(saved.warning).toMatch(/OS encryption failed/)
            expect(saved.config.hasApiKey).toBe(true)
            expect(fs.existsSync(store.secretPath)).toBe(false)
            expect(store.getResolvedConfig().apiKey).toBe("secret-key")
        } finally {
            fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
        }
    })

    test("validates URLs, model, and tool round bounds", () => {
        withStore((store) => {
            expect(() => store.saveConfig({
                baseUrl: "ftp://example.test",
                model: "m",
            })).toThrow(/http/)
            expect(() => store.saveConfig({
                baseUrl: "https://example.test",
                model: "",
            })).toThrow(/Model is required/)
            expect(() => store.saveConfig({
                baseUrl: "https://example.test",
                model: "m",
                maxToolRounds: 0,
            })).toThrow(/Max tool rounds/)
        })
    })
})
