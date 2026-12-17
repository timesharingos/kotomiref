const os = require("node:os")
const net = require("node:net")

const TOKEN_PLACEHOLDER = "<KOTOMIREF_API_TOKEN>"

function isWildcardHost(host) {
    const value = String(host ?? "").trim().toLowerCase()
    return value === "0.0.0.0" || value === "::" || value === "0:0:0:0:0:0:0:0"
}

function hostForUrl(host) {
    const value = String(host ?? "").trim()
    if (!value || isWildcardHost(value)) return "127.0.0.1"
    if (net.isIPv6(value)) return `[${value}]`
    return value
}

function localUrl(config) {
    return `http://${hostForUrl(config.host)}:${config.port}`
}

function lanUrls(config) {
    const seen = new Set()
    const urls = []
    if (!isWildcardHost(config.host)) {
        if (config.host !== "localhost" && !isWildcardHost(config.host)) {
            const host = net.isIPv6(config.host) ? `[${config.host}]` : config.host
            urls.push(`http://${host}:${config.port}`)
        }
        return urls
    }
    for (const addresses of Object.values(os.networkInterfaces())) {
        for (const address of addresses || []) {
            if (address.internal) continue
            if (address.family !== "IPv4" && address.family !== 4) continue
            const url = `http://${address.address}:${config.port}`
            if (seen.has(url)) continue
            seen.add(url)
            urls.push(url)
        }
    }
    return urls
}

function buildClientConfigs({ mcpUrl, token }) {
    const withToken = token || TOKEN_PLACEHOLDER

    const claudeJson = value => `${JSON.stringify({
        mcpServers: {
            kotomiref: {
                type: "http",
                url: mcpUrl,
                headers: { Authorization: `Bearer ${value}` },
            },
        },
    }, null, 2)}\n`

    const codexToml = value => [
        "[mcp_servers.kotomiref]",
        `url = "${mcpUrl}"`,
        value === TOKEN_PLACEHOLDER
            ? 'bearer_token_env_var = "KOTOMIREF_API_TOKEN"'
            : `http_headers = { Authorization = "Bearer ${value}" }`,
        "",
    ].join("\n")

    const geminiJson = value => `${JSON.stringify({
        mcpServers: {
            kotomiref: {
                httpUrl: mcpUrl,
                headers: { Authorization: `Bearer ${value}` },
            },
        },
    }, null, 2)}\n`

    return {
        claudeCode: {
            label: "Claude Code",
            fileName: ".mcp.json",
            mcpConfig: claudeJson(TOKEN_PLACEHOLDER),
            mcpConfigWithToken: claudeJson(withToken),
            notes: "Place .mcp.json in the project root (or merge it into your Claude Code MCP configuration). You can also run `claude mcp add-json kotomiref '<json>'`.",
        },
        codex: {
            label: "Codex CLI",
            fileName: "~/.codex/config.toml",
            mcpConfig: codexToml(TOKEN_PLACEHOLDER),
            mcpConfigWithToken: codexToml(withToken),
            notes: "Append the block to ~/.codex/config.toml (or .codex/config.toml in a trusted project). The placeholder version reads the token from the KOTOMIREF_API_TOKEN environment variable.",
        },
        geminiCli: {
            label: "Gemini CLI",
            fileName: "~/.gemini/settings.json",
            mcpConfig: geminiJson(TOKEN_PLACEHOLDER),
            mcpConfigWithToken: geminiJson(withToken),
            notes: "Merge the mcpServers entry into ~/.gemini/settings.json (or the workspace .gemini/settings.json). httpUrl selects Streamable HTTP.",
        },
    }
}

function buildIntegration({ config, version = "0.0.0", skill = null } = {}) {
    const baseUrl = localUrl(config)
    const urls = [...new Set([baseUrl, ...lanUrls(config)])]
    const mcpUrl = `${baseUrl}/mcp`
    const endpoints = {
        base: baseUrl,
        mcp: mcpUrl,
        openapi: `${baseUrl}/api/v1/openapi.json`,
        skill: `${baseUrl}/api/v1/skill`,
        health: `${baseUrl}/api/v1/health`,
        analysisModes: `${baseUrl}/api/v1/analysis/modes`,
        analysisRun: `${baseUrl}/api/v1/analysis/run`,
        evidence: `${baseUrl}/api/v1/analysis/evidence`,
        analyses: `${baseUrl}/api/v1/analyses`,
    }
    const token = config.token || TOKEN_PLACEHOLDER
    const clients = buildClientConfigs({ mcpUrl, token })
    const skillInstall = {
        claudeCode: {
            targetDir: "~/.claude/skills/kotomiref",
            projectDir: ".claude/skills/kotomiref",
            instruction: "Download the skill bundle or copy the repository's skills/kotomiref folder into the Claude Code skills directory, then start a new session.",
        },
        codex: {
            targetDir: "~/.codex/skills/kotomiref",
            projectDir: ".codex/skills/kotomiref",
            instruction: "Download the skill bundle or copy the repository's skills/kotomiref folder into the Codex skills directory.",
        },
        geminiCli: {
            targetDir: "~/.gemini/skills/kotomiref",
            projectDir: ".gemini/skills/kotomiref",
            instruction: "Download the skill bundle or copy the repository's skills/kotomiref folder into the Gemini CLI skills directory (or .gemini/skills in a trusted workspace).",
        },
    }

    return {
        ok: true,
        version,
        baseUrl,
        urls,
        mcpUrl,
        endpoints,
        clients,
        skillInstall,
        skill,
        restExample: `curl -H "Authorization: Bearer ${TOKEN_PLACEHOLDER}" "${baseUrl}/api/v1/library/catalog?limit=20"`,
        placeholder: TOKEN_PLACEHOLDER,
        readOnly: !config.allowMergeImport && !config.allowRecordCrud,
        permissions: {
            allowMergeImport: !!config.allowMergeImport,
            allowRecordCrud: !!config.allowRecordCrud,
            allowDeletes: !!config.allowDeletes,
        },
    }
}

module.exports = {
    TOKEN_PLACEHOLDER,
    hostForUrl,
    localUrl,
    lanUrls,
    buildIntegration,
}
