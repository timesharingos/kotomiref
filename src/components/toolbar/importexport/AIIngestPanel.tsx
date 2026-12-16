import { useEffect, useRef, useState } from 'react'
import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  Divider,
  IconButton,
  Paper,
  TextField,
  Typography
} from '@mui/material'
import { useNavigate } from 'react-router'
import SmartToyIcon from '@mui/icons-material/SmartToy'
import PlayArrowIcon from '@mui/icons-material/PlayArrow'
import StopIcon from '@mui/icons-material/Stop'
import AttachFileIcon from '@mui/icons-material/AttachFile'
import SendIcon from '@mui/icons-material/Send'
import ContentCopyIcon from '@mui/icons-material/ContentCopy'
import SettingsIcon from '@mui/icons-material/Settings'
import CheckCircleIcon from '@mui/icons-material/CheckCircle'
import ErrorOutlineIcon from '@mui/icons-material/ErrorOutline'
import BuildIcon from '@mui/icons-material/Build'
import DeleteIcon from '@mui/icons-material/Delete'

interface AIIngestPanelProps {
  formatPrompt: string
  promptReady: boolean
  onSendToImport: (text: string) => void
}

interface LlmConfigView {
  baseUrl: string
  model: string
  maxToolRounds: number
  hasApiKey: boolean
  encryptionAvailable: boolean
  configured: boolean
}

interface Attachment {
  name: string
  text: string
  characters: number
  truncated: boolean
  format: string
}

type TraceKind = 'assistant' | 'tool_call' | 'tool_result' | 'submitted' | 'error' | 'cancelled'

interface TraceItem {
  kind: TraceKind
  round?: number
  callId?: string
  name?: string
  argsPreview?: string
  ok?: boolean
  summary?: string
  content?: string
  message?: string
}

interface Notice {
  severity: 'success' | 'error' | 'warning' | 'info'
  message: string
}

interface RunSummary {
  total: number
  created: number
  updated: number
}

interface UsageView {
  prompt_tokens: number
  completion_tokens: number
  total_tokens: number
}

interface AiDraft {
  task: string
  sourceText: string
  attachments: Attachment[]
  trace: TraceItem[]
  runError: string | null
  runSummary: RunSummary | null
  runWarnings: number
  usage: UsageView | null
  outputText: string
}

// Keep the working draft across route changes inside this app session. It is
// intentionally memory-only: source text, attachments and candidates are not
// written to disk. A running agent is cancelled when the page unmounts.
let aiDraft: AiDraft | null = null

function makeRunId(): string {
  const random = Math.random().toString(36).slice(2, 10)
  return `run_${Date.now()}_${random}`
}

