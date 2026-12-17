const { embedTexts, embeddingsUrl, DEFAULT_BATCH_SIZE } = require("./embeddings.cjs")

describe("OpenAI-compatible embedding client", () => {
    test("builds the embeddings URL from a base URL", () => {
        expect(embeddingsUrl("http://localhost:11434/v1/")).toBe("http://localhost:11434/v1/embeddings")
        expect(embeddingsUrl("https://api.example.test/v1/embeddings")).toBe("https://api.example.test/v1/embeddings")
        expect(() => embeddingsUrl("")).toThrow(/base URL is required/)
    })

    test("batches requests, preserves input order and sends authentication", async () => {
        const calls = []
        const fetchImpl = async (url, init) => {
            const payload = JSON.parse(init.body)
            calls.push({ url, init, payload })
            const data = payload.input
                .map((text, index) => ({ index, embedding: [text.length, index, 1] }))
                .reverse()
            return { ok: true, status: 200, json: async () => ({ data }) }
        }
        const inputs = Array.from({ length: DEFAULT_BATCH_SIZE + 3 }, (_, index) => `input-${index}`)
        const vectors = await embedTexts({
            baseUrl: "http://embed.test/v1",
            apiKey: "secret",
            model: "embed-model",
            inputs,
            fetchImpl,
        })
        expect(calls).toHaveLength(2)
        expect(calls[0].url).toBe("http://embed.test/v1/embeddings")
        expect(calls[0].payload).toEqual({ model: "embed-model", input: inputs.slice(0, DEFAULT_BATCH_SIZE) })
        expect(calls[0].init.headers.authorization).toBe("Bearer secret")
        expect(vectors).toHaveLength(inputs.length)
        expect(vectors[0]).toEqual([inputs[0].length, 0, 1])
        expect(vectors[DEFAULT_BATCH_SIZE]).toEqual([inputs[DEFAULT_BATCH_SIZE].length, 0, 1])
        expect(vectors[inputs.length - 1]).toEqual([inputs[inputs.length - 1].length, 2, 1])
    })

    test("supports providers without an API key and empty input", async () => {
        expect(await embedTexts({ model: "m", inputs: [], baseUrl: "http://x", fetchImpl: async () => { throw new Error("no call") } })).toEqual([])
        let seenAuth
        const vectors = await embedTexts({
            baseUrl: "http://localhost:11434/v1",
            model: "m",
            inputs: ["hello"],
            fetchImpl: async (_url, init) => {
                seenAuth = init.headers.authorization
                return { ok: true, status: 200, json: async () => ({ data: [{ index: 0, embedding: [1, 2, 3] }] }) }
            },
        })
        expect(seenAuth).toBeUndefined()
        expect(vectors).toEqual([[1, 2, 3]])
    })

    test("reports provider HTTP errors, malformed payloads and timeouts", async () => {
        await expect(embedTexts({
            baseUrl: "http://embed.test/v1",
            model: "m",
            inputs: ["x"],
            fetchImpl: async () => ({ ok: false, status: 429, text: async () => "rate limited" }),
        })).rejects.toThrow(/HTTP 429: rate limited/)
        await expect(embedTexts({
            baseUrl: "http://embed.test/v1",
            model: "m",
            inputs: ["x"],
            fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ data: [] }) }),
        })).rejects.toThrow(/returned 0 vector/)
        await expect(embedTexts({
            baseUrl: "http://embed.test/v1",
            model: "m",
            inputs: ["x"],
            fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ data: [{ index: 0, embedding: ["bad"] }] }) }),
        })).rejects.toThrow(/invalid vector/)
        await expect(embedTexts({
            baseUrl: "http://embed.test/v1",
            model: "m",
            inputs: ["x"],
            timeoutMs: 20,
            fetchImpl: async () => {
                const error = new Error("aborted")
                error.name = "AbortError"
                throw error
            },
        })).rejects.toThrow(/timed out/)
    })
})
