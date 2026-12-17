import { useEffect, useState } from 'react'
import {
  Accordion,
  AccordionDetails,
  AccordionSummary,
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  Divider,
  FormControlLabel,
  IconButton,
  Snackbar,
  Stack,
  Switch,
  Tab,
  Tabs,
  TextField,
  Typography,
} from '@mui/material'
import ExpandMoreIcon from '@mui/icons-material/ExpandMore'
import ContentCopyIcon from '@mui/icons-material/ContentCopy'
import VisibilityIcon from '@mui/icons-material/Visibility'
import VisibilityOffIcon from '@mui/icons-material/VisibilityOff'
import RefreshIcon from '@mui/icons-material/Refresh'
import DownloadIcon from '@mui/icons-material/Download'
import FolderOpenIcon from '@mui/icons-material/FolderOpen'
import SettingGroup from './SettingGroup'

type StatusMessage = {
  severity: 'success' | 'error' | 'warning' | 'info'
  message: string
} | null

type ClientKey = 'claudeCode' | 'codex' | 'geminiCli'
type TabKey = ClientKey | 'rest'

interface ExtApiConfigState {
  enabled: boolean
  host: string
  port: number
  allowMergeImport: boolean
  allowRecordCrud: boolean
  allowDeletes: boolean
  token: string
  encryptionAvailable: boolean
  tokenStorage: 'encrypted' | 'memory'
  warning: string | null
}

interface ExtApiStatusState {
  enabled: boolean
  running: boolean
  host: string
  port: number
  urls: string[]
  startedAt: string | null
  error: string | null
  dbReady: boolean
  tokenStorage: 'encrypted' | 'memory'
  encryptionAvailable: boolean
}

interface ExtApiClientSnippet {
  label: string
  fileName: string
  mcpConfig: string
  mcpConfigWithToken: string
  notes: string
}

interface ExtApiInstallInfo {
  targetDir: string
  projectDir?: string
  instruction?: string
  note?: string
}

interface ExtApiSkillFile {
  path: string
  content: string
}

interface ExtApiSkillManifest {
  name: string
  version: string
  files: ExtApiSkillFile[]
  install: Record<string, ExtApiInstallInfo>
  missing?: boolean
}

interface ExtApiIntegrationState {
  success: boolean
  baseUrl: string
  urls: string[]
  mcpUrl: string
  endpoints: {
    base: string
    mcp: string
    openapi: string
    skill: string
    health: string
    analysisModes: string
    analysisRun: string
    evidence: string
    analyses: string
  }
  clients: Record<ClientKey, ExtApiClientSnippet>
  skillInstall: Record<string, ExtApiInstallInfo>
  skill: ExtApiSkillManifest | null
  restExample: string
  placeholder: string
  readOnly: boolean
  permissions: {
    allowMergeImport: boolean
    allowRecordCrud: boolean
    allowDeletes: boolean
  }
  error?: string
}

interface ExtApiLogEntry {
  timestamp?: string
  type?: string
  method?: string
  path?: string
  status?: number
  durationMs?: number
  remoteAddress?: string
  tool?: string
  ok?: boolean
  error?: string
}

const CLIENT_TABS: { key: TabKey; label: string }[] = [
  { key: 'claudeCode', label: 'Claude Code' },
  { key: 'codex', label: 'Codex CLI' },
  { key: 'geminiCli', label: 'Gemini CLI' },
  { key: 'rest', label: 'REST & OpenAPI' },
]

function isLoopback(host: string) {
  const value = host.trim().toLowerCase()
  return value === 'localhost'
    || value === '::1'
    || value === '[::1]'
    || value.startsWith('127.')
}

function CodeBlock({ text }: { text: string }) {
  return (
    <Box
      component="pre"
      sx={{
        m: 0,
        p: 1.5,
        bgcolor: 'action.hover',
        borderRadius: 1,
        overflowX: 'auto',
        fontFamily: 'monospace',
        fontSize: '0.78rem',
        lineHeight: 1.5,
        whiteSpace: 'pre-wrap',
        wordBreak: 'break-word',
      }}
    >
      {text}
    </Box>
  )
}

