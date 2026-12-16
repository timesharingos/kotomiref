import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Accordion,
  AccordionDetails,
  AccordionSummary,
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  Divider,
  Paper,
  Snackbar,
  Tab,
  Tabs,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Typography
} from '@mui/material'
import type { SxProps, Theme } from '@mui/material/styles'
import ExpandMoreIcon from '@mui/icons-material/ExpandMore'
import Layout from '../../Layout'
import AIIngestPanel from './AIIngestPanel'
import {
  buildLlmPrompt,
  buildLlmPromptWithExample,
  buildIncrementalPrompt,
  FIELD_HINTS,
  FORMAT_ESSENTIALS,
  SECTION_LABELS,
  SECTION_ORDER,
  type DatasetFormat,
  type DatasetTab,
  type ImportMode
} from './guide'

interface DatasetErrorItem {
  path: string
  message: string
}

interface DatasetSectionCount {
  total: number
  created: number
  updated: number
}

interface DatasetSummary {
  mode: ImportMode
  input: {
    domains: number
    entities: number
    authors: number
    affiliations: number
    signatures: number
    articles: number
    profiles: number
    citations: number
    selfProfiles: number
    records: number
  }
  sections: Record<string, DatasetSectionCount>
  records: {
    total: number
    created: number
    updated: number
  }
  current: { nodes: number; relations: number }
  after: { nodes: number; relations: number }
}

interface DatasetEnvelope {
  format: string
  formatVersion: string
  stateVersion: string
  id?: string | null
  createdAt?: string | null
  producer?: Record<string, string> | null
  description?: string | null
}

interface DatasetResult {
  ok: boolean
  mode?: ImportMode
  detectedFormat?: DatasetFormat
  envelope?: DatasetEnvelope
  summary?: DatasetSummary
  warnings?: DatasetErrorItem[]
  errors?: DatasetErrorItem[]
}

interface DatasetCatalogCounts {
  domains: number
  entities: number
  authors: number
  affiliations: number
  signatures: number
  articles: number
  profiles: number
}

interface ExportSummary {
  domains: number
  entities: number
  authors: number
  affiliations: number
  signatures: number
  articles: number
  profiles: number
  citations: number
  selfProfiles: number
  records: number
}

interface FeedbackState {
  open: boolean
  message: string
  severity: 'success' | 'info' | 'warning' | 'error'
}

const CODE_SX: SxProps<Theme> = {
  m: 0,
  p: 2,
  bgcolor: (theme) => (theme.palette.mode === 'dark' ? 'grey.900' : 'grey.100'),
  colorScheme: (theme) => (theme.palette.mode === 'dark' ? 'dark' : 'light'),
  border: '1px solid',
  borderColor: 'divider',
  borderRadius: 1,
  color: 'text.primary',
  fontFamily: 'monospace',
  fontSize: '0.78rem',
  lineHeight: 1.55,
  overflow: 'auto',
  maxHeight: 420,
  whiteSpace: 'pre'
}

function truncateLines(text: string, maxLines = 80): string {
  const lines = text.split(/\r?\n/)
  if (lines.length <= maxLines) return text
  return `${lines.slice(0, maxLines).join('\n')}\n... (${lines.length - maxLines} more lines; copy or save the full file)`
}

function makeFileName(format: DatasetFormat): string {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')
  return `kotomiref-dataset-${stamp}.kref.${format === 'yaml' ? 'yaml' : 'json'}`
}

function ErrorList({ items }: { items?: DatasetErrorItem[] }) {
  if (!items || items.length === 0) return null
  return (
    <Box component="ul" sx={{ m: 0, pl: 2, mt: 1 }}>
      {items.map((item, index) => (
        <Typography component="li" variant="body2" key={`${item.path}-${index}`} sx={{ mb: 0.5 }}>
          <Box component="code" sx={{ fontFamily: 'monospace' }}>{item.path}</Box>
          {': '}
          {item.message}
        </Typography>
      ))}
    </Box>
  )
}

