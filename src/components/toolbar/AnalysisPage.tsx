import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Accordion,
  AccordionDetails,
  AccordionSummary,
  Alert,
  Autocomplete,
  Box,
  Button,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  FormControl,
  InputLabel,
  List,
  ListItemButton,
  ListItemText,
  MenuItem,
  Paper,
  Select,
  Snackbar,
  Tab,
  Tabs,
  TextField,
  Typography,
} from '@mui/material'
import InsightsIcon from '@mui/icons-material/Insights'
import PlayArrowIcon from '@mui/icons-material/PlayArrow'
import RefreshIcon from '@mui/icons-material/Refresh'
import DeleteIcon from '@mui/icons-material/Delete'
import ContentCopyIcon from '@mui/icons-material/ContentCopy'
import ExpandMoreIcon from '@mui/icons-material/ExpandMore'
import HistoryIcon from '@mui/icons-material/History'
import AccountTreeIcon from '@mui/icons-material/AccountTree'
import SearchIcon from '@mui/icons-material/Search'
import DescriptionIcon from '@mui/icons-material/Description'
import Layout from '../Layout'
import AnalysisGraph from './analysis/AnalysisGraph'
import ReportViewer, { type UiAnalysisReport } from './analysis/ReportViewer'

interface AnalysisMode {
  id: string
  label: string
  group: string
  description: string
  subjectTypes: string[]
  requiresSubject: boolean
  questionRequired: boolean
  supportsGraph: boolean
}

interface SubjectOption {
  id: string
  label: string
  type: string
  section: string
  kind?: string
}

interface GraphNode {
  id: string
  label: string
  type: string
  section: string
  description?: string
}

interface GraphEdge {
  from: string
  to: string
  type: string
}

interface Finding {
  id: string
  category: string
  title: string
  detail: string
  severity: string
  recordIds?: string[]
}

interface Evidence {
  id: string
  sourceId: string
  articleId?: string
  section: string
  kind: string
  title: string
  locator: string
  score: number
  reasons: string[]
  year?: number | string
  publication?: string
  text: string
}

interface Retrieval {
  strategy: string
  embeddingModel: string | null
  embeddingUsed: boolean
  embeddingCandidates: number
  queryTerms: string[]
  matchedTerms: number
  corpus?: {
    documents: number
    articles: number
    fullTextArticles: number
    chunks: number
    extractionCacheHits: number
    remoteFetched: number
    remoteSkipped: number
  } | null
  evidenceCount: number
}

interface RunResult {
  ok: boolean
  mode: string
  label: string
  group: string
  description: string
  supportsGraph: boolean
  subject?: (SubjectOption & { description?: string }) | null
  question?: string | null
  graph?: { nodes: GraphNode[]; edges: GraphEdge[] } | null
  findings: Finding[]
  evidence: Evidence[]
  stats: Record<string, unknown>
  retrieval: Retrieval
  context: string
  warnings: string[]
  generatedAt: string
  version: string
}

interface ReportSummary {
  id: string
  title: string
  mode: string | null
  modeLabel: string | null
  subject: string | null
  subjectLabel: string | null
  question: string | null
  tags: string[]
  createdAt: string
  updatedAt: string
  hasMarkdown: boolean
  hasPdf: boolean
  images: { name: string; mime: string; size: number }[]
  imageCount: number
  pdfName: string | null
  pdfSize: number | null
  evidenceCount: number
}

function severityColor(severity: string): 'error' | 'warning' | 'info' | 'success' {
  if (severity === 'error') return 'error'
  if (severity === 'warning') return 'warning'
  if (severity === 'success') return 'success'
  return 'info'
}

function formatDate(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return date.toLocaleString()
}

