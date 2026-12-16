const yaml = require("js-yaml")
const {
    FORMAT,
    FORMAT_VERSION,
    SECTIONS,
    SECTION_KIND,
    TOP_LEVEL_FIELDS,
    SECTION_FIELDS,
    ENTITY_KIND_ORDER,
    ENTITY_KINDS,
    GENERAL_RELATION_SINGLE,
    GENERAL_RELATION_LISTS,
    entityFields,
    isPlainObject,
    hasOwn,
    refId,
} = require("./common.cjs")
const {
    CURRENT_STATE_VERSION,
    compareStateVersions,
    parseStateVersion,
} = require("../../db/sqlite/stateversion.cjs")

class DatasetError extends Error {
    constructor(errors, warnings = [], message = "Dataset validation failed") {
        super(message)
        this.name = "DatasetError"
        this.errors = errors
        this.warnings = warnings
    }
}

function parseDatasetText(text) {
    if (typeof text !== "string") {
        throw new DatasetError([{ path: "$", message: "Dataset content must be a string" }])
    }
    const source = text.replace(/^\uFEFF/, "")
    if (!source.trim()) {
        throw new DatasetError([{ path: "$", message: "Dataset content is empty" }])
    }

    try {
        return { data: JSON.parse(source), detectedFormat: "json" }
    } catch (jsonError) {
        try {
            return {
                data: yaml.load(source, { schema: yaml.JSON_SCHEMA }),
                detectedFormat: "yaml",
            }
        } catch (yamlError) {
            throw new DatasetError([
                {
                    path: "$",
                    message: `Unable to parse dataset as JSON or YAML (JSON: ${jsonError.message}; YAML: ${yamlError.message})`,
                },
            ])
        }
    }
}

function isRefList(value) {
    return Array.isArray(value)
}

class DatasetValidator {
    constructor(dbStateVersion, { libraryTargets = null } = {}) {
        this.dbStateVersion = dbStateVersion || CURRENT_STATE_VERSION
        this.libraryTargets = libraryTargets
        this.externalEnabled = libraryTargets !== null && libraryTargets !== undefined
        this.errors = []
        this.warnings = []
        this.recordsById = new Map()
        this.sections = {}
        this.naturalKeys = {
            domain: new Map(),
            entity: new Map(),
            author: new Map(),
            affiliation: new Map(),
            article: new Map(),
        }
        this.entityGroupsByName = new Map()
        this.ids = new Map()
    }

    error(path, message) {
        this.errors.push({ path, message })
    }

    warning(path, message) {
        this.warnings.push({ path, message })
    }

    validateEnvelope(data) {
        for (const key of Object.keys(data)) {
            if (!TOP_LEVEL_FIELDS.has(key)) {
                this.error(key, `Unknown top-level field "${key}"`)
            }
        }

        if (typeof data.format !== "string") {
            this.error("format", "format is required and must be a string")
        } else if (data.format !== FORMAT) {
            this.error("format", `format must be "${FORMAT}"`)
        }

        const formatVersion = typeof data.formatVersion === "number"
            ? data.formatVersion.toFixed(1)
            : data.formatVersion
        if (typeof formatVersion !== "string") {
            this.error("formatVersion", "formatVersion is required and must be a string")
        } else if (formatVersion !== FORMAT_VERSION) {
            this.error(
                "formatVersion",
                `Unsupported formatVersion "${data.formatVersion}". This build supports "${FORMAT_VERSION}".`,
            )
        }

        if (typeof data.stateVersion !== "string") {
            this.error("stateVersion", "stateVersion is required and must be a string")
        } else if (!parseStateVersion(data.stateVersion)) {
            this.error("stateVersion", `Invalid stateVersion "${data.stateVersion}"`)
        } else {
            const comparison = compareStateVersions(data.stateVersion, this.dbStateVersion)
            if (comparison > 0) {
                this.error(
                    "stateVersion",
                    `Dataset stateVersion ${data.stateVersion} is newer than the database stateversion ${this.dbStateVersion}`,
                )
            } else if (comparison < 0) {
                this.error(
                    "stateVersion",
                    `Dataset stateVersion ${data.stateVersion} is older than the database stateversion ${this.dbStateVersion}`,
                )
            }
        }

        for (const field of ["id", "createdAt", "description"]) {
            if (hasOwn(data, field) && data[field] !== null && typeof data[field] !== "string") {
                this.error(field, `${field} must be a string`)
            }
        }

        if (hasOwn(data, "producer") && data.producer !== null) {
            if (!isPlainObject(data.producer)) {
                this.error("producer", "producer must be an object")
            } else {
                const allowed = new Set(["name", "version", "model", "runId"])
                for (const key of Object.keys(data.producer)) {
                    if (!allowed.has(key)) {
                        this.error(`producer.${key}`, `Unknown producer field "${key}"`)
                    }
                }
                for (const key of allowed) {
                    if (hasOwn(data.producer, key) && typeof data.producer[key] !== "string") {
                        this.error(`producer.${key}`, `producer.${key} must be a string`)
                    }
                }
                if (typeof data.producer.name !== "string" || !data.producer.name.trim()) {
                    this.error("producer.name", "producer.name is required when producer is present")
                }
            }
        }

        if (hasOwn(data, "extensions") && data.extensions !== null && !isPlainObject(data.extensions)) {
            this.error("extensions", "extensions must be an object")
        }
    }

