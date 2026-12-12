import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  AbTestRow,
  AdLimit,
  AdRecord,
  CampaignBrief,
  CaseScope,
  DeliveryRecord,
  MarketingRequest,
  OutcomeReport,
  SecondaryReport,
  VideoSegmentMetric,
} from '../src/types/campaign.js';

export interface SampleOutputRow {
  case_id: string;
  allocations_json: string;
  unallocated_budget_usd: string;
  decision_metrics_json: string;
  creative_recommendations_json: string;
  comparisons_json: string;
  evidence_refs_json: string;
  rationale: string;
}

const IGNORED_MD_FILES = new Set([
  'AGENTS.md',
  'README.md',
  'SUBMISSION.md',
  'agent_trace_instructions.md',
  'evaluation.md',
  'output_json.md',
  'problem_statement.md',
  'usage_report.md',
]);

export function resolveRepoRoot(): string {
  const cwd = process.cwd();
  if (path.basename(cwd) === 'code') {
    return path.resolve(cwd, '..');
  }
  return cwd;
}

export function resolveDatasetDir(): string {
  if (process.env.DATASET_DIR && fs.existsSync(process.env.DATASET_DIR)) {
    return path.resolve(process.env.DATASET_DIR);
  }
  const repoRoot = resolveRepoRoot();
  const officialDatasetDir = path.join(repoRoot, 'dataset');
  if (
    fs.existsSync(officialDatasetDir) &&
    fs.existsSync(path.join(officialDatasetDir, 'marketing_requests.csv'))
  ) {
    return officialDatasetDir;
  }
  if (fs.existsSync(path.join(repoRoot, 'marketing_requests.csv'))) {
    return repoRoot;
  }
  throw new Error(
    `Could not locate challenge dataset (marketing_requests.csv / *.sqlite) in ${officialDatasetDir} or ${repoRoot}`
  );
}

export function resolveMediaFile(mediaPath: string): string | null {
  if (!mediaPath) return null;
  const datasetDir = resolveDatasetDir();
  const repoRoot = resolveRepoRoot();
  const basename = path.basename(mediaPath);

  const candidates = [
    path.join(datasetDir, mediaPath),
    path.join(datasetDir, 'media', basename),
    path.join(datasetDir, basename),
    path.join(repoRoot, mediaPath),
    path.join(repoRoot, basename),
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate;
    }
  }
  return null;
}

function parseCsvRecords(content: string): Array<Record<string, string>> {
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = '';
  let inQuotes = false;

  for (let i = 0; i < content.length; i++) {
    const ch = content[i];
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < content.length && content[i + 1] === '"') {
          currentField += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        currentField += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      currentRow.push(currentField);
      currentField = '';
    } else if (ch === '\r') {
      if (i + 1 < content.length && content[i + 1] === '\n') {
        i++;
      }
      currentRow.push(currentField);
      rows.push(currentRow);
      currentRow = [];
      currentField = '';
    } else if (ch === '\n') {
      currentRow.push(currentField);
      rows.push(currentRow);
      currentRow = [];
      currentField = '';
    } else {
      currentField += ch;
    }
  }

  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField);
    rows.push(currentRow);
  }

  if (rows.length === 0) return [];
  const header = rows[0].map((h) => h.trim());
  const records: Array<Record<string, string>> = [];

  for (let r = 1; r < rows.length; r++) {
    const row = rows[r];
    if (row.length === 1 && row[0] === '') continue;
    const obj: Record<string, string> = {};
    for (let c = 0; c < header.length; c++) {
      obj[header[c]] = row[c] ?? '';
    }
    records.push(obj);
  }
  return records;
}

function readCsv<T>(datasetDir: string, filename: string): T[] {
  const filePath = path.join(datasetDir, filename);
  if (!fs.existsSync(filePath)) return [];
  const raw = fs.readFileSync(filePath, 'utf-8');
  return parseCsvRecords(raw) as unknown as T[];
}

