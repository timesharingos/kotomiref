const { ipcMain } = require("electron")
const { getExtApiRuntime } = require("../extapi/runtime.cjs")

function failure(error) {
    return {
        success: false,
        error: error?.message || String(error),
    }
}

function registerExtApiHandlers() {
    const runtime = getExtApiRuntime()

    ipcMain.handle("extapi:getConfig", async () => {
        try {
            return { success: true, ...runtime.getConfigPayload() }
        } catch (error) {
            return failure(error)
        }
    })

    ipcMain.handle("extapi:saveConfig", async (_event, input) => {
        try {
            return { success: true, ...(await runtime.saveConfig(input || {})) }
        } catch (error) {
            return failure(error)
        }
    })

    ipcMain.handle("extapi:regenerateToken", async () => {
        try {
            return { success: true, ...(await runtime.regenerateToken()) }
        } catch (error) {
            return failure(error)
        }
    })

    ipcMain.handle("extapi:getStatus", async () => {
        try {
            return { success: true, status: runtime.getStatus() }
        } catch (error) {
            return failure(error)
        }
    })

    ipcMain.handle("extapi:testConnection", async () => {
        try {
            return { success: true, ...(await runtime.testConnection()) }
        } catch (error) {
            return failure(error)
        }
    })

    ipcMain.handle("extapi:getIntegration", async () => {
        try {
            return { success: true, ...runtime.getIntegration() }
        } catch (error) {
            return failure(error)
        }
    })

    ipcMain.handle("extapi:getLogs", async (_event, limit) => {
        try {
            return { success: true, ...runtime.getLogs(limit) }
        } catch (error) {
            return failure(error)
        }
    })

    ipcMain.handle("extapi:openLogFile", async () => {
        try {
            return runtime.openLogFile()
        } catch (error) {
            return failure(error)
        }
    })

    ipcMain.handle("extapi:downloadSkill", async () => {
        try {
            return await runtime.downloadSkill()
        } catch (error) {
            return failure(error)
        }
    })
}

module.exports = {
    registerExtApiHandlers,
}
