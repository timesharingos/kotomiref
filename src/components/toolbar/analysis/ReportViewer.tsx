import { useEffect, useMemo, useRef, useState } from 'react'
import { Alert, Box, Button, Stack, Typography } from '@mui/material'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import * as pdfjsLib from 'pdfjs-dist'
import pdfjsWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorker

const MAX_PDF_PAGES = 20

export interface UiReportImage {
  name: string
  mime: string
  size: number
  originalName?: string
}

export interface UiReportPdf {
  name: string
  mime: string
  size: number
  originalName?: string
}

export interface UiAnalysisReport {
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
  images: UiReportImage[]
  pdf: UiReportPdf | null
  reportMarkdown: string
  evidence: unknown
  assetDataUrls: Record<string, string>
  pdfDataUrl: string | null
}

function dataUrlToBlob(dataUrl: string): Blob {
  const [meta, encoded] = String(dataUrl).split(",")
  const mime = /data:([^;]+)/i.exec(meta)?.[1] || "application/pdf"
  const binary = atob(encoded || "")
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index)
  }
  return new Blob([bytes], { type: mime })
}

function dataUrlToBytes(dataUrl: string): Uint8Array {
  const encoded = String(dataUrl).split(",")[1] || ""
  const binary = atob(encoded)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index)
  }
  return bytes
}

function PdfPreview({ dataUrl, fileName }: { dataUrl: string; fileName: string }) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [totalPages, setTotalPages] = useState(0)
  const [shownPages, setShownPages] = useState(0)
  const preview = useMemo(() => {
    try {
      return { url: URL.createObjectURL(dataUrlToBlob(dataUrl)), error: '' }
    } catch (conversionError) {
      return { url: '', error: conversionError instanceof Error ? conversionError.message : String(conversionError) }
    }
  }, [dataUrl])

  useEffect(() => {
    return () => {
      if (preview.url) URL.revokeObjectURL(preview.url)
    }
  }, [preview.url])

  useEffect(() => {
    let cancelled = false
    let pdfDocument: Awaited<ReturnType<typeof pdfjsLib.getDocument>['promise']> | null = null
    const container = containerRef.current
    const renderPages = async () => {
      if (!container) return
      container.innerHTML = ''
      const bytes = dataUrlToBytes(dataUrl)
      pdfDocument = await pdfjsLib.getDocument({ data: bytes }).promise
      const total = pdfDocument.numPages
      const limit = Math.min(total, MAX_PDF_PAGES)
      for (let pageNumber = 1; pageNumber <= limit; pageNumber += 1) {
        if (cancelled) return
        const page = await pdfDocument.getPage(pageNumber)
        const viewport = page.getViewport({ scale: 1.4 })
        const canvas = document.createElement('canvas')
        canvas.width = Math.max(1, Math.floor(viewport.width))
        canvas.height = Math.max(1, Math.floor(viewport.height))
        canvas.style.width = '100%'
        canvas.style.maxWidth = `${Math.floor(viewport.width)}px`
        canvas.style.height = 'auto'
        canvas.style.display = 'block'
        canvas.style.margin = '0 auto 12px'
        canvas.style.background = '#ffffff'
        canvas.style.borderRadius = '4px'
        canvas.setAttribute('data-testid', 'analysis-pdf-page')
        canvas.setAttribute('data-page-number', String(pageNumber))
        container.appendChild(canvas)
        const context = canvas.getContext('2d')
        if (!context) throw new Error('Could not create a canvas context for PDF rendering')
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        await page.render({ canvasContext: context, viewport, canvas } as any).promise
      }
      if (cancelled) return
      setTotalPages(total)
      setShownPages(limit)
      setLoading(false)
    }
    void renderPages().catch((renderError) => {
      if (cancelled) return
      setError(renderError instanceof Error ? renderError.message : String(renderError))
      setLoading(false)
    })
    return () => {
      cancelled = true
      if (container) container.innerHTML = ''
      try {
        void pdfDocument?.destroy()
      } catch {
        // Ignore PDF cleanup errors.
      }
    }
  }, [dataUrl])

  if (preview.error) {
    return <Alert severity="error">Unable to preview the PDF: {preview.error}</Alert>
  }
  return (
    <Box>
      <Stack direction="row" spacing={1} sx={{ mb: 1.5, flexWrap: 'wrap' }}>
        <Button size="small" variant="outlined" onClick={() => window.open(preview.url, '_blank', 'noopener,noreferrer')}>
          Open PDF in new window
        </Button>
        <Button size="small" variant="outlined" component="a" href={preview.url} download={fileName}>
          Download PDF
        </Button>
      </Stack>
      <Box
        data-testid="analysis-pdf-frame"
        sx={{
          width: '100%',
          minHeight: 420,
          border: '1px solid',
          borderColor: 'divider',
          borderRadius: 1,
          bgcolor: 'action.hover',
          p: 2,
          overflow: 'auto',
          maxHeight: '78vh',
        }}
      >
        {error && <Alert severity="error">Unable to render the PDF: {error}</Alert>}
        {loading && !error && (
          <Typography variant="body2" color="text.secondary" sx={{ py: 2, textAlign: 'center' }}>
            Rendering PDF pages…
          </Typography>
        )}
        <Box ref={containerRef} />
        {!loading && !error && totalPages > shownPages && (
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', textAlign: 'center', pt: 1 }}>
            Showing the first {shownPages} of {totalPages} pages. Download the PDF to view all pages.
          </Typography>
        )}
      </Box>
    </Box>
  )
}

