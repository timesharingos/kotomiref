import { useEffect, useState } from 'react'
import {
  Box,
  CircularProgress,
  Paper,
  Tab,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Tabs,
  Typography,
  Button
} from '@mui/material'
import Layout from '../Layout'

interface StatsArticle {
  id: string
  title: string
  profileIds: string[]
  profileCount: number
  citedByCount: number
}

interface StatsProfile {
  id: string
  refTitle: string
  refYear: number | null
  refPublication: string
  refIndex: string
  profileId?: string
  articleIds: string[]
  articleTitles: string[]
  citedByCount: number
  citesCount: number
}

interface StatsSignature {
  id: string
  name: string
  authorName: string
  affiliationName: string
  profileCount: number
  workCount: number
  profileWeightedCitedBy: number
  dedupCitedBy: number
}

interface StatsAuthor {
  id: string
  name: string
  signatureCount: number
  workCount: number
  citedByCount: number
}

interface CitationStats {
  articles: StatsArticle[]
  profiles: StatsProfile[]
  signatures: StatsSignature[]
  authors: StatsAuthor[]
}

const TABS = [
  { key: 'articles', label: 'Articles' },
  { key: 'profiles', label: 'Profiles' },
  { key: 'signatures', label: 'Signatures' },
  { key: 'authors', label: 'Authors' }
] as const

function CitationsPage() {
  const [stats, setStats] = useState<CitationStats | null>(null)
  const [loading, setLoading] = useState(true)
  const [tab, setTab] = useState<(typeof TABS)[number]['key']>('articles')

  const loadStats = async () => {
    setLoading(true)
    try {
      const result = await window.citation.getStats()
      setStats(result as CitationStats)
    } catch (error) {
      console.error('Failed to load citation stats:', error)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    loadStats()
  }, [])

  const selectedTabIndex = TABS.findIndex(item => item.key === tab)

  return (
    <Layout>
      <Box sx={{ display: 'flex', flexDirection: 'column', gap: 3, width: '100%' }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 2 }}>
          <Box sx={{ flexGrow: 1 }}>
            <Typography variant="h4" gutterBottom>
              Citations
            </Typography>
            <Typography variant="body2" color="text.secondary">
              Counts come from profile → profile citations. Profile and article counts are distinct citing works; signatures show both profile-weighted and deduplicated counts.
            </Typography>
          </Box>
          <Button variant="outlined" onClick={loadStats} disabled={loading}>
            Refresh
          </Button>
        </Box>

        <Tabs
          value={selectedTabIndex}
          onChange={(_event, value: number) => setTab(TABS[value].key)}
          variant="scrollable"
          scrollButtons="auto"
        >
          {TABS.map(item => (
            <Tab key={item.key} label={item.label} />
          ))}
        </Tabs>

        {loading ? (
          <Box sx={{ display: 'flex', justifyContent: 'center', py: 6 }}>
            <CircularProgress />
          </Box>
        ) : !stats ? (
          <Typography variant="body2" color="text.secondary">
            No citation statistics available.
          </Typography>
        ) : tab === 'articles' ? (
          <StatsTable
            columns={['Article', 'Profiles', 'Cited by']}
            rows={stats.articles.map(article => [
              article.title || 'Untitled article',
              String(article.profileCount),
              String(article.citedByCount)
            ])}
            emptyText="No articles"
          />
        ) : tab === 'profiles' ? (
          <StatsTable
            columns={['Profile', 'Venue', 'Platform index', 'Owner article', 'Cited by', 'Cites']}
            rows={stats.profiles.map(profile => [
              profile.refTitle || 'Untitled profile',
              `${profile.refPublication || '-'}${profile.refYear !== null && profile.refYear !== undefined && profile.refYear >= 0 ? ` (${profile.refYear})` : ''}`,
              profile.refIndex || '-',
              profile.articleTitles.length > 0 ? profile.articleTitles.join(', ') : 'External',
              String(profile.citedByCount),
              String(profile.citesCount)
            ])}
            emptyText="No profiles"
          />
        ) : tab === 'signatures' ? (
          <StatsTable
            columns={['Signature', 'Author', 'Affiliation', 'Profiles', 'Works', 'Cited by (profile-weighted)', 'Cited by (deduped)']}
            rows={stats.signatures.map(signature => [
              signature.name || '-',
              signature.authorName || '-',
              signature.affiliationName || '-',
              String(signature.profileCount),
              String(signature.workCount),
              String(signature.profileWeightedCitedBy),
              String(signature.dedupCitedBy)
            ])}
            emptyText="No signatures"
          />
        ) : (
          <StatsTable
            columns={['Author', 'Signatures', 'Works', 'Cited by']}
            rows={stats.authors.map(author => [
              author.name || '-',
              String(author.signatureCount),
              String(author.workCount),
              String(author.citedByCount)
            ])}
            emptyText="No authors"
          />
        )}
      </Box>
    </Layout>
  )
}

interface StatsTableProps {
  columns: string[]
  rows: string[][]
  emptyText: string
}

function StatsTable({ columns, rows, emptyText }: StatsTableProps) {
  return (
    <TableContainer component={Paper}>
      <Table size="small">
        <TableHead>
          <TableRow>
            {columns.map(column => (
              <TableCell key={column} sx={{ fontWeight: 'bold' }}>
                {column}
              </TableCell>
            ))}
          </TableRow>
        </TableHead>
        <TableBody>
          {rows.length === 0 ? (
            <TableRow>
              <TableCell colSpan={columns.length}>
                <Typography variant="body2" color="text.secondary" sx={{ fontStyle: 'italic' }}>
                  {emptyText}
                </Typography>
              </TableCell>
            </TableRow>
          ) : rows.map((row, index) => (
            <TableRow key={index} hover>
              {row.map((cell, cellIndex) => (
                <TableCell key={cellIndex}>{cell}</TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableContainer>
  )
}

export default CitationsPage
