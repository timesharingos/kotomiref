const fs = require("node:fs")
const path = require("node:path")
const { app, safeStorage, dialog, shell } = require("electron")
const log = require("electron-log")
const { invokeDb } = require("../config/default.cjs")
const { invokeIpcHandler } = require("../api/handlerRegistry.cjs")
const { resolveArticlePathForTool } = require("../api/llm.cjs")
const { createExtApiConfigStore } = require("./configStore.cjs")
const { createAuditLog } = require("./audit.cjs")
const { createExtApiService } = require("./service.cjs")
const { createExtApiMcpHandler } = require("./mcp.cjs")
const { createExtApiServer } = require("./server.cjs")
const { createSkillProvider } = require("./skills.cjs")
const { buildOpenApi } = require("./openapi.cjs")
const { buildIntegration, localUrl, lanUrls } = require("./integration.cjs")
const { getAnalysisRuntime } = require("../analysis/runtime.cjs")

let runtime = null
let databaseReady = false

function createRuntime() {
    const version = app.getVersion()
    const userDataDir = app.getPath("userData")
    const store = createExtApiConfigStore({ userDataDir, safeStorage })
    const audit = createAuditLog({
        filePath: path.join(userDataDir, "extapi-audit.log"),
        logger: entry => {
            if (!entry.error) return
            try {
                log.warn("[external-api]", JSON.stringify(entry))
            } catch {
                // Logging failures must not affect the API.
            }
        },
    })
    const service = createExtApiService({
        dbProvider: fn => invokeDb(fn),
        configProvider: () => store.getResolvedConfig(),
        resolveArticlePath: resolveArticlePathForTool,
        deleteHandler: (channel, ...args) => invokeIpcHandler(channel, ...args),
        version,
    })
    const skill = createSkillProvider({ version })
    const analysis = getAnalysisRuntime()
    const mcpHandler = createExtApiMcpHandler({
        service,
        audit,
        version,
        analysis: analysis.service,
    })
    const openApi = buildOpenApi({ version })
    const server = createExtApiServer({
        service,
        analysisService: analysis.service,
        getConfig: () => store.getResolvedConfig(),
        audit,
        mcpHandler,
        getSkill: () => skill.load(),
        getOpenApi: () => openApi,
        version,
    })

    let dbReady = false
    let lastStartError = null
    let activeHost = null
    let activePort = null
    let transition = Promise.resolve()

    function serialize(task) {
        const next = transition.then(task, task)
        transition = next.catch(() => {})
        return next
    }

    function getStatus() {
        const config = store.getResolvedConfig()
        const info = server.getInfo()
        const running = info.running === true
        const urls = running
            ? [...new Set([localUrl(config), ...lanUrls(config)])]
            : []
        return {
            enabled: config.enabled,
            running,
            host: info.host || config.host,
            port: info.port || config.port,
            urls,
            startedAt: info.startedAt || null,
            error: info.error || lastStartError || null,
            dbReady,
            tokenStorage: config.tokenStorage,
            encryptionAvailable: config.encryptionAvailable,
        }
    }

    async function applyDesiredState() {
        return serialize(async () => {
            const config = store.getResolvedConfig()
            const info = server.getInfo()
            if (!config.enabled || !dbReady) {
                if (!config.enabled) lastStartError = null
                else if (!dbReady) lastStartError = "Waiting for the Kotomiref database to initialize."
                await server.stop()
                activeHost = null
                activePort = null
                return getStatus()
            }
            if (info.running && activeHost === config.host && activePort === config.port) {
                lastStartError = null
                return getStatus()
            }
            await server.stop()
            activeHost = null
            activePort = null
            lastStartError = null
            try {
                await server.start({ host: config.host, port: config.port })
                activeHost = config.host
                activePort = config.port
                lastStartError = null
            } catch (error) {
                lastStartError = error?.message || String(error)
            }
            return getStatus()
        })
    }

    function getConfigPayload() {
        return {
            config: store.getPublicConfig(),
            status: getStatus(),
        }
    }

    async function saveConfig(input = {}) {
        const saved = store.saveConfig(input)
        await applyDesiredState()
        return {
            config: saved.config,
            warning: saved.warning,
            status: getStatus(),
        }
    }

    async function regenerateToken() {
        const result = store.regenerateToken()
        return {
            config: result.config,
            warning: result.warning,
            status: getStatus(),
        }
    }

    async function setDatabaseReady() {
        dbReady = true
        await applyDesiredState()
        return getStatus()
    }

    function getIntegration() {
        const config = store.getResolvedConfig()
        return buildIntegration({
            config,
            version,
            skill: skill.load(),
        })
    }

    function getLogs(limit = 50) {
        return {
            entries: audit.readRecent(limit),
            filePath: audit.filePath,
        }
    }

    async function testConnection() {
        const config = store.getResolvedConfig()
        const status = getStatus()
        if (!status.running) {
            return { ok: false, error: status.error || "External API server is not running" }
        }
        const url = `${localUrl(config)}/api/v1/health`
        try {
            const response = await fetch(url, {
                headers: { Authorization: `Bearer ${config.token}` },
                signal: AbortSignal.timeout(5000),
            })
            let health = null
            try {
                health = await response.json()
            } catch {
                health = null
            }
            if (!response.ok) {
                return {
                    ok: false,
                    statusCode: response.status,
                    error: health?.error || `HTTP ${response.status}`,
                }
            }
            return {
                ok: true,
                statusCode: response.status,
                health,
            }
        } catch (error) {
            return {
                ok: false,
                error: error?.message || String(error),
            }
        }
    }

    async function downloadSkill() {
        const buffer = skill.buildZip()
        let defaultPath = "kotomiref-skill.zip"
        try {
            defaultPath = path.join(app.getPath("documents"), defaultPath)
        } catch {
            // Keep the relative default if Documents is unavailable.
        }
        const result = await dialog.showSaveDialog({
            defaultPath,
            filters: [{ name: "Agent Skill archive", extensions: ["zip"] }],
        })
        if (result.canceled || !result.filePath) return { success: true, canceled: true }
        await fs.promises.writeFile(result.filePath, buffer)
        return { success: true, canceled: false, path: result.filePath }
    }

    function openLogFile() {
        try {
            if (fs.existsSync(audit.filePath)) {
                shell.showItemInFolder(audit.filePath)
            } else {
                void shell.openPath(path.dirname(audit.filePath))
            }
            return { success: true, path: audit.filePath }
        } catch (error) {
            return { success: false, error: error?.message || String(error) }
        }
    }

    return {
        store,
        audit,
        server,
        mcpHandler,
        getStatus,
        getConfigPayload,
        saveConfig,
        regenerateToken,
        setDatabaseReady,
        getIntegration,
        getLogs,
        testConnection,
        downloadSkill,
        openLogFile,
    }
}

function getExtApiRuntime() {
    if (!runtime) {
        runtime = createRuntime()
        app.on("before-quit", () => {
            void runtime?.server?.stop()
            void runtime?.mcpHandler?.close?.()
        })
    }
    return runtime
}

function notifyDatabaseReady() {
    databaseReady = true
    const instance = getExtApiRuntime()
    return instance.setDatabaseReady()
}

module.exports = {
    getExtApiRuntime,
    notifyDatabaseReady,
    isDatabaseReady: () => databaseReady,
}