function MarkdownReport({ report }: { report: UiAnalysisReport }) {
  const resolveUrl = useMemo(() => {
    return (url: string): string => {
      const value = String(url || '').trim()
      if (!value) return ''
      if (report.assetDataUrls[value]) return report.assetDataUrls[value]
      const normalized = value.replace(/^\.\//, '')
      if (report.assetDataUrls[normalized]) return report.assetDataUrls[normalized]
      const bare = normalized.replace(/^assets\//, '')
      if (report.assetDataUrls[bare]) return report.assetDataUrls[bare]
      try {
        const decoded = decodeURIComponent(bare)
        if (report.assetDataUrls[decoded]) return report.assetDataUrls[decoded]
      } catch {
        // Ignore malformed percent-encoding and continue with protocol checks.
      }
      if (/^data:image\/(png|jpeg|gif|webp);base64,/i.test(value)) return value
      if (/^https?:\/\//i.test(value) || /^mailto:/i.test(value) || value.startsWith('#')) return value
      return ''
    }
  }, [report.assetDataUrls])

  return (
    <Box
      data-testid="analysis-report-markdown"
      sx={{
        lineHeight: 1.7,
        wordBreak: 'break-word',
        '& img': { maxWidth: '100%', height: 'auto', borderRadius: 1, my: 1.5, display: 'block' },
        '& h1, & h2, & h3': { mt: 2.5, mb: 1.2 },
        '& h1': { fontSize: '1.7rem' },
        '& h2': { fontSize: '1.35rem' },
        '& h3': { fontSize: '1.12rem' },
        '& p': { my: 1.2 },
        '& ul, & ol': { pl: 3, my: 1 },
        '& blockquote': {
          borderLeft: '4px solid',
          borderColor: 'divider',
          ml: 0,
          pl: 2,
          color: 'text.secondary',
        },
        '& code': { fontFamily: 'monospace', fontSize: '0.86em' },
        '& pre': {
          p: 1.5,
          borderRadius: 1,
          bgcolor: 'action.hover',
          overflow: 'auto',
          '& code': { fontSize: '0.82rem' },
        },
        '& table': { borderCollapse: 'collapse', width: '100%', my: 1.5, display: 'block', overflowX: 'auto' },
        '& th, & td': { border: '1px solid', borderColor: 'divider', p: 1, textAlign: 'left' },
        '& a': { color: 'primary.main' },
      }}
    >
      <ReactMarkdown remarkPlugins={[remarkGfm]} urlTransform={resolveUrl}>
        {report.reportMarkdown}
      </ReactMarkdown>
    </Box>
  )
}

interface ReportViewerProps {
  report: UiAnalysisReport
  view: 'markdown' | 'pdf'
}

function ReportViewer({ report, view }: ReportViewerProps) {
  if (view === 'pdf') {
    if (!report.pdf) return <Alert severity="info">This report has no PDF.</Alert>
    if (!report.pdfDataUrl) return <Alert severity="warning">The PDF file is missing from the report directory.</Alert>
    return <PdfPreview key={report.id} dataUrl={report.pdfDataUrl} fileName={report.pdf.name || 'report.pdf'} />
  }
  if (!report.hasMarkdown) {
    return <Alert severity="info">This report has no Markdown content. Switch to the PDF view.</Alert>
  }
  return <MarkdownReport report={report} />
}

export default ReportViewer
