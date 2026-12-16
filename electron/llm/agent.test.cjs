const { runAgent } = require("./agent.cjs")

function toolCall(id, name, args) {
    return {
        id,
        type: "function",
        function: {
            name,
            arguments: typeof args === "string" ? args : JSON.stringify(args),
        },
    }
}

function assistantWithTools(id, name, args) {
    return {
        message: {
            role: "assistant",
            content: "",
            tool_calls: [toolCall(id, name, args)],
        },
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    }
}

function successfulSubmit(dataset) {
    return {
        ok: true,
        submitted: true,
        dataset,
        validation: {
            ok: true,
            warnings: [],
            summary: { records: { total: 2, created: 2, updated: 0 } },
        },
        content: { ok: true, errorCount: 0, errors: [], warnings: [] },
        summary: "Valid merge dataset: 2 create, 0 update",
    }
}

function invalidSubmitResult() {
    return {
        ok: false,
        submitted: false,
        content: {
            ok: false,
            errorCount: 1,
            errors: [{
                path: "profiles[0].citations[0]",
                message: 'Reference "profile:missing" does not match any record in this dataset',
            }],
            warnings: [],
        },
        summary: 'Invalid dataset (1 error): Reference "profile:missing" does not match any record in this dataset',
    }
}

const DEFAULT_SYSTEM = "You are a test agent."
const DEFAULT_USER = "Add a follow-up paper."