function formatLogEntry(entry: ExtApiLogEntry) {
  const time = entry.timestamp ? new Date(entry.timestamp).toLocaleTimeString() : ''
  if (entry.type === 'tool') {
    return `${time}  MCP ${entry.tool || 'tool'}  ${entry.ok === false ? 'error' : 'ok'}${entry.durationMs !== undefined ? `  ${entry.durationMs}ms` : ''}${entry.error ? `  ${entry.error}` : ''}`
  }
  const parts = [
    time,
    entry.method || '',
    entry.path || '',
    entry.status !== undefined ? String(entry.status) : '',
    entry.durationMs !== undefined ? `${entry.durationMs}ms` : '',
  ].filter(Boolean)
  if (entry.error) parts.push(entry.error)
  return parts.join('  ')
}

function ExternalAIConfigGroup() {
  const [config, setConfig] = useState<ExtApiConfigState | null>(null)
  const [status, setStatus] = useState<ExtApiStatusState | null>(null)
  const [enabled, setEnabled] = useState(false)
  const [host, setHost] = useState('127.0.0.1')
  const [port, setPort] = useState('38471')
  const [allowMergeImport, setAllowMergeImport] = useState(false)
  const [allowRecordCrud, setAllowRecordCrud] = useState(false)
  const [allowDeletes, setAllowDeletes] = useState(false)
  const [showToken, setShowToken] = useState(false)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [statusMessage, setStatusMessage] = useState<StatusMessage>(null)
  const [snackbar, setSnackbar] = useState<string | null>(null)
  const [integration, setIntegration] = useState<ExtApiIntegrationState | null>(null)
  const [integrationError, setIntegrationError] = useState<string | null>(null)
  const [clientTab, setClientTab] = useState<TabKey>('claudeCode')
  const [logs, setLogs] = useState<ExtApiLogEntry[]>([])
  const [logPath, setLogPath] = useState<string | null>(null)
  const [logsLoading, setLogsLoading] = useState(false)
  const [logsError, setLogsError] = useState<string | null>(null)

  const applyConfig = (nextConfig: ExtApiConfigState, nextStatus?: ExtApiStatusState | null) => {
    setConfig(nextConfig)
    if (nextStatus) setStatus(nextStatus)
    setEnabled(nextConfig.enabled)
    setHost(nextConfig.host)
    setPort(String(nextConfig.port))
    setAllowMergeImport(nextConfig.allowMergeImport)
    setAllowRecordCrud(nextConfig.allowRecordCrud)
    setAllowDeletes(nextConfig.allowDeletes)
  }

  const refreshIntegration = async () => {
    try {
      const result = await window.extapi.getIntegration()
      if (!result.success) {
        setIntegrationError(result.error || 'Failed to build integration snippets')
        return
      }
      setIntegration(result)
      setIntegrationError(null)
    } catch (error) {
      setIntegrationError(error instanceof Error ? error.message : String(error))
    }
  }

  useEffect(() => {
    let active = true
    const load = async () => {
      setLoading(true)
      try {
        const result = await window.extapi.getConfig()
        if (!active) return
        if (!result.success || !result.config) {
          setStatusMessage({ severity: 'error', message: result.error || 'Failed to load external API configuration' })
        } else {
          applyConfig(result.config, result.status)
        }
      } catch (error) {
        if (active) {
          setStatusMessage({ severity: 'error', message: error instanceof Error ? error.message : String(error) })
        }
      }
      await refreshIntegration()
      if (active) setLoading(false)
    }
    void load()
    return () => {
      active = false
    }
  }, [])

  const copyToClipboard = async (text: string, label: string) => {
    if (!text) {
      setSnackbar(`Nothing to copy for ${label}`)
      return
    }
    try {
      const result = await window.electron.copyText(text)
      setSnackbar(result.success ? `Copied ${label}` : `Copy failed: ${result.error || 'unknown error'}`)
    } catch (error) {
      setSnackbar(`Copy failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const handleSave = async () => {
    setStatusMessage(null)
    const parsedPort = Number(port)
    if (!Number.isInteger(parsedPort)) {
      setStatusMessage({ severity: 'error', message: 'Port must be an integer between 1 and 65535' })
      return
    }
    setSaving(true)
    try {
      const result = await window.extapi.saveConfig({
        enabled,
        host,
        port: parsedPort,
        allowMergeImport,
        allowRecordCrud,
        allowDeletes,
      })
      if (!result.success || !result.config) {
        setStatusMessage({ severity: 'error', message: result.error || 'Failed to save external API configuration' })
        return
      }
      applyConfig(result.config, result.status)
      if (result.status?.error) {
        setStatusMessage({
          severity: result.config.enabled ? 'error' : 'warning',
          message: result.config.enabled
            ? `Settings saved, but the server is not running: ${result.status.error}`
            : 'Settings saved; the external API is disabled.',
        })
      } else if (result.warning) {
        setStatusMessage({ severity: 'warning', message: `Settings saved. ${result.warning}` })
      } else if (result.status?.running) {
        setStatusMessage({
          severity: 'success',
          message: `Settings saved. External API running at ${result.status.urls[0] || `${result.config.host}:${result.config.port}`}.`,
        })
      } else {
        setStatusMessage({ severity: 'success', message: 'Settings saved; the external API is disabled.' })
      }
      await refreshIntegration()
    } catch (error) {
      setStatusMessage({ severity: 'error', message: error instanceof Error ? error.message : String(error) })
    } finally {
      setSaving(false)
    }
  }

  const handleRegenerateToken = async () => {
    const confirmed = window.confirm(
      'Regenerate the external API token? Existing AI clients will lose access until their configuration uses the new token.',
    )
    if (!confirmed) return
    setStatusMessage(null)
    setSaving(true)
    try {
      const result = await window.extapi.regenerateToken()
      if (!result.success || !result.config) {
        setStatusMessage({ severity: 'error', message: result.error || 'Failed to regenerate the API token' })
        return
      }
      applyConfig(result.config, result.status)
      setStatusMessage({
        severity: result.warning ? 'warning' : 'success',
        message: result.warning || 'API token regenerated. Update your AI clients to use the new token.',
      })
      await refreshIntegration()
    } catch (error) {
      setStatusMessage({ severity: 'error', message: error instanceof Error ? error.message : String(error) })
    } finally {
      setSaving(false)
    }
  }

  const handleTest = async () => {
    setStatusMessage(null)
    setTesting(true)
    try {
      const result = await window.extapi.testConnection()
      if (!result.success || !result.ok) {
        setStatusMessage({ severity: 'error', message: result.error || 'Connection test failed' })
        return
      }
      const dbReady = result.health?.dbReady
      setStatusMessage({
        severity: dbReady === false ? 'warning' : 'success',
        message: dbReady === false
          ? 'Server responded, but the database is not initialized yet.'
          : 'Server responded and accepted the API token.',
      })
    } catch (error) {
      setStatusMessage({ severity: 'error', message: error instanceof Error ? error.message : String(error) })
    } finally {
      setTesting(false)
    }
  }

  const loadLogs = async () => {
    setLogsLoading(true)
    setLogsError(null)
    try {
      const result = await window.extapi.getLogs(50)
      if (!result.success) {
        setLogsError(result.error || 'Failed to load API activity')
        return
      }
      setLogs(result.entries || [])
      setLogPath(result.filePath || null)
    } catch (error) {
      setLogsError(error instanceof Error ? error.message : String(error))
    } finally {
      setLogsLoading(false)
    }
  }

  const handleOpenLog = async () => {
    try {
      const result = await window.extapi.openLogFile()
      if (!result.success) setLogsError(result.error || 'Failed to open the API log')
    } catch (error) {
      setLogsError(error instanceof Error ? error.message : String(error))
    }
  }

  const handleDownloadSkill = async () => {
    try {
      const result = await window.extapi.downloadSkill()
      if (!result.success) {
        setSnackbar(`Download failed: ${result.error || 'unknown error'}`)
        return
      }
      setSnackbar(result.canceled ? 'Skill download canceled' : `Saved skill bundle to ${result.path}`)
    } catch (error) {
      setSnackbar(`Download failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const hostIsLoopback = isLoopback(host)
  const running = status?.running === true
  const statusChip = running
    ? { label: 'Running', color: 'success' as const }
    : config?.enabled
      ? { label: status?.error ? 'Error' : 'Stopped', color: 'warning' as const }
      : { label: 'Disabled', color: 'default' as const }

  const skillFile = integration?.skill?.files.find(file => file.path === 'SKILL.md')?.content || ''
  const activeClient = clientTab === 'rest' ? null : integration?.clients[clientTab] || null
  const activeInstall = clientTab === 'rest' ? null : integration?.skillInstall?.[clientTab] || null
  const restExampleWithToken = integration
    ? integration.restExample.split(integration.placeholder).join(config?.token || integration.placeholder)
    : ''

  const installInstructions = activeInstall
    ? [
        `Install the Kotomiref skill for ${activeClient?.label || clientTab}:`,
        `- Copy the kotomiref skill folder to ${activeInstall.targetDir}.`,
        activeInstall.projectDir ? `- Or, for one project, copy it to ${activeInstall.projectDir}.` : null,
        `- You can also download the skill bundle from Settings → External AI API, or fetch ${integration?.endpoints.skill || 'GET /api/v1/skill'}.`,
        activeInstall.instruction ? `- ${activeInstall.instruction}` : null,
      ].filter(Boolean).join('\n')
    : ''

  return (
    <SettingGroup title="External AI API (REST · MCP · Skills)">
      <Typography variant="body2" color="text.secondary" sx={{ mb: 2, maxWidth: 900 }}>
        Run an optional local HTTP server that lets external AI clients read and curate this library.
        It provides plain REST, MCP Streamable HTTP for Claude Code / Codex CLI / Gemini CLI, and an Agent Skill.
        The server is off by default. Every request requires the Bearer token below; non-loopback binds expose
        the API (and token, over plain HTTP) to your network, so use it only on a trusted LAN. CORS is not enabled.
      </Typography>

      {loading ? (
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <CircularProgress size={18} />
          <Typography variant="body2" color="text.secondary">Loading external API configuration…</Typography>
        </Box>
      ) : (
        <>
          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center', mb: 2 }}>
            <Typography variant="body2" color="text.secondary">Server status:</Typography>
            <Chip label={statusChip.label} color={statusChip.color} size="small" data-testid="extapi-status" />
            {running && status?.urls.length ? (
              <Typography variant="body2" sx={{ fontFamily: 'monospace', wordBreak: 'break-all' }} data-testid="extapi-urls">
                {status.urls.join('  ·  ')}
              </Typography>
            ) : null}
            {status?.error && config?.enabled ? (
              <Typography variant="body2" color="error" sx={{ wordBreak: 'break-word' }}>
                {status.error}
              </Typography>
            ) : null}
          </Box>

          <Box
            component="form"
            onSubmit={(event) => {
              event.preventDefault()
              void handleSave()
            }}
            sx={{ display: 'flex', flexDirection: 'column', gap: 2, maxWidth: 900 }}
          >
            <FormControlLabel
              control={
                <Switch
                  checked={enabled}
                  onChange={(event) => setEnabled(event.target.checked)}
                  inputProps={{ 'aria-label': 'Enable external API' }}
                />
              }
              label="Enable external API"
            />

            <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 2 }}>
              <TextField
                label="Bind host"
                value={host}
                onChange={(event) => setHost(event.target.value)}
                helperText="127.0.0.1 or localhost = this machine only; 0.0.0.0 = all IPv4 interfaces; or a specific local interface IP."
                size="small"
                sx={{ flex: '1 1 320px' }}
              />
              <TextField
                label="Port"
                value={port}
                onChange={(event) => setPort(event.target.value)}
                helperText="1–65535 (default 38471)."
                size="small"
                sx={{ width: 160 }}
                inputProps={{ inputMode: 'numeric' }}
              />
            </Box>

            {!hostIsLoopback && (
              <Alert severity="warning" sx={{ maxWidth: 900 }}>
                Binding {host || 'this host'} exposes the API beyond localhost. Requests use plain HTTP, so the
                bearer token and library data are not encrypted in transit. Use only a trusted network; for remote
                access prefer a specific interface IP and keep the token secret.
              </Alert>
            )}

            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
              <TextField
                label="API token"
                type={showToken ? 'text' : 'password'}
                value={config?.token || ''}
                size="small"
                sx={{ flex: '1 1 420px' }}
                slotProps={{
                  input: {
                    readOnly: true,
                    sx: { fontFamily: 'monospace' },
                  },
                }}
                helperText={config?.tokenStorage === 'memory'
                  ? 'OS encryption is unavailable; this token is held in memory for this session only and will change after restart.'
                  : 'Encrypted with OS safeStorage. Clients send it as Authorization: Bearer <token>.'}
                data-testid="extapi-token"
              />
              <IconButton
                aria-label={showToken ? 'Hide API token' : 'Show API token'}
                onClick={() => setShowToken(current => !current)}
                disabled={!config?.token}
              >
                {showToken ? <VisibilityOffIcon /> : <VisibilityIcon />}
              </IconButton>
              <IconButton
                aria-label="Copy API token"
                onClick={() => void copyToClipboard(config?.token || '', 'API token')}
                disabled={!config?.token}
              >
                <ContentCopyIcon />
              </IconButton>
              <Button
                variant="outlined"
                size="small"
                onClick={() => void handleRegenerateToken()}
                disabled={saving || loading}
              >
                Regenerate token
              </Button>
            </Box>

            {config?.warning && (
              <Alert severity="warning" sx={{ maxWidth: 900 }}>{config.warning}</Alert>
            )}

            <Divider />
            <Typography variant="subtitle2">Write permissions</Typography>
            <FormControlLabel
              control={
                <Switch
                  checked={allowMergeImport}
                  onChange={(event) => setAllowMergeImport(event.target.checked)}
                  inputProps={{ 'aria-label': 'Allow merge import' }}
                />
              }
              label="Allow merge import"
            />
            <Typography variant="caption" color="text.secondary" sx={{ mt: -1.5 }}>
              Lets external AI validate and merge-import datasets. Replace mode is never available.
            </Typography>
            <FormControlLabel
              control={
                <Switch
                  checked={allowRecordCrud}
                  onChange={(event) => setAllowRecordCrud(event.target.checked)}
                  inputProps={{ 'aria-label': 'Allow record CRUD' }}
                />
              }
              label="Allow record CRUD"
            />
            <Typography variant="caption" color="text.secondary" sx={{ mt: -1.5 }}>
              Lets external AI create, update and (with the delete switch) delete single records in every section.
            </Typography>
            <FormControlLabel
              control={
                <Switch
                  checked={allowDeletes}
                  onChange={(event) => setAllowDeletes(event.target.checked)}
                  disabled={!allowRecordCrud}
                  inputProps={{ 'aria-label': 'Allow deletes' }}
                />
              }
              label="Allow deletes"
            />
            <Typography variant="caption" color="text.secondary" sx={{ mt: -1.5 }}>
              Required in addition to Allow record CRUD for DELETE calls, and also gates deletion of analysis reports
              through the external API. Profiles/signatures still referenced by other records are rejected rather than force-deleted.
            </Typography>

            <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1.5, alignItems: 'center' }}>
              <Button type="submit" variant="contained" disabled={saving || loading}>
                {saving ? 'Saving…' : 'Save & Apply'}
              </Button>
              <Button
                variant="outlined"
                onClick={() => void handleTest()}
                disabled={testing || saving || loading || !running}
              >
                {testing ? 'Testing…' : 'Test connection'}
              </Button>
            </Box>
          </Box>

          {statusMessage && (
            <Alert severity={statusMessage.severity} sx={{ mt: 2, maxWidth: 900 }}>
              {statusMessage.message}
            </Alert>
          )}

          <Accordion
            disableGutters
            elevation={0}
            defaultExpanded
            sx={{ mt: 3, maxWidth: 1000, bgcolor: 'transparent', '&:before': { display: 'none' } }}
          >
            <AccordionSummary expandIcon={<ExpandMoreIcon />} sx={{ px: 0 }}>
              <Typography variant="subtitle1" sx={{ fontWeight: 600 }}>
                Connect an AI client · MCP, Agent Skill and REST
              </Typography>
            </AccordionSummary>
            <AccordionDetails sx={{ px: 0 }}>
              {integrationError && <Alert severity="error" sx={{ mb: 2 }}>{integrationError}</Alert>}
              {!integration ? (
                <Typography variant="body2" color="text.secondary">Loading integration snippets…</Typography>
              ) : (
                <>
                  <Tabs
                    value={clientTab}
                    onChange={(_event, value: TabKey) => setClientTab(value)}
                    variant="scrollable"
                    allowScrollButtonsMobile
                    sx={{ mb: 2 }}
                  >
                    {CLIENT_TABS.map(tab => (
                      <Tab key={tab.key} value={tab.key} label={tab.label} />
                    ))}
                  </Tabs>

                  {clientTab !== 'rest' && activeClient && (
                    <Stack spacing={2} sx={{ maxWidth: 900 }}>
                      <Typography variant="body2" color="text.secondary">{activeClient.notes}</Typography>
                      <Box>
                        <Typography variant="subtitle2" sx={{ mb: 0.5 }}>
                          MCP configuration (placeholder token) · {activeClient.fileName}
                        </Typography>
                        <CodeBlock text={activeClient.mcpConfig} />
                      </Box>
                      <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
                        <Button
                          variant="outlined"
                          size="small"
                          onClick={() => void copyToClipboard(activeClient.mcpConfig, `${activeClient.label} MCP config (placeholder)`)}
                        >
                          Copy placeholder config
                        </Button>
                        <Button
                          variant="outlined"
                          size="small"
                          onClick={() => void copyToClipboard(activeClient.mcpConfigWithToken, `${activeClient.label} MCP config (with token)`)}
                        >
                          Copy config with token
                        </Button>
                      </Box>
                      {activeInstall && (
                        <Box>
                          <Divider sx={{ my: 2 }} />
                          <Typography variant="subtitle2" sx={{ mb: 0.5 }}>Agent Skill</Typography>
                          <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
                            {activeInstall.instruction}
                          </Typography>
                          <Typography variant="body2" sx={{ fontFamily: 'monospace', wordBreak: 'break-all' }}>
                            {activeInstall.targetDir}
                            {activeInstall.projectDir ? `  ·  ${activeInstall.projectDir}` : ''}
                          </Typography>
                          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, mt: 1.5 }}>
                            <Button
                              variant="outlined"
                              size="small"
                              startIcon={<ContentCopyIcon />}
                              onClick={() => void copyToClipboard(installInstructions, `${activeClient.label} skill install instructions`)}
                            >
                              Copy install instructions
                            </Button>
                            <Button
                              variant="outlined"
                              size="small"
                              startIcon={<ContentCopyIcon />}
                              onClick={() => void copyToClipboard(skillFile, 'SKILL.md')}
                              disabled={!skillFile}
                            >
                              Copy SKILL.md
                            </Button>
                            <Button
                              variant="outlined"
                              size="small"
                              startIcon={<DownloadIcon />}
                              onClick={() => void handleDownloadSkill()}
                            >
                              Download skill bundle (.zip)
                            </Button>
                          </Box>
                        </Box>
                      )}
                    </Stack>
                  )}

                  {clientTab === 'rest' && (
                    <Stack spacing={2} sx={{ maxWidth: 900 }}>
                      <Typography variant="body2" color="text.secondary">
                        Plain JSON over HTTP. The OpenAPI document describes all endpoints, and the skill files are
                        served by the same authenticated server.
                      </Typography>
                      <Box>
                        {(['base', 'mcp', 'openapi', 'skill', 'health', 'analysisModes', 'analysisRun', 'evidence', 'analyses'] as const).map(key => (
                          <Box
                            key={key}
                            sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap', py: 0.25 }}
                          >
                            <Typography variant="caption" color="text.secondary" sx={{ minWidth: 74 }}>
                              {key === 'base' ? 'Base URL'
                                : key === 'mcp' ? 'MCP'
                                : key === 'openapi' ? 'OpenAPI'
                                : key === 'skill' ? 'Skill'
                                : key === 'health' ? 'Health'
                                : key === 'analysisModes' ? 'Modes'
                                : key === 'analysisRun' ? 'Analysis'
                                : key === 'evidence' ? 'Evidence'
                                : 'Reports'}
                            </Typography>
                            <Typography variant="body2" sx={{ fontFamily: 'monospace', wordBreak: 'break-all', flex: 1 }}>
                              {integration.endpoints[key]}
                            </Typography>
                            <IconButton
                              size="small"
                              aria-label={`Copy ${key} URL`}
                              onClick={() => void copyToClipboard(integration.endpoints[key], `${key} URL`)}
                            >
                              <ContentCopyIcon fontSize="small" />
                            </IconButton>
                          </Box>
                        ))}
                      </Box>
                      <Box>
                        <Typography variant="subtitle2" sx={{ mb: 0.5 }}>REST example</Typography>
                        <CodeBlock text={integration.restExample} />
                        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, mt: 1 }}>
                          <Button
                            variant="outlined"
                            size="small"
                            onClick={() => void copyToClipboard(integration.restExample, 'REST example (placeholder)')}
                          >
                            Copy example (placeholder)
                          </Button>
                          <Button
                            variant="outlined"
                            size="small"
                            onClick={() => void copyToClipboard(restExampleWithToken, 'REST example (with token)')}
                          >
                            Copy example with token
                          </Button>
                        </Box>
                      </Box>
                    </Stack>
                  )}
                </>
              )}
            </AccordionDetails>
          </Accordion>

          <Accordion
            disableGutters
            elevation={0}
            sx={{ mt: 1, maxWidth: 1000, bgcolor: 'transparent', '&:before': { display: 'none' } }}
            onChange={(_event, expanded) => {
              if (expanded) void loadLogs()
            }}
          >
            <AccordionSummary expandIcon={<ExpandMoreIcon />} sx={{ px: 0 }}>
              <Typography variant="subtitle1" sx={{ fontWeight: 600 }}>
                Recent API activity
              </Typography>
            </AccordionSummary>
            <AccordionDetails sx={{ px: 0 }}>
              <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center', mb: 1.5 }}>
                <Button
                  size="small"
                  variant="outlined"
                  startIcon={<RefreshIcon />}
                  onClick={() => void loadLogs()}
                  disabled={logsLoading}
                >
                  {logsLoading ? 'Loading…' : 'Refresh'}
                </Button>
                <Button
                  size="small"
                  variant="outlined"
                  startIcon={<FolderOpenIcon />}
                  onClick={() => void handleOpenLog()}
                >
                  Open log file
                </Button>
                {logPath && (
                  <Typography variant="caption" color="text.secondary" sx={{ wordBreak: 'break-all' }}>
                    {logPath}
                  </Typography>
                )}
              </Box>
              {logsError && <Alert severity="error" sx={{ mb: 1 }}>{logsError}</Alert>}
              {logs.length === 0 && !logsLoading ? (
                <Typography variant="body2" color="text.secondary">No API requests recorded yet.</Typography>
              ) : (
                <Box
                  data-testid="extapi-logs"
                  sx={{
                    maxHeight: 260,
                    overflow: 'auto',
                    p: 1.5,
                    bgcolor: 'action.hover',
                    borderRadius: 1,
                    fontFamily: 'monospace',
                    fontSize: '0.76rem',
                    lineHeight: 1.6,
                  }}
                >
                  {logs.map((entry, index) => (
                    <Box key={`${entry.timestamp || 'log'}-${index}`} sx={{ wordBreak: 'break-word' }}>
                      {formatLogEntry(entry)}
                    </Box>
                  ))}
                </Box>
              )}
            </AccordionDetails>
          </Accordion>
        </>
      )}

      <Snackbar
        open={snackbar !== null}
        autoHideDuration={2600}
        onClose={() => setSnackbar(null)}
        message={snackbar || ''}
      />
    </SettingGroup>
  )
}

export default ExternalAIConfigGroup
