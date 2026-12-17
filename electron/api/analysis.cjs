const { ipcMain } = require("electron")
const { getAnalysisRuntime } = require("../analysis/runtime.cjs")

function failure(error) {
    return {
        ok: false,
        error: error?.message || String(error),
        ...(error?.code ? { code: error.code } : {}),
        ...(Number.isInteger(error?.status) ? { status: error.status } : {}),
    }
}

function registerAnalysisHandlers() {
    ipcMain.handle("analysis:getModes", async () => {
        try {
            return await getAnalysisRuntime().service.getModes()
        } catch (error) {
            return failure(error)
        }
    })

    ipcMain.handle("analysis:getStatus", async () => {
        try {
            return await getAnalysisRuntime().service.getStatus()
        } catch (error) {
            return failure(error)
        }
    })

    ipcMain.handle("analysis:getSubjectOptions", async (_event, mode) => {
        try {
            return await getAnalysisRuntime().service.subjectOptions(mode)
        } catch (error) {
            return failure(error)
        }
    })

    ipcMain.handle("analysis:run", async (_event, input) => {
        try {
            return await getAnalysisRuntime().service.runAnalysis({
                mode: input?.mode,
                subject: input?.subject,
                question: input?.question,
                evidenceLimit: input?.evidenceLimit,
            })
        } catch (error) {
            return failure(error)
        }
    })

    ipcMain.handle("analysis:retrieveEvidence", async (_event, input) => {
        try {
            return await getAnalysisRuntime().service.retrieveEvidence({
                query: input?.query,
                subject: input?.subject,
                limit: input?.limit,
            })
        } catch (error) {
            return failure(error)
        }
    })

    ipcMain.handle("analysis:listReports", async (_event, options) => {
        try {
            return await getAnalysisRuntime().service.listReports({
                query: options?.query,
                mode: options?.mode,
                tag: options?.tag,
                limit: options?.limit,
                offset: options?.offset,
            })
        } catch (error) {
            return failure(error)
        }
    })

    ipcMain.handle("analysis:getReport", async (_event, id) => {
        try {
            return await getAnalysisRuntime().service.getReportForUi(id)
        } catch (error) {
            return failure(error)
        }
    })

    ipcMain.handle("analysis:deleteReport", async (_event, id) => {
        try {
            return await getAnalysisRuntime().service.deleteReport(id)
        } catch (error) {
            return failure(error)
        }
    })
}

module.exports = {
    registerAnalysisHandlers,
}
