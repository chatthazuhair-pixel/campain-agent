import path from 'node:path';
import express from 'express';
import { createServer as createViteServer } from 'vite';
import { dataStore, resolveMediaFile } from './server/dataStore.js';
import { generatePlanForCase } from './server/agentEngine.js';
import { evaluatePlan } from './server/evaluator.js';
import {
  getCachedMediaInspection,
  getMultimodalCapabilityStatus,
  inspectMediaWithGemini,
} from './server/creativeAnalyzer.js';
import { usageTracker } from './server/usageTracker.js';
import { OUTPUT_CSV_HEADER, planToCsvRow, runFullBatch } from './server/batchRunner.js';
import type { CampaignPlan, CaseEvaluation } from './src/types/campaign.js';

const PORT = Number(process.env.PORT) || 3000;
const CODE_DIR = process.cwd();

// Precompute batch results lazily in memory on startup or first batch request
let cachedScoredRun: {
  plans: CampaignPlan[];
  evaluations: CaseEvaluation[];
  generatedAt: string;
} | null = null;

function ensureScoredBatch(): {
  plans: CampaignPlan[];
  evaluations: CaseEvaluation[];
  generatedAt: string;
} {
  if (cachedScoredRun) return cachedScoredRun;
  const plans: CampaignPlan[] = [];
  const evaluations: CaseEvaluation[] = [];
  for (const req of dataStore.scoredRequests) {
    const res = generatePlanForCase(req.case_id);
    if (res) {
      plans.push(res.plan);
      evaluations.push(evaluatePlan(res.plan));
    }
  }
  cachedScoredRun = {
    plans,
    evaluations,
    generatedAt: new Date().toISOString(),
  };
  return cachedScoredRun;
}

