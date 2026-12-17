class AnalysisError extends Error {
    constructor(message, { code = "ANALYSIS_ERROR", status = 400 } = {}) {
        super(message)
        this.name = "AnalysisError"
        this.code = code
        this.status = status
    }
}

module.exports = { AnalysisError }
