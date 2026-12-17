const fs = require("node:fs")
const path = require("node:path")
const { zipSync, strToU8 } = require("fflate")

const SKILL_NAME = "kotomiref"

const CLIENT_INSTALL = {
    claudeCode: {
        label: "Claude Code",
        targetDir: "~/.claude/skills/kotomiref",
        projectDir: ".claude/skills/kotomiref",
        note: "Copy the skill folder into the user or project skills directory.",
    },
    codex: {
        label: "Codex CLI",
        targetDir: "~/.codex/skills/kotomiref",
        projectDir: ".codex/skills/kotomiref",
        note: "Copy the skill folder into the user or project skills directory.",
    },
    geminiCli: {
        label: "Gemini CLI",
        targetDir: "~/.gemini/skills/kotomiref",
        projectDir: ".gemini/skills/kotomiref",
        note: "Copy the skill folder into the user skills directory (or .gemini/skills in a trusted workspace).",
    },
}

function listFiles(root, current = root) {
    if (!fs.existsSync(root)) return []
    const entries = fs.readdirSync(current, { withFileTypes: true })
    const files = []
    for (const entry of entries) {
        const absolute = path.join(current, entry.name)
        if (entry.isDirectory()) {
            files.push(...listFiles(root, absolute))
        } else if (entry.isFile()) {
            files.push(absolute)
        }
    }
    return files
}

function createSkillProvider({
    skillDir = path.resolve(__dirname, "../../skills", SKILL_NAME),
    version = "0.0.0",
} = {}) {
    function load() {
        const absoluteFiles = listFiles(skillDir)
            .map(file => ({
                absolute: file,
                path: path.relative(skillDir, file).split(path.sep).join("/"),
            }))
            .sort((left, right) => left.path.localeCompare(right.path))

        if (absoluteFiles.length === 0) {
            return {
                name: SKILL_NAME,
                version,
                files: [],
                install: CLIENT_INSTALL,
                missing: true,
            }
        }

        const files = absoluteFiles.map(file => ({
            path: file.path,
            content: fs.readFileSync(file.absolute, "utf-8"),
        }))
        return {
            name: SKILL_NAME,
            version,
            files,
            install: CLIENT_INSTALL,
        }
    }

    function buildZip() {
        const manifest = load()
        if (manifest.files.length === 0) throw new Error("Kotomiref skill files are not available")
        const tree = {}
        for (const file of manifest.files) {
            tree[`${SKILL_NAME}/${file.path}`] = strToU8(file.content)
        }
        return Buffer.from(zipSync(tree, { level: 6 }))
    }

    return {
        dir: skillDir,
        load,
        buildZip,
    }
}

module.exports = {
    SKILL_NAME,
    CLIENT_INSTALL,
    createSkillProvider,
}
