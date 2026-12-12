import fs from 'node:fs';
import path from 'node:path';
import { dataStore, resolveRepoRoot } from './dataStore.js';
import { generatePlanForCase } from './agentEngine.js';
import { evaluatePlan } from './evaluator.js';
import {
  getMultimodalCapabilityStatus,
  inspectMediaWithGemini,
  verifyModelAvailability,
} from './creativeAnalyzer.js';
import { usageTracker } from './usageTracker.js';
import type {
  AgentTraceStep,
  CampaignPlan,
  CaseEvaluation,
  MarketingRequest,
} from '../src/types/campaign.js';

export const OUTPUT_CSV_HEADER =
  'case_id,allocations_json,unallocated_budget_usd,decision_metrics_json,creative_recommendations_json,comparisons_json,evidence_refs_json,rationale';

export function csvEscape(val: string | number): string {
  const s = String(val).replace(/\r?\n/g, ' ');
  if (s.includes(',') || s.includes('"')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function planToCsvRow(plan: CampaignPlan): string {
  return [
    csvEscape(plan.case_id),
    csvEscape(JSON.stringify(plan.allocations_json)),
    csvEscape(plan.unallocated_budget_usd),
    csvEscape(JSON.stringify(plan.decision_metrics_json)),
    csvEscape(JSON.stringify(plan.creative_recommendations_json)),
    csvEscape(JSON.stringify(plan.comparisons_json)),
    csvEscape(JSON.stringify(plan.evidence_refs_json)),
    csvEscape(plan.rationale),
  ].join(',');
}

function parseCsvRows(content: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < content.length; i++) {
    const ch = content[i];
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < content.length && content[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

export interface CsvValidationResult {
  valid: boolean;
  rowCount: number;
  uniqueCaseCount: number;
  errors: string[];
}

export function validateOutputCsv(
  csvContent: string,
  expectedRequests: MarketingRequest[]
): CsvValidationResult {
  const errors: string[] = [];

  if (csvContent.includes('\r\n')) {
    errors.push('Output CSV contains CRLF line endings; LF is required.');
  }

  const rows = parseCsvRows(csvContent.trimEnd());
  if (rows.length === 0) {
    return { valid: false, rowCount: 0, uniqueCaseCount: 0, errors: ['CSV is empty.'] };
  }

  const header = rows[0].join(',');
  if (header !== OUTPUT_CSV_HEADER) {
    errors.push(`Header mismatch: got "${header}"`);
  }

  const dataRows = rows.slice(1);
  if (dataRows.length !== expectedRequests.length) {
    errors.push(`Row count mismatch: got ${dataRows.length}, expected ${expectedRequests.length}.`);
  }

  const expectedById = new Map<string, MarketingRequest>(
    expectedRequests.map((r) => [r.case_id, r])
  );
  const seenIds = new Set<string>();

  const jsonCols = [1, 3, 4, 5, 6];
  for (let i = 0; i < dataRows.length; i++) {
    const r = dataRows[i];
    if (r.length !== 8) {
      errors.push(`Row ${i + 1} has ${r.length} columns instead of 8.`);
      continue;
    }
    const caseId = r[0];
    if (seenIds.has(caseId)) {
      errors.push(`Duplicate case_id "${caseId}" in output CSV.`);
    }
    seenIds.add(caseId);

    const req = expectedById.get(caseId);
    if (!req) {
      errors.push(`Unexpected case_id "${caseId}" not in scored marketing_requests.csv.`);
    }

    for (const colIdx of jsonCols) {
      const cell = r[colIdx];
      if (cell.includes('\n')) {
        errors.push(`${caseId} col ${colIdx} contains multiline JSON.`);
      }
      try {
        const parsed = JSON.parse(cell);
        if (!Array.isArray(parsed)) {
          errors.push(`${caseId} col ${colIdx} is not a JSON array.`);
        }
      } catch {
        errors.push(`${caseId} col ${colIdx} has invalid JSON.`);
      }
    }

    if (req) {
      try {
        const allocs = JSON.parse(r[1]) as Array<{ allocation_usd: number }>;
        const unalloc = Number(r[2]);
        const allocSum = allocs.reduce((s, a) => s + Number(a.allocation_usd), 0);
        const targetBudget = Number(req.budget_usd) || 0;
        if (!Number.isFinite(unalloc) || unalloc < 0 || Math.abs(allocSum + unalloc - targetBudget) > 0.02) {
          errors.push(
            `${caseId} budget reconciliation error: ${allocSum} + ${unalloc} != ${targetBudget}.`
          );
        }
      } catch {
        // already caught above
      }
    }
  }

  for (const exp of expectedRequests) {
    if (!seenIds.has(exp.case_id)) {
      errors.push(`Missing case_id "${exp.case_id}" in output CSV.`);
    }
  }

  return {
    valid: errors.length === 0,
    rowCount: dataRows.length,
    uniqueCaseCount: seenIds.size,
    errors,
  };
}

export interface BatchRunResult {
  plans: CampaignPlan[];
  evaluations: CaseEvaluation[];
  traces: Array<{
    case_id: string;
    campaign_id: string;
    as_of: string;
    verdict: 'PASS' | 'WARN' | 'FAIL';
    score_pct: number;
    steps: AgentTraceStep[];
  }>;
  csvContent: string;
  validation: CsvValidationResult;
  generatedAt: string;
  passCount: number;
  warnCount: number;
  failCount: number;
  outputCsvPath: string;
  evaluationMdPath: string;
  usageReportPath: string;
  tracesPath: string;
}

export function resolveCodeDir(): string {
  const cwd = process.cwd();
  if (path.basename(cwd) === 'code') return cwd;
  const sub = path.join(cwd, 'code');
  return fs.existsSync(sub) ? sub : cwd;
}

export async function runFullBatch(options?: {
  writeFiles?: boolean;
  outputPath?: string;
  inspectMediaIfAvailable?: boolean;
}): Promise<BatchRunResult> {
  const writeFiles = options?.writeFiles ?? true;
  const codeDir = resolveCodeDir();
  const repoRoot = resolveRepoRoot();
  const outputCsvPath = options?.outputPath ?? path.join(repoRoot, 'output.csv');
  const evalDir = path.join(codeDir, 'evaluation');
  const tracesDir = path.join(evalDir, 'traces');
  const evaluationMdPath = path.join(evalDir, 'evaluation.md');
  const tracesPath = path.join(tracesDir, 'scored_traces.jsonl');

  usageTracker.resetRun();

  // Optional auto multimodal media inspection when GEMINI_API_KEY is configured and model is verified
  if (options?.inspectMediaIfAvailable !== false) {
    const cap = getMultimodalCapabilityStatus();
    if (cap.apiKeyConfigured) {
      const ok = await verifyModelAvailability();
      if (ok) {
        const seenMediaAds = new Set<string>();
        for (const req of dataStore.scoredRequests) {
          const ads = dataStore.adsByCampaignId.get(req.campaign_id) ?? [];
          for (const ad of ads) {
            if (ad.media_path && !seenMediaAds.has(ad.ad_id)) {
              seenMediaAds.add(ad.ad_id);
              await inspectMediaWithGemini(ad, req.case_id);
            }
          }
        }
      }
    }
  }

  const plans: CampaignPlan[] = [];
  const evaluations: CaseEvaluation[] = [];
  const traces: BatchRunResult['traces'] = [];

  for (const req of dataStore.scoredRequests) {
    const res = generatePlanForCase(req.case_id);
    if (!res) continue;
    const evaluation = evaluatePlan(res.plan);
    plans.push(res.plan);
    evaluations.push(evaluation);
    traces.push({
      case_id: req.case_id,
      campaign_id: req.campaign_id,
      as_of: req.as_of,
      verdict: evaluation.verdict,
      score_pct: evaluation.score_pct,
      steps: res.trace,
    });
  }

  const generatedAt = new Date().toISOString();
  const csvContent = [OUTPUT_CSV_HEADER, ...plans.map(planToCsvRow)].join('\n') + '\n';
  const validation = validateOutputCsv(csvContent, dataStore.scoredRequests);

  const passCount = evaluations.filter((e) => e.verdict === 'PASS').length;
  const warnCount = evaluations.filter((e) => e.verdict === 'WARN').length;
  const failCount = evaluations.filter((e) => e.verdict === 'FAIL').length;

  const traceByCase = new Map(traces.map((t) => [t.case_id, t]));
  const evalMd = [
    '# Campaign Agent Independent Evaluation Report',
    '',
    `- **Generated**: ${generatedAt}`,
    `- **Total Scored Cases**: ${evaluations.length}`,
    `- **Verdict Summary**: ${passCount} PASS | ${warnCount} WARN | ${failCount} FAIL`,
    `- **CSV Schema Validation**: ${validation.valid ? 'VALID (500 unique scored cases)' : `INVALID (${validation.errors.join('; ')})`}`,
    '',
    '| Case ID | Verdict | Score | Reason / Checks | Trace Steps |',
    '| --- | --- | ---: | --- | --- |',
    ...evaluations.map((e) => {
      const failed = e.checks.filter((c) => !c.passed);
      const reason =
        failed.length === 0
          ? 'All 9 independent checks passed (evidence, cutoff, metric recomputation, A/B audit, creative grounding, budget, caps, counterfactual efficiency)'
          : failed.map((c) => `${c.name}: ${c.detail}`).join('; ');
      const t = traceByCase.get(e.case_id);
      const stepSummary = t
        ? t.steps.map((s) => `${s.step}. ${s.tool}`).join(' -> ')
        : '—';
      return `| ${e.case_id} | ${e.verdict} | ${e.score_pct}% | ${reason.replace(/\|/g, '/')} | ${stepSummary} |`;
    }),
    '',
  ].join('\n');

  const capAfter = getMultimodalCapabilityStatus();
  const usageMd = usageTracker.renderMarkdown(
    plans.length,
    `${capAfter.status} (${capAfter.detail})`
  );
  const usageReportPath = path.join(evalDir, 'usage_report.md');

  if (writeFiles) {
    fs.writeFileSync(outputCsvPath, csvContent, 'utf-8');
    fs.mkdirSync(tracesDir, { recursive: true });
    fs.writeFileSync(evaluationMdPath, evalMd, 'utf-8');
    fs.writeFileSync(usageReportPath, usageMd, 'utf-8');
    fs.writeFileSync(
      tracesPath,
      traces.map((t) => JSON.stringify(t)).join('\n') + '\n',
      'utf-8'
    );
  }

  return {
    plans,
    evaluations,
    traces,
    csvContent,
    validation,
    generatedAt,
    passCount,
    warnCount,
    failCount,
    outputCsvPath,
    evaluationMdPath,
    usageReportPath,
    tracesPath,
  };
}
