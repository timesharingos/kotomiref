export {};

interface ConfigData {
  dbmode: string;
  filemode: string;
  filedir: string;
  initialized: boolean;
  stateVersion: string;
  compatibleVersion: string;
}

interface Affiliation {
  id: string;
  name: string;
  parentId: string | null;
}

interface AffiliationHierarchy {
  childId: string;
  parentId: string;
}

interface Author {
  id: string;
  name: string;
  affiliations: string[];
}

interface AuthorAffiliation {
  authorId: string;
  affiliationId: string;
}

interface Signature {
  id: string;
  name: string;
  authorId: string;
  affiliationId: string;
  order: number;
}

interface SignatureData {
  id?: string;
  name: string;
  authorId: string | null;
  affiliationId: string | null;
  referenceId?: string;
}

interface MainDomain {
  id: string;
  name: string;
  description?: string;
}

interface SubDomain {
  id: string;
  name: string;
  description?: string;
  mainDomainId: string | null;
}

interface SubDomainRelation {
  subDomainId: string;
  mainDomainId: string;
}

interface EntityItem {
  id: string;
  name?: string;
  description?: string;
  metric?: string;
  metricResultString?: string;
  metricResultNumber?: number;
  subjectId?: string;
  subjectName?: string;
  aliasIds?: string[];
  aliasNames?: string[];
  parentIds?: string[];
  parentNames?: string[];
  relationIds?: string[];
  relationNames?: string[];
  targetIds?: string[];
  targetNames?: string[];
  expectationIds?: string[];
  expectationNames?: string[];
  transformationIds?: string[];
  transformationNames?: string[];
  originIds?: string[];
  originNames?: string[];
  advanceIds?: string[];
  advanceNames?: string[];
  domainIds?: string[];
  domainNames?: string[];
  evoIds?: string[];
  evoNames?: string[];
  refineIds?: string[];
  refineNames?: string[];
  scenarioIds?: string[];
  scenarioNames?: string[];
  // Contribution-specific fields
  improvementIds?: string[];
  improvementNames?: string[];
  algoIds?: string[];
  algoNames?: string[];
  objectIds?: string[];
  objectNames?: string[];
  solutionToId?: string;
  solutionToName?: string;
}

// Type for adding new entities (id is not required)
type EntityItemInput = Omit<EntityItem, 'id'> & { id?: string };

interface ReferenceSignature {
  id?: string;
  name: string;
  authorId: string;
  affiliationId: string;
  order: number;
}

interface Reference {
  id?: string;
  profileId?: string;
  refNo: number;
  refIndex: string;
  refTitle: string;
  refYear: number | null;
  refPublication: string;
  refVolume: number | null;
  refIssue: number | null;
  refStartPage: number | null;
  refEndPage: number | null;
  refDoi: string;
  refAbs: string;
  signatures: ReferenceSignature[];
  citations?: Reference[];
}

interface ProfileItem extends Reference {
  articleIds: string[];
  articleTitles: string[];
}

interface CitationStatsArticle {
  id: string;
  title: string;
  profileIds: string[];
  profileCount: number;
  citedByCount: number;
}

interface CitationStatsProfile extends Reference {
  articleIds: string[];
  articleTitles: string[];
  citedByCount: number;
  citesCount: number;
}

interface CitationStatsSignature {
  id: string;
  name: string;
  authorId: string;
  authorName: string;
  affiliationId: string;
  affiliationName: string;
  profileCount: number;
  workCount: number;
  profileWeightedCitedBy: number;
  dedupCitedBy: number;
}

interface CitationStatsAuthor {
  id: string;
  name: string;
  signatureCount: number;
  workCount: number;
  citedByCount: number;
}

interface CitationStats {
  articles: CitationStatsArticle[];
  profiles: CitationStatsProfile[];
  signatures: CitationStatsSignature[];
  authors: CitationStatsAuthor[];
}

interface DatasetErrorItem {
  path: string;
  message: string;
}

interface DatasetSectionCount {
  total: number;
  created: number;
  updated: number;
}

