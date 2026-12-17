const path = require("node:path")
const fs = require("node:fs")
const { ipcMain, app, safeStorage, dialog } = require("electron")
const { createLlmConfigStore } = require("../llm/configStore.cjs")
const { chatCompletion, listModels } = require("../llm/openai.cjs")
const { createLibraryToolkit } = require("../llm/tools.cjs")
const { runAgent } = require("../llm/agent.cjs")
const { buildAgentSystemPrompt, buildAgentUserMessage } = require("../llm/prompt.cjs")
const { extractTextFromFile } = require("../llm/sources.cjs")
const { exportDataset } = require("./dataset/export.cjs")
const { previewDataset } = require("./dataset/import.cjs")
const { serializeDataset } = require("./dataset/common.cjs")
const { invokeDb, getConfig } = require("../config/default.cjs")

const SOURCE_FILE_CHARS = 50000
const SOURCE_FILE_FILTERS = [
    { name: "Papers and notes", extensions: ["pdf", "txt", "md", "markdown", "docx", "html", "htm"] },
    { name: "PDF", extensions: ["pdf"] },
    { name: "Text / Markdown", extensions: ["txt", "md", "markdown"] },
    { name: "Word", extensions: ["docx"] },
    { name: "All Files", extensions: ["*"] },
]

function configError(message) {
    return { success: false, error: message }
}

