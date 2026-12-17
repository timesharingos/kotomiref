import { useMemo, useRef } from 'react'
import { Box } from '@mui/material'
import ForceGraph2D, {
  type ForceGraphMethods,
  type LinkObject,
  type NodeObject
} from 'react-force-graph-2d'

interface GraphNodeInput {
  id: string
  label: string
  type: string
  section: string
  description?: string
}

interface GraphEdgeInput {
  from: string
  to: string
  type: string
}

interface GraphInput {
  nodes: GraphNodeInput[]
  edges: GraphEdgeInput[]
}

interface ForceGraphNode {
  id: string
  label: string
  description: string
  type: string
  color: string
}

interface ForceGraphLink {
  source: string
  target: string
  type: string
}

type GraphNode = NodeObject<ForceGraphNode>
type GraphLink = LinkObject<ForceGraphNode, ForceGraphLink>

function colorForType(type: string): string {
  switch (type) {
    case 'problem':
      return '#ff6b6b'
    case 'definition':
      return '#4ecdc4'
    case 'improvement':
      return '#f38181'
    case 'contribution':
      return '#fcbad3'
    case 'object':
      return '#51cf66'
    case 'algorithm':
      return '#339af0'
    case 'entity':
      return '#95e1d3'
    case 'article':
      return '#845ef7'
    case 'profile':
      return '#f59f00'
    case 'author':
      return '#20c997'
    case 'signature':
      return '#15aabf'
    case 'domain':
      return '#868e96'
    case 'affiliation':
      return '#adb5bd'
    default:
      return '#6c757d'
  }
}

function shortLabel(value: string): string {
  return value.length > 28 ? `${value.slice(0, 26)}…` : value
}

function AnalysisGraph({ graph }: { graph: GraphInput }) {
  const graphRef = useRef<ForceGraphMethods<GraphNode, GraphLink> | undefined>(undefined)

  const graphData = useMemo(() => {
    const nodes: ForceGraphNode[] = graph.nodes.map(node => ({
      id: node.id,
      label: node.label,
      description: node.description || '',
      type: node.type,
      color: colorForType(node.type),
    }))
    const links: ForceGraphLink[] = graph.edges.map(edge => ({
      source: edge.from,
      target: edge.to,
      type: edge.type,
    }))
    return { nodes, links }
  }, [graph])

  return (
    <Box
      sx={{
        width: '100%',
        height: 460,
        border: '1px solid',
        borderColor: 'divider',
        borderRadius: 1,
        overflow: 'hidden',
        bgcolor: 'background.default',
      }}
    >
      <ForceGraph2D
        ref={graphRef}
        graphData={graphData}
        nodeLabel={(node: GraphNode) => `${node.label}\n${node.type}${node.description ? `\n${node.description}` : ''}`}
        nodeColor={(node: GraphNode) => node.color}
        nodeRelSize={6}
        linkDirectionalArrowLength={6}
        linkDirectionalArrowRelPos={1}
        linkLabel={(link: GraphLink) => link.type}
        linkColor={() => '#999999'}
        linkWidth={1.5}
        enableNodeDrag
        enableZoomInteraction
        enablePanInteraction
        cooldownTicks={100}
        onEngineStop={() => graphRef.current?.zoomToFit(300)}
        nodeCanvasObject={(node: GraphNode, ctx: CanvasRenderingContext2D, globalScale: number) => {
          const label = shortLabel(node.label)
          const x = node.x ?? 0
          const y = node.y ?? 0
          const fontSize = 11 / globalScale
          ctx.font = `${fontSize}px Sans-Serif`
          ctx.beginPath()
          ctx.arc(x, y, 5, 0, 2 * Math.PI, false)
          ctx.fillStyle = node.color
          ctx.fill()
          if (globalScale < 0.45) return
          const textWidth = ctx.measureText(label).width
          ctx.fillStyle = 'rgba(255, 255, 255, 0.82)'
          ctx.fillRect(x - textWidth / 2 - 2, y + 7, textWidth + 4, fontSize + 4)
          ctx.textAlign = 'center'
          ctx.textBaseline = 'middle'
          ctx.fillStyle = '#222222'
          ctx.fillText(label, x, y + 7 + (fontSize + 4) / 2)
        }}
      />
    </Box>
  )
}

export default AnalysisGraph