    validateProvenance(value, path) {
        if (value === null) return
        if (!isPlainObject(value)) {
            this.error(path, "provenance must be an object or null")
            return
        }
        const allowed = new Set([
            "source",
            "locator",
            "quote",
            "generatedBy",
            "generatedAt",
            "confidence",
            "review",
        ])
        for (const key of Object.keys(value)) {
            if (!allowed.has(key)) {
                this.error(`${path}.${key}`, `Unknown provenance field "${key}"`)
            }
        }

        if (hasOwn(value, "source")) {
            const source = value.source
            if (!isPlainObject(source)) {
                this.error(`${path}.source`, "source must be an object")
            } else {
                const sourceAllowed = new Set(["kind", "id", "title", "url"])
                for (const key of Object.keys(source)) {
                    if (!sourceAllowed.has(key)) {
                        this.error(`${path}.source.${key}`, `Unknown source field "${key}"`)
                    }
                }
                if (typeof source.kind !== "string" || !source.kind.trim()) {
                    this.error(`${path}.source.kind`, "source.kind is required and must be a string")
                }
                for (const key of ["id", "title", "url"]) {
                    if (hasOwn(source, key) && source[key] !== null && typeof source[key] !== "string") {
                        this.error(`${path}.source.${key}`, `source.${key} must be a string`)
                    }
                }
            }
        }

        for (const field of ["locator", "quote", "generatedAt"]) {
            if (hasOwn(value, field) && value[field] !== null && typeof value[field] !== "string") {
                this.error(`${path}.${field}`, `${field} must be a string`)
            }
        }

        if (hasOwn(value, "generatedBy") && value.generatedBy !== null) {
            if (!isPlainObject(value.generatedBy)) {
                this.error(`${path}.generatedBy`, "generatedBy must be an object")
            } else {
                const generatedAllowed = new Set(["name", "version", "model", "runId"])
                for (const key of Object.keys(value.generatedBy)) {
                    if (!generatedAllowed.has(key)) {
                        this.error(
                            `${path}.generatedBy.${key}`,
                            `Unknown generatedBy field "${key}"`,
                        )
                    }
                }
                for (const key of generatedAllowed) {
                    if (
                        hasOwn(value.generatedBy, key)
                        && typeof value.generatedBy[key] !== "string"
                    ) {
                        this.error(
                            `${path}.generatedBy.${key}`,
                            `generatedBy.${key} must be a string`,
                        )
                    }
                }
            }
        }

        if (hasOwn(value, "confidence") && value.confidence !== null) {
            if (
                typeof value.confidence !== "number"
                || !Number.isFinite(value.confidence)
                || value.confidence < 0
                || value.confidence > 1
            ) {
                this.error(`${path}.confidence`, "confidence must be a number between 0 and 1")
            }
        }

        if (hasOwn(value, "review") && value.review !== null) {
            if (!["draft", "reviewed", "rejected"].includes(value.review)) {
                this.error(
                    `${path}.review`,
                    'review must be one of "draft", "reviewed", "rejected"',
                )
            } else if (value.review === "rejected") {
                this.warning(
                    path,
                    'record is marked review="rejected"; it will still be imported and the review status is preserved',
                )
            }
        }
    }

