const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const { getSampleDataset } = require("../api/dataset/sample.cjs")
const {
    createRagEngine,
    chunkText,
    tokenize,
    cosineSimilarity,
} = require("./rag.cjs")

function clone(value) {
    return JSON.parse(JSON.stringify(value))
}

async function withTempDir(run) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kotomiref-rag-"))
    try {
        return await run(dir)
    } finally {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
}

describe("RAG chunking and tokenization", () => {
    test("splits long text into overlapping chunks and keeps short text intact", () => {
        expect(chunkText("short text", 100, 20)).toEqual([{ text: "short text", start: 0, end: 10 }])
        const long = `${"alpha ".repeat(80)}\n\n${"beta ".repeat(80)}\n\n${"gamma ".repeat(80)}`
        const chunks = chunkText(long, 300, 60)
        expect(chunks.length).toBeGreaterThan(2)
        for (const chunk of chunks) {
            expect(chunk.text.length).toBeLessThanOrEqual(300)
            expect(chunk.text.length).toBeGreaterThan(40)
        }
        expect(chunks[0].text).not.toBe(chunks[1].text)
        expect(chunks[chunks.length - 1].end).toBe(long.trim().length)
    })

    test("tokenizes Latin words, plural normalization and CJK bigrams", () => {
        expect(tokenize("Sparse attention for long contexts")).toEqual(expect.arrayContaining(["sparse", "attention", "long", "context"]))
        expect(tokenize("稀疏注意力机制")).toEqual(expect.arrayContaining(["稀疏", "疏注", "注意", "意力", "力机", "机制"]))
        expect(tokenize("the and of")).toEqual([])
    })

    test("computes cosine similarity safely", () => {
        expect(cosineSimilarity([1, 0], [1, 0])).toBeCloseTo(1)
        expect(cosineSimilarity([1, 0], [0, 1])).toBeCloseTo(0)
        expect(cosineSimilarity([0, 0], [1, 0])).toBe(0)
        expect(cosineSimilarity([1], [1, 2])).toBe(0)
    })
})

