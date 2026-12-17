import { useEffect, useState } from 'react'
import { Alert, Box, Button, TextField, Typography } from '@mui/material'
import SettingGroup from './SettingGroup'

type StatusMessage = {
  severity: 'success' | 'error' | 'warning' | 'info'
  message: string
} | null

interface LlmConfigState {
  baseUrl: string
  model: string
  embeddingModel: string
  maxToolRounds: number
  hasApiKey: boolean
  encryptionAvailable: boolean
  configured: boolean
}

function LLMConfigGroup() {
  const [config, setConfig] = useState<LlmConfigState | null>(null)
  const [baseUrl, setBaseUrl] = useState('')
  const [model, setModel] = useState('')
  const [embeddingModel, setEmbeddingModel] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [maxToolRounds, setMaxToolRounds] = useState('16')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [status, setStatus] = useState<StatusMessage>(null)
  const [models, setModels] = useState<string[]>([])

  useEffect(() => {
    let active = true
    window.llm.getConfig()
      .then((result) => {
        if (!active) return
        if (!result.success || !result.config) {
          setStatus({ severity: 'error', message: result.error || 'Failed to load LLM configuration' })
          return
        }
        setConfig(result.config)
        setBaseUrl(result.config.baseUrl)
        setModel(result.config.model)
        setEmbeddingModel(result.config.embeddingModel || '')
        setMaxToolRounds(String(result.config.maxToolRounds))
      })
      .catch((error) => {
        if (active) {
          setStatus({ severity: 'error', message: error instanceof Error ? error.message : String(error) })
        }
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [])

  const applySavedConfig = (nextConfig: LlmConfigState) => {
    setConfig(nextConfig)
    setBaseUrl(nextConfig.baseUrl)
    setModel(nextConfig.model)
    setEmbeddingModel(nextConfig.embeddingModel || '')
    setMaxToolRounds(String(nextConfig.maxToolRounds))
  }

  const handleSave = async () => {
    setStatus(null)
    setModels([])
    const rounds = Number(maxToolRounds)
    if (!Number.isInteger(rounds)) {
      setStatus({ severity: 'error', message: 'Max agent rounds must be an integer' })
      return
    }
    setSaving(true)
    try {
      const result = await window.llm.saveConfig({
        baseUrl,
        model,
        embeddingModel,
        apiKey: apiKey.trim() || undefined,
        maxToolRounds: rounds,
      })
      if (!result.success || !result.config) {
        setStatus({ severity: 'error', message: result.error || 'Failed to save LLM configuration' })
        return
      }
      applySavedConfig(result.config)
      setApiKey('')
      setStatus({
        severity: result.warning ? 'warning' : 'success',
        message: result.warning || 'LLM configuration saved'
      })
    } catch (error) {
      setStatus({ severity: 'error', message: error instanceof Error ? error.message : String(error) })
    } finally {
      setSaving(false)
    }
  }

  const handleRemoveKey = async () => {
    setStatus(null)
    setModels([])
    setSaving(true)
    try {
      const result = await window.llm.saveConfig({ clearApiKey: true })
      if (!result.success || !result.config) {
        setStatus({ severity: 'error', message: result.error || 'Failed to remove API key' })
        return
      }
      applySavedConfig(result.config)
      setStatus({ severity: 'success', message: 'Stored API key removed' })
    } catch (error) {
      setStatus({ severity: 'error', message: error instanceof Error ? error.message : String(error) })
    } finally {
      setSaving(false)
    }
  }

  const handleTest = async () => {
    setStatus(null)
    setModels([])
    setTesting(true)
    try {
      const result = await window.llm.testConnection()
      if (!result.success) {
        setStatus({
          severity: 'error',
          message: `${result.error || 'Connection test failed'} — some compatible providers do not expose /models; saving and running a task may still work.`
        })
        return
      }
      setModels(result.models || [])
      setStatus({
        severity: 'success',
        message: result.modelCount !== undefined
          ? `Provider reachable; ${result.modelCount} model${result.modelCount === 1 ? '' : 's'} reported by /models`
          : 'Provider reachable'
      })
    } catch (error) {
      setStatus({ severity: 'error', message: error instanceof Error ? error.message : String(error) })
    } finally {
      setTesting(false)
    }
  }

  return (
    <SettingGroup title="LLM Provider (AI Ingest)">
      <Typography variant="body2" color="text.secondary" sx={{ mb: 2, maxWidth: 820 }}>
        The AI Ingest tab uses an OpenAI-compatible endpoint with tool/function calling.
        Requests and the API key stay in the Electron main process; the key is encrypted with the OS safeStorage facility and is never read back by the page or included in dataset exports.
      </Typography>

      <Box
        component="form"
        onSubmit={(event) => {
          event.preventDefault()
          void handleSave()
        }}
        sx={{ display: 'flex', flexDirection: 'column', gap: 2, maxWidth: 820 }}
      >
        <TextField
          label="Base URL"
          value={baseUrl}
          onChange={(event) => setBaseUrl(event.target.value)}
          placeholder="https://api.openai.com/v1"
          helperText="OpenAI-compatible base URL, usually ending with /v1 (e.g. OpenAI, DeepSeek, OpenRouter, or local Ollama at http://localhost:11434/v1). The app posts to /chat/completions and tests /models."
          size="small"
          fullWidth
        />
        <TextField
          label="Model"
          value={model}
          onChange={(event) => setModel(event.target.value)}
          placeholder="e.g. gpt-4o-mini or deepseek-chat"
          helperText="Use a model that supports tool/function calling."
          size="small"
          fullWidth
        />
        <TextField
          label="API Key"
          type="password"
          value={apiKey}
          onChange={(event) => setApiKey(event.target.value)}
          placeholder={config?.hasApiKey ? '•••••••• (configured; leave blank to keep)' : 'sk-...'}
          helperText={config?.hasApiKey
            ? 'A key is stored and will be used. Leave blank to keep it; enter a new value to replace it.'
            : 'Stored encrypted with OS safeStorage. Leave blank for providers that do not need a key.'}
          size="small"
          fullWidth
          autoComplete="off"
        />
        <TextField
          label="Embedding model (optional)"
          value={embeddingModel}
          onChange={(event) => setEmbeddingModel(event.target.value)}
          placeholder="e.g. text-embedding-3-small"
          helperText="Used by library analysis RAG to rerank evidence. Same base URL and API key as above. Leave blank to use hybrid keyword/graph retrieval only."
          size="small"
          fullWidth
        />
        <TextField
          label="Max agent rounds"
          type="number"
          value={maxToolRounds}
          onChange={(event) => setMaxToolRounds(event.target.value)}
          helperText="Maximum model/tool rounds per AI run (1–40). Default 16."
          size="small"
          sx={{ maxWidth: 260 }}
        />

        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1.5, alignItems: 'center' }}>
          <Button type="submit" variant="contained" disabled={saving || loading}>
            {saving ? 'Saving…' : 'Save LLM Settings'}
          </Button>
          <Button
            variant="outlined"
            onClick={() => void handleTest()}
            disabled={testing || saving || loading || !config?.configured}
          >
            {testing ? 'Testing…' : 'Test Saved Connection'}
          </Button>
          {config?.hasApiKey && (
            <Button color="error" variant="text" onClick={() => void handleRemoveKey()} disabled={saving}>
              Remove API Key
            </Button>
          )}
        </Box>
      </Box>

      {config && !config.encryptionAvailable && (
        <Alert severity="warning" sx={{ mt: 2, maxWidth: 820 }}>
          OS encryption is unavailable on this system. An API key entered now is kept in memory for this session only and will not be persisted.
        </Alert>
      )}

      {status && (
        <Alert severity={status.severity} sx={{ mt: 2, maxWidth: 820 }}>
          {status.message}
          {models.length > 0 && (
            <Typography variant="caption" display="block" sx={{ mt: 0.5, wordBreak: 'break-word' }}>
              Models: {models.slice(0, 12).join(', ')}{models.length > 12 ? `, +${models.length - 12} more` : ''}
            </Typography>
          )}
        </Alert>
      )}
    </SettingGroup>
  )
}

export default LLMConfigGroup
