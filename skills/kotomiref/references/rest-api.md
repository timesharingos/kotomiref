# Kotomiref External REST API

Base URL: `http://127.0.0.1:38471` by default (the actual URL is shown in
Settings → External AI API).

All requests, including `/api/v1/skill`, `/api/v1/openapi.json` and `/mcp`,
require:

```http
Authorization: Bearer <KOTOMIREF_API_TOKEN>
```

Errors use HTTP status codes and JSON:

```json
{
  "ok": false,
  "error": "Human-readable message",
  "code": "forbidden",
  "errors": [{ "path": "entities[0].subject", "message": "..." }]
}
```

## Read endpoints

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/api/v1/health` | Server, database and stateVersion health. |
| GET | `/api/v1/openapi.json` | OpenAPI 3.1 document. |
| GET | `/api/v1/skill` | Agent Skill files and installation paths. |
| GET | `/api/v1/library/stats` | Summary and citation statistics. |
| GET | `/api/v1/library/catalog?sections=profiles,articles&limit=20` | Compact ids + display fields. |
| GET | `/api/v1/library/search?q=attention&sections=profiles&limit=10` | All whitespace terms must match. |
| GET | `/api/v1/library/records?ids=article:x,profile:y` | Up to 20 ids; repeated `ids` params also work. |
| GET | `/api/v1/library/articles/{id}/text?maxChars=50000` | Article id or profile id; metadata fallback. |
| GET | `/api/v1/library/export?format=json` | Full serialized dataset with summary. `yaml` is supported. |
| GET | `/api/v1/records/{section}?limit=100&offset=0` | List one section. |
| GET | `/api/v1/records/{section}/{id}` | Read one exported record. |
| GET | `/api/v1/analysis/modes` | Analysis modes, subject types and embedding status. |
| GET | `/api/v1/analyses?query=&mode=&tag=&limit=&offset=` | Search saved analysis reports. |

Example:

```bash
curl -sS -H "Authorization: Bearer $KOTOMIREF_API_TOKEN" \
  "http://127.0.0.1:38471/api/v1/library/search?q=Sparse%20Attention"
```

## Sources

### Fetch a URL or DOI

```bash
curl -sS -X POST \
  -H "Authorization: Bearer $KOTOMIREF_API_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"url":"https://arxiv.org/abs/1706.03762","maxChars":20000}' \
  "http://127.0.0.1:38471/api/v1/sources/fetch-url"
```

Private/local addresses and redirects to them are blocked. Some publisher pages
return little readable text; DOI fallback uses Crossref metadata.

### Extract an uploaded file (temporary)

Multipart:

```bash
curl -sS -X POST \
  -H "Authorization: Bearer $KOTOMIREF_API_TOKEN" \
  -F "file=@paper.pdf" \
  -F "maxChars=40000" \
  "http://127.0.0.1:38471/api/v1/sources/extract"
```

Raw file body:

```bash
curl -sS -X POST \
  -H "Authorization: Bearer $KOTOMIREF_API_TOKEN" \
  -H "Content-Type: application/pdf" \
  -H "X-Filename: paper.pdf" \
  --data-binary @paper.pdf \
  "http://127.0.0.1:38471/api/v1/sources/extract"
```

JSON base64:

```json
{
  "name": "paper.pdf",
  "contentBase64": "<base64 bytes>",
  "maxChars": 40000
}
```

The file is not saved. Extraction supports PDF, TXT/Markdown, DOCX, HTML and
plain-text formats; `.doc` is rejected.

## Datasets

`POST /api/v1/datasets/validate` is always available and never writes. Body is
either the dataset object itself or `{ "dataset": <object> }`.

```bash
curl -sS -X POST \
  -H "Authorization: Bearer $KOTOMIREF_API_TOKEN" \
  -H "Content-Type: application/json" \
  -d @candidate.kref.json \
  "http://127.0.0.1:38471/api/v1/datasets/validate"
```

Valid input returns 200 with `ok: true`, `summary`, `warnings` and `mode:
"merge"`. Validation failures return 422 with `ok: false` and `errors`.

`POST /api/v1/datasets/import` requires `Allow merge import`. It runs the same
validation and applies atomically in merge mode. `replace` is not available.
The response contains the import summary (`sections`, `records`, `input`,
`warnings`).

## Single-record CRUD

Sections: `domains`, `entities`, `authors`, `affiliations`, `signatures`,
`articles`, `profiles`.

- `POST /api/v1/records/{section}`: requires `Allow record CRUD`. The body is
  the record or `{ "record": <record> }`; `record.id` must be a new id.
- `PUT` or `PATCH /api/v1/records/{section}/{id}`: requires
  `Allow record CRUD`. Provided fields are merged over the existing record;
  arrays are replaced as complete lists.
- `DELETE /api/v1/records/{section}/{id}`: requires both
  `Allow record CRUD` and `Allow deletes`.

Example create (a subdomain):

```bash
curl -sS -X POST \
  -H "Authorization: Bearer $KOTOMIREF_API_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"id":"domain:llm","kind":"domain","level":"sub","name":"LLM","parent":"domain:nlp"}' \
  "http://127.0.0.1:38471/api/v1/records/domains"
```

Example update:

```bash
curl -sS -X PATCH \
  -H "Authorization: Bearer $KOTOMIREF_API_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"description":"Updated description"}' \
  "http://127.0.0.1:38471/api/v1/records/entities/object:transformer"
```

Record shapes are the normalized dataset v2.0 record shapes; use
`GET /api/v1/library/export` or the Format & LLM tab to inspect real examples.

## Analysis and report endpoints

| Method | Path | Notes |
| --- | --- | --- |
| POST | `/api/v1/analysis/run` | Body `{ mode, subject?, question?, evidenceLimit? }`; read-only. |
| POST | `/api/v1/analysis/evidence` | Body `{ query, subject?, limit? }`; read-only RAG evidence. |
| POST | `/api/v1/analyses` | Save a report as JSON or multipart/form-data. |
| GET | `/api/v1/analyses/{id}` | Report metadata, Markdown, evidence and asset URLs. |
| GET | `/api/v1/analyses/{id}/assets/{name}` | Report image asset. |
| GET | `/api/v1/analyses/{id}/pdf` | Report PDF. |
| DELETE | `/api/v1/analyses/{id}` | Delete a saved report (requires Allow deletes). |

Analysis queries are never saved automatically; submit the final report
explicitly. Markdown reports can reference uploaded images as
`assets/<filename>`; PDF reports carry their own figures. See `analysis.md` for
mode descriptions, response shapes, report fields, limits and examples.

Deletion notes:

- Deleting an article removes its self-profile relations; profiles that become
  orphaned are cleaned up. Profiles still referenced by another article or
  citation are rejected.
- A signature still used by a profile is rejected.
- Deleting a main domain cascades; deleting a profile/signature directly only
  works when it is unreferenced.

## MCP

`POST /mcp` is the Streamable HTTP MCP endpoint (JSON-RPC 2.0). It serves
2025-era stateless clients and the 2026-07-28 protocol revision. Use
`tools/list` and `tools/call`; the bearer token is required on every request.
`GET`/`DELETE` session operations are not used by the stateless legacy
transport.

Analysis/report tools: `list_analysis_modes`, `run_analysis`,
`retrieve_evidence`, `save_analysis_report`, `list_analysis_reports`,
`get_analysis_report`, `delete_analysis_report`. `run_analysis` and
`retrieve_evidence` return a metadata JSON block plus the Markdown context as a
second content block.