function readSqliteTable<T>(datasetDir: string, dbName: string, tableName: string): T[] {
  const dbPath = path.join(datasetDir, `${dbName}.sqlite`);
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const rows = db.prepare(`SELECT * FROM ${tableName}`).all();
    return rows.map((row) => ({ ...row }) as unknown as T);
  } finally {
    db.close();
  }
}

function loadCampaignBriefs(datasetDir: string): CampaignBrief[] {
  const briefSubdir = path.join(datasetDir, 'campaign_briefs');
  const searchDir = fs.existsSync(briefSubdir) ? briefSubdir : datasetDir;
  const files = fs
    .readdirSync(searchDir)
    .filter((f) => f.endsWith('.md') && !IGNORED_MD_FILES.has(f))
    .sort();

  const briefs: CampaignBrief[] = [];
  for (const file of files) {
    const markdown = fs.readFileSync(path.join(searchDir, file), 'utf-8');
    const idMatch = markdown.match(/campaign_\d+/);
    if (!idMatch && searchDir === datasetDir) continue;
    const slug = file.replace(/\.md$/, '');
    const campaign_id = idMatch ? idMatch[0] : slug;
    const firstLine = markdown.split('\n')[0] ?? campaign_id;
    const title = firstLine.replace(/^#+\s*/, '').trim();
    briefs.push({ campaign_id, slug, title, markdown });
  }
  return briefs;
}

class DataStore {
  readonly datasetDir: string;
  readonly scoredRequests: MarketingRequest[];
  readonly sampleRequests: MarketingRequest[];
  readonly sampleOutputs: SampleOutputRow[];
  readonly briefs: CampaignBrief[];
  readonly ads: AdRecord[];
  readonly scopes: CaseScope[];
  readonly deliveries: DeliveryRecord[];
  readonly outcomes: OutcomeReport[];
  readonly secondaryReports: SecondaryReport[];
  readonly adLimits: AdLimit[];
  readonly abTests: AbTestRow[];
  readonly videoSegments: VideoSegmentMetric[];

  readonly requestByCaseId = new Map<string, { request: MarketingRequest; dataset: 'scored' | 'sample' }>();
  readonly sampleOutputByCaseId = new Map<string, SampleOutputRow>();
  readonly briefByCampaignId = new Map<string, CampaignBrief>();
  readonly adById = new Map<string, AdRecord>();
  readonly adsByCampaignId = new Map<string, AdRecord[]>();
  readonly scopesByCaseId = new Map<string, CaseScope[]>();
  readonly scopeById = new Map<string, CaseScope>();
  readonly deliveriesByScopeId = new Map<string, DeliveryRecord[]>();
  readonly deliveryById = new Map<string, DeliveryRecord>();
  readonly outcomesByDeliveryId = new Map<string, OutcomeReport[]>();
  readonly outcomeById = new Map<string, OutcomeReport>();
  readonly secondaryByDeliveryId = new Map<string, SecondaryReport[]>();
  readonly secondaryReportById = new Map<string, SecondaryReport>();
  readonly adLimitsByScopeAd = new Map<string, AdLimit[]>();
  readonly adLimitById = new Map<string, AdLimit>();
  readonly abTestsByDeliveryId = new Map<string, AbTestRow[]>();
  readonly abTestsByComparisonId = new Map<string, AbTestRow[]>();
  readonly videoSegmentsByDeliveryId = new Map<string, VideoSegmentMetric[]>();
  readonly videoSegmentById = new Map<string, VideoSegmentMetric>();

  constructor() {
    this.datasetDir = resolveDatasetDir();

    this.scoredRequests = readCsv<MarketingRequest>(this.datasetDir, 'marketing_requests.csv');
    this.sampleRequests = readCsv<MarketingRequest>(this.datasetDir, 'sample_marketing_requests.csv');
    this.sampleOutputs = readCsv<SampleOutputRow>(this.datasetDir, 'sample_output.csv');
    this.briefs = loadCampaignBriefs(this.datasetDir);

    this.ads = readSqliteTable<AdRecord>(this.datasetDir, 'ads', 'ads');
    this.scopes = readSqliteTable<CaseScope>(this.datasetDir, 'case_scopes', 'case_scopes');
    this.deliveries = readSqliteTable<DeliveryRecord>(this.datasetDir, 'delivery_report', 'delivery_report');
    this.outcomes = readSqliteTable<OutcomeReport>(this.datasetDir, 'outcome_reports', 'outcome_reports');
    this.secondaryReports = readSqliteTable<SecondaryReport>(this.datasetDir, 'secondary_reports', 'secondary_reports');
    this.adLimits = readSqliteTable<AdLimit>(this.datasetDir, 'ad_limits', 'ad_limits');
    this.abTests = readSqliteTable<AbTestRow>(this.datasetDir, 'ab_tests', 'ab_tests');
    this.videoSegments = readSqliteTable<VideoSegmentMetric>(
      this.datasetDir,
      'video_segment_metrics',
      'video_segment_metrics'
    );

    for (const r of this.scoredRequests) {
      this.requestByCaseId.set(r.case_id, { request: r, dataset: 'scored' });
    }
    for (const r of this.sampleRequests) {
      if (!this.requestByCaseId.has(r.case_id)) {
        this.requestByCaseId.set(r.case_id, { request: r, dataset: 'sample' });
      }
    }
    for (const o of this.sampleOutputs) {
      this.sampleOutputByCaseId.set(o.case_id, o);
    }
    for (const b of this.briefs) {
      this.briefByCampaignId.set(b.campaign_id, b);
    }
    for (const ad of this.ads) {
      this.adById.set(ad.ad_id, ad);
      const list = this.adsByCampaignId.get(ad.campaign_id) ?? [];
      list.push(ad);
      this.adsByCampaignId.set(ad.campaign_id, list);
    }
    for (const s of this.scopes) {
      this.scopeById.set(s.scope_id, s);
      const list = this.scopesByCaseId.get(s.case_id) ?? [];
      list.push(s);
      this.scopesByCaseId.set(s.case_id, list);
    }
    for (const d of this.deliveries) {
      this.deliveryById.set(d.delivery_id, d);
      const list = this.deliveriesByScopeId.get(d.scope_id) ?? [];
      list.push(d);
      this.deliveriesByScopeId.set(d.scope_id, list);
    }
    for (const o of this.outcomes) {
      this.outcomeById.set(o.report_id, o);
      const list = this.outcomesByDeliveryId.get(o.delivery_id) ?? [];
      list.push(o);
      this.outcomesByDeliveryId.set(o.delivery_id, list);
    }
    for (const s of this.secondaryReports) {
      this.secondaryReportById.set(s.report_id, s);
      const list = this.secondaryByDeliveryId.get(s.delivery_id) ?? [];
      list.push(s);
      this.secondaryByDeliveryId.set(s.delivery_id, list);
    }
    for (const lim of this.adLimits) {
      this.adLimitById.set(lim.limit_id, lim);
      const key = `${lim.scope_id}::${lim.ad_id}`;
      const list = this.adLimitsByScopeAd.get(key) ?? [];
      list.push(lim);
      this.adLimitsByScopeAd.set(key, list);
    }
    for (const ab of this.abTests) {
      const byDel = this.abTestsByDeliveryId.get(ab.delivery_id) ?? [];
      byDel.push(ab);
      this.abTestsByDeliveryId.set(ab.delivery_id, byDel);

      const byComp = this.abTestsByComparisonId.get(ab.comparison_id) ?? [];
      byComp.push(ab);
      this.abTestsByComparisonId.set(ab.comparison_id, byComp);
    }
    for (const vs of this.videoSegments) {
      this.videoSegmentById.set(vs.segment_report_id, vs);
      const list = this.videoSegmentsByDeliveryId.get(vs.delivery_id) ?? [];
      list.push(vs);
      this.videoSegmentsByDeliveryId.set(vs.delivery_id, list);
    }
  }
}

export const dataStore = new DataStore();