function TraceRow({ item }: { item: TraceItem }) {
  if (item.kind === 'assistant') {
    return (
      <Box sx={{ display: 'flex', gap: 1.25, py: 1 }}>
        <SmartToyIcon fontSize="small" sx={{ color: 'primary.main', mt: 0.25 }} />
        <Box sx={{ flexGrow: 1, minWidth: 0 }}>
          <Typography variant="caption" color="text.secondary">Assistant (round {item.round})</Typography>
          <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
            {item.content}
          </Typography>
        </Box>
      </Box>
    )
  }
  if (item.kind === 'tool_call') {
    return (
      <Box sx={{ display: 'flex', gap: 1.25, py: 1 }}>
        <BuildIcon fontSize="small" sx={{ color: 'info.main', mt: 0.25 }} />
        <Box sx={{ flexGrow: 1, minWidth: 0 }}>
          <Typography variant="body2">
            Calling <Box component="code" sx={{ fontFamily: 'monospace' }}>{item.name}</Box>
          </Typography>
          {item.argsPreview && (
            <Typography
              variant="caption"
              color="text.secondary"
              sx={{ display: 'block', fontFamily: 'monospace', whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}
            >
              {item.argsPreview}
            </Typography>
          )}
        </Box>
      </Box>
    )
  }
  if (item.kind === 'tool_result') {
    const ok = item.ok === true
    return (
      <Box sx={{ display: 'flex', gap: 1.25, py: 1 }}>
        {ok
          ? <CheckCircleIcon fontSize="small" sx={{ color: 'success.main', mt: 0.25 }} />
          : <ErrorOutlineIcon fontSize="small" sx={{ color: 'error.main', mt: 0.25 }} />}
        <Box sx={{ flexGrow: 1, minWidth: 0 }}>
          <Typography variant="caption" color="text.secondary">
            <Box component="code" sx={{ fontFamily: 'monospace' }}>{item.name}</Box> result
          </Typography>
          <Typography variant="body2" sx={{ wordBreak: 'break-word' }}>{item.summary}</Typography>
        </Box>
      </Box>
    )
  }
  if (item.kind === 'submitted') {
    return (
      <Box sx={{ display: 'flex', gap: 1.25, py: 1 }}>
        <CheckCircleIcon fontSize="small" sx={{ color: 'success.main', mt: 0.25 }} />
        <Box sx={{ flexGrow: 1 }}>
          <Typography variant="body2" fontWeight={600}>Candidate ready for human review</Typography>
          <Typography variant="caption" color="text.secondary">{item.summary}</Typography>
        </Box>
      </Box>
    )
  }
  if (item.kind === 'cancelled') {
    return (
      <Box sx={{ display: 'flex', gap: 1.25, py: 1 }}>
        <ErrorOutlineIcon fontSize="small" sx={{ color: 'warning.main', mt: 0.25 }} />
        <Typography variant="body2" color="warning.main">{item.message || 'Run cancelled'}</Typography>
      </Box>
    )
  }
  return (
    <Box sx={{ display: 'flex', gap: 1.25, py: 1 }}>
      <ErrorOutlineIcon fontSize="small" sx={{ color: 'error.main', mt: 0.25 }} />
      <Typography variant="body2" color="error.main" sx={{ wordBreak: 'break-word' }}>
        {item.message || 'Agent error'}
      </Typography>
    </Box>
  )
}

function AIIngestPanel({ formatPrompt, promptReady, onSendToImport }: AIIngestPanelProps) {
  const navigate = useNavigate()
  const [config, setConfig] = useState<LlmConfigView | null>(null)
  const [configLoading, setConfigLoading] = useState(true)
  const [configError, setConfigError] = useState<string | null>(null)

  const [task, setTask] = useState(aiDraft?.task ?? '')
  const [sourceText, setSourceText] = useState(aiDraft?.sourceText ?? '')
  const [attachments, setAttachments] = useState<Attachment[]>(aiDraft?.attachments ?? [])
  const [attaching, setAttaching] = useState(false)

  const [running, setRunning] = useState(false)
  const [activeRunId, setActiveRunId] = useState<string | null>(null)
  const activeRunIdRef = useRef<string | null>(null)
  const [trace, setTrace] = useState<TraceItem[]>(aiDraft?.trace ?? [])
  const [runError, setRunError] = useState<string | null>(aiDraft?.runError ?? null)
  const [runSummary, setRunSummary] = useState<RunSummary | null>(aiDraft?.runSummary ?? null)
  const [runWarnings, setRunWarnings] = useState(aiDraft?.runWarnings ?? 0)
  const [usage, setUsage] = useState<UsageView | null>(aiDraft?.usage ?? null)
  const [outputText, setOutputText] = useState(aiDraft?.outputText ?? '')
  const [notice, setNotice] = useState<Notice | null>(null)
  const traceRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    let active = true
    window.llm.getConfig()
      .then((result) => {
        if (!active) return
        if (!result.success || !result.config) {
          setConfigError(result.error || 'Failed to load LLM configuration')
          return
        }
        setConfig(result.config)
      })
      .catch((error) => {
        if (active) setConfigError(error instanceof Error ? error.message : String(error))
      })
      .finally(() => {
        if (active) setConfigLoading(false)
      })
    return () => {
      active = false
    }
  }, [])

  useEffect(() => {
    window.llm.onProgress((event) => {
      if (!event.runId || event.runId !== activeRunIdRef.current) return
      setTrace(previous => [...previous, {
        kind: event.kind,
        round: event.round,
        callId: event.callId,
        name: event.name,
        argsPreview: event.argsPreview,
        ok: event.ok,
        summary: event.summary,
        content: event.content,
        message: event.message,
      }])
    })
    return () => {
      window.llm.offProgress()
      if (activeRunIdRef.current) {
        void window.llm.cancel(activeRunIdRef.current)
      }
    }
  }, [])

  useEffect(() => {
    if (traceRef.current) {
      traceRef.current.scrollTop = traceRef.current.scrollHeight
    }
  }, [trace])

  useEffect(() => {
    aiDraft = {
      task,
      sourceText,
      attachments,
      trace,
      runError,
      runSummary,
      runWarnings,
      usage,
      outputText,
    }
  }, [task, sourceText, attachments, trace, runError, runSummary, runWarnings, usage, outputText])

  const attachmentsChars = attachments.reduce((sum, attachment) => sum + attachment.text.length, 0)

  const handleAttach = async () => {
    if (attaching || running) return
    if (attachments.length >= 8) {
      setNotice({ severity: 'warning', message: 'At most 8 attachments are included in a run.' })
      return
    }
    setNotice(null)
    setAttaching(true)
    try {
      const result = await window.llm.chooseSourceFile()
      if (!result.success) {
        setNotice({ severity: 'error', message: result.error || 'Failed to read the local file' })
        return
      }
      if (result.canceled) return
      const text = result.text || ''
      setAttachments(previous => [...previous, {
        name: result.name || 'attachment',
        text,
        characters: result.characters ?? text.length,
        truncated: !!result.truncated,
        format: result.format || 'text',
      }])
      setNotice({
        severity: result.truncated ? 'warning' : 'info',
        message: result.truncated
          ? `Attached ${result.name}. The file is long and its text was truncated.`
          : `Attached ${result.name}.`
      })
    } catch (error) {
      setNotice({ severity: 'error', message: error instanceof Error ? error.message : String(error) })
    } finally {
      setAttaching(false)
    }
  }

  const handleRemoveAttachment = (index: number) => {
    setAttachments(previous => previous.filter((_, itemIndex) => itemIndex !== index))
  }

  const handleClearDraft = () => {
    if (running) return
    aiDraft = null
    setTask('')
    setSourceText('')
    setAttachments([])
    setTrace([])
    setRunError(null)
    setRunSummary(null)
    setRunWarnings(0)
    setUsage(null)
    setOutputText('')
    setNotice(null)
  }

  const handleRun = async () => {
    if (running) return
    if (!config?.configured) {
      setNotice({ severity: 'warning', message: 'Configure an LLM provider in Settings first.' })
      return
    }
    if (!promptReady || !formatPrompt.trim()) {
      setNotice({ severity: 'warning', message: 'The dataset format prompt is still loading. Try again in a moment.' })
      return
    }
    if (!task.trim()) {
      setNotice({ severity: 'warning', message: 'Enter a task for the agent first.' })
      return
    }
    const runId = makeRunId()
    activeRunIdRef.current = runId
    setActiveRunId(runId)
    setRunning(true)
    setTrace([])
    setRunError(null)
    setRunSummary(null)
    setRunWarnings(0)
    setUsage(null)
    setNotice(null)
    try {
      const result = await window.llm.run({
        runId,
        task,
        sourceText,
        attachments: attachments.map(attachment => ({ name: attachment.name, text: attachment.text })),
        formatPrompt,
      })
      const mappedTrace = (result.trace || []).map(item => ({
        kind: item.kind,
        round: item.round,
        callId: item.callId,
        name: item.name,
        argsPreview: item.argsPreview,
        ok: item.ok,
        summary: item.summary,
        content: item.content,
        message: item.message,
      }))
      setTrace(previous => (mappedTrace.length > 0 ? mappedTrace : previous))
      if (result.success && typeof result.text === 'string') {
        setOutputText(result.text)
        setRunSummary(result.summary?.records || null)
        setRunWarnings(result.warnings?.length || 0)
        setUsage(result.usage || null)
        setNotice({
          severity: 'success',
          message: 'Candidate dataset ready. Review and edit it below, then send it to Import for validation and confirmation.'
        })
      } else if (result.cancelled) {
        setNotice({ severity: 'info', message: 'Agent run cancelled.' })
      } else {
        setRunError(result.error || 'The AI run failed')
      }
    } catch (error) {
      setRunError(error instanceof Error ? error.message : String(error))
    } finally {
      setRunning(false)
      setActiveRunId(null)
      activeRunIdRef.current = null
    }
  }

  const handleCancel = async () => {
    if (!activeRunId) return
    setNotice({ severity: 'info', message: 'Cancelling the run…' })
    try {
      await window.llm.cancel(activeRunId)
    } catch (error) {
      setNotice({ severity: 'error', message: error instanceof Error ? error.message : String(error) })
    }
  }

  const handleSendToImport = () => {
    if (!outputText.trim()) {
      setNotice({ severity: 'warning', message: 'There is no candidate dataset to send.' })
      return
    }
    onSendToImport(outputText)
  }

  const handleCopy = async () => {
    if (!outputText.trim()) return
    try {
      const result = await window.electron.copyText(outputText)
      if (result.success) setNotice({ severity: 'success', message: 'Candidate JSON copied to clipboard.' })
      else setNotice({ severity: 'error', message: result.error || 'Failed to copy candidate' })
    } catch (error) {
      setNotice({ severity: 'error', message: error instanceof Error ? error.message : String(error) })
    }
  }

  const providerLabel = config?.configured
    ? `Model ${config.model} · ${config.baseUrl}`
    : 'No LLM provider configured'

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2.5 }}>
      <Paper sx={{ p: 2.5 }}>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1.5 }}>
          <SmartToyIcon color="primary" />
          <Box sx={{ flexGrow: 1, minWidth: 220 }}>
            <Typography variant="h6">AI Ingest agent</Typography>
            <Typography variant="body2" color="text.secondary">
              The agent can read the current library with read-only tools and draft a merge-mode candidate.
              It never writes to the database; you review and edit the candidate before sending it to Import.
            </Typography>
          </Box>
          <Button
            variant="outlined"
            size="small"
            startIcon={<SettingsIcon />}
            onClick={() => navigate('/settings')}
            disabled={running}
          >
            Open LLM Settings
          </Button>
        </Box>

        <Box sx={{ mt: 1.5 }}>
          {configLoading ? (
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}>
              <CircularProgress size={18} />
              <Typography variant="body2" color="text.secondary">Loading LLM configuration…</Typography>
            </Box>
          ) : configError ? (
            <Alert severity="error">{configError}</Alert>
          ) : config?.configured ? (
            <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
              <Chip size="small" color="primary" label={`Model: ${config.model}`} />
              <Chip size="small" label={`Base URL: ${config.baseUrl}`} sx={{ maxWidth: '100%' }} />
              <Chip size="small" color={config.hasApiKey ? 'success' : 'default'} label={config.hasApiKey ? 'API key configured' : 'No API key'} />
              {!config.encryptionAvailable && (
                <Chip size="small" color="warning" label="Session-only key (OS encryption unavailable)" />
              )}
            </Box>
          ) : (
            <Alert severity="warning">
              {providerLabel}. Open Settings → LLM Provider (AI Ingest) to configure a base URL and model before running the agent.
            </Alert>
          )}
        </Box>
      </Paper>

      <Paper sx={{ p: 3 }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1 }}>
          <Typography variant="h6" sx={{ flexGrow: 1 }}>Task and source material</Typography>
          <Button
            variant="text"
            size="small"
            onClick={handleClearDraft}
            disabled={running}
          >
            Clear draft
          </Button>
        </Box>
        <Alert severity="info" sx={{ mb: 2 }}>
          The agent can inspect current library records, read attached local PDFs/text files and existing library article files,
          and fetch public URLs/DOIs. Tool results, attachments and source text are sent to the configured LLM provider.
          Try to avoid attaching sensitive material you do not want sent.
        </Alert>

        <TextField
          label="Task for the agent"
          value={task}
          onChange={(event) => setTask(event.target.value)}
          multiline
          minRows={2}
          fullWidth
          required
          placeholder="e.g. Add the attached paper as a new article. Cite existing library works by their ids and tag existing entities where appropriate."
          helperText="Required. You can mention URLs, DOIs, an existing article title/id, or ask the agent to extend/correct library records."
          disabled={running}
        />

        <TextField
          label="Source material (optional)"
          value={sourceText}
          onChange={(event) => setSourceText(event.target.value)}
          multiline
          minRows={6}
          fullWidth
          sx={{ mt: 2 }}
          placeholder="Paste an abstract, excerpts, notes, references or other text to ingest..."
          helperText="Pasted text is included in the prompt. For long PDFs, use the attachment button below."
          disabled={running}
        />

        <Divider sx={{ my: 2 }} />

        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1.5 }}>
          <Button
            variant="outlined"
            startIcon={attaching ? <CircularProgress size={16} /> : <AttachFileIcon />}
            onClick={() => void handleAttach()}
            disabled={attaching || running || attachments.length >= 8}
          >
            {attaching ? 'Reading file…' : 'Attach PDF / Text'}
          </Button>
          <Typography variant="caption" color="text.secondary">
            Local PDF, TXT, Markdown, DOCX or HTML files; up to 8 files. Long files are truncated for the prompt.
            {attachments.length > 0 ? ` ${attachments.length} attached · ${attachmentsChars.toLocaleString()} characters.` : ''}
          </Typography>
        </Box>

        {attachments.length > 0 && (
          <Box sx={{ mt: 1.5, display: 'flex', flexDirection: 'column', gap: 1 }}>
            {attachments.map((attachment, index) => (
              <Box
                key={`${attachment.name}-${index}`}
                sx={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 1.25,
                  px: 1.5,
                  py: 1,
                  border: '1px solid',
                  borderColor: 'divider',
                  borderRadius: 1,
                }}
              >
                <AttachFileIcon fontSize="small" color="action" />
                <Box sx={{ flexGrow: 1, minWidth: 0 }}>
                  <Typography variant="body2" noWrap>{attachment.name}</Typography>
                  <Typography variant="caption" color="text.secondary">
                    {attachment.format.toUpperCase()} · {attachment.text.length.toLocaleString()} characters
                    {attachment.truncated ? ' · truncated' : ''}
                  </Typography>
                </Box>
                <IconButton
                  size="small"
                  aria-label={`Remove ${attachment.name}`}
                  onClick={() => handleRemoveAttachment(index)}
                  disabled={running}
                >
                  <DeleteIcon fontSize="small" />
                </IconButton>
              </Box>
            ))}
          </Box>
        )}

        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1.5, mt: 2.5 }}>
          <Button
            variant="contained"
            startIcon={running ? <CircularProgress size={16} color="inherit" /> : <PlayArrowIcon />}
            onClick={() => void handleRun()}
            disabled={running || !task.trim() || !config?.configured || !promptReady || attaching}
          >
            {running ? 'Agent is working…' : 'Run AI Agent'}
          </Button>
          {running && (
            <Button
              variant="outlined"
              color="warning"
              startIcon={<StopIcon />}
              onClick={() => void handleCancel()}
            >
              Cancel Run
            </Button>
          )}
          {!promptReady && (
            <Typography variant="caption" color="text.secondary">Loading dataset format prompt…</Typography>
          )}
          {running && (
            <Typography variant="caption" color="text.secondary">
              Keep this page open; navigating away cancels the run.
            </Typography>
          )}
        </Box>

        {runError && (
          <Alert severity="error" sx={{ mt: 2 }}>
            {runError}
          </Alert>
        )}
        {notice && (
          <Alert severity={notice.severity} sx={{ mt: 2 }}>
            {notice.message}
          </Alert>
        )}
      </Paper>

      {(running || trace.length > 0) && (
        <Paper sx={{ p: 3 }}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, mb: 1 }}>
            <Typography variant="h6" sx={{ flexGrow: 1 }}>Agent trace</Typography>
            {running && <CircularProgress size={18} />}
            {!running && runSummary && (
              <>
                <Chip size="small" color="success" label={`${runSummary.created} create`} />
                <Chip size="small" color="info" label={`${runSummary.updated} update`} />
                {runWarnings > 0 && <Chip size="small" color="warning" label={`${runWarnings} warning${runWarnings === 1 ? '' : 's'}`} />}
                {usage && <Chip size="small" label={`${usage.total_tokens.toLocaleString()} tokens`} />}
              </>
            )}
          </Box>
          <Box
            ref={traceRef}
            sx={{
              maxHeight: 360,
              overflow: 'auto',
              pr: 1,
              '& > * + *': { borderTop: '1px solid', borderColor: 'divider' }
            }}
          >
            {trace.map((item, index) => (
              <TraceRow key={`${item.kind}-${item.callId || item.round || index}-${index}`} item={item} />
            ))}
          </Box>
        </Paper>
      )}

      {outputText && (
        <Paper sx={{ p: 3 }}>
          <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1.5, mb: 1.5 }}>
            <Box sx={{ flexGrow: 1 }}>
              <Typography variant="h6">Candidate dataset</Typography>
              <Typography variant="body2" color="text.secondary">
                Review and edit freely. Send it to Import to validate, preview and apply; nothing is written until you confirm there.
              </Typography>
            </Box>
            <Button
              variant="outlined"
              startIcon={<ContentCopyIcon />}
              onClick={() => void handleCopy()}
              disabled={running}
            >
              Copy JSON
            </Button>
            <Button
              variant="contained"
              startIcon={<SendIcon />}
              onClick={handleSendToImport}
              disabled={running || !outputText.trim()}
            >
              Send to Import
            </Button>
          </Box>
          <TextField
            label="Candidate dataset (editable JSON)"
            value={outputText}
            onChange={(event) => setOutputText(event.target.value)}
            multiline
            minRows={14}
            maxRows={30}
            fullWidth
            disabled={running}
            helperText="The agent proposes; you decide. Edit ids, references, provenance or anything else before importing."
            InputProps={{ sx: { fontFamily: 'monospace', fontSize: '0.82rem' } }}
          />
        </Paper>
      )}
    </Box>
  )
}

export default AIIngestPanel
