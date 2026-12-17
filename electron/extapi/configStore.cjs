const fs = require("node:fs")
const path = require("node:path")
const net = require("node:net")
const crypto = require("node:crypto")

const DEFAULT_HOST = "127.0.0.1"
const DEFAULT_PORT = 38471
const CONFIG_FILE = "extapi-config.json"
const TOKEN_FILE = "extapi-token.bin"

function defaultConfig() {
    return {
        enabled: false,
        host: DEFAULT_HOST,
        port: DEFAULT_PORT,
        allowMergeImport: false,
        allowRecordCrud: false,
        allowDeletes: false,
    }
}

function normalizeHost(value) {
    let host = String(value ?? "").trim()
    if (!host) throw new Error("Host is required")
    if (host === "*") host = "0.0.0.0"
    if (host.startsWith("[") && host.endsWith("]")) host = host.slice(1, -1)
    if (!host || /[\s/?#@\\]/.test(host) || host.includes("://")) {
        throw new Error("Host must be a local bind address such as 127.0.0.1, localhost, 0.0.0.0 or a local interface IP")
    }
    return host
}

function normalizePort(value) {
    if (value === undefined || value === null || value === "") {
        throw new Error(`Port is required (default ${DEFAULT_PORT})`)
    }
    const port = Number(value)
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error("Port must be an integer between 1 and 65535")
    }
    return port
}

function isLoopbackHost(value) {
    let host = String(value ?? "").trim().toLowerCase()
    if (host.startsWith("[") && host.endsWith("]")) host = host.slice(1, -1)
    if (host === "localhost") return true
    if (net.isIPv4(host)) return host.startsWith("127.")
    if (net.isIPv6(host)) return host === "::1" || host === "0:0:0:0:0:0:0:1"
    return false
}

function readBoolean(value, fallback) {
    return typeof value === "boolean" ? value : fallback
}

function generateToken() {
    return crypto.randomBytes(32).toString("base64url")
}

function createExtApiConfigStore({
    userDataDir,
    safeStorage,
    generate = generateToken,
} = {}) {
    if (!userDataDir) throw new Error("userDataDir is required")
    const configPath = path.join(userDataDir, CONFIG_FILE)
    const tokenPath = path.join(userDataDir, TOKEN_FILE)
    let ephemeralToken = null
    let cachedToken = null
    let tokenStorage = "memory"
    let tokenWarning = null

    function encryptionAvailable() {
        try {
            return !!safeStorage
                && typeof safeStorage.isEncryptionAvailable === "function"
                && safeStorage.isEncryptionAvailable()
        } catch {
            return false
        }
    }

    function readConfigFile() {
        if (!fs.existsSync(configPath)) return defaultConfig()
        try {
            const parsed = JSON.parse(fs.readFileSync(configPath, "utf-8"))
            if (!parsed || typeof parsed !== "object") return defaultConfig()
            let host = DEFAULT_HOST
            try {
                host = normalizeHost(parsed.host ?? DEFAULT_HOST)
            } catch {
                host = DEFAULT_HOST
            }
            let port = DEFAULT_PORT
            try {
                port = normalizePort(parsed.port ?? DEFAULT_PORT)
            } catch {
                port = DEFAULT_PORT
            }
            return {
                enabled: readBoolean(parsed.enabled, false),
                host,
                port,
                allowMergeImport: readBoolean(parsed.allowMergeImport, false),
                allowRecordCrud: readBoolean(parsed.allowRecordCrud, false),
                allowDeletes: readBoolean(parsed.allowDeletes, false),
            }
        } catch {
            return defaultConfig()
        }
    }

    function writeConfigFile(config) {
        fs.mkdirSync(userDataDir, { recursive: true })
        fs.writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, "utf-8")
    }

    function readEncryptedToken() {
        if (!encryptionAvailable() || !fs.existsSync(tokenPath)) return null
        try {
            const encrypted = fs.readFileSync(tokenPath)
            const value = safeStorage.decryptString(encrypted)
            return typeof value === "string" && value ? value : null
        } catch {
            return null
        }
    }

    function persistToken(token) {
        if (!encryptionAvailable()) return false
        try {
            const encrypted = safeStorage.encryptString(token)
            fs.mkdirSync(userDataDir, { recursive: true })
            fs.writeFileSync(tokenPath, encrypted)
            return true
        } catch {
            return false
        }
    }

    function useMemoryToken(token, warning) {
        ephemeralToken = token
        cachedToken = token
        tokenStorage = "memory"
        tokenWarning = warning
        return token
    }

    function resolveToken() {
        if (cachedToken) {
            if (encryptionAvailable() && tokenStorage !== "encrypted") {
                if (persistToken(cachedToken)) {
                    tokenStorage = "encrypted"
                    tokenWarning = null
                }
            }
            return cachedToken
        }

        if (encryptionAvailable()) {
            const existing = readEncryptedToken()
            if (existing) {
                cachedToken = existing
                tokenStorage = "encrypted"
                tokenWarning = null
                return existing
            }
            const token = generate()
            if (persistToken(token)) {
                cachedToken = token
                tokenStorage = "encrypted"
                tokenWarning = null
                return token
            }
            return useMemoryToken(
                token,
                "OS encryption failed; the API token is kept in memory for this session only and will change after restart.",
            )
        }

        const token = generate()
        return useMemoryToken(
            token,
            "OS encryption is unavailable; the API token is kept in memory for this session only and will change after restart.",
        )
    }

    function getToken() {
        return resolveToken()
    }

    function getPublicConfig() {
        const config = readConfigFile()
        const token = resolveToken()
        return {
            ...config,
            token,
            encryptionAvailable: encryptionAvailable(),
            tokenStorage,
            warning: tokenWarning,
        }
    }

    function saveConfig(input = {}) {
        const previous = readConfigFile()
        const next = {
            enabled: input.enabled !== undefined ? !!input.enabled : previous.enabled,
            host: input.host !== undefined ? normalizeHost(input.host) : previous.host,
            port: input.port !== undefined ? normalizePort(input.port) : previous.port,
            allowMergeImport: input.allowMergeImport !== undefined
                ? !!input.allowMergeImport
                : previous.allowMergeImport,
            allowRecordCrud: input.allowRecordCrud !== undefined
                ? !!input.allowRecordCrud
                : previous.allowRecordCrud,
            allowDeletes: input.allowDeletes !== undefined
                ? !!input.allowDeletes
                : previous.allowDeletes,
        }
        writeConfigFile(next)
        resolveToken()
        return { config: getPublicConfig(), warning: tokenWarning }
    }

    function regenerateToken() {
        const token = generate()
        if (persistToken(token)) {
            cachedToken = token
            ephemeralToken = null
            tokenStorage = "encrypted"
            tokenWarning = null
        } else {
            useMemoryToken(
                token,
                "OS encryption is unavailable; the new API token is kept in memory for this session only and will change after restart.",
            )
        }
        return { config: getPublicConfig(), warning: tokenWarning }
    }

    function getResolvedConfig() {
        return getPublicConfig()
    }

    return {
        configPath,
        tokenPath,
        getToken,
        getPublicConfig,
        getResolvedConfig,
        saveConfig,
        regenerateToken,
    }
}

module.exports = {
    DEFAULT_HOST,
    DEFAULT_PORT,
    defaultConfig,
    normalizeHost,
    normalizePort,
    isLoopbackHost,
    generateToken,
    createExtApiConfigStore,
}
