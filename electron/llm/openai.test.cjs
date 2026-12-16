const {
    chatCompletion,
    listModels,
    normalizeChatEndpoint,
    normalizeModelsEndpoint,
    normalizeContent,
} = require("./openai.cjs")

function jsonResponse(value, status = 200) {
    return new Response(JSON.stringify(value), {
        status,
        headers: { "content-type": "application/json" },
    })
}

describe("OpenAI-compatible transport", () => {
    test("normalizes chat and model endpoints", () => {
        expect(normalizeChatEndpoint("https://api.example.test/v1")).toBe(
            "https://api.example.test/v1/chat/completions",
        )
        expect(normalizeChatEndpoint("https://api.example.test/v1/chat/completions")).toBe(
            "https://api.example.test/v1/chat/completions",
        )
        expect(normalizeModelsEndpoint("https://api.example.test/v1")).toBe(
            "https://api.example.test/v1/models",
        )
        expect(normalizeModelsEndpoint("https://api.example.test/v1/chat/completions")).toBe(
            "https://api.example.test/v1/models",
        )
    })

    test("normalizes text and array content", () => {
        expect(normalizeContent("hello")).toBe("hello")
        expect(normalizeContent(null)).toBe("")
        expect(normalizeContent([{ type: "text", text: "a" }, { text: "b" }])).toBe("ab")
    })

    test("sends messages, tools and auth and normalizes tool calls", async () => {
        const requests = []
        const result = await chatCompletion({
            baseUrl: "https://api.example.test/v1/",
            apiKey: "secret",
            model: "test-model",
            messages: [{ role: "user", content: "hi" }],
            tools: [{ type: "function", function: { name: "ping", parameters: { type: "object" } } }],
            fetchImpl: async (url, options) => {
                requests.push({ url, options })
                return jsonResponse({
                    choices: [{
                        finish_reason: "tool_calls",
                        message: {
                            content: null,
                            tool_calls: [{
                                id: "call_1",
                                type: "function",
                                function: { name: "ping", arguments: "{\"x\":1}" },
                            }],
                        },
                    }],
                    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
                })
            },
        })

        expect(requests).toHaveLength(1)
        expect(requests[0].url).toBe("https://api.example.test/v1/chat/completions")
        expect(requests[0].options.method).toBe("POST")
        expect(requests[0].options.headers.Authorization).toBe("Bearer secret")
        expect(requests[0].options.headers["Content-Type"]).toBe("application/json")
        const body = JSON.parse(requests[0].options.body)
        expect(body.model).toBe("test-model")
        expect(body.messages).toEqual([{ role: "user", content: "hi" }])
        expect(body.tools).toHaveLength(1)
        expect(body.tool_choice).toBeUndefined()

        expect(result.message).toEqual({
            role: "assistant",
            content: "",
            tool_calls: [{
                id: "call_1",
                type: "function",
                function: { name: "ping", arguments: "{\"x\":1}" },
            }],
        })
        expect(result.finishReason).toBe("tool_calls")
        expect(result.usage.total_tokens).toBe(15)
    })

    test("turns provider errors into clear errors", async () => {
        await expect(chatCompletion({
            baseUrl: "https://api.example.test/v1",
            model: "test-model",
            messages: [],
            fetchImpl: async () => jsonResponse({ error: { message: "invalid api key" } }, 401),
        })).rejects.toThrow(/HTTP 401: invalid api key/)

        await expect(chatCompletion({
            baseUrl: "https://api.example.test/v1",
            model: "test-model",
            messages: [],
            fetchImpl: async () => new Response("upstream unavailable", { status: 503 }),
        })).rejects.toThrow(/HTTP 503/)
    })

    test("lists models from OpenAI-compatible /models", async () => {
        let seen
        const result = await listModels({
            baseUrl: "https://api.example.test/v1",
            apiKey: "secret",
            fetchImpl: async (url, options) => {
                seen = { url, options }
                return jsonResponse({ data: [{ id: "model-a" }, { id: "model-b" }] })
            },
        })
        expect(seen.url).toBe("https://api.example.test/v1/models")
        expect(seen.options.headers.Authorization).toBe("Bearer secret")
        expect(result.models).toEqual(["model-a", "model-b"])
    })
})