    validateIdentifiers(value, path) {
        if (value === null) return
        if (!Array.isArray(value)) {
            this.error(path, "identifiers must be an array or null")
            return
        }
        value.forEach((identifier, index) => {
            const itemPath = `${path}[${index}]`
            if (!isPlainObject(identifier)) {
                this.error(itemPath, "identifier must be an object")
                return
            }
            if (typeof identifier.scheme !== "string" || !identifier.scheme.trim()) {
                this.error(`${itemPath}.scheme`, "identifier.scheme is required and must be a string")
            }
            if (typeof identifier.value !== "string") {
                this.error(`${itemPath}.value`, "identifier.value is required and must be a string")
            }
        })
    }

    validateExtensions(value, path) {
        if (value === null) return
        if (!isPlainObject(value)) {
            this.error(path, "extensions must be an object or null")
        }
    }

    validateCommonFields(record, path, allowedFields) {
        for (const key of Object.keys(record)) {
            if (!allowedFields.has(key)) {
                this.error(`${path}.${key}`, `Unknown field "${key}"`)
            }
        }
        if (hasOwn(record, "provenance")) {
            this.validateProvenance(record.provenance, `${path}.provenance`)
        }
        if (hasOwn(record, "identifiers")) {
            this.validateIdentifiers(record.identifiers, `${path}.identifiers`)
        }
        if (hasOwn(record, "extensions")) {
            this.validateExtensions(record.extensions, `${path}.extensions`)
        }
    }

    validateRequiredString(record, field, path) {
        if (!hasOwn(record, field)) {
            this.error(`${path}.${field}`, `${field} is required`)
            return
        }
        if (typeof record[field] !== "string" || !record[field].trim()) {
            this.error(`${path}.${field}`, `${field} must be a non-empty string`)
        }
    }

    validateOptionalString(record, field, path) {
        if (!hasOwn(record, field)) return
        if (record[field] !== null && typeof record[field] !== "string") {
            this.error(`${path}.${field}`, `${field} must be a string or null`)
        }
    }

    validateOptionalInteger(record, field, path, { min = -1 } = {}) {
        if (!hasOwn(record, field)) return
        if (record[field] === null) return
        if (
            typeof record[field] !== "number"
            || !Number.isFinite(record[field])
            || !Number.isInteger(record[field])
            || record[field] < min
        ) {
            this.error(`${path}.${field}`, `${field} must be an integer${min !== -1 ? ` >= ${min}` : ""} or null`)
        }
    }

    validateOptionalNumber(record, field, path) {
        if (!hasOwn(record, field)) return
        if (record[field] === null) return
        if (typeof record[field] !== "number" || !Number.isFinite(record[field])) {
            this.error(`${path}.${field}`, `${field} must be a number or null`)
        }
    }

    validateRefValue(value, path) {
        if (typeof value === "string") {
            if (!value.trim()) {
                this.error(path, "reference id must not be empty")
            }
            return
        }
        if (!isPlainObject(value)) {
            this.error(path, "reference must be a record id string or a { ref, provenance } object")
            return
        }
        const allowed = new Set(["ref", "provenance"])
        for (const key of Object.keys(value)) {
            if (!allowed.has(key)) {
                this.error(`${path}.${key}`, `Unknown reference field "${key}"`)
            }
        }
        if (typeof value.ref !== "string" || !value.ref.trim()) {
            this.error(`${path}.ref`, "reference ref must be a non-empty string")
        }
        if (hasOwn(value, "provenance") && value.provenance !== null) {
            this.validateProvenance(value.provenance, `${path}.provenance`)
        }
    }

    validateOptionalRef(record, field, path) {
        if (!hasOwn(record, field)) return
        if (record[field] === null) return
        this.validateRefValue(record[field], `${path}.${field}`)
    }

    validateOptionalRefList(record, field, path) {
        if (!hasOwn(record, field)) return
        if (record[field] === null) return
        if (!Array.isArray(record[field])) {
            this.error(`${path}.${field}`, `${field} must be an array of references or null`)
            return
        }
        const seen = new Map()
        record[field].forEach((ref, index) => {
            const itemPath = `${path}.${field}[${index}]`
            this.validateRefValue(ref, itemPath)
            const id = refId(ref)
            if (id && seen.has(id)) {
                this.error(itemPath, `Duplicate reference "${id}" in ${field}`)
            } else if (id) {
                seen.set(id, index)
            }
        })
    }

