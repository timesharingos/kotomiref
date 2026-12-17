const { contextBridge, ipcRenderer } = require("electron")

contextBridge.exposeInMainWorld(
    'dev',
    {
        send: (msg) => ipcRenderer.send("dev:test", msg),
        invoke: (msg) => ipcRenderer.invoke("dev:bitest", msg),
        getVersion: () => ipcRenderer.invoke("dev:getVersion")
    }
)

contextBridge.exposeInMainWorld(
    'config',
    {
        checkInitialized: () => ipcRenderer.invoke("config:checkInitialized"),
        saveConfig: (config) => ipcRenderer.invoke("config:save", config),
        updateConfig: (config) => ipcRenderer.invoke("config:update", config),
        getConfig: () => ipcRenderer.invoke("config:get"),
        selectDirectory: () => ipcRenderer.invoke("config:selectDirectory"),
        initOnly: () => ipcRenderer.invoke("config:initOnly")
    }
)

contextBridge.exposeInMainWorld(
    'data',
    {
        getStateVersion: () => ipcRenderer.invoke("data:getStateVersion"),
        backup: (targetDir, includeConfig) => ipcRenderer.invoke("data:backup", targetDir, includeConfig),
        restore: (sourceDir, includeConfig) => ipcRenderer.invoke("data:restore", sourceDir, includeConfig),
        reset: (includeConfig) => ipcRenderer.invoke("data:reset", includeConfig),
        selectDirectory: () => ipcRenderer.invoke("data:selectDirectory")
    }
)

contextBridge.exposeInMainWorld(
    'electron',
    {
        readFile: (filePath) => ipcRenderer.invoke("electron:readFile", filePath),
        readTextFile: (filePath) => ipcRenderer.invoke("electron:readTextFile", filePath),
        selectDatasetFile: () => ipcRenderer.invoke("electron:selectDatasetFile"),
        saveDatasetFile: (options) => ipcRenderer.invoke("electron:saveDatasetFile", options),
        copyText: (text) => ipcRenderer.invoke("electron:copyText", text),
        selectFile: () => ipcRenderer.invoke("electron:selectFile")
    }
)

contextBridge.exposeInMainWorld(
    'affiliation',
    {
        getAll: () => ipcRenderer.invoke("affiliation:getAll"),
        getHierarchy: () => ipcRenderer.invoke("affiliation:getHierarchy"),
        add: (data) => ipcRenderer.invoke("affiliation:add", data),
        update: (data) => ipcRenderer.invoke("affiliation:update", data),
        delete: (id) => ipcRenderer.invoke("affiliation:delete", id)
    }
)

contextBridge.exposeInMainWorld(
    'author',
    {
        getAll: () => ipcRenderer.invoke("author:getAll"),
        getAffiliations: () => ipcRenderer.invoke("author:getAffiliations"),
        add: (data) => ipcRenderer.invoke("author:add", data),
        update: (data) => ipcRenderer.invoke("author:update", data),
        delete: (id) => ipcRenderer.invoke("author:delete", id)
    }
)

contextBridge.exposeInMainWorld(
    'signature',
    {
        getAll: () => ipcRenderer.invoke("signature:getAll"),
        getByReference: (referenceId) => ipcRenderer.invoke("signature:getByReference", referenceId),
        save: (data) => ipcRenderer.invoke("signature:save", data),
        delete: (id) => ipcRenderer.invoke("signature:delete", id),
        linkToReference: (referenceId, signatureId) => ipcRenderer.invoke("signature:linkToReference", referenceId, signatureId),
        unlinkFromReference: (referenceId, signatureId) => ipcRenderer.invoke("signature:unlinkFromReference", referenceId, signatureId)
    }
)

contextBridge.exposeInMainWorld(
    'domain',
    {
        getAllMain: () => ipcRenderer.invoke("domain:getAllMain"),
        getAllSub: () => ipcRenderer.invoke("domain:getAllSub"),
        getSubRelations: () => ipcRenderer.invoke("domain:getSubRelations"),
        addMain: (data) => ipcRenderer.invoke("domain:addMain", data),
        updateMain: (data) => ipcRenderer.invoke("domain:updateMain", data),
        deleteMain: (id) => ipcRenderer.invoke("domain:deleteMain", id),
        addSub: (data) => ipcRenderer.invoke("domain:addSub", data),
        updateSub: (data) => ipcRenderer.invoke("domain:updateSub", data),
        deleteSub: (id) => ipcRenderer.invoke("domain:deleteSub", id)
    }
)

contextBridge.exposeInMainWorld(
    'entity',
    {
        // Penetration APIs
        getRelatedEntity: (realEntityId) => ipcRenderer.invoke("entity:getRelatedEntity", realEntityId),
        getRelatedNodes: (entityId) => ipcRenderer.invoke("entity:getRelatedNodes", entityId),

        // Entity APIs (abstract layer)
        getAllEntities: () => ipcRenderer.invoke("entity:getAllEntities"),
        getEntityById: (entityId) => ipcRenderer.invoke("entity:getEntityById", entityId),
        addEntity: (data) => ipcRenderer.invoke("entity:addEntity", data),
        updateEntity: (entityId, data) => ipcRenderer.invoke("entity:updateEntity", entityId, data),
        deleteEntity: (entityId) => ipcRenderer.invoke("entity:deleteEntity", entityId),

        // Node APIs (concrete layer)
        getAllNodes: (entityType) => ipcRenderer.invoke("entity:getAllNodes", entityType),
        getNodeById: (nodeId) => ipcRenderer.invoke("entity:getNodeById", nodeId),
        addNode: (entityType, data) => ipcRenderer.invoke("entity:addNode", entityType, data),
        updateNode: (nodeId, data) => ipcRenderer.invoke("entity:updateNode", nodeId, data),
        deleteNode: (nodeId) => ipcRenderer.invoke("entity:deleteNode", nodeId)
    }
)

