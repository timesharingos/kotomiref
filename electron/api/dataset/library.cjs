const { SECTIONS } = require("./common.cjs")
const { exportDataset } = require("./export.cjs")

/**
 * Build a map of current library record ids to the nodes/records they
 * represent. The ids are the exact ids the exporter would emit, so they match
 * a library export/catalog copied moments earlier.
 */
function buildLibraryTargets(db) {
    const { data, index } = exportDataset(db)
    const indexBySection = new Map()
    for (const item of index) {
        if (!indexBySection.has(item.section)) indexBySection.set(item.section, new Map())
        indexBySection.get(item.section).set(item.recordId, item)
    }

    const targets = new Map()
    for (const section of SECTIONS) {
        const sectionIndex = indexBySection.get(section) || new Map()
        for (const record of data[section] || []) {
            const info = sectionIndex.get(record.id)
            if (!info) continue
            targets.set(record.id, {
                recordId: record.id,
                section,
                kind: info.kind,
                nodeId: info.nodeId,
                evoNodeId: info.evoNodeId || null,
                record,
                external: true,
                path: null,
            })
        }
    }
    return targets
}

function compactProfile(record) {
    const item = { id: record.id }
    if (record.title) item.title = record.title
    if (record.publication) item.publication = record.publication
    if (record.year !== undefined && record.year !== null) item.year = record.year
    if (record.doi) item.doi = record.doi
    return item
}

/**
 * A compact catalog intended for LLM context: ids plus just enough display
 * information to choose existing objects for merge-mode references.
 */
function buildCatalogFromExportData(data) {
    const catalog = {
        format: "kotomiref.library-catalog",
        formatVersion: "1.0",
        stateVersion: data.stateVersion,
        description: "Existing library objects. In a merge-mode dataset, reference these ids directly without repeating the records. Replace mode still requires closed references.",
        domains: (data.domains || []).map(record => ({
            id: record.id,
            level: record.level,
            name: record.name,
        })),
        entities: (data.entities || []).map(record => ({
            id: record.id,
            kind: record.kind,
            name: record.name,
        })),
        authors: (data.authors || []).map(record => ({ id: record.id, name: record.name })),
        affiliations: (data.affiliations || []).map(record => ({ id: record.id, name: record.name })),
        signatures: (data.signatures || []).map(record => ({ id: record.id, name: record.name })),
        articles: (data.articles || []).map(record => ({ id: record.id, title: record.title })),
        profiles: (data.profiles || []).map(compactProfile),
    }
    const counts = {
        domains: catalog.domains.length,
        entities: catalog.entities.length,
        authors: catalog.authors.length,
        affiliations: catalog.affiliations.length,
        signatures: catalog.signatures.length,
        articles: catalog.articles.length,
        profiles: catalog.profiles.length,
    }
    return {
        data: catalog,
        text: `${JSON.stringify(catalog, null, 2)}\n`,
        counts,
        stateVersion: data.stateVersion,
    }
}

function buildLibraryCatalog(db) {
    const { data } = exportDataset(db)
    return buildCatalogFromExportData(data)
}

module.exports = {
    buildLibraryTargets,
    buildLibraryCatalog,
    buildCatalogFromExportData,
}
