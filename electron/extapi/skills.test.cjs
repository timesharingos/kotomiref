const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const { unzipSync, strFromU8 } = require("fflate")
const { createSkillProvider } = require("./skills.cjs")
const { buildIntegration, hostForUrl, localUrl } = require("./integration.cjs")

describe("Kotomiref Agent Skill bundle", () => {
    test("loads SKILL.md, references and examples from the repository skill directory", () => {
        const provider = createSkillProvider({ version: "test" })
        const manifest = provider.load()
        const paths = manifest.files.map(file => file.path)
        expect(paths).toEqual(expect.arrayContaining([
            "SKILL.md",
            "references/rest-api.md",
            "references/analysis.md",
            "references/dataset-format.md",
            "references/examples.md",
        ]))
        const skill = manifest.files.find(file => file.path === "SKILL.md")
        expect(skill.content).toMatch(/^---\nname: kotomiref\n/)
        expect(skill.content).toMatch(/Allow merge import/)
        expect(manifest.install.claudeCode.targetDir).toBe("~/.claude/skills/kotomiref")
        expect(manifest.install.codex.targetDir).toBe("~/.codex/skills/kotomiref")
        expect(manifest.install.geminiCli.targetDir).toBe("~/.gemini/skills/kotomiref")

        const zip = provider.buildZip()
        expect(zip.length).toBeGreaterThan(1000)
        const files = unzipSync(new Uint8Array(zip))
        expect(files["kotomiref/SKILL.md"]).toBeTruthy()
        expect(strFromU8(files["kotomiref/SKILL.md"])).toContain("name: kotomiref")
        expect(files["kotomiref/references/rest-api.md"]).toBeTruthy()
    })

    test("handles a missing skill directory without throwing", () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kotomiref-empty-skill-"))
        try {
            const manifest = createSkillProvider({ skillDir: dir }).load()
            expect(manifest.files).toEqual([])
            expect(manifest.missing).toBe(true)
        } finally {
            fs.rmSync(dir, { recursive: true, force: true })
        }
    })

    test("builds client snippets and URLs from the server config", () => {
        const config = {
            enabled: true,
            host: "127.0.0.1",
            port: 40010,
            token: "secret-token",
            allowMergeImport: true,
            allowRecordCrud: false,
            allowDeletes: false,
        }
        const integration = buildIntegration({ config, version: "test" })
        expect(integration.baseUrl).toBe("http://127.0.0.1:40010")
        expect(integration.mcpUrl).toBe("http://127.0.0.1:40010/mcp")
        expect(integration.endpoints.openapi).toBe("http://127.0.0.1:40010/api/v1/openapi.json")
        expect(integration.clients.claudeCode.mcpConfigWithToken).toContain("Bearer secret-token")
        expect(integration.clients.claudeCode.mcpConfig).toContain("<KOTOMIREF_API_TOKEN>")
        expect(integration.clients.claudeCode.mcpConfig).toContain('"type": "http"')
        expect(integration.clients.codex.mcpConfigWithToken).toContain("http_headers")
        expect(integration.clients.codex.mcpConfig).toContain('bearer_token_env_var = "KOTOMIREF_API_TOKEN"')
        expect(integration.clients.geminiCli.mcpConfigWithToken).toContain("httpUrl")
        expect(integration.restExample).toContain("<KOTOMIREF_API_TOKEN>")
        expect(integration.permissions).toEqual({
            allowMergeImport: true,
            allowRecordCrud: false,
            allowDeletes: false,
        })
    })

    test("formats wildcard and IPv6 bind hosts for URLs", () => {
        expect(hostForUrl("0.0.0.0")).toBe("127.0.0.1")
        expect(hostForUrl("::")).toBe("127.0.0.1")
        expect(hostForUrl("::1")).toBe("[::1]")
        expect(localUrl({ host: "localhost", port: 38471 })).toBe("http://localhost:38471")
    })
})