describe("RAG retrieval engine", () => {
    test("retrieves ranked evidence with stable ids, focus boost and LLM-ready text", () => {
        return withTempDir(async (dir) => {
            const engine = createRagEngine({ cacheDir: dir, resolveSource: async () => null })
            const result = await engine.retrieveEvidence({
                snapshot: getSampleDataset(),
                query: "long context sparse attention",
                queryParts: ["problem landscape"],
                focusIds: ["problem:long-context"],
                focusArticles: ["article:sparse-attention"],
            })
            expect(result.evidence.length).toBeGreaterThan(0)
            expect(result.evidence[0].id).toBe("E1")
            expect(result.evidence.map(item => item.id)).toEqual(result.evidence.map((_, index) => `E${index + 1}`))
            expect(result.evidence.some(item => item.sourceId === "article:sparse-attention")).toBe(true)
            const focused = result.evidence.find(item => item.sourceId === "article:sparse-attention")
            expect(focused.reasons).toEqual(expect.arrayContaining(["graph-focus"]))
            expect(focused.text).toContain("Sparse Attention")
            expect(result.retrieval).toMatchObject({
                strategy: "hybrid",
                embeddingUsed: false,
                evidenceCount: result.evidence.length,
            })
            expect(result.retrieval.corpus.fullTextArticles).toBe(0)
            expect(result.retrieval.corpus.documents).toBeGreaterThan(20)
            expect(result.retrieval.queryTerms.length).toBeGreaterThan(0)
            expect(result.warnings).toEqual([])
        })
    })

    test("uses full text extraction, caches it and reports cache hits", () => {
        return withTempDir(async (dir) => {
            const dataset = clone(getSampleDataset())
            const textFile = path.join(dir, "paper.txt")
            const longText = "Sparse attention reduces quadratic cost. ".repeat(80)
            fs.writeFileSync(textFile, longText, "utf-8")
            let extractCalls = 0
            const engine = createRagEngine({
                cacheDir: path.join(dir, "cache"),
                resolveSource: async (article) => {
                    if (article.id !== "article:sparse-attention") return null
                    const stat = fs.statSync(textFile)
                    return { type: "file", value: textFile, stamp: `${textFile}|${stat.mtimeMs}|${stat.size}` }
                },
                extractFile: async (filePath, { maxChars }) => {
                    extractCalls += 1
                    const text = fs.readFileSync(filePath, "utf-8")
                    return { text: text.slice(0, maxChars), format: "txt", truncated: text.length > maxChars }
                },
            })
            const first = await engine.retrieveEvidence({
                snapshot: dataset,
                query: "sparse attention quadratic cost",
                focusArticles: ["article:sparse-attention"],
            })
            expect(extractCalls).toBe(1)
            expect(first.retrieval.corpus.fullTextArticles).toBe(1)
            expect(first.retrieval.corpus.chunks).toBeGreaterThan(1)
            expect(first.evidence.some(item => item.kind === "article_text")).toBe(true)
            expect(first.evidence.find(item => item.kind === "article_text").locator).toMatch(/full-text chunk/)

            const second = await engine.retrieveEvidence({
                snapshot: dataset,
                query: "sparse attention quadratic cost",
                focusArticles: ["article:sparse-attention"],
            })
            expect(extractCalls).toBe(1)
            expect(second.retrieval.corpus.extractionCacheHits).toBe(1)
        })
    })

    test("extracts URL full text with budget, caches it and falls back with warnings", () => {
        return withTempDir(async (dir) => {
            const dataset = clone(getSampleDataset())
            dataset.articles[0].path = "https://example.test/paper-a"
            dataset.articles[1].path = "https://example.test/paper-b"
            let fetchCalls = 0
            const engine = createRagEngine({
                cacheDir: path.join(dir, "cache"),
                remoteBudget: 1,
                resolveSource: async (article) => {
                    if (String(article.path).startsWith("https://")) return { type: "url", value: article.path }
                    return null
                },
                fetchUrl: async (url) => {
                    fetchCalls += 1
                    return { text: `Fetched body for ${url}. Sparse attention details.`, format: "text", truncated: false }
                },
            })
            const result = await engine.retrieveEvidence({
                snapshot: dataset,
                query: "sparse attention",
                focusArticles: ["article:sparse-attention"],
            })
            expect(fetchCalls).toBe(1)
            expect(result.retrieval.corpus.remoteFetched).toBe(1)
            expect(result.retrieval.corpus.remoteSkipped).toBe(1)
            expect(result.warnings.some(item => /URL article\(s\) were not fetched/.test(item))).toBe(true)
            expect(result.evidence.some(item => item.kind === "article_text" && item.sourceId === "article:sparse-attention")).toBe(true)

            const cached = await engine.retrieveEvidence({
                snapshot: dataset,
                query: "sparse attention",
                focusArticles: ["article:sparse-attention"],
            })
            expect(fetchCalls).toBe(2)
            expect(cached.retrieval.corpus.remoteFetched).toBe(1)
            expect(cached.retrieval.corpus.remoteSkipped).toBe(0)

            const fullyCached = await engine.retrieveEvidence({
                snapshot: dataset,
                query: "sparse attention",
                focusArticles: ["article:sparse-attention"],
            })
            expect(fetchCalls).toBe(2)
            expect(fullyCached.retrieval.corpus.remoteFetched).toBe(0)
            expect(fullyCached.retrieval.corpus.remoteSkipped).toBe(0)
        })
    })

    test("optionally reranks hybrid candidates with embeddings and caches vectors", () => {
        return withTempDir(async (dir) => {
            let embedCalls = 0
            let embeddedInputs = 0
            const engine = createRagEngine({
                cacheDir: path.join(dir, "cache"),
                resolveSource: async () => null,
                embeddingConfigProvider: async () => ({
                    baseUrl: "http://embed.test/v1",
                    apiKey: "test-key",
                    model: "test-embedding-model",
                }),
                embedTexts: async ({ inputs }) => {
                    embedCalls += 1
                    embeddedInputs += inputs.length
                    return inputs.map(text => (/flash|attention/i.test(text) ? [1, 0] : [0, 1]))
                },
            })
            const first = await engine.retrieveEvidence({
                snapshot: getSampleDataset(),
                query: "flash attention",
            })
            expect(embedCalls).toBe(1)
            expect(embeddedInputs).toBeGreaterThan(10)
            expect(first.retrieval.embeddingUsed).toBe(true)
            expect(first.retrieval.strategy).toBe("hybrid+embedding-rerank")
            expect(first.retrieval.embeddingModel).toBe("test-embedding-model")
            expect(first.evidence.some(item => item.reasons.some(reason => reason.startsWith("embedding ")))).toBe(true)

            const second = await engine.retrieveEvidence({
                snapshot: getSampleDataset(),
                query: "flash attention",
            })
            expect(second.retrieval.embeddingUsed).toBe(true)
            // The query and all document vectors are already cached, so no new embedding request is needed.
            expect(embedCalls).toBe(1)
            const cacheFiles = fs.readdirSync(path.join(dir, "cache", "embeddings"))
            expect(cacheFiles).toHaveLength(1)
        })
    })

    test("falls back to hybrid retrieval when embedding calls fail", () => {
        return withTempDir(async (dir) => {
            const engine = createRagEngine({
                cacheDir: path.join(dir, "cache"),
                resolveSource: async () => null,
                embeddingConfigProvider: async () => ({
                    baseUrl: "http://embed.test/v1",
                    apiKey: "",
                    model: "broken-model",
                }),
                embedTexts: async () => {
                    throw new Error("embedding provider offline")
                },
            })
            const result = await engine.retrieveEvidence({
                snapshot: getSampleDataset(),
                query: "sparse attention",
                focusArticles: ["article:sparse-attention"],
            })
            expect(result.retrieval.embeddingUsed).toBe(false)
            expect(result.retrieval.strategy).toBe("hybrid")
            expect(result.warnings.some(item => /Embedding rerank failed/.test(item))).toBe(true)
            expect(result.evidence.length).toBeGreaterThan(0)
        })
    })

    test("surfaces extraction failures as warnings and still returns metadata evidence", () => {
        return withTempDir(async (dir) => {
            const dataset = clone(getSampleDataset())
            const engine = createRagEngine({
                cacheDir: path.join(dir, "cache"),
                resolveSource: async (article) => article.id === "article:sparse-attention"
                    ? { type: "file", value: "/missing/paper.pdf", stamp: "missing-stamp" }
                    : null,
                extractFile: async () => {
                    throw new Error("PDF is encrypted")
                },
            })
            const result = await engine.retrieveEvidence({
                snapshot: dataset,
                query: "sparse attention",
                focusArticles: ["article:sparse-attention"],
            })
            expect(result.warnings.some(item => /PDF is encrypted/.test(item))).toBe(true)
            expect(result.retrieval.corpus.fullTextArticles).toBe(0)
            expect(result.evidence.some(item => item.sourceId === "article:sparse-attention")).toBe(true)
        })
    })
})
