# Kotomiref Dataset v2.0 (external API reference)

JSON is canonical; YAML is an equivalent serialization. Export an existing
library or sample through the API to see complete real records:

```bash
curl -H "Authorization: Bearer $KOTOMIREF_API_TOKEN" \
  "http://127.0.0.1:38471/api/v1/library/export?format=json"
```

## Envelope

```json
{
  "format": "kotomiref.dataset",
  "formatVersion": "2.0",
  "stateVersion": "<current library stateVersion>",
  "id": "external-batch-1",
  "createdAt": "2026-01-01T00:00:00Z",
  "producer": { "name": "my-agent", "version": "1.0.0" },
  "description": "optional",
  "domains": [],
  "entities": [],
  "authors": [],
  "affiliations": [],
  "signatures": [],
  "articles": [],
  "profiles": []
}
```

`stateVersion` must match the current library; get it from
`get_library_stats` or export.

## Records and references

All records have a unique `id` and a `kind`:

- domains: `kind: "domain"`, `level: "main" | "sub"`, `name`, optional
  `description`; sub-domains have `parent`.
- entities: `kind: "object" | "algorithm" | "problem" | "definition" |
  "improvement" | "contribution" | "entity"`, `name`, optional `description`,
  `subject` (a **sub-domain**), plus kind-specific relation lists
  (`aliases`, `parents`, `relations`, `targets`, `expectations`,
  `transformations`, `origins`, `advances`, `problemDomains`, `refines`,
  `scenarios`, `metric`, `metricResultString`, `metricResultNumber`).
- authors: `kind: "author"`, `name`, `affiliations` (refs).
- affiliations: `kind: "affiliation"`, `name`, optional `parent` (ref).
- signatures: `kind: "signature"`, `name`, `author` (ref), `affiliation` (ref).
- articles: `kind: "article"`, `title`, optional `path` (http(s) URL only for
  new/changed values), `primaryProfile` (ref), `profiles` (refs),
  `entityTags` (refs), `contributions` (refs).
- profiles: `kind: "profile"`, `title`, optional `index`, `publication`, `year`,
  `volume`, `issue`, `startPage`, `endPage`, `doi`, `abstract`,
  `signatures` (refs), `citations` (refs; each may be `{ "ref": "...",
  "provenance": {...} }`).

A reference is an id string, or an object with `ref` and optional `provenance`.
For example:

```json
{
  "id": "article:follow-up",
  "kind": "article",
  "title": "A Follow-up Paper",
  "primaryProfile": "profile:follow-up",
  "profiles": ["profile:follow-up"],
  "entityTags": ["object:transformer"],
  "contributions": []
}
```

## Merge semantics

- Records with an existing id update that library record; new ids create new
  records.
- A record may reference an existing library id without redefining it. A file
  record always wins over a library object with the same id.
- Omitted scalar fields keep the current value (for single-record updates); an
  array field replaces the current list with the provided list. Use `[]` to
  clear a relation list.
- Profiles use their persistent `profileId` as `id`; citations point at other
  profile ids and may create cited profiles when they are included in the same
  dataset or already exist in the library.
- Creating profiles that cite brand-new external profiles and creating
  articles that own brand-new profiles is easiest in one dataset where all
  referenced records are present or already exist.
- Local article paths cannot be set through the external API. Existing local
  paths may be repeated unchanged. Use http(s) URLs for new work.

## Provenance

Records and relation refs may carry:

```json
{
  "provenance": {
    "source": { "kind": "article", "id": "profile:source", "title": "...", "url": "..." },
    "locator": "Section 3.2, p. 4",
    "quote": "...",
    "confidence": 0.8,
    "review": "draft",
    "generatedBy": { "name": "external-ai", "version": "1.0" },
    "generatedAt": "2026-01-01T00:00:00Z"
  }
}
```

Mark AI-generated data as `review: "draft"` unless the user has reviewed it.

## Validation and import

Call `validate_dataset` (or REST `POST /datasets/validate`) first. It never
writes and reports `errors[].path`, `errors[].message`, warnings and a
create/update summary. Fix errors and validate again. Then call
`import_dataset` (or REST `POST /datasets/import`) if `Allow merge import` is
enabled. `replace` is not supported by the external API.

For the full in-app specification, use *Import/Export → Format & LLM* or
`GET /api/v1/library/export` and the API's OpenAPI document.
