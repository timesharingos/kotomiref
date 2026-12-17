[![Test and Build](https://github.com/timesharingos/kotomiref/actions/workflows/testandbuild.yml/badge.svg)](https://github.com/timesharingos/kotomiref/actions/workflows/testandbuild.yml)

# Welcome to Kotomiref
## What's this?
It is a entity-oriented, semantic, and lightweight literature management system, which helps users to discover the evolvement of a method, the aspects of a problem, and the solutions to a specific scenario.

This project originates from my urgent requirements of managing literatures when researching. The literatures relate to each other through reference, but the research objects connot be revealed by only the references. I have tried other products, such as famous Endnote, Obsidian, or online database, but none of them is suitable for me. So, this project is developed, aiming to the first-class entities, light-weight, and inferential capability. Tailoring the SGP framework, the project extends the traditional "tag-based" literature into "semantic-tag-based" literature. The primary objective of this project is to re-construct the keypoint of the literatures, so that 90% of queries can be resolved without referring back to the original literature after a one-time ingestion process.

## Related products
- Endnote
- Obsidian
- AMiner(which is the most similar)

# Quick Start

## Step1: Add domain
1. Switch to *Entity*, select *Domain*.
2. Adding *Domain* and *Subdomain*.

Note: The main domain is used to describe the category, such as NLP、CV and so on. The subdomain is used to describe a specific interest, such as LLM、compiler security, and so on.

## Step2: Define the problem
1. Select *Tech Entity*, check the *Problem* or *Scenario*.
2. Adding proper entities.

Note: The problem is used to describe a *chanllege*, and the scenario is used to describe an *aspect*.

## Step3: Add proper entity
check other items in the *Tech entity*, and add proper entity.

- Reseach Object: the "primitive" of a research, such as a data structure, a model layer, and so on.
- Algorithm: As the name suggests, transform the input into the output.
- Improvement: As the name suggests, improve an object and advance.
- Contribution: A complete summary of a design, including proposing objects, algorithms, or improvments. A contribution is the solution to a scenario.

## Step5: Add signatures
Switch to the *Signature*, and add proper authors and corresponding affiliations.

## Step6: Add article
Switch to the *Article*, follow the wizard to adding articles. The *Profiles* step records the article's own versions or database records (one profile is marked primary); the *Citations* step edits each profile's citation list. A citation can reuse an existing profile from the library or add an external work that is not in the library yet.

## Step7: Exploring the entities.

> Prelude: Make sure you have added enough articles, so that at least one improvement is present.

1. Switch to the *Search*, select the *Entity Improvement Path*.
2. Select one entity to search.
3. The improvement path of this entity is present.

## Step8: Explore citation statistics
Switch to *Citations* to inspect citation counts at article, profile, signature and author level.

## Step9: Import / export a dataset
Switch to *Import/Export*. The *Export* tab produces a full-library snapshot as JSON or YAML. The *Import* tab accepts a file or pasted text, validates it against the current database without writing, shows a create/update preview, and then applies it. For incremental research, a merge file may reference existing library records by their catalog/export id, so new articles can cite existing profiles without repeating them. The *Format & LLM* tab contains the copyable LLM prompt, the existing-library catalog, a complete example, and a field reference.

## Step10: Let an AI agent draft an incremental import
Configure *Settings → LLM Provider (AI Ingest)* with an OpenAI-compatible base URL, a tool-calling model and an optional API key. Then open *Import/Export → AI Ingest*: describe the task, paste source material or attach local PDFs/text files, and run the agent. The agent can inspect the current library with read-only tools, read existing library articles, fetch public URLs/DOIs, validate its own candidate and submit it for review. It never writes to the database. Edit the candidate JSON, then use *Send to Import* for the normal validation/preview/confirmation flow.

## Step11: Connect external AI clients
Enable *Settings → External AI API*. The app then exposes an opt-in HTTP server (off by default, `127.0.0.1:38471`) with plain REST, MCP Streamable HTTP at `/mcp`, and an Agent Skill for Claude Code, Codex CLI and Gemini CLI. External AI brings its own model; it does not use the built-in LLM provider. Every request requires the Bearer token shown in Settings. Write access is off by default and controlled by independent switches: *Allow merge import*, *Allow record CRUD*, and *Allow deletes*. The Settings group also provides copyable MCP configurations, skill installation instructions, a skill bundle download, REST/OpenAPI links, and recent API activity; see the “External AI API” section below.

# Testing

- `npm test` runs the backend Jest tests, including SQLite schema upgrades, the database `stateversion`, dataset tools, the LLM agent loop, and the external AI API (config/token storage, REST/MCP server, record CRUD, skills, integration snippets and audit logs). It sets `NODE_OPTIONS=--experimental-vm-modules` because PDF text extraction dynamically imports the ESM build of `pdfjs-dist`.
- `npm run test:e2e` builds the renderer and runs the Electron end-to-end test with Playwright. It launches the app against an isolated temporary `userData` directory and database, so it does not touch your real data.
- `npm run test:all` runs both suites.

The Electron E2E test needs a display (use `xvfb-run` on Linux) and a `better-sqlite3` build compatible with Electron. For isolated test runs, set `KOTOMIREF_USER_DATA` (Electron userData directory) and `KOTOMIREF_DB_PATH` (SQLite database path).

# Data model migrations

The database stores its data model version in the `meta` table (`stateversion`) and its applied-migration ledger in `schema_migration`. On database open, `electron/db/sqlite/init.cjs` runs `runMigrations()`:

- a missing or older `stateversion` runs all pending migrations up to `0.2.0-20261216`;
- a database already stamped with the target version but missing a migration ledger entry is repaired by running the unrecorded migration;
- a database newer than the app is rejected.

The `0.2.0-20261216` migration adds the stable Reference profile id (`refProfileId`), canonicalizes reusable Signature nodes, and moves citations into `ProfileCitation` relations (citing profile → cited profile). Legacy `ArticleRefEntry` relations with role `cited` are converted into `ProfileCitation` relations from the article's primary self profile; `ArticleRefEntry` now links an article to its own profiles (`refEntryRole = self`). A later step creates the dataset sidecar tables `node_meta`, `rel_meta` and `dataset_identity`. Migration code and tests live under `electron/db/sqlite/`.

## Profiles, signatures and citations

- An article (work) has one or more **profiles**. A profile is a `Reference` node and may be a self profile of an article or an external profile that is only cited.
- A **signature** is an author–affiliation pair. Signatures are reused across profiles.
- Citations are **profile → profile** relations: every profile owns its own citation list. When a citation targets a work already in the library, the existing profile is reused; otherwise a new external profile is created.
- Citation statistics are derived from these relations:
  - profile `citedByCount`: distinct citing works that cite the profile;
  - article `citedByCount`: distinct citing works citing any of its self profiles;
  - signature `profileWeightedCitedBy` (sum over its profiles) and `dedupCitedBy` (distinct citing works);
  - author `citedByCount`: sum of article counts over works where the author appears through signatures.

The Electron E2E suite covers migration scenarios, profile/signature creation and reuse, per-profile citation entry/update, citation aggregation, the *Citations* page, dataset export/import through the *Import/Export* page (including an incremental merge that cites existing library profiles, entities, contributions and signatures), the AI Ingest flow against a mock OpenAI-compatible provider (tool loop, live trace, validation retry, human edit and confirmed import), and the external AI API (Settings enablement, REST reads/writes, MCP tools, Skill/OpenAPI, write-switch gating, token rotation, audit activity and auto-start after relaunch).

## Dataset import/export format (LLM / AI4S)

The dataset format is a normalized, self-contained description of the current knowledge model. JSON is canonical (`*.kref.json`); YAML is an equivalent human-friendly serialization (`*.kref.yaml` / `*.kref.yml`). Both are parsed by the same validator and exporter. The in-app *Format & LLM* tab shows the live schema, a complete example, and a prompt synchronized with the current `stateVersion`.

Top-level sections are `domains`, `entities`, `authors`, `affiliations`, `signatures`, `articles` and `profiles`, wrapped in an envelope with `format: "kotomiref.dataset"`, `formatVersion: "2.0"` and `stateVersion`.

- Records are defined once and referenced by their `id`. In `merge` mode a reference may resolve to a record in the file or to an existing library object by its catalog/export id; in `replace` mode every reference must resolve inside the file. A file record always wins over a library object with the same id. A profile record's `id` is its persistent `profileId`.
- An article lists its self profiles in order and selects one `primaryProfile`; each profile owns its ordered `signatures` and `citations`. External cited works are still profile records, just not listed in any article's `profiles`.
- All six entity kinds and their relations are represented. General `EvoEntity` fields (`subject`, `aliases`, `parents`, `relations`) are shared by records with the same name; `kind: "entity"` represents an `EvoEntity` that has no concrete typed record.
- Every record can carry `provenance` (source, locator, quote, confidence, review status, generatedBy), `identifiers` and `extensions`; relation fields can use `{ "ref": "...", "provenance": {...} }` for per-relation evidence. This metadata is stored in sidecar tables and survives export/import.
- `merge` upserts by stable record id or natural key (name / title / profileId), updating only fields and relation lists present in the file and keeping database data not mentioned. It also resolves references to existing library objects (profiles, entities, domains, authors, affiliations, signatures) by catalog/export id; referenced objects are not redefined, so an incremental file only needs the new or changed records. `replace` first clears knowledge data and then restores the file snapshot, with closed references. Both run a side-effect-free validation/preview first; replace additionally requires confirmation.
- `dataset_identity` maps file record ids to database nodes for stable re-imports; names, titles and profileIds provide natural-key fallbacks.
- *Format & LLM → Existing library catalog* lists the current export ids for every object and provides a *Copy Incremental Prompt* action (instructions + catalog) for LLM-driven incremental work.

The complete format specification and an example are maintained in `docs/dataset-format.md` and rendered in the application under *Import/Export → Format & LLM*. The format supersedes the earlier proposal in `docs/import-format-proposal.md`.

## AI Ingest agent

The AI Ingest tab is an optional, human-reviewed agentic workflow built on the same dataset format:

- **Provider**: OpenAI-compatible `/chat/completions` with tool/function calling, configured in *Settings → LLM Provider (AI Ingest)* (base URL, model, optional API key, max agent rounds). The API key is encrypted with Electron `safeStorage` in the main process and is never returned to the renderer or included in dataset exports. If OS encryption is unavailable the key is kept in memory for that session only.
- **Inputs**: a task, pasted source material, up to 8 local PDF/TXT/Markdown/DOCX/HTML attachments, and public URLs/DOIs mentioned in the task. The agent can also read existing library records and existing library article files through tools.
- **Read-only library tools**: `get_library_catalog`, `search_library`, `get_library_records`, `read_library_article`; source readers: `fetch_url`, plus attachment extraction; self-check tools: `validate_dataset` and `submit_dataset`.
- **Safety**: the agent has no write tools. `validate_dataset` is a dry run; `submit_dataset` only returns a candidate. Public URL fetching blocks localhost/private addresses and redirects to them (best effort). Web pages, PDFs and pasted text are treated as untrusted content. Nothing enters the library until the user edits the candidate, sends it to *Import*, previews it and confirms the import.
- **Review flow**: the AI tab shows the live tool trace and a validation retry; a successful candidate is editable JSON. *Send to Import* switches to the existing Import tab with merge mode preselected, where validation, preview and confirmation apply.
- **Limits**: one agent run at a time; runs are single-run (no interactive multi-turn refinement); leaving the Import/Export page cancels an active run; PDF/HTML reading is text extraction, not layout/OCR; URL fetching may fail on paywalled or JavaScript-heavy publisher pages; very long inputs are truncated for the prompt. An agent run needs a model that supports tool/function calling.

LLM provider settings and the encrypted key live in the Electron `userData` directory (`llm-config.json`, `llm-key.bin`) separately from the knowledge database; they are not part of a dataset export. Full implementation notes, tool descriptions and security boundaries are in `docs/ai-ingest.md`.

## External AI API (REST · MCP · Agent Skills)

The external API is an optional, main-process HTTP server for other AI clients. It is disabled by default, binds to `127.0.0.1:38471` by default, and is available only while the Kotomiref desktop app is running. It reuses the same library, dataset validator and transactions as the rest of the app; external AI brings its own model and does not consume the built-in LLM provider configuration.

- **Transport and auth**: plain HTTP; no CORS and no TLS. Every REST, MCP, OpenAPI, skill and health request requires `Authorization: Bearer <token>`. The token is generated automatically, can be regenerated in Settings, is encrypted with Electron `safeStorage` (`extapi-token.bin`), and is only held in memory for the session when OS encryption is unavailable. Binding to `0.0.0.0` or a LAN interface exposes plain-HTTP traffic and the token; the Settings page warns about this. Use only a trusted network.
- **Interfaces**:
  - REST under `/api/v1` with an OpenAPI 3.1 document at `/api/v1/openapi.json` and library read/search/export/stats, source fetch/extract, dataset validate/import, single-record CRUD and MCP endpoints.
  - MCP Streamable HTTP at `/mcp` (official `@modelcontextprotocol/server` SDK), serving both 2025-era stateless clients and the 2026-07-28 revision. Tools: `get_library_catalog`, `search_library`, `get_library_records`, `read_library_article`, `fetch_url`, `extract_source`, `get_library_stats`, `export_dataset`, `validate_dataset`, `import_dataset`, `list_records`, `create_record`, `update_record`, `delete_record`.
  - Agent Skill files in `skills/kotomiref/` (`SKILL.md` plus REST, dataset-format and example references), served at `GET /api/v1/skill`. Settings can copy the config/install instructions or download a skill zip; MCP is the primary path and REST is the fallback.
- **Write model**: reads and `validate_dataset` are always available. `import_dataset` / REST import is merge-only and requires *Allow merge import*. Single-record create/update (all seven model sections) requires *Allow record CRUD*; DELETE also requires *Allow deletes*. `replace` is not offered through the external API. Profiles and signatures still referenced by other records are rejected on delete instead of being force-deleted. Local article paths cannot be created or changed through the API; existing local paths may round-trip, and new/changed paths must be `http(s)` URLs. External writes reuse dataset validation, sidecar metadata/provenance and existing IPC CRUD handlers where applicable.
- **Sources**: `fetch_url` uses the same SSRF-protected reader as AI Ingest (localhost/private addresses and redirects blocked, Crossref fallback for DOIs). File upload/extraction accepts PDF, TXT/Markdown, DOCX and HTML via multipart, raw body or JSON base64; files are temporary and never saved to the library.
- **Audit**: requests and MCP tool calls are written as JSONL to `userData/extapi-audit.log` without tokens or request bodies; the Settings page shows recent activity and can open the log file.
- **Persistence/scope**: server settings live in `userData/extapi-config.json`; the token and audit log live beside it. They are not part of dataset exports or the current data backup/restore. The server stops when the app exits and restarts on launch when enabled (after the database is initialized).
- **Limits**: no replace mode, no browser/CORS access, no TLS, no stdio or legacy SSE MCP transport, no background/tray service, and no arbitrary local-file access. See `docs/external-api.md` for implementation notes and `skills/kotomiref/SKILL.md` for the agent-facing workflow.