contextBridge.exposeInMainWorld(
    'article',
    {
        getAll: () => ipcRenderer.invoke("article:getAll"),
        getById: (id) => ipcRenderer.invoke("article:getById", id),
        add: (data) => ipcRenderer.invoke("article:add", data),
        update: (data) => ipcRenderer.invoke("article:update", data),
        delete: (id) => ipcRenderer.invoke("article:delete", id)
    }
)

contextBridge.exposeInMainWorld(
    'search',
    {
        problemEvolutionChain: (problemId) => ipcRenderer.invoke("search:problemEvolutionChain", problemId),
        definitionEvolutionChain: (definitionId) => ipcRenderer.invoke("search:definitionEvolutionChain", definitionId),
        entityImprovementPath: (entityId) => ipcRenderer.invoke("search:entityImprovementPath", entityId),
        problemDefinitionsAndSolutions: (problemId) => ipcRenderer.invoke("search:problemDefinitionsAndSolutions", problemId),
        oneHopNeighbors: (nodeId) => ipcRenderer.invoke("search:oneHopNeighbors", nodeId)
    }
)

contextBridge.exposeInMainWorld(
    'profile',
    {
        getAll: () => ipcRenderer.invoke("profile:getAll")
    }
)

contextBridge.exposeInMainWorld(
    'citation',
    {
        getStats: () => ipcRenderer.invoke("citation:getStats")
    }
)

contextBridge.exposeInMainWorld(
    'dataset',
    {
        exportData: (options) => ipcRenderer.invoke("dataset:export", options),
        preview: (options) => ipcRenderer.invoke("dataset:preview", options),
        importData: (options) => ipcRenderer.invoke("dataset:import", options),
        getSample: () => ipcRenderer.invoke("dataset:getSample"),
        getCatalog: () => ipcRenderer.invoke("dataset:getCatalog")
    }
)

let llmProgressListener = null
contextBridge.exposeInMainWorld(
    'llm',
    {
        getConfig: () => ipcRenderer.invoke("llm:getConfig"),
        saveConfig: (config) => ipcRenderer.invoke("llm:saveConfig", config),
        testConnection: () => ipcRenderer.invoke("llm:testConnection"),
        chooseSourceFile: () => ipcRenderer.invoke("llm:chooseSourceFile"),
        run: (options) => ipcRenderer.invoke("llm:run", options),
        cancel: (runId) => ipcRenderer.invoke("llm:cancel", runId),
        onProgress: (callback) => {
            if (typeof callback !== "function") return
            if (llmProgressListener) {
                ipcRenderer.removeListener("llm:progress", llmProgressListener)
            }
            llmProgressListener = (_event, payload) => callback(payload)
            ipcRenderer.on("llm:progress", llmProgressListener)
        },
        offProgress: () => {
            if (llmProgressListener) {
                ipcRenderer.removeListener("llm:progress", llmProgressListener)
                llmProgressListener = null
            }
        }
    }
)

contextBridge.exposeInMainWorld(
    'extapi',
    {
        getConfig: () => ipcRenderer.invoke("extapi:getConfig"),
        saveConfig: (config) => ipcRenderer.invoke("extapi:saveConfig", config),
        regenerateToken: () => ipcRenderer.invoke("extapi:regenerateToken"),
        getStatus: () => ipcRenderer.invoke("extapi:getStatus"),
        testConnection: () => ipcRenderer.invoke("extapi:testConnection"),
        getIntegration: () => ipcRenderer.invoke("extapi:getIntegration"),
        getLogs: (limit) => ipcRenderer.invoke("extapi:getLogs", limit),
        openLogFile: () => ipcRenderer.invoke("extapi:openLogFile"),
        downloadSkill: () => ipcRenderer.invoke("extapi:downloadSkill"),
    }
)

contextBridge.exposeInMainWorld(
    'analysis',
    {
        getModes: () => ipcRenderer.invoke("analysis:getModes"),
        getStatus: () => ipcRenderer.invoke("analysis:getStatus"),
        getSubjectOptions: (mode) => ipcRenderer.invoke("analysis:getSubjectOptions", mode),
        run: (options) => ipcRenderer.invoke("analysis:run", options),
        retrieveEvidence: (options) => ipcRenderer.invoke("analysis:retrieveEvidence", options),
        listReports: (options) => ipcRenderer.invoke("analysis:listReports", options),
        getReport: (id) => ipcRenderer.invoke("analysis:getReport", id),
        deleteReport: (id) => ipcRenderer.invoke("analysis:deleteReport", id)
    }
)
