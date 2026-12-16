const { ipcMain, dialog, app, clipboard } = require("electron")
const fs = require("fs").promises
const path = require("node:path")

/**
 * Register electron utility IPC handlers
 */
function registerElectronHandlers() {
    // Read file from disk
    ipcMain.handle("electron:readFile", async (_ev, filePath) => {
        try {
            const buffer = await fs.readFile(filePath)
            return buffer
        } catch (e) {
            console.error("Failed to read file:", e)
            throw e
        }
    })

    // Select file and return absolute path
    ipcMain.handle("electron:selectFile", async () => {
        try {
            const result = await dialog.showOpenDialog({
                properties: ['openFile'],
                filters: [
                    { name: 'Documents', extensions: ['md', 'txt', 'doc', 'docx', 'pdf'] },
                    { name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'gif'] },
                    { name: 'All Files', extensions: ['*'] }
                ]
            })

            if (result.canceled || result.filePaths.length === 0) {
                return null
            }

            return result.filePaths[0]
        } catch (e) {
            console.error("Failed to select file:", e)
            return null
        }
    })

    // Read a UTF-8 text file (used by the dataset import tab).
    ipcMain.handle("electron:readTextFile", async (_ev, filePath) => {
        try {
            return await fs.readFile(filePath, "utf-8")
        } catch (e) {
            console.error("Failed to read text file:", e)
            throw e
        }
    })

    // Select a JSON/YAML dataset file.
    ipcMain.handle("electron:selectDatasetFile", async () => {
        try {
            const result = await dialog.showOpenDialog({
                properties: ['openFile'],
                filters: [
                    { name: 'Kotomiref Dataset', extensions: ['json', 'yaml', 'yml'] },
                    { name: 'All Files', extensions: ['*'] }
                ]
            })
            if (result.canceled || result.filePaths.length === 0) return null
            return result.filePaths[0]
        } catch (e) {
            console.error("Failed to select dataset file:", e)
            return null
        }
    })

    // Save a JSON/YAML dataset through the native save dialog.
    ipcMain.handle("electron:saveDatasetFile", async (_ev, options) => {
        try {
            const { content, defaultFileName, format = "json" } = options || {}
            if (typeof content !== "string") {
                return { success: false, error: "Nothing to save" }
            }
            const filters = format === "yaml"
                ? [
                    { name: 'YAML Dataset', extensions: ['yaml', 'yml'] },
                    { name: 'All Files', extensions: ['*'] }
                ]
                : [
                    { name: 'JSON Dataset', extensions: ['json'] },
                    { name: 'All Files', extensions: ['*'] }
                ]
            let defaultPath = defaultFileName || `kotomiref-dataset.${format === "yaml" ? "yaml" : "json"}`
            try {
                defaultPath = path.join(app.getPath("documents"), defaultPath)
            } catch {
                // Keep the relative default path if documents is unavailable.
            }
            const result = await dialog.showSaveDialog({
                defaultPath,
                filters
            })
            if (result.canceled || !result.filePath) {
                return { success: false, canceled: true }
            }
            await fs.writeFile(result.filePath, content, "utf-8")
            return { success: true, path: result.filePath }
        } catch (e) {
            console.error("Failed to save dataset file:", e)
            return { success: false, error: e.message }
        }
    })

    ipcMain.handle("electron:copyText", async (_ev, text) => {
        try {
            clipboard.writeText(String(text ?? ""))
            return { success: true }
        } catch (e) {
            console.error("Failed to copy text:", e)
            return { success: false, error: e.message }
        }
    })
}

module.exports = {
    registerElectronHandlers
}
