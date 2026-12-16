const { abortError } = require("./sources.cjs")

const DEFAULT_CHAT_TIMEOUT_MS = 120000
const DEFAULT_MODELS_TIMEOUT_MS = 15000

function trimTrailingSlash(value) {
    return String(value ?? "").trim().replace(/\/+$/, "")
}

function normalizeChatEndpoint(baseUrl) {
    const base = trimTrailingSlash(baseUrl)
    if (!base) throw new Error("LLM base URL is not configured")
    return base.endsWith("/chat/completions") ? base : `${base}/chat/completions`
}

function normalizeModelsEndpoint(baseUrl) {
    let base = trimTrailingSlash(baseUrl)
    if (!base) throw new Error("LLM base URL is not configured")
    if (base.endsWith("/chat/completions")) base = base.slice(0, -"/chat/completions".length)
    base = trimTrailingSlash(base)
    return base.endsWith("/models") ? base : `${base}/models`
}

function normalizeContent(content) {
    if (typeof content === "string") return content
    if (content === null || content === undefined) return ""
    if (Array.isArray(content)) {
        return content
            .map(part => {
                if (typeof part === "string") return part
                if (part && typeof part.text === "string") return part.text
                return ""
            })
            .join("")
    }
    if (typeof content === "object" && typeof content.text === "string") return content.text
    return String(content)
}

function normalizeToolCalls(rawCalls, round = 0) {
    if (!Array.isArray(rawCalls)) return []
    return rawCalls.map((call, index) => {
        const fn = call?.function || {}
        let args = fn.arguments
        if (args === undefined || args === null) args = "{}"
        if (typeof args !== "string") args = JSON.stringify(args)
        return {
            id: call?.id || `call_${round}_${index + 1}`,
            type: call?.type || "function",
            function: {
                name: fn.name || call?.name || "",
                arguments: args,
            },
        }
    })
}

async function readErrorMessage(response) {
    const text = await response.text().catch(() => "")
    if (!text) return ""
    try {
        const data = JSON.parse(text)
        return data?.error?.message || data?.message || data?.error || text
    } catch {
        return text.slice(0, 500)
    }
}

function requestSignal(signal, timeoutMs) {
    const controller = new AbortController()
    let timedOut = false
    const timer = setTimeout(() => {
        timedOut = true
        controller.abort()
    }, timeoutMs)
    const onAbort = () => controller.abort()
    if (signal) {
        if (signal.aborted) controller.abort()
        else signal.addEventListener("abort", onAbort, { once: true })
    }
    return {
        signal: controller.signal,
        timedOut: () => timedOut,
        cleanup: () => {
            clearTimeout(timer)
            if (signal) signal.removeEventListener("abort", onAbort)
        },
    }
}

async function chatCompletion({
    baseUrl,
    apiKey = "",
    model,
    messages,
    tools,
    toolChoice,
    signal,
    fetchImpl = globalThis.fetch,
    timeoutMs = DEFAULT_CHAT_TIMEOUT_MS,
    round = 0,
} = {}) {
    if (typeof fetchImpl !== "function") throw new Error("Fetch is not available in this runtime")
    if (!model || !String(model).trim()) throw new Error("LLM model is not configured")
    const endpoint = normalizeChatEndpoint(baseUrl)
    const body = {
        model,
        messages,
        stream: false,
    }
    if (Array.isArray(tools) && tools.length > 0) {
        body.tools = tools
        if (toolChoice !== undefined) body.tool_choice = toolChoice
    }
    const headers = {
        "Content-Type": "application/json",
        Accept: "application/json",
    }
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`

    const request = requestSignal(signal, timeoutMs)
    let response
    try {
        response = await fetchImpl(endpoint, {
            method: "POST",
            headers,
            body: JSON.stringify(body),
            signal: request.signal,
        })
    } catch (error) {
        if (request.timedOut()) {
            throw new Error(`LLM request timed out after ${Math.round(timeoutMs / 1000)}s`)
        }
        if (signal?.aborted) throw abortError()
        throw new Error(`Unable to reach LLM endpoint: ${error.message || error}`)
    } finally {
        request.cleanup()
    }

    if (!response.ok) {
        const detail = await readErrorMessage(response)
        throw new Error(
            `LLM request failed (HTTP ${response.status}${detail ? `: ${detail}` : ""})`,
        )
    }

    let data
    try {
        data = await response.json()
    } catch {
        throw new Error("LLM endpoint returned invalid JSON")
    }
    if (data?.error) {
        const message = data.error.message || data.error
        throw new Error(`LLM provider error: ${message}`)
    }
    const choice = Array.isArray(data?.choices) ? data.choices[0] : null
    if (!choice || !choice.message) {
        throw new Error("LLM response did not contain choices[0].message")
    }

    const rawMessage = choice.message
    let toolCalls = normalizeToolCalls(rawMessage.tool_calls, round)
    if (toolCalls.length === 0 && rawMessage.function_call?.name) {
        toolCalls = normalizeToolCalls([{
            id: `call_legacy_${round}`,
            type: "function",
            function: rawMessage.function_call,
        }], round)
    }
    const message = {
        role: "assistant",
        content: normalizeContent(rawMessage.content),
    }
    if (toolCalls.length > 0) message.tool_calls = toolCalls

    return {
        message,
        finishReason: choice.finish_reason || null,
        usage: data.usage || null,
        raw: data,
    }
}

async function listModels({
    baseUrl,
    apiKey = "",
    signal,
    fetchImpl = globalThis.fetch,
    timeoutMs = DEFAULT_MODELS_TIMEOUT_MS,
} = {}) {
    if (typeof fetchImpl !== "function") throw new Error("Fetch is not available in this runtime")
    const endpoint = normalizeModelsEndpoint(baseUrl)
    const headers = { Accept: "application/json" }
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`
    const request = requestSignal(signal, timeoutMs)
    let response
    try {
        response = await fetchImpl(endpoint, {
            method: "GET",
            headers,
            signal: request.signal,
        })
    } catch (error) {
        if (request.timedOut()) {
            throw new Error(`Connection test timed out after ${Math.round(timeoutMs / 1000)}s`)
        }
        throw new Error(`Unable to reach LLM endpoint: ${error.message || error}`)
    } finally {
        request.cleanup()
    }
    if (!response.ok) {
        const detail = await readErrorMessage(response)
        throw new Error(
            `Provider connection failed (HTTP ${response.status}${detail ? `: ${detail}` : ""})`,
        )
    }
    let data
    try {
        data = await response.json()
    } catch {
        throw new Error("Model list endpoint returned invalid JSON")
    }
    const rows = Array.isArray(data)
        ? data
        : (Array.isArray(data?.data) ? data.data : (Array.isArray(data?.models) ? data.models : []))
    const models = rows
        .map(item => (typeof item === "string" ? item : (item?.id || item?.name || "")))
        .filter(Boolean)
    return { models }
}

module.exports = {
    chatCompletion,
    listModels,
    normalizeChatEndpoint,
    normalizeModelsEndpoint,
    normalizeContent,
    normalizeToolCalls,
}
