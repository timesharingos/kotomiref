const DEFAULT_TIMEOUT_MS = 60000
const DEFAULT_BATCH_SIZE = 32

function embeddingsUrl(baseUrl) {
    const normalized = String(baseUrl ?? "").trim().replace(/\/+$/, "")
    if (!normalized) throw new Error("Embedding base URL is required")
    if (/\/embeddings$/i.test(normalized)) return normalized
    return `${normalized}/embeddings`
}

async function embedTexts({
    baseUrl,
    apiKey = "",
    model,
    inputs,
    fetchImpl = fetch,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    batchSize = DEFAULT_BATCH_SIZE,
} = {}) {
    if (!model) throw new Error("Embedding model is required")
    const values = (Array.isArray(inputs) ? inputs : [inputs]).map(value => String(value ?? ""))
    if (values.length === 0) return []
    const vectors = []
    for (let offset = 0; offset < values.length; offset += batchSize) {
        const batch = values.slice(offset, offset + batchSize)
        const controller = new AbortController()
        const timeout = setTimeout(() => controller.abort(), timeoutMs)
        let response
        try {
            response = await fetchImpl(embeddingsUrl(baseUrl), {
                method: "POST",
                headers: {
                    "content-type": "application/json",
                    ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
                },
                body: JSON.stringify({ model, input: batch }),
                signal: controller.signal,
            })
        } catch (error) {
            if (error?.name === "AbortError") {
                throw new Error(`Embedding request timed out after ${timeoutMs} ms`)
            }
            throw new Error(`Embedding request failed: ${error?.message || error}`)
        } finally {
            clearTimeout(timeout)
        }
        if (!response.ok) {
            const text = await response.text().catch(() => "")
            throw new Error(`Embedding provider returned HTTP ${response.status}${text ? `: ${text.slice(0, 300)}` : ""}`)
        }
        let payload
        try {
            payload = await response.json()
        } catch {
            throw new Error("Embedding provider returned invalid JSON")
        }
        const data = Array.isArray(payload?.data) ? payload.data : []
        if (data.length !== batch.length) {
            throw new Error(`Embedding provider returned ${data.length} vector(s) for ${batch.length} input(s)`)
        }
        const ordered = [...data].sort((left, right) => (left.index ?? 0) - (right.index ?? 0))
        for (const item of ordered) {
            if (!Array.isArray(item?.embedding) || item.embedding.length === 0
                || item.embedding.some(value => typeof value !== "number" || !Number.isFinite(value))) {
                throw new Error("Embedding provider returned an invalid vector")
            }
            vectors.push(item.embedding)
        }
    }
    return vectors
}

module.exports = {
    embedTexts,
    embeddingsUrl,
    DEFAULT_BATCH_SIZE,
    DEFAULT_TIMEOUT_MS,
}
