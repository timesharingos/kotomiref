export type DatasetTab = 'export' | 'import' | 'ai' | 'guide'
export type DatasetFormat = 'json' | 'yaml'
export type ImportMode = 'merge' | 'replace'

export const SECTION_ORDER = [
  'domains',
  'entities',
  'authors',
  'affiliations',
  'signatures',
  'articles',
  'profiles'
] as const

export const SECTION_LABELS: Record<string, string> = {
  domains: 'Domains',
  entities: 'Entities',
  authors: 'Authors',
  affiliations: 'Affiliations',
  signatures: 'Signatures',
  articles: 'Articles',
  profiles: 'Profiles'
}

export const FORMAT_ESSENTIALS = [
  'The canonical format is JSON; YAML is an equivalent human-friendly serialization. Import auto-detects both, and export can produce either.',
  'One object is defined once. Profiles are top-level records; each profile owns its citation list and its ordered signature list.',
  'References use record ids. In merge mode they may resolve to records in the file or to existing library objects by a catalog/export id; replace mode requires references to stay inside the file. A profile record id is its persistent profileId.',
  'Articles list their self profiles in order; primaryProfile must be one of those profiles. External cited works are still profile records, just without a self article.',
  'Merge upserts records by stable id / natural key and keeps data not mentioned in the file. Replace clears knowledge data first and restores the file snapshot.',
  'Incremental research can add a new article/profile that cites existing library profiles or tags existing entities without repeating those records; only new or changed records need to be in the merge file.',
  'Every record may carry provenance, identifiers and extensions. These AI4S fields are persisted in sidecar tables and survive export/import.'
]

export const FIELD_HINTS = [
  {
    section: 'domains',
    fields: 'id, kind="domain", level="main"|"sub", name, description?, parent?',
    note: 'A sub-domain must point to a main domain. Main domains have no parent.'
  },
  {
    section: 'entities',
    fields: 'id, kind, name, description?, subject?, aliases?, parents?, relations?, type-specific fields',
    note: 'Kinds: object, algorithm, improvement, contribution, problem, definition, entity. Type-specific: algorithm targets/expectations/transformations; improvement metric/metricResultString/metricResultNumber/origins/advances; contribution improvements/algorithms/objects/solutionTo; problem problemDomains/evolution; definition refines/scenarios/evolution. "entity" is only for a shared EvoEntity without a concrete typed record.'
  },
  {
    section: 'authors / affiliations',
    fields: 'author: name, affiliations?; affiliation: name, parent?',
    note: 'Affiliations can form a hierarchy.'
  },
  {
    section: 'signatures',
    fields: 'id, name, author?, affiliation?',
    note: 'Signatures are reusable author-affiliation pairs. A profile references them in order.'
  },
  {
    section: 'articles',
    fields: 'id, title, path?, primaryProfile?, profiles?, entityTags?, contributions?',
    note: 'profiles is the ordered list of self profiles. primaryProfile must be one of them when present.'
  },
  {
    section: 'profiles',
    fields: 'id (persistent profileId), title?, index?, publication?, year?, volume?, issue?, startPage?, endPage?, doi?, abstract?, signatures?, citations?',
    note: 'Do not add a separate profileId field. citations target profile records, including external profiles.'
  },
  {
    section: 'references (merge vs replace)',
    fields: 'file record id | library catalog/export id',
    note: 'In merge mode a reference may point to a record in the file or to an existing library object by its catalog id. In replace mode every reference must resolve inside the file. Referenced library objects are not redefined; include a record to update it.'
  },
  {
    section: 'common',
    fields: 'provenance?, identifiers?, extensions?',
    note: 'provenance fields: source{kind,id?,title?,url?}, locator?, quote?, generatedBy{name,version?,model?,runId?}, generatedAt?, confidence?, review? ("draft"|"reviewed"|"rejected"). A relation can be written as {"ref": id, "provenance": {...}}.'
  }
]

