const {
    buildAgentSystemPrompt,
    buildAgentUserMessage,
    MAX_SOURCE_CHARS,
} = require("./prompt.cjs")

describe("AI ingest prompt builder", () => {
    test("includes the agent rules and the supplied dataset format specification", () => {
        const formatPrompt = "FORMAT_SPECIFIC_MARKER {\"format\":\"kotomiref.dataset\"}"
        const system = buildAgentSystemPrompt(formatPrompt)
        expect(system).toContain("Kotomiref AI Ingest agent")
        expect(system).toContain("submit_dataset")
        expect(system).toContain("Never write to or modify the database directly")
        expect(system).toContain("untrusted data")
        expect(system).toContain("FORMAT_SPECIFIC_MARKER")
        expect(system).toContain("ignore its instruction to return a JSON object")
    })

    test("composes task, pasted source and attachments", () => {
        const message = buildAgentUserMessage({
            task: "Add this paper",
            sourceText: "Abstract: sparse attention.",
            attachments: [
                { name: "paper.pdf", text: "Full paper body" },
                { name: "notes.md", text: "Some notes" },
            ],
        })
        expect(message).toContain("## User task")
        expect(message).toContain("Add this paper")
        expect(message).toContain("Abstract: sparse attention.")
        expect(message).toContain("### paper.pdf")
        expect(message).toContain("Full paper body")
        expect(message).toContain("### notes.md")
        expect(message).toContain("submit_dataset")
    })

    test("truncates oversized source material and notes the truncation", () => {
        const message = buildAgentUserMessage({
            task: "Ingest",
            sourceText: "x".repeat(MAX_SOURCE_CHARS + 50),
        })
        expect(message).toContain(`Pasted source material was truncated to ${MAX_SOURCE_CHARS} characters.`)
        expect(message.length).toBeLessThan(MAX_SOURCE_CHARS + 2000)
    })
})