function DatasetSummaryPanel({ summary }: { summary: DatasetSummary }) {
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
        <Chip size="small" color="primary" label={`Records in file: ${summary.input.records}`} />
        <Chip size="small" color="success" label={`Create: ${summary.records.created}`} />
        <Chip size="small" color="info" label={`Update: ${summary.records.updated}`} />
        <Chip size="small" label={`Citations: ${summary.input.citations}`} />
        <Chip size="small" label={`Self profiles: ${summary.input.selfProfiles}`} />
      </Box>
      <Typography variant="body2" color="text.secondary">
        Database: {summary.current.nodes} nodes / {summary.current.relations} relations
        {' → '}
        {summary.after.nodes} nodes / {summary.after.relations} relations
      </Typography>
      <TableContainer component={Paper} variant="outlined">
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell>Section</TableCell>
              <TableCell align="right">In file</TableCell>
              <TableCell align="right">Create</TableCell>
              <TableCell align="right">Update</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {SECTION_ORDER.map(section => {
              const row = summary.sections[section] || { total: 0, created: 0, updated: 0 }
              return (
                <TableRow key={section}>
                  <TableCell>{SECTION_LABELS[section]}</TableCell>
                  <TableCell align="right">{row.total}</TableCell>
                  <TableCell align="right">{row.created}</TableCell>
                  <TableCell align="right">{row.updated}</TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      </TableContainer>
    </Box>
  )
}

function ImportExportPage() {
  const [tab, setTab] = useState<DatasetTab>('export')

  // Export state
  const [exportFormat, setExportFormat] = useState<DatasetFormat>('json')
  const [exportText, setExportText] = useState('')
  const [exportSummary, setExportSummary] = useState<ExportSummary | null>(null)
  const [exportStateVersion, setExportStateVersion] = useState<string | null>(null)
  const [exportLoading, setExportLoading] = useState(false)
  const [exportError, setExportError] = useState<string | null>(null)

  // Sample / guide state
  const [sampleJson, setSampleJson] = useState('')
  const [sampleYaml, setSampleYaml] = useState('')
  const [sampleFormat, setSampleFormat] = useState<DatasetFormat>('json')
  const [sampleLoading, setSampleLoading] = useState(true)
  const [sampleError, setSampleError] = useState<string | null>(null)
  const [sampleStateVersion, setSampleStateVersion] = useState('')
  const [currentStateVersion, setCurrentStateVersion] = useState('')

  // Library catalog for incremental (merge-mode) references
  const [catalogText, setCatalogText] = useState('')
  const [catalogCounts, setCatalogCounts] = useState<DatasetCatalogCounts | null>(null)
  const [catalogLoading, setCatalogLoading] = useState(false)
  const [catalogError, setCatalogError] = useState<string | null>(null)

  // Import state
  const [importMode, setImportMode] = useState<ImportMode>('merge')
  const [importText, setImportText] = useState('')
  const [importFile, setImportFile] = useState<string | null>(null)
  const [importPreview, setImportPreview] = useState<DatasetResult | null>(null)
  const [importResult, setImportResult] = useState<DatasetResult | null>(null)
  const [previewing, setPreviewing] = useState(false)
  const [importing, setImporting] = useState(false)
  const [confirmReplaceOpen, setConfirmReplaceOpen] = useState(false)

  // Feedback
  const [feedback, setFeedback] = useState<FeedbackState>({
    open: false,
    message: '',
    severity: 'info'
  })

  const notify = useCallback(
    (message: string, severity: FeedbackState['severity'] = 'success') => {
      setFeedback({ open: true, message, severity })
    },
    []
  )

  const loadExport = useCallback(async (format: DatasetFormat) => {
    setExportLoading(true)
    setExportError(null)
    setExportText('')
    setExportSummary(null)
    try {
      const result = await window.dataset.exportData({ format })
      if (!result.success || typeof result.text !== 'string') {
        setExportError(result.error || 'Failed to export dataset')
        return
      }
      setExportText(result.text)
      setExportSummary(result.summary || null)
      setExportStateVersion(result.stateVersion || null)
    } catch (error) {
      setExportError(error instanceof Error ? error.message : String(error))
    } finally {
      setExportLoading(false)
    }
  }, [])

  const loadCatalog = useCallback(async () => {
    setCatalogLoading(true)
    setCatalogError(null)
    try {
      const result = await window.dataset.getCatalog()
      if (!result.success || typeof result.text !== 'string') {
        setCatalogError(result.error || 'Failed to build library catalog')
        setCatalogText('')
        setCatalogCounts(null)
        return
      }
      setCatalogText(result.text)
      setCatalogCounts(result.counts || null)
    } catch (error) {
      setCatalogError(error instanceof Error ? error.message : String(error))
      setCatalogText('')
      setCatalogCounts(null)
    } finally {
      setCatalogLoading(false)
    }
  }, [])

  useEffect(() => {
    if (tab === 'export') void loadExport(exportFormat)
  }, [tab, exportFormat, loadExport])

  useEffect(() => {
    if (tab === 'guide') void loadCatalog()
  }, [tab, loadCatalog])

  useEffect(() => {
    let active = true
    const loadSample = async () => {
      setSampleLoading(true)
      try {
        const result = await window.dataset.getSample()
        if (!active) return
        if (!result.success) {
          setSampleError(result.error || 'Failed to load example dataset')
          return
        }
        setSampleJson(result.json || '')
        setSampleYaml(result.yaml || '')
        try {
          const parsed = JSON.parse(result.json || '{}')
          if (typeof parsed.stateVersion === 'string') {
            setSampleStateVersion(parsed.stateVersion)
          }
        } catch {
          // The sample is still displayable even if this parse failed.
        }
      } catch (error) {
        if (active) setSampleError(error instanceof Error ? error.message : String(error))
      } finally {
        if (active) setSampleLoading(false)
      }
    }
    void loadSample()
    window.data.getStateVersion()
      .then(version => {
        if (active && version) setCurrentStateVersion(version)
      })
      .catch(() => {
        // Fall back to the version embedded in the export/sample.
      })
    return () => {
      active = false
    }
  }, [])

  const sampleText = sampleFormat === 'yaml' ? sampleYaml : sampleJson
  const promptStateVersion = currentStateVersion || exportStateVersion || sampleStateVersion
  const promptText = useMemo(
    () => buildLlmPrompt(promptStateVersion || '<stateVersion>'),
    [promptStateVersion]
  )
  const promptWithExample = useMemo(
    () => sampleText
      ? buildLlmPromptWithExample(promptStateVersion || '<stateVersion>', sampleText)
      : promptText,
    [promptStateVersion, sampleText, promptText]
  )
  const incrementalPrompt = useMemo(
    () => catalogText
      ? buildIncrementalPrompt(promptStateVersion || '<stateVersion>', catalogText)
      : promptText,
    [promptStateVersion, catalogText, promptText]
  )
  const exportPreviewText = useMemo(() => truncateLines(exportText, 80), [exportText])

  const copyText = useCallback(async (text: string, label: string) => {
    if (!text) {
      notify(`Nothing to copy (${label})`, 'warning')
      return
    }
    try {
      const result = await window.electron.copyText(text)
      if (result.success) notify(`${label} copied to clipboard`, 'success')
      else notify(result.error || `Failed to copy ${label}`, 'error')
    } catch (error) {
      notify(error instanceof Error ? error.message : `Failed to copy ${label}`, 'error')
    }
  }, [notify])

  const handleSaveExport = async () => {
    if (!exportText) {
      notify('There is no export to save', 'warning')
      return
    }
    try {
      const result = await window.electron.saveDatasetFile({
        content: exportText,
        defaultFileName: makeFileName(exportFormat),
        format: exportFormat
      })
      if (result.canceled) return
      if (result.success) notify(`Saved dataset to ${result.path}`, 'success')
      else notify(result.error || 'Failed to save dataset', 'error')
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Failed to save dataset', 'error')
    }
  }

  const resetImportPreview = () => {
    setImportPreview(null)
    setImportResult(null)
  }

  const handleSendToImport = (text: string) => {
    setImportFile(null)
    setImportText(text)
    setImportMode('merge')
    resetImportPreview()
    setTab('import')
    notify('Candidate moved to the Import tab for review', 'info')
  }

  const handleChooseImportFile = async () => {
    try {
      const filePath = await window.electron.selectDatasetFile()
      if (!filePath) return
      const text = await window.electron.readTextFile(filePath)
      setImportFile(filePath)
      setImportText(text)
      resetImportPreview()
      notify(`Loaded ${filePath}`, 'info')
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Failed to read dataset file', 'error')
    }
  }

  const handleValidateImport = async () => {
    if (!importText.trim()) {
      notify('Paste a dataset or choose a file first', 'warning')
      return
    }
    setPreviewing(true)
    setImportResult(null)
    try {
      const result = await window.dataset.preview({
        content: importText,
        mode: importMode,
        sourceFile: importFile
      })
      setImportPreview(result)
      if (!result.ok) notify('Dataset validation failed', 'error')
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to validate dataset'
      setImportPreview({
        ok: false,
        errors: [{ path: '$', message }]
      })
      notify(message, 'error')
    } finally {
      setPreviewing(false)
    }
  }

  const performImport = async () => {
    setImporting(true)
    setImportResult(null)
    try {
      const result = await window.dataset.importData({
        content: importText,
        mode: importMode,
        sourceFile: importFile
      })
      setImportResult(result)
      if (result.ok) {
        setImportPreview(result)
        notify(
          importMode === 'replace'
            ? 'Library replaced from dataset'
            : 'Dataset imported successfully',
          'success'
        )
        void loadExport(exportFormat)
      } else {
        notify('Import failed', 'error')
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to import dataset'
      setImportResult({
        ok: false,
        errors: [{ path: '$', message }]
      })
      notify(message, 'error')
    } finally {
      setImporting(false)
      setConfirmReplaceOpen(false)
    }
  }

  const handleApplyImport = () => {
    if (!importPreview?.ok || importResult?.ok || importing) return
    if (importMode === 'replace') {
      setConfirmReplaceOpen(true)
      return
    }
    void performImport()
  }

  const handleUseSample = () => {
    const sample = sampleFormat === 'yaml' ? sampleYaml : sampleJson
    if (!sample) {
      notify('The example dataset is not loaded yet', 'warning')
      return
    }
    setImportFile(null)
    setImportText(sample)
    setImportMode('merge')
    resetImportPreview()
    setTab('import')
    notify(`Example (${sampleFormat.toUpperCase()}) loaded into the import editor`, 'info')
  }

  const replaceNodes = importPreview?.summary?.current.nodes
  const replaceRelations = importPreview?.summary?.current.relations
  const replaceRecords = importPreview?.summary?.input.records
  const catalogTotal = catalogCounts
    ? Object.values(catalogCounts).reduce((sum, count) => sum + count, 0)
    : 0

  return (
    <Layout>
      <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2.5, width: '100%' }}>
        <Box>
          <Typography variant="h4" gutterBottom>
            Import / Export
          </Typography>
          <Typography variant="body2" color="text.secondary">
            Move the complete Kotomiref knowledge model in and out as one LLM-friendly JSON or YAML dataset.
            Profiles, signatures and per-profile citations are first-class records; AI4S provenance and identifiers are preserved.
            The AI Ingest tab can also let an LLM read the current library and draft a merge-mode candidate for your review.
          </Typography>
        </Box>

        <Tabs
          value={tab}
          onChange={(_event, value: DatasetTab) => setTab(value)}
          variant="scrollable"
          scrollButtons="auto"
        >
          <Tab value="export" label="Export" />
          <Tab value="import" label="Import" />
          <Tab value="ai" label="AI Ingest" />
          <Tab value="guide" label="Format & LLM" />
        </Tabs>

        {tab === 'export' && (
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2.5 }}>
            <Paper sx={{ p: 3 }}>
              <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 2, mb: 2 }}>
                <Box sx={{ flexGrow: 1 }}>
                  <Typography variant="h6">Library export</Typography>
                  <Typography variant="body2" color="text.secondary">
                    A full snapshot of the current database. Internal node ids are not exposed; profile records use their stable profileId.
                    The Format &amp; LLM catalog lists the same export ids for incremental references.
                  </Typography>
                </Box>
                <ToggleButtonGroup
                  exclusive
                  size="small"
                  value={exportFormat}
                  onChange={(_event, value: DatasetFormat | null) => {
                    if (value) setExportFormat(value)
                  }}
                >
                  <ToggleButton value="json">JSON</ToggleButton>
                  <ToggleButton value="yaml">YAML</ToggleButton>
                </ToggleButtonGroup>
                <Button variant="outlined" onClick={() => void loadExport(exportFormat)} disabled={exportLoading}>
                  Refresh
                </Button>
                <Button variant="outlined" onClick={() => void copyText(exportText, 'Export')} disabled={!exportText || exportLoading}>
                  Copy
                </Button>
                <Button variant="contained" onClick={() => void handleSaveExport()} disabled={!exportText || exportLoading}>
                  Save File
                </Button>
              </Box>

              {exportLoading ? (
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, py: 4 }}>
                  <CircularProgress size={24} />
                  <Typography variant="body2" color="text.secondary">Building export…</Typography>
                </Box>
              ) : exportError ? (
                <Alert severity="error">{exportError}</Alert>
              ) : exportSummary ? (
                <>
                  <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, mb: 1.5 }}>
                    <Chip label={`${exportSummary.records} records`} color="primary" size="small" />
                    <Chip label={`${exportSummary.profiles} profiles`} size="small" />
                    <Chip label={`${exportSummary.citations} citations`} size="small" />
                    <Chip label={`${exportSummary.entities} entities`} size="small" />
                    <Chip label={`${exportSummary.articles} articles`} size="small" />
                    <Chip label={`${exportSummary.signatures} signatures`} size="small" />
                    <Chip label={`${exportSummary.authors} authors`} size="small" />
                    <Chip label={`${exportSummary.affiliations} affiliations`} size="small" />
                    <Chip label={`${exportSummary.domains} domains`} size="small" />
                    {exportStateVersion && (
                      <Chip label={`stateVersion ${exportStateVersion}`} size="small" variant="outlined" />
                    )}
                  </Box>
                  <Divider sx={{ my: 2 }} />
                  <Typography variant="subtitle2" gutterBottom>
                    {exportFormat.toUpperCase()} preview ({exportText.length.toLocaleString()} characters)
                  </Typography>
                  <Box component="pre" sx={CODE_SX}>{exportPreviewText}</Box>
                </>
              ) : (
                <Typography variant="body2" color="text.secondary">No export data available.</Typography>
              )}
            </Paper>
          </Box>
        )}

        {tab === 'import' && (
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2.5 }}>
            <Paper sx={{ p: 3 }}>
              <Typography variant="h6" gutterBottom>Import a dataset</Typography>
              <Alert severity="info" sx={{ mb: 2 }}>
                <strong>Merge</strong> may reference existing library records by their catalog/export id without repeating them,
                upserts matching records, and keeps database data not mentioned in the file.
                <strong> Replace</strong> requires every reference to resolve inside the file, clears knowledge data first and restores the file snapshot.
                Existing ids are listed under <em>Format &amp; LLM → Existing library catalog</em>.
              </Alert>

              <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 2, mb: 2 }}>
                <ToggleButtonGroup
                  exclusive
                  size="small"
                  value={importMode}
                  onChange={(_event, value: ImportMode | null) => {
                    if (!value) return
                    setImportMode(value)
                    resetImportPreview()
                  }}
                >
                  <ToggleButton value="merge">Merge / upsert</ToggleButton>
                  <ToggleButton value="replace">Replace</ToggleButton>
                </ToggleButtonGroup>
                <Button variant="outlined" onClick={() => void handleChooseImportFile()}>
                  Choose File
                </Button>
                {importFile && (
                  <Typography variant="caption" color="text.secondary" sx={{ wordBreak: 'break-all' }}>
                    {importFile}
                  </Typography>
                )}
                <Box sx={{ flexGrow: 1 }} />
                <Button
                  variant="text"
                  onClick={() => {
                    setImportText('')
                    setImportFile(null)
                    resetImportPreview()
                  }}
                >
                  Clear
                </Button>
              </Box>

              <TextField
                label="Dataset content (JSON or YAML)"
                multiline
                minRows={10}
                maxRows={22}
                fullWidth
                value={importText}
                onChange={(event) => {
                  setImportText(event.target.value)
                  resetImportPreview()
                }}
                placeholder='{"format":"kotomiref.dataset","formatVersion":"2.0","stateVersion":"…","domains":[…]}'
                InputProps={{ sx: { fontFamily: 'monospace', fontSize: '0.82rem' } }}
              />

              <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 2, mt: 2, alignItems: 'center' }}>
                <Button
                  variant="contained"
                  onClick={() => void handleValidateImport()}
                  disabled={previewing || importing || !importText.trim()}
                >
                  {previewing ? 'Validating…' : 'Validate & Preview'}
                </Button>
                <Button
                  variant="outlined"
                  color={importMode === 'replace' ? 'warning' : 'primary'}
                  onClick={handleApplyImport}
                  disabled={!importPreview?.ok || importing || previewing || !!importResult?.ok}
                >
                  {importing ? 'Importing…' : 'Apply Import'}
                </Button>
                {importMode === 'replace' && importPreview?.ok && !importResult?.ok && (
                  <Typography variant="caption" color="warning.main">
                    Replace mode will ask for confirmation.
                  </Typography>
                )}
              </Box>
            </Paper>

            {previewing && (
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 2 }}>
                <CircularProgress size={22} />
                <Typography variant="body2" color="text.secondary">Validating against the current database…</Typography>
              </Box>
            )}

            {importResult && !importResult.ok && (
              <Alert severity="error">
                Import failed.
                <ErrorList items={importResult.errors} />
              </Alert>
            )}

            {importPreview && (
              <Paper sx={{ p: 3 }}>
                {!importPreview.ok ? (
                  <Alert severity="error">
                    Dataset validation failed. Nothing was written.
                    <ErrorList items={importPreview.errors} />
                  </Alert>
                ) : (
                  <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                    <Alert severity="success">
                      {importResult?.ok
                        ? 'Import completed.'
                        : 'Dataset is valid. Review the counts and apply it when ready.'}
                    </Alert>

                    {importPreview.detectedFormat && (
                      <Typography variant="body2" color="text.secondary">
                        Detected format: {importPreview.detectedFormat.toUpperCase()}
                        {importPreview.envelope?.stateVersion ? ` · stateVersion ${importPreview.envelope.stateVersion}` : ''}
                        {importPreview.envelope?.id ? ` · batch ${importPreview.envelope.id}` : ''}
                      </Typography>
                    )}

                    {importMode === 'replace' && (
                      <Alert severity="warning">
                        Replace mode will delete the current knowledge data
                        {replaceNodes !== undefined ? ` (${replaceNodes} nodes, ${replaceRelations} relations)` : ''}
                        {replaceRecords !== undefined ? ` and restore ${replaceRecords} records from this file` : ''}.
                      </Alert>
                    )}

                    {importPreview.summary && <DatasetSummaryPanel summary={importPreview.summary} />}

                    {importPreview.warnings && importPreview.warnings.length > 0 && (
                      <Alert severity="warning">
                        Warnings
                        <ErrorList items={importPreview.warnings} />
                      </Alert>
                    )}
                  </Box>
                )}
              </Paper>
            )}
          </Box>
        )}

        {tab === 'guide' && (
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2.5 }}>
            <Paper sx={{ p: 3 }}>
              <Typography variant="h6" gutterBottom>Format essentials</Typography>
              <Box component="ul" sx={{ m: 0, pl: 2.5, display: 'flex', flexDirection: 'column', gap: 0.75 }}>
                {FORMAT_ESSENTIALS.map(item => (
                  <Typography component="li" variant="body2" key={item}>{item}</Typography>
                ))}
              </Box>
              <Divider sx={{ my: 2.5 }} />
              <Typography variant="subtitle2" gutterBottom>LLM prompt</Typography>
              <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
                Copy these instructions into your LLM. The prompt is kept in sync with the importer&apos;s current validation rules and stateVersion.
                For incremental work, copy the prompt together with the existing library ids from the catalog section below.
              </Typography>
              <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1.5, mb: 1.5 }}>
                <Button
                  variant="contained"
                  size="small"
                  onClick={() => void copyText(promptText, 'LLM prompt')}
                  disabled={!promptStateVersion}
                >
                  Copy LLM Prompt
                </Button>
                <Button
                  variant="outlined"
                  size="small"
                  onClick={() => void copyText(promptWithExample, 'LLM prompt + example')}
                  disabled={!sampleText}
                >
                  Copy Prompt + Example
                </Button>
              </Box>
              <Accordion>
                <AccordionSummary expandIcon={<ExpandMoreIcon />}>
                  <Typography variant="body2">Show LLM prompt</Typography>
                </AccordionSummary>
                <AccordionDetails>
                  <Box component="pre" sx={CODE_SX}>{promptText}</Box>
                </AccordionDetails>
              </Accordion>
            </Paper>

            <Paper sx={{ p: 3 }}>
              <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1.5, mb: 1.5 }}>
                <Box sx={{ flexGrow: 1 }}>
                  <Typography variant="h6">Existing library catalog</Typography>
                  <Typography variant="body2" color="text.secondary">
                    Merge files may reference these existing ids without repeating the records. The catalog uses the same ids as Export.
                    Refresh it after the library changes, then give it to your LLM with the prompt.
                  </Typography>
                </Box>
                <Button
                  variant="outlined"
                  size="small"
                  onClick={() => void loadCatalog()}
                  disabled={catalogLoading}
                >
                  Refresh Catalog
                </Button>
                <Button
                  variant="outlined"
                  size="small"
                  onClick={() => void copyText(catalogText, 'Library catalog')}
                  disabled={!catalogText}
                >
                  Copy Catalog
                </Button>
                <Button
                  variant="contained"
                  size="small"
                  onClick={() => void copyText(incrementalPrompt, 'Incremental prompt')}
                  disabled={!catalogText || !promptStateVersion}
                >
                  Copy Incremental Prompt
                </Button>
              </Box>

              {catalogLoading ? (
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, py: 2 }}>
                  <CircularProgress size={22} />
                  <Typography variant="body2" color="text.secondary">Building library catalog…</Typography>
                </Box>
              ) : catalogError ? (
                <Alert severity="error">{catalogError}</Alert>
              ) : catalogCounts ? (
                <>
                  <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, mb: 1 }}>
                    <Chip size="small" color="primary" label={`${catalogCounts.profiles} profiles`} />
                    <Chip size="small" label={`${catalogCounts.entities} entities`} />
                    <Chip size="small" label={`${catalogCounts.articles} articles`} />
                    <Chip size="small" label={`${catalogCounts.signatures} signatures`} />
                    <Chip size="small" label={`${catalogCounts.authors} authors`} />
                    <Chip size="small" label={`${catalogCounts.affiliations} affiliations`} />
                    <Chip size="small" label={`${catalogCounts.domains} domains`} />
                  </Box>
                  {catalogTotal === 0 ? (
                    <Alert severity="info">The library is empty. Import an initial dataset or add records first.</Alert>
                  ) : (
                    <Accordion>
                      <AccordionSummary expandIcon={<ExpandMoreIcon />}>
                        <Typography variant="body2">Show library catalog</Typography>
                      </AccordionSummary>
                      <AccordionDetails>
                        <Box component="pre" sx={CODE_SX}>{catalogText}</Box>
                      </AccordionDetails>
                    </Accordion>
                  )}
                </>
              ) : (
                <Typography variant="body2" color="text.secondary">No library catalog data available.</Typography>
              )}
            </Paper>

            <Paper sx={{ p: 3 }}>
              <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1.5, mb: 1.5 }}>
                <Box sx={{ flexGrow: 1 }}>
                  <Typography variant="h6">Example dataset</Typography>
                  <Typography variant="body2" color="text.secondary">
                    A complete sample with domains, all entity kinds and relations, authors, affiliations, reusable signatures, articles, profiles and per-profile citations.
                  </Typography>
                </Box>
                <ToggleButtonGroup
                  exclusive
                  size="small"
                  value={sampleFormat}
                  onChange={(_event, value: DatasetFormat | null) => {
                    if (value) setSampleFormat(value)
                  }}
                >
                  <ToggleButton value="json">JSON</ToggleButton>
                  <ToggleButton value="yaml">YAML</ToggleButton>
                </ToggleButtonGroup>
                <Button variant="outlined" size="small" onClick={() => void copyText(sampleText, 'Sample dataset')} disabled={!sampleText}>
                  Copy Sample
                </Button>
                <Button variant="outlined" size="small" onClick={handleUseSample} disabled={!sampleText}>
                  Use in Import
                </Button>
              </Box>

              {sampleLoading ? (
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, py: 3 }}>
                  <CircularProgress size={22} />
                  <Typography variant="body2" color="text.secondary">Loading example…</Typography>
                </Box>
              ) : sampleError ? (
                <Alert severity="error">{sampleError}</Alert>
              ) : (
                <Box component="pre" sx={CODE_SX}>{sampleText}</Box>
              )}
            </Paper>

            <Paper sx={{ p: 3 }}>
              <Typography variant="h6" gutterBottom>Field reference</Typography>
              <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
                {FIELD_HINTS.map(hint => (
                  <Box key={hint.section}>
                    <Typography variant="subtitle2">{hint.section}</Typography>
                    <Typography variant="body2" sx={{ fontFamily: 'monospace', mt: 0.25, wordBreak: 'break-word' }}>
                      {hint.fields}
                    </Typography>
                    <Typography variant="caption" color="text.secondary" display="block" sx={{ mt: 0.25 }}>
                      {hint.note}
                    </Typography>
                  </Box>
                ))}
              </Box>
            </Paper>
          </Box>
        )}

        <Box sx={{ display: tab === 'ai' ? 'block' : 'none' }}>
          <AIIngestPanel
            formatPrompt={promptText}
            promptReady={Boolean(promptStateVersion)}
            onSendToImport={handleSendToImport}
          />
        </Box>
      </Box>

      <Dialog open={confirmReplaceOpen} onClose={() => setConfirmReplaceOpen(false)}>
        <DialogTitle>Replace current library?</DialogTitle>
        <DialogContent>
          <DialogContentText>
            Replace mode will delete all current knowledge data
            {replaceNodes !== undefined ? ` (${replaceNodes} nodes, ${replaceRelations} relations)` : ''}
            {replaceRecords !== undefined ? ` and restore ${replaceRecords} records from this file` : ''}.
            This cannot be undone. Consider exporting a snapshot first.
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setConfirmReplaceOpen(false)} disabled={importing}>Cancel</Button>
          <Button
            color="warning"
            variant="contained"
            onClick={() => void performImport()}
            disabled={importing}
          >
            {importing ? 'Replacing…' : 'Replace and Import'}
          </Button>
        </DialogActions>
      </Dialog>

      <Snackbar
        open={feedback.open}
        autoHideDuration={4500}
        onClose={() => setFeedback(previous => ({ ...previous, open: false }))}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      >
        <Alert
          severity={feedback.severity}
          onClose={() => setFeedback(previous => ({ ...previous, open: false }))}
          variant="filled"
          sx={{ width: '100%' }}
        >
          {feedback.message}
        </Alert>
      </Snackbar>
    </Layout>
  )
}

export default ImportExportPage
