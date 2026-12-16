const MAX_TOOL_RESULT_CHARS = 120000
const MAX_ASSISTANT_TRACE_CHARS = 2000
const MAX_TOOL_SUMMARY_CHARS = 600
const MAX_TOOL_ARGS_PREVIEW_CHARS = 600
const DATASET_SECTIONS = [
    "domains", "entities", "authors", "affiliations", "signatures", "articles", "profiles",
]

function textOf(value, max = 600) {
    const text = String(value ?? "").replace(/\s+/g, " ").trim()
    return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

function safeStringify(value) {
    try {
        const serialized = JSON.stringify(value)
        return serialized === undefined ? "null" : serialized
    } catch {
        return "\"[unserializable]\""
    }
}

function toolArgsPreview(name, args) {
    if ((name === "validate_dataset" || name === "submit_dataset")
        && args && typeof args === "object" && Object.prototype.hasOwnProperty.call(args, "dataset")) {
        return `{ dataset: ${safeStringify(args.dataset).length} characters }`
    }
    return textOf(safeStringify(args ?? {}), MAX_TOOL_ARGS_PREVIEW_CHARS)
}

function toolMessageContent(result) {
    const value = result && Object.prototype.hasOwnProperty.call(result, "content")
        ? result.content
        : result
    if (typeof value === "string") return value
    const serialized = safeStringify(value)
    if (serialized.length <= MAX_TOOL_RESULT_CHARS) return serialized
    return safeStringify({
        ok: false,
        error: `Tool result was too large (${serialized.length} characters). Request fewer records, a smaller limit, or less text.`,
        truncated: true,
    })
}

function extractDatasetFromText(content) {
    const raw = String(content ?? "").trim()
    if (!raw) return null
    const tryParse = (text) => {
        try {
            const value = JSON.parse(text)
            if (!value || typeof value !== "object" || Array.isArray(value)) return null
            if (value.format === "kotomiref.dataset") return value
            if (DATASET_SECTIONS.some(section => Array.isArray(value[section]))) return value
        } catch {
            // Try the next candidate.
        }
        return null
    }
    const direct = tryParse(raw)
    if (direct) return direct
    const fence = raw.match(/```(?:json)?\s*([\s\S]*?)```/i)
    if (fence) {
        const fenced = tryParse(fence[1].trim())
        if (fenced) return fenced
    }
    const start = raw.indexOf("{")
    const end = raw.lastIndexOf("}")
    if (start >= 0 && end > start) return tryParse(raw.slice(start, end + 1))
    return null
}

function normalizeUsage(existing, incoming) {
    if (!incoming || typeof incoming !== "object") return false
    let reported = false
    for (const key of ["prompt_tokens", "completion_tokens", "total_tokens"]) {
        const value = Number(incoming[key])
        if (Number.isFinite(value)) {
            existing[key] += value
            reported = true
        }
    }
    return reported
}

function toolErrorResult(message) {
    return {
        ok: false,
        content: { ok: false, error: message },
        summary: textOf(message, MAX_TOOL_SUMMARY_CHARS),
    }
}

/**
 * Run an OpenAI-compatible tool-calling agent until it submits a candidate
 * dataset, the round limit is reached, the caller aborts, or the provider
 * returns an error. This function never writes to the database; write-like
 * effects are limited to the callbacks supplied by the caller.
 */
async function runAgent({
    systemPrompt,
    userMessage,
    tools = [],
    executeTool,
    callModel,
    maxRounds = 16,
    signal,
    onProgress = () => {},
} = {}) {
    if (typeof callModel !== "function") throw new Error("callModel is required")
    if (typeof executeTool !== "function") throw new Error("executeTool is required")
    const roundsLimit = Math.max(1, Math.trunc(Number(maxRounds) || 16))
    const trace = []
    const usage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 }
    let usageReported = false
    const startedAt = Date.now()
    let rounds = 0

    function emit(event) {
        const item = { ...event }
        trace.push(item)
        try {
            onProgress(item)
        } catch {
            // A failed UI progress listener must not break the run.
        }
        return item
    }

    function finishSuccess(dataset, validation, round) {
        return {
            success: true,
            dataset,
            validation: validation || null,
            trace,
            rounds,
            usage: usageReported ? usage : null,
            durationMs: Date.now() - startedAt,
        }
    }

    function finishFailure(message, { cancelled = false } = {}) {
        return {
            success: false,
            error: message,
            cancelled,
            trace,
            rounds,
            usage: usageReported ? usage : null,
            durationMs: Date.now() - startedAt,
        }
    }

    function cancelledResult() {
        emit({ kind: "cancelled", message: "Agent run cancelled" })
        return finishFailure("Agent run cancelled", { cancelled: true })
    }

    const messages = [
        { role: "system", content: String(systemPrompt ?? "") },
        { role: "user", content: String(userMessage ?? "") },
    ]

    for (let round = 1; round <= roundsLimit; round += 1) {
        if (signal?.aborted) return cancelledResult()
        rounds = round

        let response
        try {
            response = await callModel({ messages, tools, signal, round })
        } catch (error) {
            if (signal?.aborted || error?.name === "AbortError") return cancelledResult()
            const message = error?.message || String(error)
            emit({ kind: "error", message })
            return finishFailure(message)
        }
        if (signal?.aborted) return cancelledResult()
        if (normalizeUsage(usage, response?.usage)) usageReported = true

        const rawMessage = response?.message || {}
        const content = typeof rawMessage.content === "string" ? rawMessage.content : ""
        const toolCalls = (Array.isArray(rawMessage.tool_calls) ? rawMessage.tool_calls : [])
            .map((call, index) => ({
                ...call,
                id: call?.id || `call_${round}_${index + 1}`,
                type: call?.type || "function",
            }))
        const assistantMessage = { role: "assistant", content }
        if (toolCalls.length > 0) assistantMessage.tool_calls = toolCalls

        // A model that returns plain JSON without calling tools still gets a
        // chance to submit; the validation result is then fed back if needed.
        if (toolCalls.length === 0) {
            if (content.trim()) {
                messages.push(assistantMessage)
                emit({
                    kind: "assistant",
                    round,
                    content: textOf(content, MAX_ASSISTANT_TRACE_CHARS),
                })
            }
            const candidate = extractDatasetFromText(content)
            if (candidate) {
                const fallbackId = `fallback_submit_${round}`
                emit({
                    kind: "tool_call",
                    round,
                    callId: fallbackId,
                    name: "submit_dataset",
                    argsPreview: "{ from assistant JSON message }",
                })
                let result
                try {
                    result = await executeTool("submit_dataset", { dataset: candidate }, {
                        signal,
                        round,
                        callId: fallbackId,
                    })
                } catch (error) {
                    result = toolErrorResult(error?.message || String(error))
                }
                const ok = result?.ok === true
                emit({
                    kind: "tool_result",
                    round,
                    callId: fallbackId,
                    name: "submit_dataset",
                    ok,
                    summary: textOf(result?.summary || (ok ? "submitted" : "rejected"), MAX_TOOL_SUMMARY_CHARS),
                })
                if (result?.submitted === true) {
                    emit({
                        kind: "submitted",
                        round,
                        summary: textOf(result.summary || "Candidate dataset ready", MAX_TOOL_SUMMARY_CHARS),
                    })
                    return finishSuccess(result.dataset ?? candidate, result.validation, round)
                }
                const toolErrorText = toolMessageContent(result)
                messages.push({
                    role: "user",
                    content: `The JSON in your previous message failed validation. Fix these problems and call submit_dataset with the corrected dataset:\n${toolErrorText}`,
                })
                continue
            }
            messages.push({
                role: "user",
                content: "Continue using the provided tools. Inspect the library/source material as needed, then deliver the final dataset by calling submit_dataset. Do not return the dataset as plain prose.",
            })
            continue
        }

        messages.push(assistantMessage)
        if (content.trim()) {
            emit({
                kind: "assistant",
                round,
                content: textOf(content, MAX_ASSISTANT_TRACE_CHARS),
            })
        }

        let submitted = null
        for (const call of toolCalls) {
            const callId = call.id || `call_${round}_${trace.length + 1}`
            const name = call.function?.name || ""
            const rawArgs = call.function?.arguments
            let args = {}
            let parseError = null
            if (rawArgs && typeof rawArgs === "object") {
                args = rawArgs
            } else if (typeof rawArgs === "string" && rawArgs.trim()) {
                try {
                    const parsed = JSON.parse(rawArgs)
                    args = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {}
                } catch (error) {
                    parseError = error.message || String(error)
                }
            }

            emit({
                kind: "tool_call",
                round,
                callId,
                name: name || "(missing name)",
                argsPreview: parseError
                    ? textOf(String(rawArgs), MAX_TOOL_ARGS_PREVIEW_CHARS)
                    : toolArgsPreview(name, args),
            })

            let result
            if (!name) {
                result = toolErrorResult("Tool call did not include a function name")
            } else if (parseError) {
                result = toolErrorResult(`Tool arguments were not valid JSON: ${parseError}`)
            } else {
                try {
                    result = await executeTool(name, args, { signal, round, callId })
                } catch (error) {
                    if (signal?.aborted || error?.name === "AbortError") return cancelledResult()
                    result = toolErrorResult(error?.message || String(error))
                }
            }
            if (signal?.aborted) return cancelledResult()
            const ok = result?.ok === true
            emit({
                kind: "tool_result",
                round,
                callId,
                name: name || "(missing name)",
                ok,
                summary: textOf(result?.summary || (ok ? "ok" : "error"), MAX_TOOL_SUMMARY_CHARS),
            })
            messages.push({
                role: "tool",
                tool_call_id: callId,
                content: toolMessageContent(result),
            })
            if (result?.submitted === true) {
                submitted = result
                break
            }
        }

        if (submitted) {
            emit({
                kind: "submitted",
                round,
                summary: textOf(submitted.summary || "Candidate dataset ready", MAX_TOOL_SUMMARY_CHARS),
            })
            return finishSuccess(submitted.dataset, submitted.validation, round)
        }
    }

    const message = `Agent stopped after ${roundsLimit} rounds without submitting a valid dataset`
    emit({ kind: "error", message })
    return finishFailure(message)
}

module.exports = {
    runAgent,
    extractDatasetFromText,
    toolArgsPreview,
    toolMessageContent,
    MAX_TOOL_RESULT_CHARS,
}
