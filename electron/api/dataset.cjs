const { ipcMain } = require("electron")
const { invokeDb } = require("../config/default.cjs")
const { exportDataset } = require("./dataset/export.cjs")
const { previewDataset, importDataset } = require("./dataset/import.cjs")
const { getSampleDataset } = require("./dataset/sample.cjs")
const { serializeDataset } = require("./dataset/common.cjs")
const { buildLibraryCatalog } = require("./dataset/library.cjs")

function registerDatasetHandlers() {
    ipcMain.handle("dataset:export", async (_event, options) => {
        try {
            const format = options?.format === "yaml" ? "yaml" : "json"
            return invokeDb((db) => {
                const { data, summary } = exportDataset(db)
                return {
                    success: true,
                    format,
                    text: serializeDataset(data, format),
                    summary,
                    stateVersion: data.stateVersion,
                }
            })
        } catch (error) {
            console.error("Failed to export dataset:", error)
            return { success: false, error: error.message }
        }
    })

    ipcMain.handle("dataset:preview", async (_event, options) => {
        try {
            const { content, mode = "merge", sourceFile = null } = options || {}
            return invokeDb(db => previewDataset(db, content, { mode, sourceFile }))
        } catch (error) {
            console.error("Failed to preview dataset:", error)
            return {
                ok: false,
                errors: [{ path: "$", message: error.message }],
                warnings: [],
            }
        }
    })

    ipcMain.handle("dataset:import", async (_event, options) => {
        try {
            const { content, mode = "merge", sourceFile = null } = options || {}
            return invokeDb(db => importDataset(db, content, { mode, sourceFile }))
        } catch (error) {
            console.error("Failed to import dataset:", error)
            return {
                ok: false,
                errors: [{ path: "$", message: error.message }],
                warnings: [],
            }
        }
    })

    ipcMain.handle("dataset:getSample", async () => {
        try {
            const data = getSampleDataset()
            return {
                success: true,
                json: serializeDataset(data, "json"),
                yaml: serializeDataset(data, "yaml"),
            }
        } catch (error) {
            console.error("Failed to build sample dataset:", error)
            return { success: false, error: error.message }
        }
    })

    ipcMain.handle("dataset:getCatalog", async () => {
        try {
            return invokeDb(db => {
                const catalog = buildLibraryCatalog(db)
                return {
                    success: true,
                    text: catalog.text,
                    counts: catalog.counts,
                    stateVersion: catalog.stateVersion,
                }
            })
        } catch (error) {
            console.error("Failed to build library catalog:", error)
            return { success: false, error: error.message }
        }
    })
}

module.exports = {
    registerDatasetHandlers,
}
