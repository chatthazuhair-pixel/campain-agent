import { dataStore } from './dataStore.js';
import { evaluatePlacementCreativeFit, getCachedMediaInspection } from './creativeAnalyzer.js';
import type {
  AdLimit,
  AdRecord,
  CampaignPlan,
  CaseEvaluation,
  CaseScope,
  DeliveryRecord,
  EvalCheckResult,
  MarketingRequest,
  MetricStatus,
  OutcomeReport,
  SecondaryReport,
} from '../src/types/campaign.js';

function round2(n: number): number {
  const scaled = n * 100;
  const floorVal = Math.floor(scaled);
  const diff = scaled - floorVal;
  if (Math.abs(diff - 0.5) < 1e-9) {
    return (floorVal % 2 === 0 ? floorVal : floorVal + 1) / 100;
  }
  return Math.round(scaled) / 100;
}

function isOnOrBefore(dateStr: string | null | undefined, cutoff: string): boolean {
  if (!dateStr) return false;
  return dateStr.slice(0, 10) <= cutoff.slice(0, 10);
}

function compareOperator(val: number, op: string, limit: number): boolean {
  switch (op.trim()) {
    case '<=':
      return val <= limit + 1e-9;
    case '<':
      return val < limit - 1e-9;
    case '>=':
      return val >= limit - 1e-9;
    case '>':
      return val > limit + 1e-9;
    default:
      return val <= limit + 1e-9;
  }
}