export function buildLlmPrompt(stateVersion: string): string {
  return `You are preparing a Kotomiref dataset for batch import. Return ONLY one valid JSON object. Do not use markdown fences and do not add commentary.

Envelope:
{
  "format": "kotomiref.dataset",
  "formatVersion": "2.0",
  "stateVersion": "${stateVersion}",
  "id": "optional batch id",
  "createdAt": "optional ISO-8601 timestamp",
  "producer": { "name": "required if producer is present", "version": "...", "model": "...", "runId": "..." },
  "description": "optional",
  "domains": [], "entities": [], "authors": [], "affiliations": [], "signatures": [], "articles": [], "profiles": []
}

Hard rules:
1. Every record has a globally unique string id without whitespace. A profile's id is its persistent profileId; do not add a separate profileId field.
2. Every reference is a record id string. It must resolve to a record in THIS SAME FILE, or - in merge mode only - to an existing library object whose id appears in the supplied library catalog. In replace mode every reference must resolve inside the file. Do not invent ids. A file record takes precedence over a library record with the same id.
3. Use only the fields listed below for each record type. Unknown fields are rejected. Common optional fields on every record: "provenance" (object), "identifiers" (array), "extensions" (object).
4. Referenced records must have compatible kinds. solutionTo -> definition; problem evolution -> problem; definition evolution -> definition; definition refines -> problem; contribution improvements/algorithms/objects -> the matching kind; other entity relations accept any entity record.
5. All sections are optional; omit a section or field you do not need. The import UI chooses merge or replace. Merge upserts matching records, preserves database data not mentioned in the file, and may reference existing library objects by catalog id. Replace clears knowledge data first and requires closed references.
6. JSON numbers must be JSON numbers (not strings). Dates and IDs are strings. Do not use null unless clearing an optional field or relation; prefer omitting absent fields.

Incremental (merge) references:
- A merge file may reference existing library profiles, entities, domains, authors, affiliations and signatures by their catalog ids without repeating their records. Use this to add a new article/profile that cites existing works or tags existing entities.
- If you need to change an existing object's own fields or replace one of its relation lists, include a record for it with its catalog id (or a new id plus a natural-key match). Included records are updated. Merely referencing an object does not update it.
- For an article's self profiles, "profiles" lists profile ids in order and "primaryProfile" must be one of them; these may be existing profile ids in merge mode.
- If a library catalog is supplied, use its ids exactly and never reference a library object that is not in it. If no catalog is supplied, use only file-local references.

Record schemas:
- domains: id, kind="domain", level="main"|"sub", name, description?, parent?. A sub-domain must point to a main domain record; main domains must not have a parent.
- entities: id, kind, name, description?, subject? (sub-domain id), aliases?, parents?, relations? (entity ids). "kind" is required.
  * object: common fields only.
  * algorithm: + targets?, expectations?, transformations? (entity ids).
  * improvement: + metric?, metricResultString?, metricResultNumber? (number), origins?, advances? (entity ids).
  * contribution: + improvements? (improvement ids), algorithms? (algorithm ids), objects? (object ids), solutionTo? (definition id).
  * problem: + problemDomains? (entity ids), evolution? (problem ids).
  * definition: + refines? (problem ids), scenarios? (entity ids), evolution? (definition ids).
  * entity: use ONLY for a shared EvoEntity that has no concrete typed record. It may have name, description, subject, aliases, parents, relations.
  Records with the same "name" but different kinds share one EvoEntity; their subject/aliases/parents/relations must agree.
- authors: id, kind="author", name, affiliations? (affiliation ids).
- affiliations: id, kind="affiliation", name, parent? (affiliation id).
- signatures: id, kind="signature", name, author? (author id), affiliation? (affiliation id). Signatures are reusable; profiles reference them by id.
- articles: id, kind="article", title, path?, primaryProfile?, profiles? (ordered self-profile ids), entityTags? (entity ids), contributions? (contribution ids). primaryProfile must be one of profiles.
- profiles: id (persistent profileId), kind="profile", title?, index?, publication?, year?, volume?, issue?, startPage?, endPage?, doi?, abstract?, signatures? (ordered signature ids), citations? (ordered profile ids).
  Every profile, including a cited work that is not in the library, is a profile record in the profiles section. A profile can be listed in an article's profiles (self) and also cited by other profiles.

Relations and evidence:
- Each profile owns its own citations list. Each article lists its own self profiles. Both lists are ordered; signatures are ordered. Other relation lists are unordered.
- A relation field item can be a plain id string, or {"ref": "<id>", "provenance": { ... }} to attach evidence to that specific relation.
- provenance object fields: source{kind, id?, title?, url?}, locator?, quote?, generatedBy{name, version?, model?, runId?}, generatedAt?, confidence? (0-1), review? ("draft"|"reviewed"|"rejected"). Unknown provenance fields are rejected.
- identifiers: array of objects with scheme and value (extra keys allowed), e.g. [{"scheme":"doi","value":"10.1000/example"}].
- extensions: any JSON object.

When adding a new article that cites existing library work in merge mode, reference those existing profile ids directly; include only new records, or records you intend to update.`
}

export function buildLlmPromptWithExample(stateVersion: string, exampleJson: string): string {
  return `${buildLlmPrompt(stateVersion)}

Example valid dataset (follow this shape and semantics):
${exampleJson}`
}

export function buildIncrementalPrompt(stateVersion: string, catalogText: string): string {
  return `${buildLlmPrompt(stateVersion)}

Existing library catalog (reference these ids in merge mode; do not repeat these objects unless you intend to update them):
${catalogText}`
}