    validateHeader(record, path, section) {
        if (!isPlainObject(record)) {
            this.error(path, "record must be an object")
            return null
        }
        const id = record.id
        let validId = false
        if (typeof id !== "string" || !id.trim()) {
            this.error(`${path}.id`, "id is required and must be a non-empty string")
        } else if (/\s/.test(id)) {
            this.error(`${path}.id`, "id must not contain whitespace")
        } else if (this.ids.has(id)) {
            this.error(`${path}.id`, `Duplicate record id "${id}" (first at ${this.ids.get(id)})`)
        } else {
            this.ids.set(id, path)
            validId = true
        }

        let kind = SECTION_KIND[section] || null
        if (section === "entities") {
            if (typeof record.kind !== "string" || !ENTITY_KINDS[record.kind]) {
                this.error(
                    `${path}.kind`,
                    `kind is required and must be one of ${ENTITY_KIND_ORDER.join(", ")}`,
                )
                kind = null
            } else {
                kind = record.kind
            }
        } else if (hasOwn(record, "kind") && record.kind !== kind) {
            this.error(`${path}.kind`, `kind must be "${kind}" for records in "${section}"`)
        }

        if (validId && kind) {
            this.recordsById.set(id, { section, kind, record, path })
        }
        return { id: validId ? id : null, kind }
    }

    registerNaturalKey(group, key, path, label) {
        const map = this.naturalKeys[group]
        if (map.has(key)) {
            this.error(path, `Duplicate ${label} "${key.split("\u0000").pop()}" (first at ${map.get(key)})`)
        } else {
            map.set(key, path)
        }
    }

    validateDomain(record, path, header) {
        const allowed = new Set(SECTION_FIELDS.domains)
        this.validateCommonFields(record, path, allowed)
        if (!hasOwn(record, "level")) {
            this.error(`${path}.level`, "level is required")
        } else if (!["main", "sub"].includes(record.level)) {
            this.error(`${path}.level`, 'level must be "main" or "sub"')
        }
        this.validateRequiredString(record, "name", path)
        this.validateOptionalString(record, "description", path)
        this.validateOptionalRef(record, "parent", path)

        if (record.level === "main" && hasOwn(record, "parent") && record.parent !== null) {
            this.error(`${path}.parent`, "main domain must not have a parent")
        }
        if (record.level === "sub" && (!hasOwn(record, "parent") || record.parent === null)) {
            this.error(`${path}.parent`, "sub domain requires a parent main domain")
        }
        if (header?.id && record.level && typeof record.name === "string" && record.name.trim()) {
            this.registerNaturalKey("domain", `${record.level}\u0000${record.name}`, path, "domain")
        }
    }

    validateEntity(record, path, header) {
        const kind = header?.kind
        let allowed
        if (kind) {
            allowed = new Set(entityFields(kind))
        } else {
            allowed = new Set(
                ENTITY_KIND_ORDER.flatMap(entityKind => entityFields(entityKind)),
            )
        }
        this.validateCommonFields(record, path, allowed)
        if (!kind) return

        this.validateRequiredString(record, "name", path)
        this.validateOptionalString(record, "description", path)
        this.validateOptionalRef(record, GENERAL_RELATION_SINGLE.field, path)
        for (const spec of GENERAL_RELATION_LISTS) {
            this.validateOptionalRefList(record, spec.field, path)
        }
        const metadata = ENTITY_KINDS[kind]
        if (kind === "improvement") {
            this.validateOptionalString(record, "metric", path)
            this.validateOptionalString(record, "metricResultString", path)
            this.validateOptionalNumber(record, "metricResultNumber", path)
        }
        for (const spec of metadata.relationSpecs) {
            if (spec.single) {
                this.validateOptionalRef(record, spec.field, path)
            } else {
                this.validateOptionalRefList(record, spec.field, path)
            }
        }

        if (typeof record.name === "string" && record.name.trim()) {
            this.registerNaturalKey("entity", `${kind}\u0000${record.name}`, path, "entity")
            const group = this.entityGroupsByName.get(record.name) || []
            group.push({ path, kind, record })
            this.entityGroupsByName.set(record.name, group)
        }
    }

    validateAuthor(record, path, header) {
        this.validateCommonFields(record, path, new Set(SECTION_FIELDS.authors))
        this.validateRequiredString(record, "name", path)
        this.validateOptionalRefList(record, "affiliations", path)
        if (header?.id && typeof record.name === "string" && record.name.trim()) {
            this.registerNaturalKey("author", record.name, path, "author")
        }
    }