async function startServer() {
  const app = express();
  app.use(express.json());

  // Serve creative media assets (.jpg, .mp4) safely via dataset media resolver
  app.get('/media/:filename', (req, res) => {
    const filename = path.basename(req.params.filename ?? '');
    if (!filename || (!filename.endsWith('.jpg') && !filename.endsWith('.mp4') && !filename.endsWith('.png'))) {
      return res.status(404).send('Not found');
    }
    const fullPath = resolveMediaFile(filename);
    if (!fullPath) {
      return res.status(404).send('Media not found');
    }
    return res.sendFile(fullPath);
  });

  // Overview stats
  app.get('/api/overview', (_req, res) => {
    const batch = ensureScoredBatch();
    const totalBudget = dataStore.scoredRequests.reduce((acc, r) => acc + (Number(r.budget_usd) || 0), 0);
    const totalAllocated = batch.plans.reduce(
      (acc, p) => acc + p.allocations_json.reduce((s, a) => s + a.allocation_usd, 0),
      0
    );
    const passCount = batch.evaluations.filter((e) => e.verdict === 'PASS').length;
    const warnCount = batch.evaluations.filter((e) => e.verdict === 'WARN').length;
    const failCount = batch.evaluations.filter((e) => e.verdict === 'FAIL').length;

    res.json({
      totalCampaigns: dataStore.briefs.length,
      totalScoredRequests: dataStore.scoredRequests.length,
      totalSampleRequests: dataStore.sampleRequests.length,
      totalAds: dataStore.ads.length,
      totalDeliveries: dataStore.deliveries.length,
      totalAbTests: new Set(dataStore.abTests.map((t) => t.comparison_id)).size,
      totalBudgetUsd: Math.round(totalBudget * 100) / 100,
      totalAllocatedUsd: Math.round(totalAllocated * 100) / 100,
      evaluationSummary: {
        passCount,
        warnCount,
        failCount,
        passRatePct: Math.round((passCount / Math.max(1, batch.evaluations.length)) * 1000) / 10,
        generatedAt: batch.generatedAt,
      },
    });
  });

  // Campaigns list
  app.get('/api/campaigns', (_req, res) => {
    const reqCounts = new Map<string, number>();
    for (const r of dataStore.scoredRequests) {
      reqCounts.set(r.campaign_id, (reqCounts.get(r.campaign_id) ?? 0) + 1);
    }
    const campaigns = dataStore.briefs.map((b) => {
      const ads = dataStore.adsByCampaignId.get(b.campaign_id) ?? [];
      const primaryMedia = ads.find((a) => a.ad_source === 'campaign' && a.media_path)?.media_path ?? null;
      return {
        ...b,
        scoredRequestCount: reqCounts.get(b.campaign_id) ?? 0,
        adCount: ads.filter((a) => a.ad_source === 'campaign').length,
        peerAdCount: ads.filter((a) => a.ad_source === 'peer').length,
        previewMedia: primaryMedia ? `/media/${path.basename(primaryMedia)}` : null,
      };
    });
    res.json({ campaigns });
  });

  // Requests explorer (scored or sample)
  app.get('/api/requests', (req, res) => {
    const dataset = req.query.dataset === 'sample' ? 'sample' : 'scored';
    const campaignId = typeof req.query.campaign_id === 'string' ? req.query.campaign_id : '';
    const objective = typeof req.query.objective === 'string' ? req.query.objective : '';
    const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
    const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 100));
    const offset = Math.max(0, Number(req.query.offset) || 0);

    const source = dataset === 'sample' ? dataStore.sampleRequests : dataStore.scoredRequests;
    const batch = dataset === 'scored' ? ensureScoredBatch() : null;
    const evalById = new Map<string, CaseEvaluation>();
    const planById = new Map<string, CampaignPlan>();
    if (batch) {
      for (const p of batch.plans) planById.set(p.case_id, p);
      for (const e of batch.evaluations) evalById.set(e.case_id, e);
    }

    const filtered = source.filter((r) => {
      if (campaignId && r.campaign_id !== campaignId) return false;
      if (objective && r.objective !== objective) return false;
      if (q) {
        const briefTitle = dataStore.briefByCampaignId.get(r.campaign_id)?.title.toLowerCase() ?? '';
        const match =
          r.case_id.toLowerCase().includes(q) ||
          r.campaign_id.toLowerCase().includes(q) ||
          r.question.toLowerCase().includes(q) ||
          briefTitle.includes(q);
        if (!match) return false;
      }
      return true;
    });

    const items = filtered.slice(offset, offset + limit).map((r) => {
      const brief = dataStore.briefByCampaignId.get(r.campaign_id);
      let plan = planById.get(r.case_id);
      let evaluation = evalById.get(r.case_id);
      if (!plan) {
        const computed = generatePlanForCase(r.case_id);
        if (computed) {
          plan = computed.plan;
          evaluation = evaluatePlan(computed.plan);
        }
      }
      return {
        ...r,
        campaignTitle: brief?.title ?? r.campaign_id,
        allocatedUsd: plan
          ? Math.round(plan.allocations_json.reduce((a, x) => a + x.allocation_usd, 0) * 100) / 100
          : 0,
        unallocatedUsd: plan?.unallocated_budget_usd ?? Number(r.budget_usd),
        verdict: evaluation?.verdict ?? 'PASS',
        scorePct: evaluation?.score_pct ?? 100,
      };
    });

    res.json({
      total: filtered.length,
      items,
    });
  });

  // Single case dossier + agent plan + evaluator + worked sample if present
  app.get('/api/cases/:caseId', (req, res) => {
    const result = generatePlanForCase(req.params.caseId);
    if (!result) {
      return res.status(404).json({ error: 'Case not found' });
    }
    const evaluation = evaluatePlan(result.plan);
    const sampleRow = dataStore.sampleOutputByCaseId.get(req.params.caseId) ?? null;
    const workedReference = sampleRow
      ? {
          case_id: sampleRow.case_id,
          allocations_json: JSON.parse(sampleRow.allocations_json),
          unallocated_budget_usd: Number(sampleRow.unallocated_budget_usd),
          decision_metrics_json: JSON.parse(sampleRow.decision_metrics_json),
          creative_recommendations_json: JSON.parse(sampleRow.creative_recommendations_json),
          comparisons_json: JSON.parse(sampleRow.comparisons_json),
          evidence_refs_json: JSON.parse(sampleRow.evidence_refs_json),
          rationale: sampleRow.rationale,
        }
      : null;

    // Attach resolved media URLs and cached multimodal inspections to ads
    const adsWithUrls = result.dossier.ads.map((ad) => ({
      ...ad,
      media_url: ad.media_path ? `/media/${path.basename(ad.media_path)}` : null,
      cachedInspection: getCachedMediaInspection(ad.ad_id),
    }));

    return res.json({
      dossier: {
        ...result.dossier,
        ads: adsWithUrls,
      },
      plan: result.plan,
      evaluation,
      workedReference,
      multimodalStatus: getMultimodalCapabilityStatus(),
    });
  });

  // Creative multimodal capability status & token usage report summary
  app.get('/api/creative-status', (_req, res) => {
    const cap = getMultimodalCapabilityStatus();
    res.json({
      ...cap,
      usage: usageTracker.getSummary(dataStore.scoredRequests.length),
    });
  });

  // On-demand server-side multimodal inspection for a case's ads (respects auto mode)
  app.post('/api/cases/:caseId/inspect-media', async (req, res) => {
    const initial = generatePlanForCase(req.params.caseId);
    if (!initial) {
      return res.status(404).json({ error: 'Case not found' });
    }
    const inspections = [];
    for (const ad of initial.dossier.ads) {
      if (ad.media_path) {
        inspections.push(await inspectMediaWithGemini(ad, req.params.caseId));
      }
    }
    const updated = generatePlanForCase(req.params.caseId);
    const evaluation = updated ? evaluatePlan(updated.plan) : null;
    const cap = getMultimodalCapabilityStatus();
    return res.json({
      status: cap,
      inspections,
      plan: updated?.plan ?? initial.plan,
      evaluation,
      usage: usageTracker.getSummary(dataStore.scoredRequests.length),
    });
  });

  // Live what-if simulation for a case
  app.post('/api/cases/:caseId/simulate', (req, res) => {
    const { budget_usd, as_of, secondary_limit_pct } = req.body ?? {};
    const result = generatePlanForCase(req.params.caseId, {
      budget_usd: budget_usd !== undefined ? Number(budget_usd) : undefined,
      as_of: typeof as_of === 'string' && as_of ? as_of : undefined,
      secondary_limit_pct:
        secondary_limit_pct !== undefined ? Number(secondary_limit_pct) : undefined,
    });
    if (!result) {
      return res.status(404).json({ error: 'Case not found' });
    }
    const evaluation = evaluatePlan(result.plan, result.dossier.request);
    return res.json({
      plan: result.plan,
      evaluation,
      pairs: result.dossier.pairs,
    });
  });

  // Batch run & write output.csv + evaluation.md + usage_report.md + scored_traces.jsonl
  app.post('/api/run-batch', async (_req, res) => {
    const result = await runFullBatch({ writeFiles: true });
    cachedScoredRun = {
      plans: result.plans,
      evaluations: result.evaluations,
      generatedAt: result.generatedAt,
    };

    res.json({
      ok: result.validation.valid && result.failCount === 0,
      count: result.plans.length,
      passCount: result.passCount,
      warnCount: result.warnCount,
      failCount: result.failCount,
      validation: result.validation,
      generatedAt: result.generatedAt,
    });
  });

  // Export CSV download
  app.get('/api/export/output.csv', (_req, res) => {
    const batch = ensureScoredBatch();
    const csvContent = [OUTPUT_CSV_HEADER, ...batch.plans.map(planToCsvRow)].join('\n') + '\n';
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="output.csv"');
    res.send(csvContent);
  });

  // Mount Vite in dev or static dist in production
  if (process.env.NODE_ENV === 'production') {
    const distDir = path.join(CODE_DIR, 'dist');
    app.use(express.static(distDir));
    app.use((_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Campaign Allocation Workbench listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