interface DatasetSummary {
  mode: 'merge' | 'replace';
  input: {
    domains: number;
    entities: number;
    authors: number;
    affiliations: number;
    signatures: number;
    articles: number;
    profiles: number;
    citations: number;
    selfProfiles: number;
    records: number;
  };
  sections: Record<string, DatasetSectionCount>;
  records: {
    total: number;
    created: number;
    updated: number;
  };
  current: {
    nodes: number;
    relations: number;
  };
  after: {
    nodes: number;
    relations: number;
  };
}

interface DatasetEnvelope {
  format: string;
  formatVersion: string;
  stateVersion: string;
  id?: string | null;
  createdAt?: string | null;
  producer?: Record<string, string> | null;
  description?: string | null;
}

interface DatasetPreviewResult {
  ok: boolean;
  mode?: 'merge' | 'replace';
  detectedFormat?: 'json' | 'yaml';
  envelope?: DatasetEnvelope;
  summary?: DatasetSummary;
  warnings?: DatasetErrorItem[];
  errors?: DatasetErrorItem[];
}

interface DatasetExportSummary {
  domains: number;
  entities: number;
  authors: number;
  affiliations: number;
  signatures: number;
  articles: number;
  profiles: number;
  citations: number;
  selfProfiles: number;
  records: number;
}

interface DatasetExportResult {
  success: boolean;
  format?: 'json' | 'yaml';
  text?: string;
  summary?: DatasetExportSummary;
  stateVersion?: string;
  error?: string;
}

interface DatasetSampleResult {
  success: boolean;
  json?: string;
  yaml?: string;
  error?: string;
}

interface DatasetCatalogResult {
  success: boolean;
  text?: string;
  counts?: {
    domains: number;
    entities: number;
    authors: number;
    affiliations: number;
    signatures: number;
    articles: number;
    profiles: number;
  };
  stateVersion?: string;
  error?: string;
}

interface LlmPublicConfig {
  protocol: 'openai-compatible';
  baseUrl: string;
  model: string;
  embeddingModel: string;
  maxToolRounds: number;
  hasApiKey: boolean;
  encryptionAvailable: boolean;
  configured: boolean;
}

interface LlmConfigResult {
  success: boolean;
  config?: LlmPublicConfig;
  warning?: string | null;
  error?: string;
}

interface LlmTestConnectionResult {
  success: boolean;
  ok?: boolean;
  models?: string[];
  modelCount?: number;
  error?: string;
}

interface LlmSourceFileResult {
  success: boolean;
  canceled?: boolean;
  name?: string;
  format?: string;
  text?: string;
  characters?: number;
  truncated?: boolean;
  error?: string;
}

interface LlmProgressEvent {
  runId?: string;
  kind: 'assistant' | 'tool_call' | 'tool_result' | 'submitted' | 'error' | 'cancelled';
  round?: number;
  callId?: string;
  name?: string;
  argsPreview?: string;
  ok?: boolean;
  summary?: string;
  content?: string;
  message?: string;
}

interface LlmUsage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
}

interface LlmRunOptions {
  runId: string;
  task: string;
  sourceText: string;
  attachments: Array<{ name: string; text: string }>;
  formatPrompt: string;
}

interface LlmRunResult {
  success: boolean;
  runId?: string;
  dataset?: Record<string, unknown>;
  text?: string;
  summary?: DatasetSummary | null;
  warnings?: DatasetErrorItem[];
  trace?: LlmProgressEvent[];
  rounds?: number;
  usage?: LlmUsage | null;
  durationMs?: number;
  error?: string;
  cancelled?: boolean;
}

interface Article {
  id: string;
  artTitle: string;
  artPath: string;
  artPrimaryRefEntry: number | null;
  references: Reference[];
  entityTags: string[];
  contributions: string[];
}

interface ArticleData {
  id?: string;
  artTitle: string;
  artPath: string;
  artPrimaryRefEntry: number | null;
  references: Reference[];
  entityTags: string[];
  contributions: string[];
}

interface ExtApiConfigInput {
  enabled?: boolean;
  host?: string;
  port?: number;
  allowMergeImport?: boolean;
  allowRecordCrud?: boolean;
  allowDeletes?: boolean;
}