function resolveArticlePathForTool(value) {
    if (!value || typeof value !== "string") return null
    if (/^https?:\/\//i.test(value)) return { type: "url", value }
    const candidates = [value]
    if (!path.isAbsolute(value)) {
        candidates.push(path.resolve(process.cwd(), value))
        const systemConfig = getConfig()
        if (systemConfig?.filedir) {
            candidates.push(path.resolve(systemConfig.filedir, value))
        }
        try {
            candidates.push(path.resolve(app.getPath("documents"), value))
        } catch {
            // Ignore a missing Documents directory.
        }
    }
    for (const candidate of candidates) {
        try {
            if (fs.existsSync(candidate)) return { type: "file", value: candidate }
        } catch {
            // Try the next candidate.
        }
    }
    return null
}

function registerLlmHandlers() {
    const store = createLlmConfigStore({
        userDataDir: app.getPath("userData"),
        safeStorage,
    })
    const activeRuns = new Map()

    ipcMain.handle("llm:getConfig", async () => {
        try {
            return { success: true, config: store.getPublicConfig() }
        } catch (error) {
            return configError(error.message)
        }
    })

    ipcMain.handle("llm:saveConfig", async (_event, input) => {
        try {
            const result = store.saveConfig({
                baseUrl: input?.baseUrl,
                model: input?.model,
                embeddingModel: input?.embeddingModel,
                apiKey: input?.apiKey,
                clearApiKey: input?.clearApiKey === true,
                maxToolRounds: input?.maxToolRounds,
            })
            return {
                success: true,
                config: result.config,
                warning: result.warning,
            }
        } catch (error) {
            return configError(error.message)
        }
    })

    ipcMain.handle("llm:testConnection", async () => {
        const config = store.getResolvedConfig()
        if (!config.baseUrl) return configError("Configure a base URL first")
        try {
            const result = await listModels({
                baseUrl: config.baseUrl,
                apiKey: config.apiKey,
            })
            return {
                success: true,
                ok: true,
                models: result.models.slice(0, 80),
                modelCount: result.models.length,
            }
        } catch (error) {
            return {
                success: false,
                ok: false,
                error: error.message || String(error),
            }
        }
    })

    ipcMain.handle("llm:chooseSourceFile", async () => {
        try {
            const result = await dialog.showOpenDialog({
                properties: ["openFile"],
                filters: SOURCE_FILE_FILTERS,
            })
            if (result.canceled || result.filePaths.length === 0) {
                return { success: true, canceled: true }
            }
            const filePath = result.filePaths[0]
            const extracted = await extractTextFromFile(filePath, { maxChars: SOURCE_FILE_CHARS })
            return {
                success: true,
                canceled: false,
                name: path.basename(filePath),
                format: extracted.format,
                text: extracted.text,
                characters: extracted.characters,
                truncated: !!extracted.truncated,
            }
        } catch (error) {
            return { success: false, error: error.message || String(error) }
        }
    })

    ipcMain.handle("llm:cancel", async (_event, runId) => {
        const entry = activeRuns.get(String(runId || ""))
        if (!entry) return { success: false, error: "No active run for this id" }
        entry.controller.abort()
        return { success: true }
    })

    ipcMain.handle("llm:run", async (event, options) => {
        const runId = String(options?.runId || "").trim()
        if (!runId) return { success: false, error: "runId is required" }
        if (activeRuns.size > 0) {
            return { success: false, error: "Another AI run is already in progress" }
        }
        const formatPrompt = String(options?.formatPrompt || "").trim()
        if (!formatPrompt) {
            return { success: false, error: "The dataset format prompt is not loaded yet" }
        }

        const config = store.getResolvedConfig()
        if (!config.configured) {
            return configError("LLM provider is not configured. Open Settings and set a base URL and model.")
        }

        const controller = new AbortController()
        activeRuns.set(runId, { controller })
        try {
            let snapshot
            try {
                snapshot = invokeDb((db) => exportDataset(db).data)
            } catch (error) {
                return { success: false, error: `Unable to read the current library: ${error.message}` }
            }

            const toolkit = createLibraryToolkit({
                snapshot,
                stateVersion: snapshot.stateVersion,
                resolveArticlePath: resolveArticlePathForTool,
                validateCandidate: async (dataset) => {
                    const text = serializeDataset(dataset, "json")
                    return invokeDb(db => previewDataset(db, text, { mode: "merge" }))
                },
            })

            const systemPrompt = buildAgentSystemPrompt(formatPrompt)
            const userMessage = buildAgentUserMessage({
                task: options?.task,
                sourceText: options?.sourceText,
                attachments: Array.isArray(options?.attachments)
                    ? options.attachments.map(item => ({
                        name: String(item?.name || "attachment"),
                        text: String(item?.text || ""),
                    }))
                    : [],
            })
            const sendProgress = payload => {
                if (event.sender.isDestroyed()) return
                event.sender.send("llm:progress", { runId, ...payload })
            }

            const result = await runAgent({
                systemPrompt,
                userMessage,
                tools: toolkit.definitions,
                executeTool: (name, args, context) => toolkit.execute(name, args, context),
                maxRounds: config.maxToolRounds,
                signal: controller.signal,
                onProgress: sendProgress,
                callModel: ({ messages, tools, signal, round }) => chatCompletion({
                    baseUrl: config.baseUrl,
                    apiKey: config.apiKey,
                    model: config.model,
                    messages,
                    tools,
                    signal,
                    round,
                }),
            })

            if (!result.success) {
                return {
                    success: false,
                    runId,
                    error: result.error,
                    cancelled: !!result.cancelled,
                    trace: result.trace,
                    rounds: result.rounds,
                    usage: result.usage,
                    durationMs: result.durationMs,
                }
            }

            return {
                success: true,
                runId,
                dataset: result.dataset,
                text: serializeDataset(result.dataset, "json"),
                summary: result.validation?.summary || null,
                warnings: result.validation?.warnings || [],
                trace: result.trace,
                rounds: result.rounds,
                usage: result.usage,
                durationMs: result.durationMs,
            }
        } catch (error) {
            console.error("LLM run failed:", error)
            return {
                success: false,
                runId,
                error: error.message || String(error),
            }
        } finally {
            activeRuns.delete(runId)
        }
    })
}

module.exports = {
    registerLlmHandlers,
    resolveArticlePathForTool,
}
