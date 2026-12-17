const fs = require("node:fs")
const path = require("node:path")

const ANALYSES_DIR = "analyses"
const CACHE_DIR = "rag-cache"

function copyDirectory(source, target) {
    fs.mkdirSync(target, { recursive: true })
    for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
        const sourcePath = path.join(source, entry.name)
        const targetPath = path.join(target, entry.name)
        if (entry.isDirectory()) {
            copyDirectory(sourcePath, targetPath)
        } else if (entry.isFile()) {
            fs.copyFileSync(sourcePath, targetPath)
        }
    }
}

function removePath(target) {
    fs.rmSync(target, { recursive: true, force: true })
}

function backupAnalysisData({ userDataDir, targetDir }) {
    const source = path.join(userDataDir, ANALYSES_DIR)
    const target = path.join(targetDir, ANALYSES_DIR)
    removePath(target)
    if (fs.existsSync(source)) copyDirectory(source, target)
    return { copied: fs.existsSync(source) }
}

function restoreAnalysisData({ userDataDir, sourceDir }) {
    const target = path.join(userDataDir, ANALYSES_DIR)
    const source = path.join(sourceDir, ANALYSES_DIR)
    removePath(target)
    if (fs.existsSync(source)) copyDirectory(source, target)
    return { restored: fs.existsSync(source) }
}

function clearAnalysisData({ userDataDir }) {
    removePath(path.join(userDataDir, ANALYSES_DIR))
    removePath(path.join(userDataDir, CACHE_DIR))
}

function ensureAnalysisDirectories({ userDataDir }) {
    fs.mkdirSync(path.join(userDataDir, ANALYSES_DIR), { recursive: true })
    fs.mkdirSync(path.join(userDataDir, CACHE_DIR), { recursive: true })
}

module.exports = {
    ANALYSES_DIR,
    CACHE_DIR,
    copyDirectory,
    backupAnalysisData,
    restoreAnalysisData,
    clearAnalysisData,
    ensureAnalysisDirectories,
}