interface ExtApiConfig {
  enabled: boolean;
  host: string;
  port: number;
  allowMergeImport: boolean;
  allowRecordCrud: boolean;
  allowDeletes: boolean;
  token: string;
  encryptionAvailable: boolean;
  tokenStorage: 'encrypted' | 'memory';
  warning: string | null;
}

interface ExtApiStatus {
  enabled: boolean;
  running: boolean;
  host: string;
  port: number;
  urls: string[];
  startedAt: string | null;
  error: string | null;
  dbReady: boolean;
  tokenStorage: 'encrypted' | 'memory';
  encryptionAvailable: boolean;
}

interface ExtApiConfigResult {
  success: boolean;
  config?: ExtApiConfig;
  status?: ExtApiStatus;
  warning?: string | null;
  error?: string;
}

interface ExtApiTestResult {
  success: boolean;
  ok?: boolean;
  statusCode?: number;
  health?: Record<string, unknown> | null;
  error?: string;
}

interface ExtApiClientSnippet {
  label: string;
  fileName: string;
  mcpConfig: string;
  mcpConfigWithToken: string;
  notes: string;
}

interface ExtApiSkillFile {
  path: string;
  content: string;
}

interface ExtApiInstallInfo {
  targetDir: string;
  projectDir?: string;
  instruction?: string;
  note?: string;
}

interface ExtApiSkillManifest {
  name: string;
  version: string;
  files: ExtApiSkillFile[];
  install: Record<string, ExtApiInstallInfo>;
  missing?: boolean;
}

interface ExtApiIntegration {
  success: boolean;
  version?: string;
  baseUrl: string;
  urls: string[];
  mcpUrl: string;
  endpoints: {
    base: string;
    mcp: string;
    openapi: string;
    skill: string;
    health: string;
    analysisModes: string;
    analysisRun: string;
    evidence: string;
    analyses: string;
  };
  clients: {
    claudeCode: ExtApiClientSnippet;
    codex: ExtApiClientSnippet;
    geminiCli: ExtApiClientSnippet;
  };
  skillInstall: Record<string, ExtApiInstallInfo>;
  skill: ExtApiSkillManifest | null;
  restExample: string;
  placeholder: string;
  readOnly: boolean;
  permissions: {
    allowMergeImport: boolean;
    allowRecordCrud: boolean;
    allowDeletes: boolean;
  };
  error?: string;
}

interface ExtApiLogEntry {
  timestamp?: string;
  type?: string;
  method?: string;
  path?: string;
  status?: number;
  durationMs?: number;
  remoteAddress?: string;
  tool?: string;
  ok?: boolean;
  error?: string;
  section?: string;
  id?: string;
  action?: string;
}

interface ExtApiLogsResult {
  success: boolean;
  entries?: ExtApiLogEntry[];
  filePath?: string;
  error?: string;
}

interface ExtApiDownloadSkillResult {
  success: boolean;
  canceled?: boolean;
  path?: string;
  error?: string;
}

interface AnalysisMode {
  id: string;
  label: string;
  group: 'graph' | 'analysis' | 'rag';
  description: string;
  subjectTypes: string[];
  requiresSubject: boolean;
  questionRequired: boolean;
  supportsGraph: boolean;
}

interface AnalysisSubjectOption {
  id: string;
  label: string;
  type: string;
  section: string;
  kind?: string;
}

interface AnalysisGraphNode {
  id: string;
  label: string;
  type: string;
  section: string;
  kind?: string;
  description?: string;
}

interface AnalysisGraphEdge {
  from: string;
  to: string;
  type: string;
}

interface AnalysisFinding {
  id: string;
  kind?: string;
  category: string;
  title: string;
  detail: string;
  severity: 'info' | 'warning' | 'error' | string;
  recordIds?: string[];
  evidenceRefs?: string[];
}

interface AnalysisEvidence {
  id: string;
  sourceId: string;
  articleId?: string;
  section: string;
  kind: string;
  title: string;
  locator: string;
  score: number;
  reasons: string[];
  year?: number | string;
  publication?: string;
  text: string;
}

