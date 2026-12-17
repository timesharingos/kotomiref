const fs = require("node:fs")
const path = require("node:path")

const PROTOCOL = "openai-compatible"
const DEFAULT_MAX_TOOL_ROUNDS = 16
const MIN_TOOL_ROUNDS = 1
const MAX_TOOL_ROUNDS = 40

function emptyConfig() {
    return {
        protocol: PROTOCOL,
        baseUrl: "",
        model: "",
        embeddingModel: "",
        maxToolRounds: DEFAULT_MAX_TOOL_ROUNDS,
    }
}

function normalizeBaseUrl(value) {
    const baseUrl = String(value ?? "").trim()
    if (!baseUrl) throw new Error("Base URL is required")
    let parsed
    try {
        parsed = new URL(baseUrl)
    } catch {
        throw new Error("Base URL must be a valid http(s) URL")
    }
    if (!["http:", "https:"].includes(parsed.protocol)) {
        throw new Error("Base URL must use http:// or https://")
    }
    return baseUrl.replace(/\/+$/, "")
}

function normalizeModel(value) {
    const model = String(value ?? "").trim()
    if (!model) throw new Error("Model is required")
    return model
}

function normalizeEmbeddingModel(value) {
    const model = String(value ?? "").trim()
    if (model.length > 200) throw new Error("Embedding model name is too long")
    return model
}

function normalizeMaxToolRounds(value) {
    if (value === undefined || value === null || value === "") return DEFAULT_MAX_TOOL_ROUNDS
    const rounds = Number(value)
    if (!Number.isInteger(rounds) || rounds < MIN_TOOL_ROUNDS || rounds > MAX_TOOL_ROUNDS) {
        throw new Error(`Max tool rounds must be an integer between ${MIN_TOOL_ROUNDS} and ${MAX_TOOL_ROUNDS}`)
    }
    return rounds
}

function createLlmConfigStore({ userDataDir, safeStorage } = {}) {
    if (!userDataDir) throw new Error("userDataDir is required")
    const configPath = path.join(userDataDir, "llm-config.json")
    const secretPath = path.join(userDataDir, "llm-key.bin")
    let ephemeralApiKey = null

    function encryptionAvailable() {
        try {
            return !!safeStorage && typeof safeStorage.isEncryptionAvailable === "function"
                && safeStorage.isEncryptionAvailable()
        } catch {
            return false
        }
    }

    function readConfigFile() {
        if (!fs.existsSync(configPath)) return emptyConfig()
        try {
            const parsed = JSON.parse(fs.readFileSync(configPath, "utf-8"))
            if (!parsed || typeof parsed !== "object") return emptyConfig()
            return {
                protocol: PROTOCOL,
                baseUrl: typeof parsed.baseUrl === "string" ? parsed.baseUrl : "",
                model: typeof parsed.model === "string" ? parsed.model : "",
                embeddingModel: typeof parsed.embeddingModel === "string" ? parsed.embeddingModel : "",
                maxToolRounds: Number.isInteger(parsed.maxToolRounds)
                    && parsed.maxToolRounds >= MIN_TOOL_ROUNDS
                    && parsed.maxToolRounds <= MAX_TOOL_ROUNDS
                    ? parsed.maxToolRounds
                    : DEFAULT_MAX_TOOL_ROUNDS,
            }
        } catch {
            return emptyConfig()
        }
    }

    function readEncryptedApiKey() {
        if (!encryptionAvailable() || !fs.existsSync(secretPath)) return null
        try {
            const encrypted = fs.readFileSync(secretPath)
            const value = safeStorage.decryptString(encrypted)
            return typeof value === "string" && value ? value : null
        } catch {
            return null
        }
    }

    function getApiKey() {
        return readEncryptedApiKey() || ephemeralApiKey || ""
    }

    function getPublicConfig() {
        const config = readConfigFile()
        const hasApiKey = !!getApiKey()
        return {
            ...config,
            hasApiKey,
            encryptionAvailable: encryptionAvailable(),
            configured: !!config.baseUrl && !!config.model,
        }
    }

    function getResolvedConfig() {
        return {
            ...getPublicConfig(),
            apiKey: getApiKey(),
        }
    }

    function saveConfig(input = {}) {
        const previous = readConfigFile()
        const baseUrl = input.baseUrl !== undefined
            ? normalizeBaseUrl(input.baseUrl)
            : previous.baseUrl
        const model = input.model !== undefined
            ? normalizeModel(input.model)
            : previous.model
        if (!baseUrl || !model) {
            throw new Error("Base URL and model are required")
        }
        const embeddingModel = input.embeddingModel !== undefined
            ? normalizeEmbeddingModel(input.embeddingModel)
            : previous.embeddingModel
        const maxToolRounds = input.maxToolRounds !== undefined
            ? normalizeMaxToolRounds(input.maxToolRounds)
            : previous.maxToolRounds

        let warning = null
        const clearApiKey = input.clearApiKey === true
        const providedApiKey = typeof input.apiKey === "string" ? input.apiKey.trim() : ""

        if (clearApiKey) {
            if (fs.existsSync(secretPath)) fs.unlinkSync(secretPath)
            ephemeralApiKey = null
        }
        if (providedApiKey) {
            if (encryptionAvailable()) {
                try {
                    const encrypted = safeStorage.encryptString(providedApiKey)
                    fs.writeFileSync(secretPath, encrypted)
                    ephemeralApiKey = null
                } catch (error) {
                    // safeStorage can fail even when it reported availability
                    // (for example when the OS keyring is locked). Never fall
                    // back to plaintext; keep the key for this session only.
                    ephemeralApiKey = providedApiKey
                    if (fs.existsSync(secretPath)) fs.unlinkSync(secretPath)
                    warning = `OS encryption failed (${error.message}); the API key is kept in memory for this session only.`
                }
            } else {
                // Do not write a plaintext key. Keep it for this process only and
                // tell the user that persistence is unavailable.
                ephemeralApiKey = providedApiKey
                if (fs.existsSync(secretPath)) fs.unlinkSync(secretPath)
                warning = "OS encryption is unavailable; the API key is kept in memory for this session only."
            }
        }

        fs.mkdirSync(userDataDir, { recursive: true })
        fs.writeFileSync(configPath, `${JSON.stringify({
            protocol: PROTOCOL,
            baseUrl,
            model,
            embeddingModel,
            maxToolRounds,
        }, null, 2)}\n`, "utf-8")

        return { config: getPublicConfig(), warning }
    }

    return {
        configPath,
        secretPath,
        getPublicConfig,
        getResolvedConfig,
        saveConfig,
    }
}

module.exports = {
    createLlmConfigStore,
    DEFAULT_MAX_TOOL_ROUNDS,
    PROTOCOL,
}
