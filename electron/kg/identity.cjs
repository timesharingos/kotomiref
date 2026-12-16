const { randomUUID } = require("node:crypto")
const sha256 = require("js-sha256").sha256

/**
 * A signature is an author's name-affiliation identity. The same
 * (author, name, affiliation) triple is reused across profiles.
 */
function signatureKey({ authorId, name, affiliationId }) {
    return `sig_${sha256(`${authorId ?? ""}|${name ?? ""}|${affiliationId ?? ""}`)}`
}

function newProfileId() {
    return `profile_${randomUUID()}`
}

module.exports = {
    signatureKey,
    newProfileId,
}
