class ExtApiError extends Error {
    constructor(message, { status = 400, code = "invalid_request", details = null } = {}) {
        super(message)
        this.name = "ExtApiError"
        this.status = status
        this.code = code
        this.details = details
    }
}

function badRequest(message, details) {
    return new ExtApiError(message, { status: 400, code: "invalid_request", details })
}

function unauthorized(message = "A valid Bearer token is required") {
    return new ExtApiError(message, { status: 401, code: "unauthorized" })
}

function forbidden(message, details) {
    return new ExtApiError(message, { status: 403, code: "forbidden", details })
}

function notFound(message, details) {
    return new ExtApiError(message, { status: 404, code: "not_found", details })
}

function conflict(message, details) {
    return new ExtApiError(message, { status: 409, code: "conflict", details })
}

function payloadTooLarge(message, details) {
    return new ExtApiError(message, { status: 413, code: "payload_too_large", details })
}

function unsupportedMediaType(message, details) {
    return new ExtApiError(message, { status: 415, code: "unsupported_media_type", details })
}

function unprocessable(message, details) {
    return new ExtApiError(message, { status: 422, code: "validation_failed", details })
}

function serviceUnavailable(message, details) {
    return new ExtApiError(message, { status: 503, code: "service_unavailable", details })
}

module.exports = {
    ExtApiError,
    badRequest,
    unauthorized,
    forbidden,
    notFound,
    conflict,
    payloadTooLarge,
    unsupportedMediaType,
    unprocessable,
    serviceUnavailable,
}
