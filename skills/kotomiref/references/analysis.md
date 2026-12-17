# Analysis, RAG evidence and saved reports

Kotomiref exposes a read-only analysis/RAG layer next to the library API. It
does **not** call an LLM itself: it returns deterministic findings, an optional
knowledge graph, ranked evidence and a Markdown context block so your model can
do the synthesis. RAG runs are never saved automatically; save a final report
explicitly when the user wants it kept.

## Modes

List current modes with `GET /api/v1/analysis/modes` or MCP
`list_analysis_modes`. Mode ids are stable; camelCase aliases such as
`problemLandscape` are also accepted by `run_analysis`/`POST /analysis/run`.

| Mode | Subject | What it returns |
| --- | --- | --- |
| `problem_evolution` | problem id | Outgoing problem evolution chain. |
| `definition_evolution` | definition id | Outgoing definition evolution chain. |
| `entity_improvement_path` | entity id | Upstream improvements/origins that led to the entity. |
| `problem_definitions_and_solutions` | problem id | Definitions refining the problem and contributions solving them. |
| `one_hop_neighbors` | any record id | Direct relations around a record. |
| `problem_landscape` | problem id | Definitions, solutions/contributions, improvements, algorithms, objects, articles, unsolved definitions and related citation evidence. |
| `entity_lineage` | entity id | Full upstream + downstream improvement lineage, contributions, linked entities, articles and timeline. |
| `domain_overview` | domain id (main or sub) | Descendant domains, entity distribution by kind, articles, authors, venues, citations and coverage gaps. |
| `citation_context` | article or profile id | Library citing/cited works, co-citation, bibliographic coupling, shared entities and article citation counts. |
| `research_gaps` | optional domain id | Unsolved definitions, problems without definitions, improvements missing origins/advances, contributions without articles and uncovered entities. Omit subject for the whole library. |
| `author_expertise` | author or signature id | Works/profiles, recurring entities, problems/definitions, collaborators, venues, years and citation summary. |
| `evidence_search` | none (question required) | Pure RAG evidence retrieval for a question. |

Entity ids include `object:…`, `algorithm:…`, `improvement:…`, `contribution:…`,
`problem:…`, `definition:…` and abstract `entity:…` records. Use the exact ids
returned by the library endpoints or analysis modes; do not invent them.

## Running an analysis

MCP: `run_analysis({ mode, subject?, question?, evidenceLimit? })`

REST: `POST /api/v1/analysis/run` with the same JSON body.

```bash
curl -s -X POST "$KOTOMIREF_API_URL/api/v1/analysis/run" \
  -H "Authorization: Bearer $KOTOMIREF_API_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "mode": "problem_landscape",
    "subject": "problem:long-context",
    "question": "What solutions address long-context attention, and what remains open?",
    "evidenceLimit": 12
  }'
```

`evidenceLimit` is 1–30 (default 12). `question` is required only for
`evidence_search`; for other modes it guides RAG evidence retrieval and is
optional.

### Response shape

- `ok`, `mode`, `label`, `group`, `description`, `supportsGraph`
- `subject`: resolved subject `{ id, label, type, section, description? }` or
  `null`
- `graph`: `{ nodes: [{ id, label, type, section, kind?, description? }], edges:
  [{ from, to, type }] }` or `null` (not every analysis mode has a graph; graphs
  may be truncated, see `stats.graphTruncated`/`warnings`)
- `findings`: deterministic observations `{ id, category, title, detail,
  severity, recordIds? }`. Treat them as library-derived leads, not proof.
- `evidence`: ranked items `{ id: "E1", sourceId, articleId?, section, kind,
  title, locator, score, reasons, year?, publication?, text }`
- `stats`: mode-specific counters plus `graphNodes`, `graphEdges`,
  `graphTruncated`, `evidenceCount`
- `retrieval`: `{ strategy, embeddingModel, embeddingUsed,
  embeddingCandidates, queryTerms, matchedTerms, corpus, evidenceCount }`
- `context`: a Markdown block with findings, graph summary, evidence quotes and
  usage instructions; ready to put in an LLM prompt.
- `warnings`: extraction/embedding/truncation warnings.

Evidence ids are local to one response (`E1`, `E2`, …). When making claims,
cite the ids you used (for example `[E1]`). Do not cite evidence that is absent
or invent quotes; say when the evidence is thin.

## RAG evidence

MCP: `retrieve_evidence({ query, subject?, limit? })`

REST: `POST /api/v1/analysis/evidence` with `{ query, subject?, limit? }`.

The evidence corpus includes:

- article metadata and profile abstracts;
- locally available full text (PDF/TXT/Markdown/DOCX/HTML) split into chunks;
- URL article full text when fetchable/cached (bounded per run; failures and
  skipped URLs appear in `warnings`/`retrieval.corpus`);
- entity, domain, author, signature and affiliation records;
- graph focus boosts from the subject/mode and keyword relevance.