    validateAffiliation(record, path, header) {
        this.validateCommonFields(record, path, new Set(SECTION_FIELDS.affiliations))
        this.validateRequiredString(record, "name", path)
        this.validateOptionalRef(record, "parent", path)
        if (header?.id && typeof record.name === "string" && record.name.trim()) {
            this.registerNaturalKey("affiliation", record.name, path, "affiliation")
        }
    }

    validateSignature(record, path) {
        this.validateCommonFields(record, path, new Set(SECTION_FIELDS.signatures))
        this.validateOptionalString(record, "name", path)
        this.validateOptionalRef(record, "author", path)
        this.validateOptionalRef(record, "affiliation", path)
        const hasAuthor = hasOwn(record, "author") && record.author !== null
        const hasName = typeof record.name === "string" && record.name.trim()
        if (!hasAuthor && !hasName) {
            this.error(path, "signature must provide author or name")
        }
    }

    validateArticle(record, path, header) {
        this.validateCommonFields(record, path, new Set(SECTION_FIELDS.articles))
        this.validateRequiredString(record, "title", path)
        if (hasOwn(record, "path") && record.path !== null && typeof record.path !== "string") {
            this.error(`${path}.path`, "path must be a string or null")
        }
        this.validateOptionalRefList(record, "profiles", path)
        this.validateOptionalRefList(record, "entityTags", path)
        this.validateOptionalRefList(record, "contributions", path)
        if (hasOwn(record, "primaryProfile")) {
            if (typeof record.primaryProfile !== "string" || !record.primaryProfile.trim()) {
                this.error(`${path}.primaryProfile`, "primaryProfile must be a non-empty profile record id")
            }
        }
        if (typeof record.title === "string" && record.title.trim()) {
            this.registerNaturalKey("article", record.title, path, "article title")
        }
    }

    validateProfile(record, path) {
        this.validateCommonFields(record, path, new Set(SECTION_FIELDS.profiles))
        for (const field of ["index", "title", "publication", "doi", "abstract"]) {
            this.validateOptionalString(record, field, path)
        }
        for (const field of ["year", "volume", "issue", "startPage", "endPage"]) {
            this.validateOptionalInteger(record, field, path)
        }
        this.validateOptionalRefList(record, "signatures", path)
        this.validateOptionalRefList(record, "citations", path)
    }

    validateSections(data) {
        for (const section of SECTIONS) {
            const value = data[section]
            if (value !== undefined && !Array.isArray(value)) {
                this.error(section, `${section} must be an array`)
                this.sections[section] = []
            } else {
                this.sections[section] = value || []
            }
        }

        for (const section of SECTIONS) {
            this.sections[section].forEach((record, index) => {
                const basePath = `${section}[${index}]`
                if (!isPlainObject(record)) {
                    this.error(basePath, "record must be an object")
                    return
                }
                const header = this.validateHeader(record, basePath, section)
                if (section === "domains") {
                    this.validateDomain(record, basePath, header)
                } else if (section === "entities") {
                    this.validateEntity(record, basePath, header)
                } else if (section === "authors") {
                    this.validateAuthor(record, basePath, header)
                } else if (section === "affiliations") {
                    this.validateAffiliation(record, basePath, header)
                } else if (section === "signatures") {
                    this.validateSignature(record, basePath)
                } else if (section === "articles") {
                    this.validateArticle(record, basePath, header)
                } else if (section === "profiles") {
                    this.validateProfile(record, basePath)
                }
            })
        }
    }

    target(ref, path, label, predicate) {
        const id = refId(ref)
        if (id === null) return null
        const target = this.recordsById.get(id)
        if (target) {
            if (!predicate(target)) {
                this.error(path, `Reference "${id}" must point to ${label}`)
                return null
            }
            return target
        }
        const libraryTarget = this.externalEnabled
            ? this.libraryTargets?.get(id) || null
            : null
        if (!libraryTarget) {
            this.error(
                path,
                this.externalEnabled
                    ? `Reference "${id}" does not match any record in this dataset or the existing library`
                    : `Reference "${id}" does not match any record in this dataset`,
            )
            return null
        }
        if (!predicate(libraryTarget)) {
            this.error(path, `Reference "${id}" must point to ${label}`)
            return null
        }
        return libraryTarget
    }