function RunPanel() {
  const [modes, setModes] = useState<AnalysisMode[]>([])
  const [modesLoading, setModesLoading] = useState(true)
  const [modesError, setModesError] = useState('')
  const [embedding, setEmbedding] = useState<{ configured: boolean; model: string | null }>({ configured: false, model: null })
  const [modeId, setModeId] = useState('')
  const [topicOptions, setTopicOptions] = useState<SubjectOption[]>([])
  const [optionsLoading, setOptionsLoading] = useState(false)
  const [subject, setSubject] = useState<SubjectOption | null>(null)
  const [question, setQuestion] = useState('')
  const [running, setRunning] = useState(false)
  const [runError, setRunError] = useState('')
  const [result, setResult] = useState<RunResult | null>(null)
  const [snackbar, setSnackbar] = useState('')

  const mode = useMemo(() => modes.find(item => item.id === modeId) || null, [modes, modeId])

  useEffect(() => {
    let active = true
    void (async () => {
      try {
        const response = await window.analysis.getModes()
        if (!active) return
        if (!response.ok || !response.modes) {
          setModesError(response.error || 'Failed to load analysis modes')
          return
        }
        setModes(response.modes)
        setEmbedding(response.embedding || { configured: false, model: null })
        const preferred = response.modes.find(item => item.id === 'problem_landscape') || response.modes[0]
        if (preferred) setModeId(preferred.id)
      } catch (error) {
        if (active) setModesError(error instanceof Error ? error.message : String(error))
      } finally {
        if (active) setModesLoading(false)
      }
    })()
    return () => {
      active = false
    }
  }, [])

  useEffect(() => {
    if (!modeId) return
    let active = true
    setOptionsLoading(true)
    setSubject(null)
    setResult(null)
    setRunError('')
    void (async () => {
      try {
        const response = await window.analysis.getSubjectOptions(modeId)
        if (!active) return
        if (!response.ok) {
          setTopicOptions([])
          setRunError(response.error || 'Failed to load subjects')
          return
        }
        setTopicOptions(response.options || [])
      } catch (error) {
        if (active) setRunError(error instanceof Error ? error.message : String(error))
      } finally {
        if (active) setOptionsLoading(false)
      }
    })()
    return () => {
      active = false
    }
  }, [modeId])

  const copyText = async (text: string, label: string) => {
    try {
      const response = await window.electron.copyText(text)
      setSnackbar(response?.success ? `Copied ${label}` : `Failed to copy ${label}`)
    } catch {
      setSnackbar(`Failed to copy ${label}`)
    }
  }

  const handleRun = async () => {
    setRunError('')
    if (!mode) {
      setRunError('Select an analysis mode')
      return
    }
    if (mode.requiresSubject && !subject) {
      setRunError('Select a subject for this analysis mode')
      return
    }
    if (mode.questionRequired && !question.trim()) {
      setRunError('A question is required for evidence search')
      return
    }
    setRunning(true)
    setResult(null)
    try {
      const response = await window.analysis.run({
        mode: mode.id,
        subject: subject?.id || null,
        question: question.trim(),
        evidenceLimit: 12,
      })
      if (!response.ok) {
        setRunError(response.error || 'Analysis failed')
        return
      }
      setResult(response as RunResult)
    } catch (error) {
      setRunError(error instanceof Error ? error.message : String(error))
    } finally {
      setRunning(false)
    }
  }

  const graph = result?.graph && result.graph.nodes.length > 0 ? result.graph : null
  const subjectLabel = mode?.requiresSubject
    ? `Select a ${mode.subjectTypes.filter(type => type !== 'any').join('/') || 'record'}`
    : 'Optional; leave empty to scan the whole library'

  return (
    <Box data-testid="analysis-run-panel">
      <Paper sx={{ p: 3 }}>
        <Typography variant="h6" gutterBottom sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <InsightsIcon color="primary" />
          RAG analysis mode
        </Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
          Runs a deterministic query mode or evidence search against the library, then builds an evidence pack from
          metadata, abstracts, locally available full text and the knowledge graph. Analysis runs are read-only and are
          not saved automatically.
        </Typography>
        {modesError && <Alert severity="error" sx={{ mb: 2 }}>{modesError}</Alert>}
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, mb: 2 }}>
          <Chip
            size="small"
            color={embedding.configured ? 'success' : 'default'}
            variant={embedding.configured ? 'filled' : 'outlined'}
            label={embedding.configured ? `Embedding rerank: ${embedding.model || 'configured'}` : 'Hybrid keyword + graph retrieval'}
          />
          <Chip size="small" variant="outlined" label="Read-only" />
        </Box>

        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <FormControl fullWidth disabled={modesLoading}>
            <InputLabel id="analysis-mode-label">Analysis mode</InputLabel>
            <Select
              labelId="analysis-mode-label"
              label="Analysis mode"
              value={modeId}
              onChange={(event) => setModeId(event.target.value)}
            >
              {modes.map(item => (
                <MenuItem key={item.id} value={item.id}>
                  {item.label}
                </MenuItem>
              ))}
            </Select>
          </FormControl>
          {mode && (
            <Typography variant="caption" color="text.secondary" sx={{ mt: -1.2 }}>
              {mode.description}
            </Typography>
          )}

          {mode && mode.id !== 'evidence_search' && (
            <Autocomplete
              value={subject}
              onChange={(_event, next) => setSubject(next)}
              options={topicOptions}
              loading={optionsLoading}
              getOptionLabel={(option) => `${option.label} · ${option.type}`}
              isOptionEqualToValue={(left, right) => left.id === right.id}
              noOptionsText={optionsLoading ? 'Loading…' : 'No suitable records found'}
              renderInput={(params) => (
                <TextField
                  {...params}
                  label={mode.id === 'research_gaps' ? 'Domain (optional)' : 'Subject'}
                  required={mode.requiresSubject}
                  helperText={
                    mode.id === 'research_gaps'
                      ? 'Leave empty to scan the whole library, or select a domain to scope the gap scan.'
                      : subjectLabel
                  }
                />
              )}
            />
          )}

          <TextField
            label="Question / focus"
            value={question}
            onChange={(event) => setQuestion(event.target.value)}
            multiline
            minRows={2}
            maxRows={5}
            required={!!mode?.questionRequired}
            helperText={
              mode?.questionRequired
                ? 'Required: retrieve evidence for this question.'
                : 'Optional: guides RAG evidence retrieval and is stored as the context question when you save a report.'
            }
          />

          {runError && <Alert severity="error">{runError}</Alert>}
          <Box>
            <Button
              variant="contained"
              onClick={() => void handleRun()}
              disabled={running || modesLoading || !mode}
              startIcon={running ? <CircularProgress size={18} color="inherit" /> : <PlayArrowIcon />}
            >
              {running ? 'Running analysis…' : 'Run analysis'}
            </Button>
          </Box>
        </Box>
      </Paper>

      {!result && !running && (
        <Paper sx={{ p: 3, mt: 3 }} variant="outlined">
          <Typography variant="body2" color="text.secondary">
            Choose a mode and subject, then run. Results include deterministic findings, an optional graph, ranked
            evidence with ids [E1], [E2]…, retrieval statistics and a Markdown context block for an LLM.
          </Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
            To keep an analysis, let an external AI (or a client using the API) submit the final Markdown/PDF report to
            Analysis history. The Analysis page shows saved reports under the History tab.
          </Typography>
        </Paper>
      )}

      {running && (
        <Paper sx={{ p: 3, mt: 3 }} variant="outlined">
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}>
            <CircularProgress size={22} />
            <Typography variant="body2" color="text.secondary">
              Extracting evidence, building the graph and ranking passages…
            </Typography>
          </Box>
        </Paper>
      )}

      {result && (
        <Box data-testid="analysis-result" sx={{ mt: 3, display: 'flex', flexDirection: 'column', gap: 2 }}>
          {result.warnings.length > 0 && (
            <Alert severity="warning">
              {result.warnings.map((warning, index) => (
                <Typography key={`${warning}-${index}`} variant="body2">{warning}</Typography>
              ))}
            </Alert>
          )}

          <Paper sx={{ p: 3 }}>
            <Box sx={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 2, flexWrap: 'wrap' }}>
              <Box>
                <Typography variant="h5" gutterBottom>{result.label}</Typography>
                <Typography variant="body2" color="text.secondary">
                  {result.subject ? `${result.subject.label} (${result.subject.id})` : 'Whole library'}
                  {result.question ? ` · ${result.question}` : ''}
                </Typography>
              </Box>
              <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
                <Button size="small" variant="outlined" startIcon={<ContentCopyIcon />} onClick={() => void copyText(result.context, 'LLM context')}>
                  Copy LLM context
                </Button>
              </Box>
            </Box>
            <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, mt: 2 }}>
              <Chip size="small" label={`${result.findings.length} findings`} color="primary" variant="outlined" />
              {graph && <Chip size="small" label={`${graph.nodes.length} nodes / ${graph.edges.length} edges`} color="secondary" variant="outlined" />}
              <Chip size="small" label={`${result.evidence.length} evidence items`} color="success" variant="outlined" />
              <Chip size="small" label={result.retrieval.strategy} />
              {result.retrieval.corpus && (
                <>
                  <Chip size="small" variant="outlined" label={`${result.retrieval.corpus.documents} documents`} />
                  <Chip size="small" variant="outlined" label={`${result.retrieval.corpus.fullTextArticles} full-text articles`} />
                  <Chip size="small" variant="outlined" label={`${result.retrieval.corpus.chunks} text chunks`} />
                </>
              )}
            </Box>
          </Paper>

          {result.findings.length > 0 && (
            <Paper sx={{ p: 3 }}>
              <Typography variant="h6" gutterBottom>Deterministic findings</Typography>
              <List dense disablePadding>
                {result.findings.map(item => (
                  <Box key={item.id} sx={{ py: 1, borderBottom: '1px solid', borderColor: 'divider', '&:last-child': { borderBottom: 0 } }}>
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
                      <Chip size="small" label={item.severity} color={severityColor(item.severity)} sx={{ textTransform: 'capitalize' }} />
                      <Typography variant="subtitle2">{item.title}</Typography>
                    </Box>
                    <Typography variant="body2" sx={{ mt: 0.5 }}>{item.detail}</Typography>
                    {item.recordIds && item.recordIds.length > 0 && (
                      <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.5, wordBreak: 'break-all' }}>
                        records: {item.recordIds.join(', ')}
                      </Typography>
                    )}
                  </Box>
                ))}
              </List>
            </Paper>
          )}

          {graph && result.supportsGraph && (
            <Paper sx={{ p: 3 }}>
              <Typography variant="h6" gutterBottom sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                <AccountTreeIcon /> Graph
              </Typography>
              <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 1.5 }}>
                Hover nodes/edges for details; drag nodes, zoom and pan. Graph nodes and edges use export ids.
              </Typography>
              <Box data-testid="analysis-graph">
                <AnalysisGraph graph={graph} />
              </Box>
            </Paper>
          )}

          <Paper sx={{ p: 3 }} data-testid="analysis-evidence">
            <Typography variant="h6" gutterBottom>RAG evidence</Typography>
            {result.evidence.length === 0 ? (
              <Typography variant="body2" color="text.secondary">No evidence was retrieved for this run.</Typography>
            ) : (
              <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
                {result.evidence.map(item => (
                  <Paper key={item.id} variant="outlined" sx={{ p: 2 }}>
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
                      <Chip size="small" color="primary" label={item.id} />
                      <Typography variant="subtitle2" sx={{ flex: 1, minWidth: 200 }}>{item.title}</Typography>
                      <Typography variant="caption" color="text.secondary">score {item.score}</Typography>
                    </Box>
                    <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.75 }}>
                      {item.section} · {item.kind} · {item.sourceId} · {item.locator}
                      {item.reasons.length > 0 ? ` · ${item.reasons.join(', ')}` : ''}
                    </Typography>
                    <Typography
                      variant="body2"
                      sx={{
                        mt: 1,
                        whiteSpace: 'pre-wrap',
                        wordBreak: 'break-word',
                        maxHeight: 220,
                        overflow: 'auto',
                        bgcolor: 'action.hover',
                        borderRadius: 1,
                        p: 1.25,
                      }}
                    >
                      {item.text}
                    </Typography>
                  </Paper>
                ))}
              </Box>
            )}
          </Paper>

          <Accordion disableGutters>
            <AccordionSummary expandIcon={<ExpandMoreIcon />}>
              <Typography variant="subtitle1">LLM-ready context (Markdown)</Typography>
            </AccordionSummary>
            <AccordionDetails>
              <Box sx={{ display: 'flex', justifyContent: 'flex-end', mb: 1 }}>
                <Button size="small" variant="outlined" startIcon={<ContentCopyIcon />} onClick={() => void copyText(result.context, 'LLM context')}>
                  Copy context
                </Button>
              </Box>
              <Box
                component="pre"
                data-testid="analysis-context"
                sx={{
                  m: 0,
                  p: 2,
                  maxHeight: 420,
                  overflow: 'auto',
                  bgcolor: 'action.hover',
                  borderRadius: 1,
                  fontSize: '0.78rem',
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-word',
                }}
              >
                {result.context}
              </Box>
            </AccordionDetails>
          </Accordion>
        </Box>
      )}

      <Snackbar open={!!snackbar} autoHideDuration={2600} onClose={() => setSnackbar('')} message={snackbar} />
    </Box>
  )
}