Retrieval is hybrid: BM25-style lexical scoring over the corpus plus graph-focus
boosts. If the user configured an **Embedding model** under *Settings → LLM
Provider (AI Ingest)*, the same base URL/API key is used to rerank hybrid
candidates and cache vectors under `rag-cache`; if embeddings are unconfigured
or fail, retrieval falls back to the hybrid strategy and reports a warning.
Embedding candidates are capped (for larger libraries) or cover the full corpus
for small libraries.

Full-text extraction and vectors are cached under the app's `userData/rag-cache`
directory and reused when the source file/URL is unchanged (URL cache has a TTL).
The cache is rebuildable and not part of backups. Local extraction failures do
not abort analysis; the response falls back to metadata/abstract evidence.

## Saving a report

RAG output is not history. Save a final report explicitly:

MCP: `save_analysis_report({...})`

REST JSON: `POST /api/v1/analyses`

```json
{
  "title": "Long-context attention: solutions and gaps",
  "mode": "problem_landscape",
  "subject": "problem:long-context",
  "question": "What solves long-context attention, and what remains open?",
  "tags": ["long-context", "survey"],
  "reportMarkdown": "# Long-context attention\n\nClaim grounded in [E1].\n\n![landscape](assets/landscape.png)",
  "images": [
    { "name": "landscape.png", "contentBase64": "<base64 PNG/JPEG/GIF/WebP>" }
  ],
  "pdf": { "name": "long-context.pdf", "contentBase64": "<base64 PDF>" },
  "evidence": [ { "id": "E1", "sourceId": "article:sparse-attention", "text": "..." } ]
}
```

REST multipart: `POST /api/v1/analyses` with `multipart/form-data`:

- text fields: `title`, `mode`, `modeLabel`, `subject`, `subjectLabel`,
  `question`, `tags` (comma-separated or JSON array), `reportMarkdown`,
  `evidence` (JSON text);
- file fields: `report` (Markdown file; alternative to `reportMarkdown`),
  repeated `images` files, optional `pdf`.

Rules:

- At least Markdown or a PDF is required; both are allowed.
- Markdown may reference uploaded images as `assets/<filename>` (or just
  `<filename>`). Image names are sanitized to safe `A-Za-z0-9._-` names and
  de-duplicated; use the returned/uploaded names.
- Supported images: PNG, JPEG, GIF, WebP; up to 20 images, 12 MB each.
  Markdown max 2 MB; PDF max 25 MB; optional evidence JSON max 3 MB.
- `title` is required (max 300 chars). `mode` is normalized when it matches a
  known mode; custom modes/labels are allowed.
- Reports are stored under `userData/analyses/<id>/` and included in Data
  Backup/Restore. Data Reset clears reports and the rebuildable RAG cache.
- Reports are visible in **Analysis → History**; they can be searched by
  title/tags/mode/subject/question/Markdown, viewed as Markdown (with images) or
  PDF, and deleted by the user.

### Report API

- `GET /api/v1/analyses?query=&mode=&tag=&limit=&offset=` — newest-first list.
- `GET /api/v1/analyses/{id}` — metadata, `reportMarkdown`, saved `evidence`,
  image descriptors with relative URLs, and PDF descriptor/URL.
- `GET /api/v1/analyses/{id}/assets/{name}` — image bytes.
- `GET /api/v1/analyses/{id}/pdf` — PDF bytes.
- `DELETE /api/v1/analyses/{id}` — requires `Allow deletes`; the Analysis page
  can delete without a switch (it is a local user action).

MCP equivalents: `save_analysis_report`, `list_analysis_reports`,
`get_analysis_report`, `delete_analysis_report`.

## Suggested analysis workflow

1. Confirm the user's question and scope (a problem, entity, domain, paper or
   author). Resolve ids with catalog/search if needed.
2. Pick a mode with `list_analysis_modes` and run it with a focused question.
   Use `research_gaps` for open-problem scans and `evidence_search` for
   question-only RAG.
3. Read findings and graph; use `get_library_records`/`read_library_article` for
   follow-up detail. If evidence is insufficient, call `retrieve_evidence` with
   a narrower query or read specific articles.
4. Synthesize a cautious, evidence-grounded answer. Separate observed library
   facts, interpretation and unknowns; cite `[E#]`.
5. If the user wants a durable deliverable, write Markdown and/or a PDF, upload
   images if needed, and save it to Analysis history with the evidence used.
6. Do not claim that an analysis was saved unless `save_analysis_report`
   succeeded.

## Limits

- Analysis modes and RAG are read-only; they never write library records.
- No LLM is invoked by the analysis endpoints; the built-in Analysis page can
  run RAG modes and inspect evidence, but report generation happens in your
  model/client.
- Graphs may be capped (`stats.graphTruncated`); findings/evidence still cover
  the underlying result where available.
- Full text is available only when the article has a local file or a fetchable
  URL; PDF/HTML extraction is text-based, not layout/OCR. URL articles may use
  cached/abstract evidence and report warnings.
- Embedding rerank is optional; without an embedding model there is no vector
  recall. CJK queries are tokenized as bigrams.