    checkSingleRef(record, field, path, label, predicate) {
        if (!hasOwn(record, field) || record[field] === null) return null
        return this.target(record[field], `${path}.${field}`, label, predicate)
    }

    checkRefList(record, field, path, label, predicate) {
        if (!hasOwn(record, field) || record[field] === null) return
        if (!Array.isArray(record[field])) return
        record[field].forEach((ref, index) => {
            this.target(ref, `${path}.${field}[${index}]`, label, predicate)
        })
    }

    validateReferences() {
        const isDomainLevel = level => target => target.section === "domains"
            && target.record.level === level
        const isEntity = target => target.section === "entities"
        const isEntityKind = kind => target => target.section === "entities"
            && target.kind === kind
        const isSection = section => target => target.section === section
        const isAuthor = isSection("authors")
        const isAffiliation = isSection("affiliations")
        const isProfile = isSection("profiles")
        const isSignature = isSection("signatures")

        this.sections.domains.forEach((record, index) => {
            if (!isPlainObject(record)) return
            const path = `domains[${index}]`
            if (record.level === "sub") {
                this.checkSingleRef(record, "parent", path, "a main domain", isDomainLevel("main"))
            }
        })

        // Entity records are processed by kind so index paths remain stable.
        this.sections.entities.forEach((record, index) => {
            const path = `entities[${index}]`
            if (!isPlainObject(record) || !ENTITY_KINDS[record.kind]) return
            this.checkSingleRef(record, "subject", path, "a sub-domain", isDomainLevel("sub"))
            for (const spec of GENERAL_RELATION_LISTS) {
                this.checkRefList(record, spec.field, path, "an entity record", isEntity)
            }
            for (const spec of ENTITY_KINDS[record.kind].relationSpecs) {
                const predicate = spec.target === "entity" ? isEntity : isEntityKind(spec.target)
                const label = spec.target === "entity" ? "an entity record" : `a ${spec.target} entity`
                if (spec.single) {
                    this.checkSingleRef(record, spec.field, path, label, predicate)
                } else {
                    this.checkRefList(record, spec.field, path, label, predicate)
                }
            }
        })

        this.sections.authors.forEach((record, index) => {
            if (!isPlainObject(record)) return
            const path = `authors[${index}]`
            this.checkRefList(record, "affiliations", path, "an affiliation record", isAffiliation)
        })

        this.sections.affiliations.forEach((record, index) => {
            if (!isPlainObject(record)) return
            const path = `affiliations[${index}]`
            this.checkSingleRef(record, "parent", path, "an affiliation record", isAffiliation)
        })

        this.sections.signatures.forEach((record, index) => {
            if (!isPlainObject(record)) return
            const path = `signatures[${index}]`
            this.checkSingleRef(record, "author", path, "an author record", isAuthor)
            this.checkSingleRef(record, "affiliation", path, "an affiliation record", isAffiliation)
        })

        this.sections.articles.forEach((record, index) => {
            if (!isPlainObject(record)) return
            const path = `articles[${index}]`
            this.checkRefList(record, "profiles", path, "a profile record", isProfile)
            this.checkRefList(record, "entityTags", path, "an entity record", isEntity)
            this.checkRefList(
                record,
                "contributions",
                path,
                "a contribution entity",
                isEntityKind("contribution"),
            )
            if (hasOwn(record, "primaryProfile") && record.primaryProfile !== null) {
                const profiles = hasOwn(record, "profiles") && Array.isArray(record.profiles)
                    ? record.profiles
                    : null
                if (!profiles) {
                    this.error(
                        `${path}.primaryProfile`,
                        "primaryProfile requires a profiles list on the same article",
                    )
                } else if (!profiles.map(ref => refId(ref)).includes(record.primaryProfile)) {
                    this.error(
                        `${path}.primaryProfile`,
                        "primaryProfile must be one of the article's profiles",
                    )
                }
                this.target(
                    record.primaryProfile,
                    `${path}.primaryProfile`,
                    "a profile record",
                    isProfile,
                )
            }
        })

        this.sections.profiles.forEach((record, index) => {
            if (!isPlainObject(record)) return
            const path = `profiles[${index}]`
            this.checkRefList(record, "signatures", path, "a signature record", isSignature)
            this.checkRefList(record, "citations", path, "a profile record", isProfile)
        })
    }

