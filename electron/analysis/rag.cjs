const crypto = require("node:crypto")
const fsp = require("node:fs/promises")
const path = require("node:path")
const { embedTexts: defaultEmbedTexts } = require("./embeddings.cjs")

const DEFAULT_CHUNK_SIZE = 1400
const DEFAULT_CHUNK_OVERLAP = 220
const DEFAULT_MAX_FULL_TEXT_CHARS = 200000
const DEFAULT_EVIDENCE_LIMIT = 12
const DEFAULT_EMBEDDING_CANDIDATES = 80
const SMALL_CORPUS_EMBEDDING_LIMIT = 240
const DEFAULT_REMOTE_BUDGET = 8
const REMOTE_TTL_MS = 24 * 60 * 60 * 1000
const REMOTE_ERROR_TTL_MS = 60 * 60 * 1000
const MAX_WARNINGS = 8
const STOPWORDS = new Set([
    "a", "an", "and", "are", "as", "at", "be", "been", "by", "can", "do", "does",
    "for", "from", "has", "have", "how", "in", "into", "is", "it", "its", "of",
    "on", "or", "our", "that", "the", "their", "this", "to", "was", "we", "were",
    "what", "when", "where", "which", "who", "why", "with", "would",
])

function sha1(value) {
    return crypto.createHash("sha1").update(String(value)).digest("hex")
}

function sha256(value) {
    return crypto.createHash("sha256").update(String(value)).digest("hex")
}

function unique(values) {
    return [...new Set(values)]
}

function truncate(value, limit) {
    const text = String(value ?? "")
    return text.length > limit ? text.slice(0, limit) : text
}

function refId(value) {
    if (typeof value === "string") return value
    if (value && typeof value === "object" && typeof value.ref === "string") return value.ref
    return null
}

function refs(value) {
    if (value === null || value === undefined) return []
    return (Array.isArray(value) ? value : [value]).map(refId).filter(Boolean)
}

function tokenize(text) {
    const normalized = String(text ?? "").normalize("NFKC").toLowerCase()
    const tokens = []
    for (const match of normalized.matchAll(/[a-z0-9]+(?:[._-][a-z0-9]+)*/g)) {
        let token = match[0]
        if (token.length > 4 && token.endsWith("s") && !token.endsWith("ss")) token = token.slice(0, -1)
        if (!STOPWORDS.has(token)) tokens.push(token)
    }
    for (const match of normalized.matchAll(/[\u3400-\u9fff]+/g)) {
        const run = match[0]
        if (run.length === 1) {
            tokens.push(run)
        } else {
            for (let index = 0; index < run.length - 1; index += 1) {
                tokens.push(run.slice(index, index + 2))
            }
        }
    }
    return tokens
}

function chunkText(text, chunkSize = DEFAULT_CHUNK_SIZE, overlap = DEFAULT_CHUNK_OVERLAP) {
    const clean = String(text ?? "").replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim()
    if (!clean) return []
    if (clean.length <= chunkSize) return [{ text: clean, start: 0, end: clean.length }]
    const chunks = []
    let start = 0
    while (start < clean.length) {
        let end = Math.min(clean.length, start + chunkSize)
        if (end < clean.length) {
            const minimum = start + Math.floor(chunkSize * 0.55)
            const window = clean.slice(minimum, end)
            let boundary = -1
            const patterns = ["\n\n", "\n", ". ", "。", "! ", "? ", "; "]
            for (const pattern of patterns) {
                const found = window.lastIndexOf(pattern)
                if (found >= 0) boundary = Math.max(boundary, found + pattern.length)
            }
            if (boundary > 0) end = minimum + boundary
        }
        const piece = clean.slice(start, end).trim()
        if (piece) chunks.push({ text: piece, start, end })
        if (end >= clean.length) break
        const next = end - overlap
        start = next > start ? next : end
    }
    return chunks
}