interface AnalysisRetrieval {
  strategy: string;
  embeddingModel: string | null;
  embeddingUsed: boolean;
  embeddingCandidates: number;
  queryTerms: string[];
  matchedTerms: number;
  corpus?: {
    documents: number;
    articles: number;
    fullTextArticles: number;
    chunks: number;
    extractionCacheHits: number;
    remoteFetched: number;
    remoteSkipped: number;
  } | null;
  evidenceCount: number;
}

interface AnalysisResult {
  ok: boolean;
  error?: string;
  code?: string;
  mode?: string;
  label?: string;
  group?: string;
  description?: string;
  supportsGraph?: boolean;
  subject?: (AnalysisSubjectOption & { description?: string }) | null;
  question?: string | null;
  graph?: { nodes: AnalysisGraphNode[]; edges: AnalysisGraphEdge[] } | null;
  findings?: AnalysisFinding[];
  evidence?: AnalysisEvidence[];
  stats?: Record<string, unknown>;
  retrieval?: AnalysisRetrieval;
  context?: string;
  warnings?: string[];
  generatedAt?: string;
  version?: string;
}

interface AnalysisReportSummary {
  id: string;
  title: string;
  mode: string | null;
  modeLabel: string | null;
  subject: string | null;
  subjectLabel: string | null;
  question: string | null;
  tags: string[];
  createdAt: string;
  updatedAt: string;
  hasMarkdown: boolean;
  hasPdf: boolean;
  images: { name: string; mime: string; size: number }[];
  imageCount: number;
  pdfName: string | null;
  pdfSize: number | null;
  evidenceCount: number;
}

interface AnalysisReportForUi extends Omit<AnalysisReportSummary, 'imageCount' | 'pdfName' | 'pdfSize' | 'evidenceCount'> {
  images: { name: string; mime: string; size: number; originalName?: string }[];
  pdf: { name: string; mime: string; size: number; originalName?: string } | null;
  reportMarkdown: string;
  evidence: unknown;
  assetDataUrls: Record<string, string>;
  pdfDataUrl: string | null;
}

interface AnalysisReportListResult {
  ok: boolean;
  error?: string;
  code?: string;
  total?: number;
  items?: AnalysisReportSummary[];
  limit?: number;
  offset?: number;
}

interface AnalysisReportResult {
  ok: boolean;
  error?: string;
  code?: string;
  id?: string;
  report?: AnalysisReportForUi;
}