    validateEntityGeneralFields() {
        for (const [name, group] of this.entityGroupsByName) {
            if (group.length > 1) {
                this.warning(
                    group[0].path,
                    `Entity name "${name}" is used by ${group.length} records; they share one EvoEntity and their general fields (subject/aliases/parents/relations) must agree`,
                )
            }
            if (group.length < 2) continue

            const compareField = (field, normalize) => {
                let first = null
                for (const entry of group) {
                    if (!hasOwn(entry.record, field)) continue
                    const normalized = normalize(entry.record[field])
                    if (first === null) {
                        first = { value: normalized, path: entry.path, field }
                    } else if (normalized !== first.value) {
                        this.error(
                            `${entry.path}.${field}`,
                            `General field "${field}" conflicts with ${first.path}.${field} for shared entity "${name}"`,
                        )
                    }
                }
            }

            compareField(GENERAL_RELATION_SINGLE.field, value =>
                value === null || value === undefined ? "" : (refId(value) || "")
            )
            for (const spec of GENERAL_RELATION_LISTS) {
                compareField(spec.field, value => {
                    if (value === null || value === undefined) return ""
                    if (!Array.isArray(value)) return ""
                    return value
                        .map(ref => {
                            const target = this.recordsById.get(refId(ref))
                            const libraryTarget = !target && this.externalEnabled
                                ? this.libraryTargets?.get(refId(ref))
                                : null
                            return target?.record?.name
                                || libraryTarget?.record?.name
                                || refId(ref)
                                || ""
                        })
                        .sort()
                        .join("\u0000")
                })
            }
        }
    }

    validateAffiliationCycles() {
        const parentById = new Map()
        const pathById = new Map()
        this.sections.affiliations.forEach((record, index) => {
            if (!isPlainObject(record) || typeof record.id !== "string") return
            pathById.set(record.id, `affiliations[${index}]`)
            if (!hasOwn(record, "parent") || record.parent === null) return
            const parentId = refId(record.parent)
            if (parentId) parentById.set(record.id, parentId)
        })

        const visited = new Map()
        for (const id of parentById.keys()) {
            if (visited.get(id) === "done") continue
            const chain = []
            let current = id
            while (current && parentById.has(current)) {
                if (visited.get(current) === "visiting") {
                    this.error(
                        pathById.get(current) || "affiliations",
                        "Affiliation hierarchy contains a cycle",
                    )
                    break
                }
                if (visited.get(current) === "done") break
                visited.set(current, "visiting")
                chain.push(current)
                current = parentById.get(current)
            }
            for (const visitedId of chain) visited.set(visitedId, "done")
        }
    }

    validateSignatureDuplicates() {
        const seen = new Map()
        this.sections.signatures.forEach((record, index) => {
            if (!isPlainObject(record)) return
            const authorId = refId(record.author)
            if (!authorId) return
            const authorTarget = this.recordsById.get(authorId)
                || (this.externalEnabled ? this.libraryTargets?.get(authorId) : null)
            const authorName = authorTarget?.record?.name
            const name = typeof record.name === "string" && record.name.trim()
                ? record.name
                : authorName
            if (!name) return
            const affiliationId = refId(record.affiliation) || ""
            const key = `${authorId}\u0000${name}\u0000${affiliationId}`
            const path = `signatures[${index}]`
            if (seen.has(key)) {
                this.warning(
                    path,
                    `Duplicate signature identity (same author, name and affiliation) as ${seen.get(key)}; both map to one reusable signature`,
                )
            } else {
                seen.set(key, path)
            }
        })
    }

    run(data) {
        if (!isPlainObject(data)) {
            this.error("$", "Dataset root must be an object")
            throw new DatasetError(this.errors, this.warnings)
        }
        this.validateEnvelope(data)
        this.validateSections(data)
        this.validateReferences()
        this.validateEntityGeneralFields()
        this.validateAffiliationCycles()
        this.validateSignatureDuplicates()
        if (this.errors.length > 0) {
            throw new DatasetError(this.errors, this.warnings)
        }
        return {
            data,
            sections: this.sections,
            recordsById: this.recordsById,
            warnings: this.warnings,
            entityGroupsByName: this.entityGroupsByName,
        }
    }
}

function validateDataset(data, { dbStateVersion, libraryTargets = null } = {}) {
    return new DatasetValidator(dbStateVersion, { libraryTargets }).run(data)
}

module.exports = {
    DatasetError,
    parseDatasetText,
    validateDataset,
}