describe("agentic tool loop", () => {
    test("runs tools, feeds validation errors back, and accepts a later valid submit", async () => {
        const dataset = { format: "kotomiref.dataset", formatVersion: "2.0", stateVersion: "0.2.0-20261216" }
        const script = [
            assistantWithTools("c1", "get_library_catalog", {}),
            {
                message: { role: "assistant", content: "Trying a candidate.", tool_calls: [toolCall("c2", "submit_dataset", { dataset: { invalid: true } })] },
                usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 },
            },
            assistantWithTools("c3", "submit_dataset", { dataset }),
        ]
        let turn = 0
        const seenMessages = []
        const toolCalls = []
        const progress = []
        const result = await runAgent({
            systemPrompt: DEFAULT_SYSTEM,
            userMessage: DEFAULT_USER,
            tools: [{ type: "function", function: { name: "submit_dataset" } }],
            maxRounds: 5,
            callModel: async ({ messages }) => {
                seenMessages.push(JSON.parse(JSON.stringify(messages)))
                return script[turn++]
            },
            executeTool: async (name, args) => {
                toolCalls.push({ name, args })
                if (name === "get_library_catalog") {
                    return { ok: true, content: { ok: true, sections: {} }, summary: "Catalog: 1 profile" }
                }
                if (name === "submit_dataset") {
                    return args.dataset.invalid ? invalidSubmitResult() : successfulSubmit(args.dataset)
                }
                return { ok: false, content: { ok: false, error: "unknown tool" }, summary: "unknown tool" }
            },
            onProgress: event => progress.push(event),
        })

        expect(result.success).toBe(true)
        expect(result.dataset).toEqual(dataset)
        expect(result.rounds).toBe(3)
        expect(toolCalls.map(call => call.name)).toEqual(["get_library_catalog", "submit_dataset", "submit_dataset"])
        expect(toolCalls[1].args.dataset).toEqual({ invalid: true })
        expect(toolCalls[2].args.dataset).toEqual(dataset)
        expect(result.usage).toEqual({ prompt_tokens: 40, completion_tokens: 20, total_tokens: 60 })

        expect(seenMessages[0]).toEqual([
            { role: "system", content: DEFAULT_SYSTEM },
            { role: "user", content: DEFAULT_USER },
        ])
        expect(seenMessages[1].some(message => message.role === "tool" && message.tool_call_id === "c1")).toBe(true)
        const toolError = seenMessages[2].find(message => message.role === "tool" && message.tool_call_id === "c2")
        expect(toolError.content).toContain("does not match any record")
        expect(seenMessages[2].some(message => message.role === "assistant" && message.content === "Trying a candidate.")).toBe(true)

        expect(progress.map(event => event.kind)).toEqual(expect.arrayContaining([
            "tool_call", "tool_result", "assistant", "submitted",
        ]))
        expect(progress.find(event => event.kind === "tool_result" && event.callId === "c2").ok).toBe(false)
        expect(result.trace.some(event => event.kind === "submitted")).toBe(true)
    })

    test("returns an error tool result for invalid JSON arguments without executing the tool", async () => {
        const dataset = { format: "kotomiref.dataset" }
        const script = [
            assistantWithTools("bad_args", "get_library_catalog", "{not valid json"),
            assistantWithTools("good_submit", "submit_dataset", { dataset }),
        ]
        let turn = 0
        const executed = []
        let secondTurnMessages = null
        const result = await runAgent({
            systemPrompt: DEFAULT_SYSTEM,
            userMessage: DEFAULT_USER,
            callModel: async ({ messages }) => {
                if (turn === 1) secondTurnMessages = JSON.parse(JSON.stringify(messages))
                return script[turn++]
            },
            executeTool: async (name, args) => {
                executed.push(name)
                if (name === "submit_dataset") return successfulSubmit(args.dataset)
                return { ok: true, content: { ok: true }, summary: "ok" }
            },
            maxRounds: 3,
        })
        expect(result.success).toBe(true)
        expect(executed).toEqual(["submit_dataset"])
        expect(secondTurnMessages.find(message => message.role === "tool").content).toMatch(/not valid JSON/)
        expect(result.trace.find(event => event.kind === "tool_result").ok).toBe(false)
    })

    test("normalizes missing tool call ids before sending tool messages", async () => {
        const dataset = { format: "kotomiref.dataset" }
        const first = {
            message: {
                role: "assistant",
                content: "",
                tool_calls: [{
                    type: "function",
                    function: { name: "get_library_catalog", arguments: "{}" },
                }],
            },
        }
        const second = assistantWithTools("c2", "submit_dataset", { dataset })
        const script = [first, second]
        let turn = 0
        let secondMessages = null
        const result = await runAgent({
            systemPrompt: DEFAULT_SYSTEM,
            userMessage: DEFAULT_USER,
            callModel: async ({ messages }) => {
                if (turn === 1) secondMessages = JSON.parse(JSON.stringify(messages))
                return script[turn++]
            },
            executeTool: async (name, args) => {
                if (name === "submit_dataset") return successfulSubmit(args.dataset)
                return { ok: true, content: { ok: true }, summary: "catalog" }
            },
            maxRounds: 3,
        })
        expect(result.success).toBe(true)
        const assistant = secondMessages.find(message => message.role === "assistant")
        const toolMessage = secondMessages.find(message => message.role === "tool")
        expect(assistant.tool_calls[0].id).toBe("call_1_1")
        expect(toolMessage.tool_call_id).toBe(assistant.tool_calls[0].id)
    })

    test("accepts a plain JSON dataset from assistant content as a submit fallback", async () => {
        const dataset = { format: "kotomiref.dataset", articles: [] }
        const content = `Here is the candidate:\n\`\`\`json\n${JSON.stringify(dataset)}\n\`\`\``
        const executed = []
        const result = await runAgent({
            systemPrompt: DEFAULT_SYSTEM,
            userMessage: DEFAULT_USER,
            callModel: async () => ({
                message: { role: "assistant", content },
                usage: { total_tokens: 12 },
            }),
            executeTool: async (name, args) => {
                executed.push({ name, args })
                return successfulSubmit(args.dataset)
            },
            maxRounds: 2,
        })
        expect(result.success).toBe(true)
        expect(result.dataset).toEqual(dataset)
        expect(executed).toEqual([{ name: "submit_dataset", args: { dataset } }])
        expect(result.trace.map(event => event.kind)).toEqual(expect.arrayContaining([
            "assistant", "tool_call", "tool_result", "submitted",
        ]))
        expect(result.trace.find(event => event.kind === "tool_call").argsPreview).toMatch(/assistant JSON message/)
    })

    test("stops at the round limit and reports a provider failure", async () => {
        const tooMany = await runAgent({
            systemPrompt: DEFAULT_SYSTEM,
            userMessage: DEFAULT_USER,
            maxRounds: 2,
            callModel: async () => assistantWithTools("c", "get_library_catalog", {}),
            executeTool: async () => ({ ok: true, content: { ok: true }, summary: "catalog" }),
        })
        expect(tooMany.success).toBe(false)
        expect(tooMany.error).toMatch(/stopped after 2 rounds/)
        expect(tooMany.rounds).toBe(2)
        expect(tooMany.trace[tooMany.trace.length - 1].kind).toBe("error")

        const providerFailure = await runAgent({
            systemPrompt: DEFAULT_SYSTEM,
            userMessage: DEFAULT_USER,
            callModel: async () => {
                throw new Error("LLM request failed (HTTP 401: bad key)")
            },
            executeTool: async () => ({ ok: true }),
        })
        expect(providerFailure.success).toBe(false)
        expect(providerFailure.error).toMatch(/HTTP 401/)
    })

    test("reports cancellation when the run signal is aborted", async () => {
        const controller = new AbortController()
        const result = await runAgent({
            systemPrompt: DEFAULT_SYSTEM,
            userMessage: DEFAULT_USER,
            signal: controller.signal,
            callModel: async () => {
                controller.abort()
                const error = new Error("cancelled")
                error.name = "AbortError"
                throw error
            },
            executeTool: async () => ({ ok: true }),
        })
        expect(result.success).toBe(false)
        expect(result.cancelled).toBe(true)
        expect(result.error).toBe("Agent run cancelled")
        expect(result.trace[result.trace.length - 1].kind).toBe("cancelled")
    })
})