declare global {
  interface Window {
    dev: {
      send: (msg: string) => void;
      invoke: (msg: string) => Promise<string>;
      getVersion: () => Promise<string>;
    };
    config: {
      checkInitialized: () => Promise<boolean>;
      saveConfig: (config: ConfigData) => Promise<boolean>;
      updateConfig: (config: ConfigData) => Promise<boolean>;
      getConfig: () => Promise<ConfigData | null>;
      selectDirectory: () => Promise<string | null>;
      initOnly: () => Promise<void>;
    };
    data: {
      getStateVersion: () => Promise<string | null>;
      backup: (targetDir: string, includeConfig: boolean) => Promise<boolean>;
      restore: (sourceDir: string, includeConfig: boolean) => Promise<boolean>;
      reset: (includeConfig: boolean) => Promise<boolean>;
      selectDirectory: () => Promise<string | null>;
    };
    electron: {
      readFile: (filePath: string) => Promise<Buffer>;
      readTextFile: (filePath: string) => Promise<string>;
      selectDatasetFile: () => Promise<string | null>;
      saveDatasetFile: (options: {
        content: string;
        defaultFileName?: string;
        format?: 'json' | 'yaml';
      }) => Promise<{ success: boolean; path?: string; canceled?: boolean; error?: string }>;
      copyText: (text: string) => Promise<{ success: boolean; error?: string }>;
      selectFile: () => Promise<string | null>;
    };
    affiliation: {
      getAll: () => Promise<Affiliation[]>;
      getHierarchy: () => Promise<AffiliationHierarchy[]>;
      add: (data: { name: string; parentId: string | null }) => Promise<{ success: boolean; id?: string; error?: string }>;
      update: (data: { id: string; name: string; parentId: string | null }) => Promise<{ success: boolean; error?: string }>;
      delete: (id: string) => Promise<{ success: boolean; deletedCount?: number; error?: string }>;
    };
    author: {
      getAll: () => Promise<Author[]>;
      getAffiliations: () => Promise<AuthorAffiliation[]>;
      add: (data: { name: string; affiliations: string[] }) => Promise<{ success: boolean; id?: string; error?: string }>;
      update: (data: { id: string; name: string; affiliations: string[] }) => Promise<{ success: boolean; error?: string }>;
      delete: (id: string) => Promise<{ success: boolean; error?: string }>;
    };
    signature: {
      getAll: () => Promise<Signature[]>;
      getByReference: (referenceId: string) => Promise<Signature[]>;
      save: (data: SignatureData) => Promise<{ success: boolean; id?: string; error?: string }>;
      delete: (id: string) => Promise<{ success: boolean; error?: string }>;
      linkToReference: (referenceId: string, signatureId: string) => Promise<{ success: boolean; id?: string; error?: string }>;
      unlinkFromReference: (referenceId: string, signatureId: string) => Promise<{ success: boolean; error?: string }>;
    };
    domain: {
      getAllMain: () => Promise<MainDomain[]>;
      getAllSub: () => Promise<SubDomain[]>;
      getSubRelations: () => Promise<SubDomainRelation[]>;
      addMain: (data: { name: string; desc?: string }) => Promise<{ success: boolean; id?: string; error?: string }>;
      updateMain: (data: { id: string; name: string; desc?: string }) => Promise<{ success: boolean; error?: string }>;
      deleteMain: (id: string) => Promise<{ success: boolean; deletedSubCount?: number; error?: string }>;
      addSub: (data: { name: string; desc?: string; mainDomainId: string }) => Promise<{ success: boolean; id?: string; error?: string }>;
      updateSub: (data: { id: string; name: string; desc?: string; mainDomainId: string }) => Promise<{ success: boolean; error?: string }>;
      deleteSub: (id: string) => Promise<{ success: boolean; error?: string }>;
    };
    entity: {
      // Penetration APIs
      getRelatedEntity: (realEntityId: string) => Promise<{ id: string; name: string; type: string } | null>;
      getRelatedNodes: (entityId: string) => Promise<EntityItem[]>;

      // Entity APIs (abstract layer)
      getAllEntities: () => Promise<EntityItem[]>;
      getEntityById: (entityId: string) => Promise<EntityItem | null>;
      addEntity: (data: EntityItem) => Promise<{ success: boolean; id?: string; error?: string }>;
      updateEntity: (entityId: string, data: EntityItem) => Promise<{ success: boolean; error?: string }>;
      deleteEntity: (entityId: string) => Promise<{ success: boolean; error?: string }>;

      // Node APIs (concrete layer)
      getAllNodes: (entityType: string) => Promise<EntityItem[]>;
      getNodeById: (nodeId: string) => Promise<EntityItem | null>;
      addNode: (entityType: string, data: EntityItemInput) => Promise<{ success: boolean; id?: string; entityId?: string; error?: string }>;
      updateNode: (nodeId: string, data: EntityItemInput) => Promise<{ success: boolean; error?: string }>;
      deleteNode: (nodeId: string) => Promise<{ success: boolean; error?: string }>;
    };
    article: {
      getAll: () => Promise<Article[]>;
      getById: (id: string) => Promise<Article | null>;
      add: (data: ArticleData) => Promise<{ success: boolean; id?: string; error?: string }>;
      update: (data: ArticleData) => Promise<{ success: boolean; error?: string }>;
      delete: (id: string) => Promise<{ success: boolean; error?: string }>;
    };
    search: {
      problemEvolutionChain: (problemId: string) => Promise<SearchGraphResult>;
      definitionEvolutionChain: (definitionId: string) => Promise<SearchGraphResult>;
      entityImprovementPath: (entityId: string) => Promise<SearchGraphResult>;
      problemDefinitionsAndSolutions: (problemId: string) => Promise<SearchGraphResult>;
      oneHopNeighbors: (nodeId: string) => Promise<SearchGraphResult>;
    };
    profile: {
      getAll: () => Promise<ProfileItem[]>;
    };
    citation: {
      getStats: () => Promise<CitationStats>;
    };
    dataset: {
      exportData: (options?: { format?: 'json' | 'yaml' }) => Promise<DatasetExportResult>;
      preview: (options: {
        content: string;
        mode?: 'merge' | 'replace';
        sourceFile?: string | null;
      }) => Promise<DatasetPreviewResult>;
      importData: (options: {
        content: string;
        mode?: 'merge' | 'replace';
        sourceFile?: string | null;
      }) => Promise<DatasetPreviewResult>;
      getSample: () => Promise<DatasetSampleResult>;
      getCatalog: () => Promise<DatasetCatalogResult>;
    };
    llm: {
      getConfig: () => Promise<{ success: boolean; config?: LlmPublicConfig; error?: string }>;
      saveConfig: (config: {
        baseUrl?: string;
        model?: string;
        embeddingModel?: string;
        apiKey?: string;
        clearApiKey?: boolean;
        maxToolRounds?: number;
      }) => Promise<LlmConfigResult>;
      testConnection: () => Promise<LlmTestConnectionResult>;
      chooseSourceFile: () => Promise<LlmSourceFileResult>;
      run: (options: LlmRunOptions) => Promise<LlmRunResult>;
      cancel: (runId: string) => Promise<{ success: boolean; error?: string }>;
      onProgress: (callback: (event: LlmProgressEvent) => void) => void;
      offProgress: () => void;
    };
    extapi: {
      getConfig: () => Promise<ExtApiConfigResult>;
      saveConfig: (config: ExtApiConfigInput) => Promise<ExtApiConfigResult>;
      regenerateToken: () => Promise<ExtApiConfigResult>;
      getStatus: () => Promise<{ success: boolean; status?: ExtApiStatus; error?: string }>;
      testConnection: () => Promise<ExtApiTestResult>;
      getIntegration: () => Promise<ExtApiIntegration>;
      getLogs: (limit?: number) => Promise<ExtApiLogsResult>;
      openLogFile: () => Promise<{ success: boolean; path?: string; error?: string }>;
      downloadSkill: () => Promise<ExtApiDownloadSkillResult>;
    };
    analysis: {
      getModes: () => Promise<{
        ok: boolean;
        error?: string;
        code?: string;
        modes?: AnalysisMode[];
        embedding?: { configured: boolean; model: string | null };
        version?: string;
      }>;
      getStatus: () => Promise<{
        ok: boolean;
        error?: string;
        code?: string;
        version?: string;
        embedding?: { configured: boolean; model: string | null };
        reportsDir?: string;
        cacheDir?: string;
        modes?: number;
      }>;
      getSubjectOptions: (mode: string) => Promise<{
        ok: boolean;
        error?: string;
        code?: string;
        mode?: string;
        options?: AnalysisSubjectOption[];
      }>;
      run: (options: {
        mode: string;
        subject?: string | null;
        question?: string;
        evidenceLimit?: number;
      }) => Promise<AnalysisResult>;
      retrieveEvidence: (options: {
        query: string;
        subject?: string | null;
        limit?: number;
      }) => Promise<AnalysisResult>;
      listReports: (options?: {
        query?: string;
        mode?: string;
        tag?: string;
        limit?: number;
        offset?: number;
      }) => Promise<AnalysisReportListResult>;
      getReport: (id: string) => Promise<AnalysisReportResult>;
      deleteReport: (id: string) => Promise<{ ok: boolean; id?: string; deleted?: boolean; error?: string; code?: string }>;
    };
  }
}

interface SearchNode {
  id: string;
  name: string;
  description: string;
  type: string;
}

interface SearchEdge {
  from: string;
  to: string;
  type: string;
}

interface SearchGraphResult {
  nodes: SearchNode[];
  edges: SearchEdge[];
}
