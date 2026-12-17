const fs = require("node:fs/promises")
const path = require("node:path")
const { app, safeStorage } = require("electron")
const log = require("electron-log")
const { invokeDb } = require("../config/default.cjs")
const { resolveArticlePathForTool } = require("../api/llm.cjs")
const { extractTextFromFile, fetchReadableUrl } = require("../llm/sources.cjs")
const { createLlmConfigStore } = require("../llm/configStore.cjs")
const { createRagEngine } = require("./rag.cjs")
const { createAnalysisReportStore } = require("./reports.cjs")
const { createAnalysisService } = require("./service.cjs")

let runtime = null

function createRuntime() {
    const userDataDir = app.getPath("userData")
    const cacheDir = path.join(userDataDir, "rag-cache")
    const reportsDir = path.join(userDataDir, "analyses")
    const llmConfigStore = createLlmConfigStore({ userDataDir, safeStorage })
    const version = app.getVersion()

    function embeddingConfigProvider() {
        try {
            const config = llmConfigStore.getResolvedConfig()
            if (!config.baseUrl || !config.embeddingModel) return null
            return {
                baseUrl: config.baseUrl,
                apiKey: config.apiKey || "",
                model: config.embeddingModel,
            }
        } catch {
            return null
        }
    }

    function embeddingStatusProvider() {
        const config = embeddingConfigProvider()
        return {
            configured: !!config,
            model: config?.model || null,
        }
    }

    async function resolveSource(article) {
        if (!article?.path) return null
        const resolved = resolveArticlePathForTool(article.path)
        if (!resolved) return null
        if (resolved.type === "url") return { type: "url", value: resolved.value }
        if (resolved.type === "file") {
            const stat = await fs.stat(resolved.value)
            return {
                type: "file",
                value: resolved.value,
                stamp: `${resolved.value}|${stat.mtimeMs}|${stat.size}`,
            }
        }
        return null
    }

    const rag = createRagEngine({
        cacheDir,
        resolveSource,
        extractFile: (filePath, { maxChars }) => extractTextFromFile(filePath, { maxChars }),
        fetchUrl: (url, { maxChars }) => fetchReadableUrl(url, { maxChars }),
        embeddingConfigProvider,
        logger: log,
    })
    const reports = createAnalysisReportStore({
        reportsDir,
        logger: log,
    })
    const service = createAnalysisService({
        dbProvider: fn => invokeDb(fn),
        rag,
        reports,
        version,
        embeddingStatusProvider,
        logger: log,
    })
    return {
        service,
        rag,
        reports,
        cacheDir,
        reportsDir,
        embeddingStatusProvider,
    }
}

function getAnalysisRuntime() {
    if (!runtime) runtime = createRuntime()
    return runtime
}

module.exports = {
    getAnalysisRuntime,
}