function formatMs(ms: number): string {
  const totalSec = Math.floor(ms / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function parsePerAdOutcomeValues(
  question: string,
  markdown: string
): Map<string, number> {
  const map = new Map<string, number>();
  const regex1 = /\$(\d+(?:\.\d+)?)\s+(?:per\s+[\w\s]+?)?for\s+(ad_\d+)/gi;
  let m: RegExpExecArray | null;
  while ((m = regex1.exec(question)) !== null) {
    map.set(m[2], Number(m[1]));
  }
  const regex2 = /(ad_\d+)[^$.\n]{0,40}\$(\d+(?:\.\d+)?)/gi;
  while ((m = regex2.exec(question)) !== null) {
    if (!map.has(m[1])) map.set(m[1], Number(m[2]));
  }
  for (const line of markdown.split('\n')) {
    const bm = line.match(/\b(ad_\d+)\b[^$\n]*\$\s*(\d+(?:\.\d+)?)/i);
    if (bm && !map.has(bm[1])) {
      map.set(bm[1], Number(bm[2]));
    }
  }
  return map;
}

function parseExplicitTestDeadline(question: string, asOf: string): string | null {
  const year = asOf.slice(0, 4);
  const directMatch = question.match(
    /(?:result|settle|settled\s+result|report|readout|review)[^.\n?]{0,35}?\bby\s+((?:that\s+review)|(?:\d{4}-\d{2}-\d{2})|(?:(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2}))/i
  );
  if (!directMatch) return null;

  const months: Record<string, string> = {
    january: '01',
    february: '02',
    march: '03',
    april: '04',
    may: '05',
    june: '06',
    july: '07',
    august: '08',
    september: '09',
    october: '10',
    november: '11',
    december: '12',
  };
  const parseDateToken = (tok: string): string | null => {
    const iso = tok.match(/\b(\d{4}-\d{2}-\d{2})\b/);
    if (iso) return iso[1];
    const md = tok.match(
      /\b(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{1,2})\b/i
    );
    if (md) return `${year}-${months[md[1].toLowerCase()]}-${md[2].padStart(2, '0')}`;
    return null;
  };

  if (directMatch[1].toLowerCase() === 'that review') {
    const revDateMatch = question.match(
      /review\s+is\s+(?:on\s+)?((?:\d{4}-\d{2}-\d{2})|(?:(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2}))/i
    );
    return revDateMatch ? parseDateToken(revDateMatch[1]) : null;
  }
  return parseDateToken(directMatch[1]);
}

interface IndependentPairResult {
  ad: AdRecord;
  scope: CaseScope;
  deliveries: DeliveryRecord[];
  spendRaw: number;
  spendUsd: number;
  qualifyingOutcomes: number;
  outcomeStatus: MetricStatus;
  secondaryPctRaw: number | null;
  secondaryPct: number | null;
  secondaryStatus: MetricStatus;
  meetsSecondaryLimit: boolean | null;
  primaryValueRaw: number | null;
  primaryValue: number | null;
  primaryStatus: MetricStatus;
  projectedOutcomes: number | null;
  blockBudgetUsd: number | null;
  isIndivisibleBlock: boolean;
  effectiveCapUsd: number | null;
  creativeEligible: boolean;
  creativeFitScore: number;
  creativeViolation: string | null;
  allocatable: boolean;
}

function computeIndependentPairs(request: MarketingRequest): IndependentPairResult[] {
  const asOf = request.as_of;
  const qLower = request.question.toLowerCase();
  const limitPct = request.secondary_limit_pct ? Number(request.secondary_limit_pct) : null;
  const operator = request.secondary_operator || '<=';
  const budget = Number(request.budget_usd) || 0;
  const outcomeValueDefault = Number(request.outcome_value_usd) || 0;
  const incentiveCost = Number(request.incentive_cost_usd) || 0;

  const brief = dataStore.briefByCampaignId.get(request.campaign_id) ?? null;
  const perAdOutcomeValues = parsePerAdOutcomeValues(request.question, brief?.markdown ?? '');

  const scopes = dataStore.scopesByCaseId.get(request.case_id) ?? [];
  const campaignAds = (dataStore.adsByCampaignId.get(request.campaign_id) ?? []).filter(
    (a) => a.ad_source === 'campaign'
  );
  const campaignAdIds = new Set(campaignAds.map((a) => a.ad_id));

  const deliveriesByPair = new Map<string, DeliveryRecord[]>();
  for (const s of scopes) {
    const dels = (dataStore.deliveriesByScopeId.get(s.scope_id) ?? []).filter((d) =>
      isOnOrBefore(d.delivery_date, asOf)
    );
    for (const d of dels) {
      const ad = dataStore.adById.get(d.ad_id);
      if (!ad || ad.ad_source !== 'campaign') continue;
      if (!campaignAdIds.has(d.ad_id) && ad.campaign_id !== request.campaign_id) continue;
      const key = `${s.scope_id}::${d.ad_id}`;
      const list = deliveriesByPair.get(key) ?? [];
      list.push(d);
      deliveriesByPair.set(key, list);
    }
  }

  const isDiscreteBlockQuestion =
    qLower.includes('divide its quoted budget by the historical spend') ||
    qLower.includes('indivisible') ||
    qLower.includes('full-block') ||
    qLower.includes('complete block');

  const results: IndependentPairResult[] = [];
  for (const [key, dels] of deliveriesByPair.entries()) {
    const [scopeId, adId] = key.split('::');
    const scope = dataStore.scopeById.get(scopeId);
    const ad = dataStore.adById.get(adId);
    if (!scope || !ad) continue;

    const spendRaw = dels.reduce((acc, d) => acc + (Number(d.spend_usd) || 0), 0);
    const spendUsd = round2(spendRaw);

    let qualifyingOutcomes = 0;
    let hasConfirmedOutcome = false;
    let hasPendingOutcome = false;
    let hasPartialOutcome = false;

    for (const d of dels) {
      const reports: OutcomeReport[] = (dataStore.outcomesByDeliveryId.get(d.delivery_id) ?? []).filter(
        (o) =>
          isOnOrBefore(o.reported_on, asOf) &&
          (o.event === request.success_event || (o.stage === 'outcome' && !request.success_event))
      );
      if (reports.length === 0) continue;
      reports.sort((a, b) => b.reported_on.localeCompare(a.reported_on));
      const settled = reports.find((o) => !o.settles_on || o.settles_on <= asOf);
      const latest = reports[0];

      if (settled && settled.count !== null && settled.count !== undefined) {
        qualifyingOutcomes += Number(settled.count);
        hasConfirmedOutcome = true;
      } else if (latest && latest.count !== null && latest.count !== undefined && latest.settles_on && latest.settles_on > asOf) {
        hasPartialOutcome = true;
      } else {
        hasPendingOutcome = true;
      }
    }

    const outcomeStatus: MetricStatus =
      hasPendingOutcome && !hasConfirmedOutcome && !hasPartialOutcome
        ? 'pending'
        : hasPartialOutcome && !hasConfirmedOutcome
          ? 'partial_window'
          : hasConfirmedOutcome
            ? 'confirmed'
            : 'unavailable';

    let secNum = 0;
    let secDen = 0;
    let hasConfirmedSec = false;
    let hasPendingSec = false;
    let hasPartialSec = false;

    for (const d of dels) {
      const reports: SecondaryReport[] = (dataStore.secondaryByDeliveryId.get(d.delivery_id) ?? []).filter(
        (sr) => isOnOrBefore(sr.reported_on, asOf) && sr.metric === request.secondary_metric
      );
      if (reports.length === 0) continue;
      reports.sort((a, b) => b.reported_on.localeCompare(a.reported_on));
      const latest = reports[0];
      const settled =
        latest &&
        latest.numerator !== null &&
        latest.denominator !== null &&
        latest.denominator > 0 &&
        (!latest.settles_on || latest.settles_on <= asOf)
          ? latest
          : null;
      if (settled) {
        secNum += Number(settled.numerator);
        secDen += Number(settled.denominator);
        hasConfirmedSec = true;
      } else if (
        latest &&
        latest.numerator !== null &&
        latest.denominator !== null &&
        latest.denominator > 0 &&
        latest.settles_on &&
        latest.settles_on > asOf
      ) {
        secNum += Number(latest.numerator);
        secDen += Number(latest.denominator);
        hasPartialSec = true;
      } else {
        hasPendingSec = true;
      }
    }

    const secondaryStatus: MetricStatus =
      hasPendingSec
        ? 'pending'
        : hasPartialSec && !hasConfirmedSec
          ? 'partial_window'
          : hasConfirmedSec && secDen > 0
            ? 'confirmed'
            : 'unavailable';

    const secondaryPctRaw =
      (secondaryStatus === 'confirmed' || secondaryStatus === 'partial_window') && secDen > 0
        ? (secNum / secDen) * 100
        : null;
    const secondaryPct = secondaryPctRaw !== null ? round2(secondaryPctRaw) : null;
    const meetsSecondaryLimit =
      secondaryStatus === 'confirmed' && secondaryPctRaw !== null && limitPct !== null
        ? compareOperator(secondaryPctRaw, operator, limitPct)
        : null;

    const validLimits: AdLimit[] = (dataStore.adLimitsByScopeAd.get(`${scopeId}::${adId}`) ?? []).filter(
      (l) => isOnOrBefore(l.reported_on, asOf) && isOnOrBefore(l.effective_on, asOf)
    );
    validLimits.sort((a, b) => b.effective_on.localeCompare(a.effective_on));
    const latestLimit = validLimits[0];

    let effectiveCapUsd: number | null = scope.max_spend_usd ?? null;
    if (latestLimit && latestLimit.max_spend_usd !== null) {
      if (effectiveCapUsd === null || latestLimit.max_spend_usd < effectiveCapUsd) {
        effectiveCapUsd = latestLimit.max_spend_usd;
      }
    }

    const isIndivisibleBlock =
      isDiscreteBlockQuestion &&
      Boolean(
        latestLimit?.reason.toLowerCase().includes('indivisible') ||
          latestLimit?.reason.toLowerCase().includes('no partial') ||
          qLower.includes('no partial blocks')
      );
    const blockBudgetUsd = isIndivisibleBlock && effectiveCapUsd !== null ? effectiveCapUsd : null;

    let primaryValueRaw: number | null = null;
    let projectedOutcomes: number | null = null;
    if (outcomeStatus === 'confirmed') {
      if (blockBudgetUsd !== null && spendRaw > 0 && qLower.includes('divide its quoted budget by the historical spend')) {
        projectedOutcomes = Math.floor((blockBudgetUsd / spendRaw) * qualifyingOutcomes);
        if (request.objective === 'max_confirmed_outcomes') {
          primaryValueRaw = projectedOutcomes;
        } else if (request.objective === 'net_value') {
          const unitVal = perAdOutcomeValues.get(ad.ad_id) ?? outcomeValueDefault;
          primaryValueRaw = projectedOutcomes * (unitVal - incentiveCost) - blockBudgetUsd;
        } else {
          primaryValueRaw = projectedOutcomes > 0 ? blockBudgetUsd / projectedOutcomes : null;
        }
      } else if (request.objective === 'cost_per_outcome') {
        primaryValueRaw = qualifyingOutcomes > 0 ? spendRaw / qualifyingOutcomes : null;
      } else if (request.objective === 'max_confirmed_outcomes') {
        primaryValueRaw = qualifyingOutcomes;
      } else if (request.objective === 'net_value') {
        const unitVal = perAdOutcomeValues.get(ad.ad_id) ?? outcomeValueDefault;
        primaryValueRaw = qualifyingOutcomes * (unitVal - incentiveCost) - spendRaw;
      }
    }

    const primaryValue = primaryValueRaw !== null ? round2(primaryValueRaw) : null;
    const primaryStatus: MetricStatus =
      projectedOutcomes !== null
        ? 'projected'
        : outcomeStatus === 'confirmed' && primaryValue === null
          ? 'unavailable'
          : outcomeStatus;

    const creativeFit = evaluatePlacementCreativeFit({
      question: request.question,
      ad,
      adLimits: validLimits,
    });

    const okObjective =
      request.objective === 'cost_per_outcome'
        ? qualifyingOutcomes > 0
        : request.objective === 'net_value'
          ? primaryValueRaw !== null && primaryValueRaw > 0
          : true;

    const allocatable =
      ad.ad_source === 'campaign' &&
      scope.eligible === 1 &&
      outcomeStatus === 'confirmed' &&
      secondaryStatus === 'confirmed' &&
      meetsSecondaryLimit === true &&
      okObjective &&
      (effectiveCapUsd === null || effectiveCapUsd > 0) &&
      (!isIndivisibleBlock || blockBudgetUsd === null || blockBudgetUsd <= budget) &&
      creativeFit.eligible;

    results.push({
      ad,
      scope,
      deliveries: dels,
      spendRaw,
      spendUsd,
      qualifyingOutcomes,
      outcomeStatus,
      secondaryPctRaw,
      secondaryPct,
      secondaryStatus,
      meetsSecondaryLimit,
      primaryValueRaw,
      primaryValue,
      primaryStatus,
      projectedOutcomes,
      blockBudgetUsd,
      isIndivisibleBlock,
      effectiveCapUsd,
      creativeEligible: creativeFit.eligible,
      creativeFitScore: creativeFit.score,
      creativeViolation: creativeFit.violationRule,
      allocatable,
    });
  }

  return results;
}

function sourceExistsAndRespectsCutoff(sourceId: string, asOf: string, caseId: string): {
  exists: boolean;
  onOrBeforeCutoff: boolean;
  reason?: string;
} {
  if (sourceId === caseId || dataStore.requestByCaseId.has(sourceId)) {
    return { exists: true, onOrBeforeCutoff: true };
  }
  if (dataStore.scopeById.has(sourceId) || dataStore.adById.has(sourceId)) {
    return { exists: true, onOrBeforeCutoff: true };
  }
  const del = dataStore.deliveryById.get(sourceId);
  if (del) {
    return {
      exists: true,
      onOrBeforeCutoff: isOnOrBefore(del.delivery_date, asOf),
      reason: isOnOrBefore(del.delivery_date, asOf)
        ? undefined
        : `delivery ${sourceId} ran ${del.delivery_date} after as_of=${asOf}`,
    };
  }
  const out = dataStore.outcomeById.get(sourceId);
  if (out) {
    return {
      exists: true,
      onOrBeforeCutoff: isOnOrBefore(out.reported_on, asOf),
      reason: isOnOrBefore(out.reported_on, asOf)
        ? undefined
        : `outcome report ${sourceId} reported ${out.reported_on} after as_of=${asOf}`,
    };
  }
  const sec = dataStore.secondaryReportById.get(sourceId);
  if (sec) {
    return {
      exists: true,
      onOrBeforeCutoff: isOnOrBefore(sec.reported_on, asOf),
      reason: isOnOrBefore(sec.reported_on, asOf)
        ? undefined
        : `secondary report ${sourceId} reported ${sec.reported_on} after as_of=${asOf}`,
    };
  }
  const lim = dataStore.adLimitById.get(sourceId);
  if (lim) {
    const ok = isOnOrBefore(lim.reported_on, asOf) && isOnOrBefore(lim.effective_on, asOf);
    return {
      exists: true,
      onOrBeforeCutoff: ok,
      reason: ok
        ? undefined
        : `ad_limit ${sourceId} (reported=${lim.reported_on}, effective=${lim.effective_on}) exceeds as_of=${asOf}`,
    };
  }
  const abRows = dataStore.abTestsByComparisonId.get(sourceId);
  if (abRows && abRows.length > 0) {
    const ok = abRows.every((r) => isOnOrBefore(r.reported_on, asOf));
    return {
      exists: true,
      onOrBeforeCutoff: ok,
      reason: ok ? undefined : `ab_test ${sourceId} reported after as_of=${asOf}`,
    };
  }
  const vs = dataStore.videoSegmentById.get(sourceId);
  if (vs) {
    const ok = isOnOrBefore(vs.reported_on, asOf);
    return {
      exists: true,
      onOrBeforeCutoff: ok,
      reason: ok ? undefined : `video_segment ${sourceId} reported ${vs.reported_on} after as_of=${asOf}`,
    };
  }
  return { exists: false, onOrBeforeCutoff: false, reason: `Unknown or fabricated source_id "${sourceId}"` };
}

export function evaluatePlan(
  plan: CampaignPlan,
  requestOverride?: MarketingRequest
): CaseEvaluation {
  const checks: EvalCheckResult[] = [];
  const stored = dataStore.requestByCaseId.get(plan.case_id);
  const request = requestOverride ?? stored?.request ?? null;

  if (!request) {
    return {
      case_id: plan.case_id,
      verdict: 'FAIL',
      score_pct: 0,
      checks: [
        {
          pillar: 'Evidence',
          name: 'Request Lookup',
          passed: false,
          detail: `Case ${plan.case_id} does not exist in dataset.`,
        },
      ],
    };
  }

  const budget = Number(request.budget_usd) || 0;
  const asOf = request.as_of;
  const qLower = request.question.toLowerCase();
  const brief = dataStore.briefByCampaignId.get(request.campaign_id) ?? null;
  const scopes = dataStore.scopesByCaseId.get(request.case_id) ?? [];

  // Independently recompute all campaign (ad, scope) metrics from raw tables
  const rawPairs = computeIndependentPairs(request);
  const pairMap = new Map<string, IndependentPairResult>();
  for (const p of rawPairs) {
    pairMap.set(`${p.ad.ad_id}::${p.scope.scope_id}`, p);
  }

  // 1. Evidence: Brief & scopes loaded
  checks.push({
    pillar: 'Evidence',
    name: 'Brief & Scopes Grounding',
    passed: brief !== null && scopes.length > 0,
    detail:
      brief && scopes.length > 0
        ? `Independently loaded brief ${brief.campaign_id} and ${scopes.length} scope(s).`
        : `Missing brief or scopes for ${request.case_id}.`,
  });

  // 2. Evidence: Citation existence & cutoff integrity
  const citationErrors: string[] = [];
  if (!Array.isArray(plan.evidence_refs_json) || plan.evidence_refs_json.length === 0) {
    citationErrors.push('No evidence references cited.');
  } else {
    for (const ref of plan.evidence_refs_json) {
      const res = sourceExistsAndRespectsCutoff(ref.source_id, asOf, plan.case_id);
      if (!res.exists || !res.onOrBeforeCutoff) {
        citationErrors.push(res.reason ?? `Invalid citation ${ref.source_id}`);
      }
      // Check against claiming settled when settles_on > as_of
      if (ref.detail?.toLowerCase().includes('(confirmed)')) {
        const out = dataStore.outcomeById.get(ref.source_id);
        if (out?.settles_on && out.settles_on > asOf) {
          citationErrors.push(`Cited ${ref.source_id} as confirmed before settles_on=${out.settles_on}.`);
        }
        const sec = dataStore.secondaryReportById.get(ref.source_id);
        if (sec?.settles_on && sec.settles_on > asOf) {
          citationErrors.push(`Cited ${ref.source_id} as confirmed before settles_on=${sec.settles_on}.`);
        }
      }
    }
  }
  checks.push({
    pillar: 'Evidence',
    name: 'Cutoff & Citation Integrity',
    passed: citationErrors.length === 0,
    detail:
      citationErrors.length === 0
        ? `All ${plan.evidence_refs_json.length} citations exist in raw records and satisfy as_of=${asOf}.`
        : citationErrors.slice(0, 3).join('; '),
  });

  // 3. Evidence: Decision metrics exclude ineligible scopes & peer ads, cover eligible pairs
  const eligibilityLeakErrors: string[] = [];
  const seenMetricPairs = new Set<string>();
  for (const dm of plan.decision_metrics_json) {
    const scope = dataStore.scopeById.get(dm.scope.scope_id);
    const ad = dataStore.adById.get(dm.ad_variant_id);
    if (!scope || scope.case_id !== request.case_id || scope.eligible !== 1) {
      eligibilityLeakErrors.push(`Ineligible or foreign scope ${dm.scope.scope_id} in decision_metrics_json.`);
    }
    if (!ad || ad.ad_source !== 'campaign' || ad.campaign_id !== request.campaign_id) {
      eligibilityLeakErrors.push(`Non-campaign/peer ad ${dm.ad_variant_id} in decision_metrics_json.`);
    }
    seenMetricPairs.add(`${dm.ad_variant_id}::${dm.scope.scope_id}`);
  }
  for (const p of rawPairs) {
    if (p.scope.eligible === 1 && p.ad.ad_source === 'campaign') {
      if (!seenMetricPairs.has(`${p.ad.ad_id}::${p.scope.scope_id}`)) {
        eligibilityLeakErrors.push(`Missing eligible pair (${p.ad.ad_id}, ${p.scope.scope_id}) in decision_metrics_json.`);
      }
    }
  }
  checks.push({
    pillar: 'Evidence',
    name: 'Eligible Metrics Coverage',
    passed: eligibilityLeakErrors.length === 0,
    detail:
      eligibilityLeakErrors.length === 0
        ? `Verified all ${plan.decision_metrics_json.length} decision metric rows cover eligible client pairs only.`
        : eligibilityLeakErrors.slice(0, 3).join('; '),
  });

  // 4. Reasoning: Independent primary & secondary metric recomputation
  const metricErrors: string[] = [];
  for (const dm of plan.decision_metrics_json) {
    const raw = pairMap.get(`${dm.ad_variant_id}::${dm.scope.scope_id}`);
    if (!raw) {
      metricErrors.push(`No raw delivery data for (${dm.ad_variant_id}, ${dm.scope.scope_id}) by ${asOf}.`);
      continue;
    }
    if (dm.spend_usd !== undefined && Math.abs(dm.spend_usd - raw.spendUsd) > 0.02) {
      metricErrors.push(`${dm.ad_variant_id}/${dm.scope.scope_id} spend ${dm.spend_usd} != raw ${raw.spendUsd}.`);
    }
    if (dm.qualifying_outcomes !== undefined && dm.qualifying_outcomes !== raw.qualifyingOutcomes) {
      metricErrors.push(
        `${dm.ad_variant_id}/${dm.scope.scope_id} outcomes ${dm.qualifying_outcomes} != raw ${raw.qualifyingOutcomes}.`
      );
    }
    if (dm.primary.status !== raw.primaryStatus) {
      metricErrors.push(
        `${dm.ad_variant_id}/${dm.scope.scope_id} primary status "${dm.primary.status}" != "${raw.primaryStatus}".`
      );
    }
    if (
      (dm.primary.value === null) !== (raw.primaryValue === null) ||
      (dm.primary.value !== null && raw.primaryValue !== null && Math.abs(dm.primary.value - raw.primaryValue) > 0.02)
    ) {
      metricErrors.push(
        `${dm.ad_variant_id}/${dm.scope.scope_id} primary value ${dm.primary.value} != recomputed ${raw.primaryValue}.`
      );
    }
    if (dm.secondary.status !== raw.secondaryStatus) {
      metricErrors.push(
        `${dm.ad_variant_id}/${dm.scope.scope_id} secondary status "${dm.secondary.status}" != "${raw.secondaryStatus}".`
      );
    }
    if (
      (dm.secondary.value === null) !== (raw.secondaryPct === null) ||
      (dm.secondary.value !== null && raw.secondaryPct !== null && Math.abs(dm.secondary.value - raw.secondaryPct) > 0.02)
    ) {
      metricErrors.push(
        `${dm.ad_variant_id}/${dm.scope.scope_id} secondary value ${dm.secondary.value} != recomputed ${raw.secondaryPct}.`
      );
    }
    if (dm.secondary.meets_limit !== raw.meetsSecondaryLimit) {
      metricErrors.push(
        `${dm.ad_variant_id}/${dm.scope.scope_id} meets_limit=${dm.secondary.meets_limit} != ${raw.meetsSecondaryLimit}.`
      );
    }
  }
  checks.push({
    pillar: 'Reasoning',
    name: 'Independent Metric Recomputation',
    passed: metricErrors.length === 0,
    detail:
      metricErrors.length === 0
        ? `Independently recomputed spend, primary, secondary, and guardrail values across ${plan.decision_metrics_json.length} rows.`
        : metricErrors.slice(0, 3).join('; '),
  });

  // 5. Reasoning: A/B Comparison & Proposed Test Validation
  const compErrors: string[] = [];
  const allocatedTotal = round2(plan.allocations_json.reduce((a, x) => a + Number(x.allocation_usd), 0));
  const explicitTestDeadline = parseExplicitTestDeadline(request.question, asOf);

  for (const comp of plan.comparisons_json) {
    if (comp.status === 'analyzed') {
      if (!comp.comparison_id) {
        compErrors.push('Analyzed comparison missing comparison_id.');
        continue;
      }
      const rows = (dataStore.abTestsByComparisonId.get(comp.comparison_id) ?? []).filter((r) =>
        isOnOrBefore(r.reported_on, asOf)
      );
      if (rows.length === 0) {
        compErrors.push(`Analyzed comparison ${comp.comparison_id} not found on/before ${asOf}.`);
        continue;
      }
      const rawArms = new Set(rows.map((r) => r.arm_id));
      const rawDeliveries = new Set(rows.map((r) => r.delivery_id));
      for (const a of comp.arms) {
        if (!rawArms.has(a)) compErrors.push(`${comp.comparison_id} cites unknown arm "${a}".`);
      }
      if (comp.delivery_ids) {
        for (const dId of comp.delivery_ids) {
          if (!rawDeliveries.has(dId)) {
            compErrors.push(`${comp.comparison_id} cites delivery "${dId}" not belonging to raw test.`);
          }
        }
        if (comp.delivery_ids.length !== rawDeliveries.size) {
          compErrors.push(
            `${comp.comparison_id} pooled ${comp.delivery_ids.length} deliveries vs ${rawDeliveries.size} raw rows.`
          );
        }
      }
      // Verify arm outcome & spend totals mentioned in finding if present
      if (comp.finding) {
        for (const armId of rawArms) {
          const armDeliveries = rows.filter((r) => r.arm_id === armId).map((r) => r.delivery_id);
          let armSpend = 0;
          let armOut = 0;
          for (const dId of armDeliveries) {
            const d = dataStore.deliveryById.get(dId);
            if (d) armSpend += Number(d.spend_usd) || 0;
            const outs = (dataStore.outcomesByDeliveryId.get(dId) ?? []).filter(
              (o) =>
                isOnOrBefore(o.reported_on, asOf) &&
                (o.event === request.success_event || (o.stage === 'outcome' && !request.success_event)) &&
                (!o.settles_on || o.settles_on <= asOf)
            );
            outs.sort((a, b) => b.reported_on.localeCompare(a.reported_on));
            armOut += Number(outs[0]?.count ?? 0);
          }
          const armSeg = comp.finding.split(';').find((s) => s.includes(armId));
          if (armSeg) {
            const outM = armSeg.match(/:\s*(\d+)\s+outcomes/i);
            const spM = armSeg.match(/\(\$(\d+(?:\.\d+)?)\s+spend/i);
            if (outM && Number(outM[1]) !== armOut) {
              compErrors.push(`${comp.comparison_id} ${armId} claims ${outM[1]} outcomes != raw ${armOut}.`);
            }
            if (spM && Math.abs(Number(spM[1]) - round2(armSpend)) > 0.05) {
              compErrors.push(`${comp.comparison_id} ${armId} claims $${spM[1]} spend != raw $${round2(armSpend)}.`);
            }
          }
        }
      }
    } else if (comp.status === 'proposed') {
      if (comp.estimated_cost_usd !== undefined) {
        const avail = comp.available_for_test_usd ?? plan.unallocated_budget_usd;
        if (Math.abs(avail - plan.unallocated_budget_usd) > 0.02) {
          compErrors.push(`Proposed test available budget $${avail} != unallocated $${plan.unallocated_budget_usd}.`);
        }
        const expectedFitsBudget = avail + 1e-9 >= comp.estimated_cost_usd;
        if (comp.fits_budget !== expectedFitsBudget) {
          compErrors.push(`Proposed test fits_budget=${comp.fits_budget} != ${expectedFitsBudget}.`);
        }
      }
      if (comp.fits_deadline !== undefined) {
        if (!explicitTestDeadline) {
          compErrors.push('fits_deadline emitted without an explicit test-result deadline in request.');
        } else if (comp.estimated_result_date) {
          const expectedFitsDeadline = comp.estimated_result_date <= (comp.test_deadline ?? explicitTestDeadline);
          if (comp.fits_deadline && !expectedFitsDeadline) {
            compErrors.push(
              `Proposed test claims fits_deadline=true despite estimated_result_date ${comp.estimated_result_date} > ${explicitTestDeadline}.`
            );
          }
        }
      }
    }
  }
  checks.push({
    pillar: 'Reasoning',
    name: 'Comparison & Test Feasibility Audit',
    passed: compErrors.length === 0,
    detail:
      compErrors.length === 0
        ? `Verified ${plan.comparisons_json.length} A/B comparison/test entries against raw ab_tests and budget/deadline math.`
        : compErrors.slice(0, 3).join('; '),
  });

  // 6. Reasoning: Creative Recommendation Grounding
  const creativeErrors: string[] = [];
  for (const rec of plan.creative_recommendations_json) {
    if (rec.ad_variant_id !== null) {
      const ad = dataStore.adById.get(rec.ad_variant_id);
      if (!ad || ad.campaign_id !== request.campaign_id || ad.ad_source !== 'campaign') {
        creativeErrors.push(`Creative recommendation references invalid/non-campaign ad "${rec.ad_variant_id}".`);
      }
    }
    if (rec.source_id) {
      const srcCheck = sourceExistsAndRespectsCutoff(rec.source_id, asOf, plan.case_id);
      if (!srcCheck.exists || !srcCheck.onOrBeforeCutoff) {
        creativeErrors.push(srcCheck.reason ?? `Invalid creative source_id "${rec.source_id}".`);
      } else if (rec.source_id.startsWith('video-segment_')) {
        const vs = dataStore.videoSegmentById.get(rec.source_id);
        if (vs && rec.reference) {
          const expectedRef = `${formatMs(vs.segment_start_ms)}–${formatMs(vs.segment_end_ms)}`;
          if (!rec.reference.includes(expectedRef)) {
            creativeErrors.push(
              `Creative timestamp "${rec.reference}" does not match ${rec.source_id} (${expectedRef}).`
            );
          }
        }
      }
    } else {
      creativeErrors.push(`Creative recommendation (${rec.element}) lacks grounding source_id.`);
    }
    if (rec.multimodal_status === 'verified' && rec.ad_variant_id) {
      const cached = getCachedMediaInspection(rec.ad_variant_id);
      if (!cached || cached.status !== 'verified') {
        creativeErrors.push(
          `Creative recommendation claims multimodal_status="verified" for ${rec.ad_variant_id} without a verified Gemini inspection.`
        );
      }
    }
  }
  checks.push({
    pillar: 'Reasoning',
    name: 'Creative Recommendation Grounding',
    passed: creativeErrors.length === 0,
    detail:
      creativeErrors.length === 0
        ? `All ${plan.creative_recommendations_json.length} creative recommendations cite valid records, timestamps, and honest multimodal status.`
        : creativeErrors.slice(0, 3).join('; '),
  });

  // 7. Decision: Budget Reconciliation
  const totalCheck = round2(allocatedTotal + plan.unallocated_budget_usd);
  const noNegativeAlloc = plan.allocations_json.every((a) => Number(a.allocation_usd) > 0);
  const budgetOk =
    noNegativeAlloc &&
    plan.unallocated_budget_usd >= 0 &&
    Math.abs(totalCheck - budget) < 0.01;
  checks.push({
    pillar: 'Decision',
    name: 'Budget Reconciliation',
    passed: budgetOk,
    detail: `$${allocatedTotal} allocated + $${plan.unallocated_budget_usd} unallocated = $${totalCheck} (target $${budget}).`,
  });

  // 8. Decision: Eligibility, Ad Source, Confirmed Status, Caps & Guardrails
  const allocErrors: string[] = [];
  const scopeTotals = new Map<string, number>();

  for (const alloc of plan.allocations_json) {
    const scope = dataStore.scopeById.get(alloc.scope.scope_id);
    const ad = dataStore.adById.get(alloc.ad_variant_id);
    if (!scope || scope.case_id !== request.case_id || scope.eligible !== 1) {
      allocErrors.push(`Funded ineligible or foreign scope ${alloc.scope.scope_id}.`);
      continue;
    }
    if (!ad || ad.ad_source !== 'campaign' || ad.campaign_id !== request.campaign_id) {
      allocErrors.push(`Funded peer or foreign ad ${alloc.ad_variant_id}.`);
      continue;
    }
    const raw = pairMap.get(`${alloc.ad_variant_id}::${alloc.scope.scope_id}`);
    if (!raw) {
      allocErrors.push(`Funded pair (${alloc.ad_variant_id}, ${alloc.scope.scope_id}) has no deliveries <= ${asOf}.`);
      continue;
    }
    if (raw.outcomeStatus !== 'confirmed') {
      allocErrors.push(`Funded (${alloc.ad_variant_id}, ${alloc.scope.scope_id}) with ${raw.outcomeStatus} outcomes.`);
    }
    if (raw.secondaryStatus !== 'confirmed' || raw.meetsSecondaryLimit !== true) {
      allocErrors.push(
        `Funded (${alloc.ad_variant_id}, ${alloc.scope.scope_id}) fails secondary guardrail (${raw.secondaryStatus}, pct=${raw.secondaryPct}).`
      );
    }
    if (!raw.creativeEligible) {
      allocErrors.push(raw.creativeViolation ?? `Funded creative ${alloc.ad_variant_id} failed placement clearance.`);
    }
    if (raw.effectiveCapUsd !== null && alloc.allocation_usd > raw.effectiveCapUsd + 0.01) {
      allocErrors.push(
        `Funded $${alloc.allocation_usd} exceeds effective cap $${raw.effectiveCapUsd} on (${alloc.ad_variant_id}, ${alloc.scope.scope_id}).`
      );
    }
    if (raw.isIndivisibleBlock && raw.blockBudgetUsd !== null && Math.abs(alloc.allocation_usd - raw.blockBudgetUsd) > 0.01) {
      allocErrors.push(
        `Funded $${alloc.allocation_usd} violates indivisible block amount $${raw.blockBudgetUsd}.`
      );
    }
    scopeTotals.set(alloc.scope.scope_id, round2((scopeTotals.get(alloc.scope.scope_id) ?? 0) + alloc.allocation_usd));
  }

  for (const [sid, sum] of scopeTotals.entries()) {
    const scope = dataStore.scopeById.get(sid);
    if (scope && scope.max_spend_usd !== null && sum > scope.max_spend_usd + 0.01) {
      allocErrors.push(`Scope ${sid} total $${sum} exceeds max_spend_usd $${scope.max_spend_usd}.`);
    }
  }
  const singleBlockOnly =
    qLower.includes('at most one complete block') || qLower.includes('book just one');
  if (singleBlockOnly && plan.allocations_json.length > 1) {
    allocErrors.push(`Funded ${plan.allocations_json.length} placements despite single-block restriction.`);
  }

  checks.push({
    pillar: 'Decision',
    name: 'Eligibility, Guardrails & Caps',
    passed: allocErrors.length === 0,
    detail:
      allocErrors.length === 0
        ? `All ${plan.allocations_json.length} funded placement(s) satisfy eligibility, confirmed metrics, guardrails, placement clearance, and caps.`
        : allocErrors.slice(0, 3).join('; '),
  });

  // 9. Decision: Counterfactual Efficiency Check (from raw recomputed allocatable pairs)
  const allocatableRaw = rawPairs.filter((p) => p.allocatable);
  const effErrors: string[] = [];
  const fundedAmountByKey = new Map<string, number>();
  for (const a of plan.allocations_json) {
    const k = `${a.ad_variant_id}::${a.scope.scope_id}`;
    fundedAmountByKey.set(k, round2((fundedAmountByKey.get(k) ?? 0) + a.allocation_usd));
  }
  const getEffScore = (p: IndependentPairResult): number => {
    if (request.objective === 'cost_per_outcome') {
      return p.primaryValueRaw !== null && p.primaryValueRaw > 0 ? 1 / p.primaryValueRaw : -Infinity;
    }
    if (p.projectedOutcomes !== null) {
      return p.primaryValueRaw ?? -Infinity;
    }
    return p.spendRaw > 0 && p.primaryValueRaw !== null ? p.primaryValueRaw / p.spendRaw : -Infinity;
  };

  for (const cand of allocatableRaw) {
    const candKey = `${cand.ad.ad_id}::${cand.scope.scope_id}`;
    const alreadyFunded = fundedAmountByKey.get(candKey) ?? 0;
    if (singleBlockOnly && plan.allocations_json.length >= 1 && alreadyFunded === 0) continue;

    const candScore = getEffScore(cand);
    const scopeUsed = scopeTotals.get(cand.scope.scope_id) ?? 0;
    const scopeHeadroom =
      cand.scope.max_spend_usd !== null ? round2(cand.scope.max_spend_usd - scopeUsed) : Infinity;
    const pairHeadroom =
      cand.effectiveCapUsd !== null ? round2(cand.effectiveCapUsd - alreadyFunded) : Infinity;
    const minNeeded =
      cand.isIndivisibleBlock && cand.blockBudgetUsd !== null
        ? alreadyFunded === 0
          ? cand.blockBudgetUsd
          : Infinity
        : 0.01;

    // Missed budget room on qualified candidate (either unfunded or under-allocated below cap)
    if (plan.unallocated_budget_usd >= minNeeded && scopeHeadroom >= minNeeded && pairHeadroom >= minNeeded) {
      effErrors.push(
        `Left $${plan.unallocated_budget_usd} unallocated while qualified (${cand.ad.ad_id}, ${cand.scope.scope_id}) had unused capacity.`
      );
    }

    if (alreadyFunded > 0) continue;
    // Check if any strictly worse placement was funded instead
    for (const alloc of plan.allocations_json) {
      const fundedPair = pairMap.get(`${alloc.ad_variant_id}::${alloc.scope.scope_id}`);
      if (!fundedPair) continue;
      if (candScore > getEffScore(fundedPair) + 1e-6 && scopeHeadroom >= minNeeded && pairHeadroom >= minNeeded) {
        effErrors.push(
          `Funded (${alloc.ad_variant_id}, ${alloc.scope.scope_id}) while strictly better (${cand.ad.ad_id}, ${cand.scope.scope_id}) went unfunded.`
        );
      }
    }
  }
  checks.push({
    pillar: 'Decision',
    name: 'Counterfactual Allocation Efficiency',
    passed: effErrors.length === 0,
    detail:
      effErrors.length === 0
        ? `No strictly superior or under-allocated qualified alternative found across ${allocatableRaw.length} eligible candidate(s).`
        : effErrors.slice(0, 2).join('; '),
  });

  const passedCount = checks.filter((c) => c.passed).length;
  const score_pct = Math.round((passedCount / checks.length) * 100);
  const verdict: 'PASS' | 'WARN' | 'FAIL' = passedCount === checks.length ? 'PASS' : 'FAIL';

  return {
    case_id: plan.case_id,
    verdict,
    score_pct,
    checks,
  };
}