function cosineSimilarity(left, right) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length || left.length === 0) return 0
    let dot = 0
    let leftNorm = 0
    let rightNorm = 0
    for (let index = 0; index < left.length; index += 1) {
        dot += left[index] * right[index]
        leftNorm += left[index] * left[index]
        rightNorm += right[index] * right[index]
    }
    if (leftNorm === 0 || rightNorm === 0) return 0
    return dot / (Math.sqrt(leftNorm) * Math.sqrt(rightNorm))
}

async function mapLimit(items, limit, task) {
    const results = new Array(items.length)
    let next = 0
    async function worker() {
        while (true) {
            const index = next
            next += 1
            if (index >= items.length) return
            results[index] = await task(items[index], index)
        }
    }
    const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, () => worker())
    await Promise.all(workers)
    return results
}

function createRagEngine({
    cacheDir,
    resolveSource,
    extractFile,
    fetchUrl = null,
    embeddingConfigProvider = null,
    embedTexts = defaultEmbedTexts,
    chunkSize = DEFAULT_CHUNK_SIZE,
    chunkOverlap = DEFAULT_CHUNK_OVERLAP,
    maxFullTextChars = DEFAULT_MAX_FULL_TEXT_CHARS,
    remoteBudget = DEFAULT_REMOTE_BUDGET,
    evidenceLimit = DEFAULT_EVIDENCE_LIMIT,
    embeddingCandidates = DEFAULT_EMBEDDING_CANDIDATES,
    now = () => Date.now(),
    logger = null,
} = {}) {
    if (!cacheDir) throw new Error("cacheDir is required")
    const extractDir = path.join(cacheDir, "extract")
    const embeddingsDir = path.join(cacheDir, "embeddings")
    const extractionCache = new Map()
    const vectorCache = new Map()
    let cacheReady = null

    async function ensureCacheDirs() {
        if (!cacheReady) {
            cacheReady = Promise.all([
                fsp.mkdir(extractDir, { recursive: true }),
                fsp.mkdir(embeddingsDir, { recursive: true }),
            ]).catch(error => {
                cacheReady = null
                throw error
            })
        }
        return cacheReady
    }

    async function readJson(filePath, fallback) {
        try {
            return JSON.parse(await fsp.readFile(filePath, "utf-8"))
        } catch {
            return fallback
        }
    }

    async function writeJsonAtomic(filePath, value) {
        const temp = `${filePath}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`
        await fsp.writeFile(temp, JSON.stringify(value), "utf-8")
        await fsp.rename(temp, filePath)
    }

    async function readExtraction(articleId) {
        if (extractionCache.has(articleId)) return extractionCache.get(articleId)
        await ensureCacheDirs()
        const filePath = path.join(extractDir, `${sha1(articleId)}.json`)
        const value = await readJson(filePath, null)
        extractionCache.set(articleId, value)
        return value
    }

    async function writeExtraction(articleId, value) {
        extractionCache.set(articleId, value)
        try {
            await ensureCacheDirs()
            await writeJsonAtomic(path.join(extractDir, `${sha1(articleId)}.json`), value)
        } catch (error) {
            logger?.warn?.("[analysis] failed to write extraction cache", error)
        }
    }

    async function readVectorCache(cacheKey) {
        if (vectorCache.has(cacheKey)) return vectorCache.get(cacheKey)
        await ensureCacheDirs()
        const filePath = path.join(embeddingsDir, `${sha1(cacheKey)}.json`)
        const parsed = await readJson(filePath, null)
        const map = new Map()
        if (parsed && typeof parsed === "object") {
            for (const [key, value] of Object.entries(parsed)) {
                if (Array.isArray(value)) map.set(key, value)
            }
        }
        vectorCache.set(cacheKey, map)
        return map
    }

    async function writeVectorCache(cacheKey, map) {
        vectorCache.set(cacheKey, map)
        try {
            await ensureCacheDirs()
            const object = {}
            for (const [key, value] of map.entries()) object[key] = value
            await writeJsonAtomic(path.join(embeddingsDir, `${sha1(cacheKey)}.json`), object)
        } catch (error) {
            logger?.warn?.("[analysis] failed to write embedding cache", error)
        }
    }

    function articleProfiles(snapshot) {
        const profiles = new Map()
        const articles = Array.isArray(snapshot?.articles) ? snapshot.articles : []
        const allProfiles = new Map((Array.isArray(snapshot?.profiles) ? snapshot.profiles : []).map(profile => [profile.id, profile]))
        for (const article of articles) {
            const ids = refs(article.profiles)
            const primary = refId(article.primaryProfile)
            if (primary && !ids.includes(primary)) ids.push(primary)
            profiles.set(article.id, ids.map(id => allProfiles.get(id)).filter(Boolean))
        }
        return { profiles, allProfiles }
    }

    function buildEntityDocument(record, labelById) {
        const lines = [`${record.kind || "entity"}: ${record.name || record.id}`]
        if (record.description) lines.push(`Description: ${record.description}`)
        const subject = refId(record.subject)
        if (subject) lines.push(`Domain: ${labelById.get(subject) || subject}`)
        for (const field of ["aliases", "parents", "relations", "targets", "expectations", "transformations", "origins", "advances", "improvements", "algorithms", "objects", "problemDomains", "refines", "scenarios", "evolution"]) {
            const targets = refs(record[field])
            if (targets.length > 0) {
                lines.push(`${field}: ${targets.map(id => labelById.get(id) || id).join(", ")}`)
            }
        }
        const solution = refId(record.solutionTo)
        if (solution) lines.push(`solutionTo: ${labelById.get(solution) || solution}`)
        if (record.metric) lines.push(`Metric: ${record.metric}`)
        if (record.metricResultString) lines.push(`Metric result: ${record.metricResultString}`)
        if (record.metricResultNumber !== undefined && record.metricResultNumber !== null) {
            lines.push(`Metric value: ${record.metricResultNumber}`)
        }
        return lines.join("\n")
    }

    function buildBaseDocuments(snapshot) {
        const labelById = new Map()
        const allLists = ["domains", "entities", "authors", "affiliations", "signatures", "articles", "profiles"]
        for (const section of allLists) {
            for (const record of snapshot?.[section] || []) {
                if (!record?.id) continue
                const label = record.name || record.title || record.id
                labelById.set(record.id, label)
            }
        }
        const { profiles: profilesByArticle, allProfiles } = articleProfiles(snapshot)
        const docs = []
        const articleByProfile = new Map()
        for (const [articleId, profiles] of profilesByArticle.entries()) {
            for (const profile of profiles) articleByProfile.set(profile.id, articleId)
        }
        for (const article of snapshot?.articles || []) {
            if (!article?.id) continue
            const profiles = profilesByArticle.get(article.id) || []
            const primary = profiles[0] || null
            const abstractParts = profiles.map(profile => profile.abstract).filter(Boolean)
            const entityLabels = refs(article.entityTags).map(id => labelById.get(id) || id)
            const contributionLabels = refs(article.contributions).map(id => labelById.get(id) || id)
            const lines = [`Title: ${article.title || article.id}`]
            if (primary?.year) lines.push(`Year: ${primary.year}`)
            if (primary?.publication) lines.push(`Venue: ${primary.publication}`)
            for (const profile of profiles) {
                const meta = [profile.publication, profile.year, profile.doi].filter(Boolean).join(" · ")
                if (meta) lines.push(`Profile ${profile.id}: ${meta}`)
                if (profile.abstract) lines.push(`Abstract (${profile.id}): ${profile.abstract}`)
            }
            if (entityLabels.length > 0) lines.push(`Entities: ${entityLabels.join(", ")}`)
            if (contributionLabels.length > 0) lines.push(`Contributions: ${contributionLabels.join(", ")}`)
            docs.push({
                id: `article:${article.id}#summary`,
                sourceId: article.id,
                articleId: article.id,
                section: "articles",
                kind: "article_summary",
                title: article.title || article.id,
                text: truncate(lines.join("\n"), 5000),
                locator: "article metadata and abstracts",
                year: primary?.year || null,
                publication: primary?.publication || null,
            })
            for (const profile of profiles) {
                const profileLines = [`Title: ${profile.title || profile.id}`]
                if (profile.publication) profileLines.push(`Venue: ${profile.publication}`)
                if (profile.year) profileLines.push(`Year: ${profile.year}`)
                if (profile.doi) profileLines.push(`DOI: ${profile.doi}`)
                if (profile.abstract) profileLines.push(`Abstract: ${profile.abstract}`)
                const authorLabels = refs(profile.signatures).map(id => labelById.get(id) || id)
                if (authorLabels.length > 0) profileLines.push(`Authors: ${authorLabels.join(", ")}`)
                docs.push({
                    id: `profile:${profile.id}#abstract`,
                    sourceId: profile.id,
                    articleId: article.id,
                    section: "profiles",
                    kind: "profile_abstract",
                    title: profile.title || profile.id,
                    text: truncate(profileLines.join("\n"), 3500),
                    locator: "profile abstract and metadata",
                    year: profile.year || null,
                    publication: profile.publication || null,
                })
            }
        }
        for (const record of snapshot?.entities || []) {
            if (!record?.id) continue
            docs.push({
                id: `entity:${record.id}#record`,
                sourceId: record.id,
                articleId: null,
                section: "entities",
                kind: "entity_record",
                title: record.name || record.id,
                text: truncate(buildEntityDocument(record, labelById), 2500),
                locator: "entity record",
            })
        }
        for (const domain of snapshot?.domains || []) {
            if (!domain?.id) continue
            const lines = [`Domain: ${domain.name || domain.id}`]
            if (domain.description) lines.push(`Description: ${domain.description}`)
            if (domain.level) lines.push(`Level: ${domain.level}`)
            const parent = refId(domain.parent)
            if (parent) lines.push(`Parent: ${labelById.get(parent) || parent}`)
            docs.push({
                id: `domain:${domain.id}#record`,
                sourceId: domain.id,
                articleId: null,
                section: "domains",
                kind: "domain_record",
                title: domain.name || domain.id,
                text: lines.join("\n"),
                locator: "domain record",
            })
        }
        for (const author of snapshot?.authors || []) {
            if (!author?.id) continue
            const lines = [`Author: ${author.name || author.id}`]
            const affiliations = refs(author.affiliations).map(id => labelById.get(id) || id)
            if (affiliations.length > 0) lines.push(`Affiliations: ${affiliations.join(", ")}`)
            docs.push({
                id: `author:${author.id}#record`,
                sourceId: author.id,
                articleId: null,
                section: "authors",
                kind: "author_record",
                title: author.name || author.id,
                text: lines.join("\n"),
                locator: "author record",
            })
        }
        for (const signature of snapshot?.signatures || []) {
            if (!signature?.id) continue
            const lines = [`Signature: ${signature.name || signature.id}`]
            const author = refId(signature.author)
            if (author) lines.push(`Author: ${labelById.get(author) || author}`)
            const affiliation = refId(signature.affiliation)
            if (affiliation) lines.push(`Affiliation: ${labelById.get(affiliation) || affiliation}`)
            docs.push({
                id: `signature:${signature.id}#record`,
                sourceId: signature.id,
                articleId: null,
                section: "signatures",
                kind: "signature_record",
                title: signature.name || signature.id,
                text: lines.join("\n"),
                locator: "signature record",
            })
        }
        for (const affiliation of snapshot?.affiliations || []) {
            if (!affiliation?.id) continue
            const lines = [`Affiliation: ${affiliation.name || affiliation.id}`]
            const parent = refId(affiliation.parent)
            if (parent) lines.push(`Parent: ${labelById.get(parent) || parent}`)
            docs.push({
                id: `affiliation:${affiliation.id}#record`,
                sourceId: affiliation.id,
                articleId: null,
                section: "affiliations",
                kind: "affiliation_record",
                title: affiliation.name || affiliation.id,
                text: lines.join("\n"),
                locator: "affiliation record",
            })
        }
        return { docs, labelById, profilesByArticle, allProfiles, articleByProfile }
    }

    async function extractArticleFullText(article, { cache, budget }) {
        if (!article?.path || typeof resolveSource !== "function") return { entry: null, warning: null }
        let source = null
        try {
            source = await resolveSource(article)
        } catch (error) {
            return { entry: null, warning: `Could not resolve full text for "${article.title || article.id}": ${error.message}` }
        }
        if (!source) return { entry: null, warning: null }
        const cached = await readExtraction(article.id)
        const stamp = source.stamp || source.value
        if (source.type === "file") {
            if (cached && cached.sourceType === "file" && cached.stamp === stamp) {
                return { entry: cached, warning: cached.warning || null, cached: true }
            }
            if (typeof extractFile !== "function") return { entry: null, warning: null }
            try {
                const extracted = await extractFile(source.value, { maxChars: maxFullTextChars })
                const entry = {
                    articleId: article.id,
                    sourceType: "file",
                    sourceValue: source.value,
                    stamp,
                    format: extracted.format || "text",
                    text: String(extracted.text || ""),
                    truncated: !!extracted.truncated,
                    warning: null,
                    updatedAt: new Date(now()).toISOString(),
                }
                await writeExtraction(article.id, entry)
                return { entry, warning: null, cached: false }
            } catch (error) {
                const entry = {
                    articleId: article.id,
                    sourceType: "file",
                    sourceValue: source.value,
                    stamp,
                    format: "error",
                    text: "",
                    truncated: false,
                    warning: `Full text extraction failed: ${error.message}`,
                    updatedAt: new Date(now()).toISOString(),
                }
                await writeExtraction(article.id, entry)
                return { entry, warning: `"${article.title || article.id}": ${entry.warning}`, cached: false }
            }
        }
        if (source.type === "url") {
            const current = now()
            const cachedAt = cached ? Date.parse(cached.fetchedAt || cached.updatedAt || "") : NaN
            const ttl = cached?.warning ? REMOTE_ERROR_TTL_MS : REMOTE_TTL_MS
            if (cached && cached.sourceType === "url" && cached.sourceValue === source.value
                && Number.isFinite(cachedAt) && current - cachedAt < ttl) {
                return { entry: cached, warning: cached.warning || null, cached: true }
            }
            if (typeof fetchUrl !== "function") return { entry: null, warning: null }
            if (budget.remaining <= 0) {
                budget.skipped += 1
                return { entry: null, warning: null }
            }
            budget.remaining -= 1
            budget.fetched += 1
            try {
                const fetched = await fetchUrl(source.value, { maxChars: maxFullTextChars })
                const entry = {
                    articleId: article.id,
                    sourceType: "url",
                    sourceValue: source.value,
                    format: "url",
                    text: String(fetched.text || ""),
                    truncated: !!fetched.truncated,
                    warning: null,
                    fetchedAt: new Date(now()).toISOString(),
                    updatedAt: new Date(now()).toISOString(),
                }
                await writeExtraction(article.id, entry)
                return { entry, warning: null, cached: false }
            } catch (error) {
                const entry = {
                    articleId: article.id,
                    sourceType: "url",
                    sourceValue: source.value,
                    format: "error",
                    text: "",
                    truncated: false,
                    warning: `URL full text fetch failed: ${error.message}`,
                    fetchedAt: new Date(now()).toISOString(),
                    updatedAt: new Date(now()).toISOString(),
                }
                await writeExtraction(article.id, entry)
                return { entry, warning: `"${article.title || article.id}": ${entry.warning}`, cached: false }
            }
        }
        return { entry: null, warning: null }
    }

    async function buildCorpus(snapshot, { focusArticles = new Set() } = {}) {
        const base = buildBaseDocuments(snapshot)
        const docs = [...base.docs]
        const warnings = []
        const articles = Array.isArray(snapshot?.articles) ? snapshot.articles : []
        const ordered = [...articles].sort((left, right) => {
            const leftFocus = focusArticles.has(left.id) ? 0 : 1
            const rightFocus = focusArticles.has(right.id) ? 0 : 1
            return leftFocus - rightFocus
        })
        const budget = { remaining: Math.max(0, remoteBudget), fetched: 0, skipped: 0 }
        let fullTextArticles = 0
        let chunks = 0
        let extractionHits = 0
        const extractions = await mapLimit(ordered, 4, async (article) => {
            const result = await extractArticleFullText(article, { budget })
            return { article, ...result }
        })
        for (const { article, entry, warning, cached } of extractions) {
            if (warning) warnings.push(warning)
            if (!entry || !entry.text) continue
            fullTextArticles += 1
            if (cached) extractionHits += 1
            const pieces = chunkText(entry.text, chunkSize, chunkOverlap)
            for (let index = 0; index < pieces.length; index += 1) {
                const piece = pieces[index]
                docs.push({
                    id: `article:${article.id}#text:${index + 1}`,
                    sourceId: article.id,
                    articleId: article.id,
                    section: "articles",
                    kind: "article_text",
                    title: article.title || article.id,
                    text: piece.text,
                    locator: `full-text chunk ${index + 1}/${pieces.length} (chars ${piece.start + 1}–${piece.end})`,
                })
                chunks += 1
            }
        }
        if (budget.skipped > 0) {
            warnings.push(`${budget.skipped} URL article(s) were not fetched for full text this run; their metadata/abstracts were used.`)
        }
        const articleByProfile = base.articleByProfile
        return {
            docs,
            warnings: unique(warnings).slice(0, MAX_WARNINGS),
            stats: {
                articles: articles.length,
                fullTextArticles,
                chunks,
                documents: docs.length,
                extractionHits,
                remoteFetched: budget.fetched,
                remoteSkipped: budget.skipped,
            },
            articleByProfile,
            labelById: base.labelById,
        }
    }

    function scoreLexical(docs, queryTerms) {
        const terms = unique(queryTerms)
        if (terms.length === 0) return { scores: new Array(docs.length).fill(0), matchedTerms: 0 }
        const docTokens = docs.map(doc => tokenize(`${doc.title} ${doc.title} ${doc.text}`))
        const docFrequencies = new Map()
        const lengths = []
        let totalLength = 0
        for (const tokens of docTokens) {
            lengths.push(tokens.length)
            totalLength += tokens.length
            for (const token of new Set(tokens)) docFrequencies.set(token, (docFrequencies.get(token) || 0) + 1)
        }
        const averageLength = docTokens.length > 0 ? totalLength / docTokens.length : 1
        const k1 = 1.5
        const b = 0.75
        const relevantTerms = terms.filter(term => docFrequencies.has(term))
        const scores = docTokens.map((tokens) => {
            if (tokens.length === 0) return 0
            const frequencies = new Map()
            for (const token of tokens) frequencies.set(token, (frequencies.get(token) || 0) + 1)
            let score = 0
            for (const term of relevantTerms) {
                const tf = frequencies.get(term) || 0
                if (tf === 0) continue
                const df = docFrequencies.get(term) || 0
                const idf = Math.log(1 + (docs.length - df + 0.5) / (df + 0.5))
                score += idf * ((tf * (k1 + 1)) / (tf + k1 * (1 - b + b * (tokens.length / averageLength))))
            }
            return score
        })
        return { scores, matchedTerms: relevantTerms.length }
    }

    function corpusFocusSets(snapshot, focusIds, focusArticles) {
        const focus = new Set(focusIds || [])
        const focusArticlesSet = new Set(focusArticles || [])
        const articleByProfile = new Map()
        for (const article of snapshot?.articles || []) {
            const profileIds = refs(article.profiles)
            const primary = refId(article.primaryProfile)
            if (primary && !profileIds.includes(primary)) profileIds.push(primary)
            for (const profileId of profileIds) articleByProfile.set(profileId, article.id)
        }
        return { focus, focusArticlesSet, articleByProfile }
    }

    function baseGraphBoost(doc, { focus, focusArticlesSet, articleByProfile }) {
        let boost = 0
        if (focus.has(doc.sourceId)) boost += 2.5
        const articleId = doc.articleId || (doc.section === "articles" ? doc.sourceId : null) || articleByProfile.get(doc.sourceId)
        if (articleId && (focusArticlesSet.has(articleId) || focus.has(articleId))) boost += 1.2
        return boost
    }

    async function embeddingVectorMap(config) {
        const cacheKey = `${config.model}|${config.baseUrl}`
        return { cacheKey, map: await readVectorCache(cacheKey) }
    }

    async function runEmbeddingRerank(docs, base, { query, queryParts, config, warnings }) {
        if (!config?.model || !config?.baseUrl || typeof embedTexts !== "function") {
            return { used: false, candidates: 0, scores: null, warning: null }
        }
        const queryText = truncate([query, ...(queryParts || [])].filter(Boolean).join("\n"), 2000)
        if (!queryText.trim()) return { used: false, candidates: 0, scores: null, warning: null }
        let candidates = docs.map((doc, index) => ({ doc, index, score: base[index] }))
        const allSmall = docs.length <= SMALL_CORPUS_EMBEDDING_LIMIT
        if (!allSmall) {
            candidates = candidates
                .filter(item => item.score > 0)
                .sort((left, right) => right.score - left.score)
                .slice(0, embeddingCandidates)
        }
        if (candidates.length === 0) return { used: false, candidates: 0, scores: null, warning: null }
        const vectorMapInfo = await embeddingVectorMap(config)
        const vectorMap = vectorMapInfo.map
        const texts = candidates.map(item => truncate(`${item.doc.title}\n${item.doc.text}`, 4000))
        const queryHash = sha256(queryText)
        const missing = []
        const missingKeys = new Set()
        const ensureMissing = (hash, text) => {
            if (vectorMap.has(hash) || missingKeys.has(hash)) return
            missingKeys.add(hash)
            missing.push({ hash, text })
        }
        ensureMissing(queryHash, queryText)
        for (let index = 0; index < candidates.length; index += 1) {
            ensureMissing(sha256(texts[index]), texts[index])
        }
        try {
            if (missing.length > 0) {
                const vectors = await embedTexts({
                    baseUrl: config.baseUrl,
                    apiKey: config.apiKey || "",
                    model: config.model,
                    inputs: missing.map(item => item.text),
                })
                if (!Array.isArray(vectors) || vectors.length !== missing.length) {
                    throw new Error("Embedding client returned an unexpected number of vectors")
                }
                missing.forEach((item, index) => vectorMap.set(item.hash, vectors[index]))
                await writeVectorCache(vectorMapInfo.cacheKey, vectorMap)
            }
        } catch (error) {
            warnings.push(`Embedding rerank failed; hybrid retrieval was used instead (${error.message}).`)
            return { used: false, candidates: 0, scores: null, warning: error.message }
        }
        const queryVector = vectorMap.get(queryHash)
        if (!queryVector) {
            warnings.push("Embedding rerank skipped because the query embedding was unavailable.")
            return { used: false, candidates: 0, scores: null, warning: "query embedding unavailable" }
        }
        const similarities = new Map()
        for (let index = 0; index < candidates.length; index += 1) {
            const vector = vectorMap.get(sha256(texts[index]))
            if (!vector) continue
            similarities.set(candidates[index].index, cosineSimilarity(queryVector, vector))
        }
        return { used: true, candidates: candidates.length, scores: similarities, warning: null }
    }

    async function retrieveEvidence({
        snapshot,
        query = "",
        queryParts = [],
        focusIds = [],
        focusArticles = [],
        limit = evidenceLimit,
    } = {}) {
        const warnings = []
        const focus = corpusFocusSets(snapshot, focusIds, focusArticles)
        const corpus = await buildCorpus(snapshot, { focusArticles: focus.focusArticlesSet })
        warnings.push(...corpus.warnings)
        const queryText = [query, ...(queryParts || [])].filter(Boolean).join("\n")
        const queryTerms = unique(tokenize(queryText))
        const { scores: lexicalScores, matchedTerms } = scoreLexical(corpus.docs, queryTerms)
        const graphBoosts = corpus.docs.map(doc => baseGraphBoost(doc, focus))
        // Prefer actual passages over summary/metadata duplicates when both are
        // relevant; full text is the primary RAG evidence.
        const kindBoosts = corpus.docs.map(doc => doc.kind === "article_text" ? 0.8 : 0)
        const base = corpus.docs.map((doc, index) => lexicalScores[index] + graphBoosts[index] + kindBoosts[index])
        let embedding = { used: false, candidates: 0, scores: null, warning: null }
        let embeddingConfig = null
        try {
            embeddingConfig = typeof embeddingConfigProvider === "function" ? await embeddingConfigProvider() : null
        } catch (error) {
            warnings.push(`Embedding configuration is unavailable (${error.message}).`)
        }
        if (embeddingConfig?.model && embeddingConfig?.baseUrl) {
            embedding = await runEmbeddingRerank(corpus.docs, base, {
                query: queryText,
                queryParts: [],
                config: embeddingConfig,
                warnings,
            })
        }
        const ranked = corpus.docs.map((doc, index) => {
            const boost = base[index]
            const similarity = embedding.scores ? (embedding.scores.get(index) ?? 0) : null
            const vectorBoost = embedding.used && similarity !== null ? Math.max(0, similarity) * 4 : 0
            const score = boost + vectorBoost
            const reasons = []
            if (lexicalScores[index] > 0) reasons.push("keyword")
            if (graphBoosts[index] > 0) reasons.push("graph-focus")
            if (kindBoosts[index] > 0) reasons.push("full-text")
            if (embedding.used && similarity !== null) reasons.push(`embedding ${similarity.toFixed(3)}`)
            const keep = lexicalScores[index] > 0 || boost > 0 || (embedding.used && similarity !== null && similarity >= 0.22)
            return { doc, index, score, reasons, keep }
        }).filter(item => item.keep)
        ranked.sort((left, right) => right.score - left.score || left.doc.id.localeCompare(right.doc.id))
        const perSource = new Map()
        const selected = []
        for (const item of ranked) {
            const count = perSource.get(item.doc.sourceId) || 0
            if (count >= 2) continue
            perSource.set(item.doc.sourceId, count + 1)
            selected.push(item)
            if (selected.length >= Math.max(1, Math.min(30, Number(limit) || evidenceLimit))) break
        }
        const evidence = selected.map((item, index) => ({
            id: `E${index + 1}`,
            sourceId: item.doc.sourceId,
            ...(item.doc.articleId ? { articleId: item.doc.articleId } : {}),
            section: item.doc.section,
            kind: item.doc.kind,
            title: item.doc.title,
            locator: item.doc.locator,
            score: Number(item.score.toFixed(3)),
            reasons: item.reasons,
            ...(item.doc.year ? { year: item.doc.year } : {}),
            ...(item.doc.publication ? { publication: item.doc.publication } : {}),
            text: item.doc.text,
        }))
        const retrieval = {
            strategy: embedding.used ? "hybrid+embedding-rerank" : "hybrid",
            embeddingModel: embeddingConfig?.model || null,
            embeddingUsed: embedding.used,
            embeddingCandidates: embedding.candidates,
            queryTerms: queryTerms.slice(0, 40),
            matchedTerms,
            corpus: {
                documents: corpus.docs.length,
                articles: corpus.stats.articles,
                fullTextArticles: corpus.stats.fullTextArticles,
                chunks: corpus.stats.chunks,
                extractionCacheHits: corpus.stats.extractionHits,
                remoteFetched: corpus.stats.remoteFetched,
                remoteSkipped: corpus.stats.remoteSkipped,
            },
            evidenceCount: evidence.length,
        }
        return { evidence, retrieval, warnings: unique(warnings).slice(0, MAX_WARNINGS) }
    }

    return {
        cacheDir,
        buildBaseDocuments,
        buildCorpus,
        chunkText,
        tokenize,
        scoreLexical,
        retrieveEvidence,
    }
}

module.exports = {
    createRagEngine,
    chunkText,
    tokenize,
    cosineSimilarity,
    DEFAULT_CHUNK_SIZE,
    DEFAULT_CHUNK_OVERLAP,
    DEFAULT_MAX_FULL_TEXT_CHARS,
    DEFAULT_EVIDENCE_LIMIT,
    DEFAULT_EMBEDDING_CANDIDATES,
    DEFAULT_REMOTE_BUDGET,
}
