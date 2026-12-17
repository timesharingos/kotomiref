# Examples

These examples assume the library already contains the ids used as external
references. Always call `get_library_catalog` or `search_library` first and
substitute the ids you find in the current library.

## 1. Incremental article with an existing cited profile

```json
{
  "format": "kotomiref.dataset",
  "formatVersion": "2.0",
  "stateVersion": "<current stateVersion>",
  "id": "follow-up-1",
  "createdAt": "2026-01-01T00:00:00Z",
  "producer": { "name": "external-ai", "version": "1.0.0" },
  "profiles": [
    {
      "id": "profile:follow-up",
      "kind": "profile",
      "title": "A Follow-up Paper",
      "publication": "Example Conference",
      "year": 2026,
      "signatures": ["signature:alice@lab"],
      "citations": [
        { "ref": "profile:p3", "provenance": { "locator": "Section 2", "review": "draft" } }
      ]
    }
  ],
  "articles": [
    {
      "id": "article:follow-up",
      "kind": "article",
      "title": "A Follow-up Paper",
      "primaryProfile": "profile:follow-up",
      "profiles": ["profile:follow-up"],
      "entityTags": ["object:transformer"],
      "contributions": []
    }
  ]
}
```

`profile:p3`, `signature:alice@lab` and `object:transformer` are references to
existing records here. If you create a new cited work, include its profile in
the same `profiles` array (or create it first).

Validate, fix any reported errors, then import. If `import_dataset` returns
403, ask the user to enable **Allow merge import**.

## 2. Single-record create (requires Allow record CRUD)

```json
POST /api/v1/records/domains
{
  "id": "domain:llm",
  "kind": "domain",
  "level": "sub",
  "name": "LLM",
  "parent": "domain:nlp"
}
```

Create dependency records before dependants:

1. domain → entity (`subject` must be a sub-domain)
2. author + affiliation → signature
3. signature(s) + profile → article

## 3. Single-record update

```json
PATCH /api/v1/records/profiles/profile:follow-up
{
  "abstract": "Updated abstract text",
  "citations": ["profile:p3"]
}
```

Arrays are complete replacements; include existing entries you want to keep.
Omitted fields stay unchanged.

## 4. Read and extract

```bash
# Read catalog / search
curl -H "Authorization: Bearer $KOTOMIREF_API_TOKEN" \
  "http://127.0.0.1:38471/api/v1/library/search?q=Sparse%20Attention"

# Read a paper (article or profile id)
curl -H "Authorization: Bearer $KOTOMIREF_API_TOKEN" \
  "http://127.0.0.1:38471/api/v1/library/articles/article:sparse-attention/text"

# Extract a temporary local file
curl -X POST -H "Authorization: Bearer $KOTOMIREF_API_TOKEN" \
  -F "file=@paper.pdf" \
  "http://127.0.0.1:38471/api/v1/sources/extract"
```

## 5. MCP workflow

With the `kotomiref` MCP server configured:

1. `get_library_catalog` / `search_library` → ids and existing references.
2. `validate_dataset` with the candidate object → errors or summary.
3. `import_dataset` (requires Allow merge import) → summary.
4. `get_library_records` for the changed ids, or `get_library_stats` to verify.

For a single record: `create_record` / `update_record` / `delete_record`.
Delete requires both CRUD and delete switches. If any call is denied, tell the
user which switch to enable; do not attempt alternative destructive paths.

## 6. Analysis, RAG and saved reports

```bash
# Run a problem landscape with RAG evidence (read-only, not saved)
curl -sS -X POST \
  -H "Authorization: Bearer $KOTOMIREF_API_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"mode":"problem_landscape","subject":"problem:long-context","question":"What solutions exist and what remains open?","evidenceLimit":12}' \
  "http://127.0.0.1:38471/api/v1/analysis/run"

# Question-only RAG evidence search
curl -sS -X POST \
  -H "Authorization: Bearer $KOTOMIREF_API_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"query":"Which works build on FlashAttention?","limit":8}' \
  "http://127.0.0.1:38471/api/v1/analysis/evidence"

# Save an evidence-grounded Markdown report with an image
curl -sS -X POST \
  -H "Authorization: Bearer $KOTOMIREF_API_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"title":"Long-context review","mode":"problem_landscape","subject":"problem:long-context","tags":["survey"],"reportMarkdown":"# Review\\n\\nClaim [E1].\\n\\n![landscape](assets/landscape.png)","images":[{"name":"landscape.png","contentBase64":"<base64 PNG>"}],"evidence":[{"id":"E1","sourceId":"article:sparse-attention","text":"..."}]}' \
  "http://127.0.0.1:38471/api/v1/analyses"

# Saved PDF report (multipart)
curl -sS -X POST \
  -H "Authorization: Bearer $KOTOMIREF_API_TOKEN" \
  -F "title=Long-context review (PDF)" \
  -F "mode=problem_landscape" \
  -F "subject=problem:long-context" \
  -F "report=@review.md" \
  -F "pdf=@review.pdf" \
  "http://127.0.0.1:38471/api/v1/analyses"
```

MCP: `run_analysis` returns findings, graph, evidence `E1..En` and a Markdown
context block; cite evidence ids in the report. `save_analysis_report` accepts
Markdown and/or base64 PDF plus base64 images and optional evidence. After
saving, the report appears in **Analysis → History**; `list_analysis_reports`
searches it and `delete_analysis_report` removes it when Allow deletes is on.