function HistoryPanel() {
  const [query, setQuery] = useState('')
  const [tick, setTick] = useState(0)
  const [items, setItems] = useState<ReportSummary[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [selectedReport, setSelectedReport] = useState<UiAnalysisReport | null>(null)
  const [reportLoading, setReportLoading] = useState(false)
  const [reportError, setReportError] = useState('')
  const [reportView, setReportView] = useState<'markdown' | 'pdf'>('markdown')
  const [deleteTarget, setDeleteTarget] = useState<ReportSummary | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [snackbar, setSnackbar] = useState('')

  const refreshReports = useCallback(async (nextQuery: string, preferredId?: string | null) => {
    setLoading(true)
    setError('')
    try {
      const response = await window.analysis.listReports({ query: nextQuery, limit: 200 })
      if (!response.ok) {
        setError(response.error || 'Failed to load analysis history')
        setItems([])
        return
      }
      const nextItems = (response.items || []) as ReportSummary[]
      setItems(nextItems)
      setSelectedId(previous => {
        const candidate = preferredId !== undefined ? preferredId : previous
        if (candidate && nextItems.some(item => item.id === candidate)) return candidate
        return nextItems[0]?.id || null
      })
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : String(loadError))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    const timer = setTimeout(() => {
      void refreshReports(query)
    }, 300)
    return () => clearTimeout(timer)
  }, [query, tick, refreshReports])

  useEffect(() => {
    if (!selectedId) {
      setSelectedReport(null)
      setReportError('')
      return
    }
    let active = true
    setReportLoading(true)
    setReportError('')
    void (async () => {
      try {
        const response = await window.analysis.getReport(selectedId)
        if (!active) return
        if (!response.ok || !response.report) {
          setReportError(response.error || 'Failed to load report')
          setSelectedReport(null)
          return
        }
        const nextReport = response.report as UiAnalysisReport
        setSelectedReport(nextReport)
        setReportView(nextReport.hasMarkdown ? 'markdown' : 'pdf')
      } catch (loadError) {
        if (active) setReportError(loadError instanceof Error ? loadError.message : String(loadError))
      } finally {
        if (active) setReportLoading(false)
      }
    })()
    return () => {
      active = false
    }
  }, [selectedId])

  const copyText = async (text: string, label: string) => {
    try {
      const response = await window.electron.copyText(text)
      setSnackbar(response?.success ? `Copied ${label}` : `Failed to copy ${label}`)
    } catch {
      setSnackbar(`Failed to copy ${label}`)
    }
  }

  const confirmDelete = async () => {
    if (!deleteTarget) return
    setDeleting(true)
    try {
      const response = await window.analysis.deleteReport(deleteTarget.id)
      if (!response.ok) {
        setSnackbar(response.error || 'Failed to delete report')
        return
      }
      setDeleteTarget(null)
      setSnackbar('Analysis report deleted')
      await refreshReports(query, null)
    } catch (deleteError) {
      setSnackbar(deleteError instanceof Error ? deleteError.message : String(deleteError))
    } finally {
      setDeleting(false)
    }
  }

  const selectedSummary = items.find(item => item.id === selectedId) || null
  const reportEvidence = selectedReport?.evidence
  const hasEvidence = reportEvidence !== null && reportEvidence !== undefined
    && (Array.isArray(reportEvidence) ? reportEvidence.length > 0 : Object.keys(reportEvidence as object).length > 0)

  return (
    <Box data-testid="analysis-history-panel">
      <Alert severity="info" sx={{ mb: 2 }}>
        Analysis runs are not saved automatically. External AI clients submit final reports to this history through the
        external API (<Typography component="span" sx={{ fontFamily: 'monospace', fontSize: '0.85em' }}>POST /api/v1/analyses</Typography>).
        Markdown reports may include uploaded images; PDF reports are supported for chart-heavy layouts.
      </Alert>
      <Box sx={{ display: 'flex', gap: 2, alignItems: 'flex-start', flexDirection: { xs: 'column', md: 'row' } }}>
        <Paper sx={{ p: 2, width: { xs: '100%', md: 360 }, flexShrink: 0 }}>
          <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', mb: 1.5 }}>
            <TextField
              size="small"
              fullWidth
              label="Search reports"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              InputProps={{ startAdornment: <SearchIcon fontSize="small" sx={{ mr: 0.75, color: 'text.secondary' }} /> }}
            />
            <Button
              size="small"
              variant="outlined"
              aria-label="Refresh reports"
              onClick={() => {
                setTick(previous => previous + 1)
                void refreshReports(query)
              }}
              disabled={loading}
              sx={{ minWidth: 40, px: 1 }}
            >
              {loading ? <CircularProgress size={18} /> : <RefreshIcon fontSize="small" />}
            </Button>
          </Box>
          {error && <Alert severity="error" sx={{ mb: 1 }}>{error}</Alert>}
          <Divider sx={{ mb: 1 }} />
          {!loading && items.length === 0 ? (
            <Box sx={{ py: 3, textAlign: 'center' }}>
              <HistoryIcon sx={{ fontSize: 40, color: 'text.disabled', mb: 1 }} />
              <Typography variant="body2" color="text.secondary">
                {query ? 'No reports match this search.' : 'No analysis reports saved yet.'}
              </Typography>
            </Box>
          ) : (
            <List dense disablePadding data-testid="analysis-history-list" sx={{ maxHeight: '62vh', overflow: 'auto' }}>
              {items.map(item => (
                <ListItemButton
                  key={item.id}
                  selected={item.id === selectedId}
                  onClick={() => setSelectedId(item.id)}
                  sx={{ borderRadius: 1, mb: 0.5, alignItems: 'flex-start' }}
                >
                  <ListItemText
                    primaryTypographyProps={{ variant: 'subtitle2', noWrap: true }}
                    secondaryTypographyProps={{ component: 'div' }}
                    primary={item.title}
                    secondary={
                      <>
                        <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
                          {formatDate(item.createdAt)}
                        </Typography>
                        <Box sx={{ display: 'flex', gap: 0.5, flexWrap: 'wrap', mt: 0.5 }}>
                          <Chip size="small" label={item.modeLabel || item.mode || 'report'} variant="outlined" />
                          {item.hasMarkdown && <Chip size="small" label="MD" variant="outlined" />}
                          {item.hasPdf && <Chip size="small" label="PDF" variant="outlined" />}
                          {item.imageCount > 0 && <Chip size="small" label={`${item.imageCount} image${item.imageCount === 1 ? '' : 's'}`} variant="outlined" />}
                        </Box>
                      </>
                    }
                  />
                </ListItemButton>
              ))}
            </List>
          )}
        </Paper>

        <Paper sx={{ p: 3, flex: 1, minWidth: 0, width: { xs: '100%', md: 'auto' } }} data-testid="analysis-report-viewer">
          {!selectedId && !reportLoading && (
            <Box sx={{ py: 6, textAlign: 'center' }}>
              <DescriptionIcon sx={{ fontSize: 48, color: 'text.disabled', mb: 1 }} />
              <Typography variant="body2" color="text.secondary">
                Select a saved report to view its Markdown or PDF.
              </Typography>
            </Box>
          )}
          {reportLoading && (
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, py: 4 }}>
              <CircularProgress size={22} />
              <Typography variant="body2" color="text.secondary">Loading report…</Typography>
            </Box>
          )}
          {reportError && <Alert severity="error">{reportError}</Alert>}
          {selectedReport && !reportLoading && (
            <Box data-testid="analysis-report">
              <Box sx={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 2, flexWrap: 'wrap' }}>
                <Box sx={{ minWidth: 0 }}>
                  <Typography variant="h5" gutterBottom>{selectedReport.title}</Typography>
                  <Typography variant="body2" color="text.secondary">
                    {selectedReport.modeLabel || selectedReport.mode || 'analysis'}
                    {selectedReport.subject ? ` · ${selectedReport.subjectLabel || selectedReport.subject} (${selectedReport.subject})` : ''}
                  </Typography>
                  <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.5 }}>
                    Created {formatDate(selectedReport.createdAt)}
                    {selectedReport.updatedAt !== selectedReport.createdAt ? ` · Updated ${formatDate(selectedReport.updatedAt)}` : ''}
                  </Typography>
                </Box>
                <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
                  {selectedReport.hasMarkdown && (
                    <Button
                      size="small"
                      variant="outlined"
                      startIcon={<ContentCopyIcon />}
                      onClick={() => void copyText(selectedReport.reportMarkdown, 'report Markdown')}
                    >
                      Copy Markdown
                    </Button>
                  )}
                  <Button
                    size="small"
                    variant="outlined"
                    color="error"
                    startIcon={<DeleteIcon />}
                    onClick={() => setDeleteTarget(selectedSummary || {
                      id: selectedReport.id,
                      title: selectedReport.title,
                      mode: selectedReport.mode,
                      modeLabel: selectedReport.modeLabel,
                      subject: selectedReport.subject,
                      subjectLabel: selectedReport.subjectLabel,
                      question: selectedReport.question,
                      tags: selectedReport.tags,
                      createdAt: selectedReport.createdAt,
                      updatedAt: selectedReport.updatedAt,
                      hasMarkdown: selectedReport.hasMarkdown,
                      hasPdf: selectedReport.hasPdf,
                      images: selectedReport.images,
                      imageCount: selectedReport.images.length,
                      pdfName: selectedReport.pdf?.name || null,
                      pdfSize: selectedReport.pdf?.size || null,
                      evidenceCount: 0,
                    })}
                  >
                    Delete
                  </Button>
                </Box>
              </Box>
              {selectedReport.question && (
                <Typography variant="body2" sx={{ mt: 1.5 }}>
                  <strong>Question:</strong> {selectedReport.question}
                </Typography>
              )}
              {selectedReport.tags.length > 0 && (
                <Box sx={{ display: 'flex', gap: 0.75, flexWrap: 'wrap', mt: 1.5 }}>
                  {selectedReport.tags.map(tag => <Chip key={tag} size="small" label={tag} />)}
                </Box>
              )}
              <Divider sx={{ my: 2 }} />
              {(selectedReport.hasMarkdown && selectedReport.hasPdf) && (
                <Tabs value={reportView} onChange={(_event, value: 'markdown' | 'pdf') => setReportView(value)} sx={{ mb: 1.5, borderBottom: 1, borderColor: 'divider' }}>
                  <Tab value="markdown" label="Markdown" />
                  <Tab value="pdf" label="PDF" />
                </Tabs>
              )}
              <ReportViewer report={selectedReport} view={selectedReport.hasMarkdown && selectedReport.hasPdf ? reportView : (selectedReport.hasMarkdown ? 'markdown' : 'pdf')} />
              {hasEvidence && (
                <Accordion disableGutters sx={{ mt: 2 }}>
                  <AccordionSummary expandIcon={<ExpandMoreIcon />}>
                    <Typography variant="subtitle2">Saved evidence</Typography>
                  </AccordionSummary>
                  <AccordionDetails>
                    <Box
                      component="pre"
                      data-testid="analysis-report-evidence"
                      sx={{
                        m: 0,
                        p: 2,
                        maxHeight: 320,
                        overflow: 'auto',
                        bgcolor: 'action.hover',
                        borderRadius: 1,
                        fontSize: '0.76rem',
                        whiteSpace: 'pre-wrap',
                        wordBreak: 'break-word',
                      }}
                    >
                      {JSON.stringify(reportEvidence, null, 2)}
                    </Box>
                  </AccordionDetails>
                </Accordion>
              )}
            </Box>
          )}
        </Paper>
      </Box>

      <Dialog open={!!deleteTarget} onClose={() => { if (!deleting) setDeleteTarget(null) }} maxWidth="xs" fullWidth>
        <DialogTitle>Delete analysis report?</DialogTitle>
        <DialogContent>
          <Typography variant="body2">
            This removes the saved report, evidence snapshot and any Markdown images or PDF from the analysis history.
            It does not change the library.
          </Typography>
          {deleteTarget && (
            <Typography variant="subtitle2" sx={{ mt: 1.5 }}>{deleteTarget.title}</Typography>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDeleteTarget(null)} disabled={deleting}>Cancel</Button>
          <Button color="error" variant="contained" onClick={() => void confirmDelete()} disabled={deleting}>
            {deleting ? 'Deleting…' : 'Delete report'}
          </Button>
        </DialogActions>
      </Dialog>
      <Snackbar open={!!snackbar} autoHideDuration={2600} onClose={() => setSnackbar('')} message={snackbar} />
    </Box>
  )
}

function AnalysisPage() {
  const [tab, setTab] = useState<'run' | 'history'>('run')
  return (
    <Layout>
      <Box sx={{ p: 3 }}>
        <Typography variant="h4" gutterBottom sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <InsightsIcon />
          Analysis &amp; RAG
        </Typography>
        <Typography variant="body1" color="text.secondary" gutterBottom>
          Run graph and research analysis modes, inspect RAG evidence and browse AI-written analysis reports.
        </Typography>
        <Box sx={{ borderBottom: 1, borderColor: 'divider', mt: 2, mb: 3 }}>
          <Tabs value={tab} onChange={(_event, value: 'run' | 'history') => setTab(value)}>
            <Tab value="run" icon={<InsightsIcon />} iconPosition="start" label="Run analysis" />
            <Tab value="history" icon={<HistoryIcon />} iconPosition="start" label="History" />
          </Tabs>
        </Box>
        {tab === 'run' ? <RunPanel /> : <HistoryPanel />}
      </Box>
    </Layout>
  )
}

export default AnalysisPage
