import { dataStore } from './dataStore.js';
import {
  analyzeStaticCreatives,
  evaluatePlacementCreativeFit,
  getCachedMediaInspection,
} from './creativeAnalyzer.js';
import type {
  AbTestRow,
  AdLimit,
  AdRecord,
  AgentTraceStep,
  AllocationEntry,
  CampaignBrief,
  CampaignPlan,
  CaseScope,
  ComparisonEntry,
  CreativeRecommendation,
  DecisionMetricEntry,
  DeliveryRecord,
  EvidenceRef,
  MarketingRequest,
  MetricStatus,
  OutcomeReport,
  SecondaryReport,
  VideoSegmentMetric,
} from '../src/types/campaign.js';

export interface AgentOverrides {
  budget_usd?: number;
  as_of?: string;
  secondary_limit_pct?: number;
}

export interface PairEvaluation {
  ad: AdRecord;
  scope: CaseScope;
  deliveries: DeliveryRecord[];
  spendUsd: number;
  impressions: number;
  clicks: number;
  videoStarts: number;
  qualifyingOutcomes: number;
  outcomeStatus: MetricStatus;
  outcomeReports: OutcomeReport[];
  secondaryNumerator: number | null;
  secondaryDenominator: number | null;
  secondaryPctRaw: number | null;
  secondaryPct: number | null;
  secondaryStatus: MetricStatus;
  secondaryReports: SecondaryReport[];
  meetsSecondaryLimit: boolean | null;
  primaryValueRaw: number | null;
  primaryValue: number | null;
  primaryUnit: string;
  primaryName: string;
  projectedOutcomes: number | null;
  blockBudgetUsd: number | null;
  isIndivisibleBlock: boolean;
  effectiveCapUsd: number | null;
  appliedLimitReason: string | null;
  appliedLimitId: string | null;
  creativeFitScore: number;
  allocatable: boolean;
  rejectionReasons: string[];
}

export interface CaseDossier {
  request: MarketingRequest;
  dataset: 'scored' | 'sample';
  brief: CampaignBrief | null;
  scopes: CaseScope[];
  ads: AdRecord[];
  pairs: PairEvaluation[];
  abTests: Array<{
    comparison_id: string;
    reported_on: string;
    poolable: boolean;
    arms: Array<{
      arm_id: string;
      delivery_ids: string[];
      ad_ids: string[];
      scope_ids: string[];
      spend_usd: number;
      outcomes: number;
      secondary_numerator: number | null;
      secondary_denominator: number | null;
      secondary_pct: number | null;
      secondary_status: MetricStatus;
      assignment_method: string;
      changed_element: string;
      held_fixed: string;
    }>;
  }>;
  videoSegments: Array<VideoSegmentMetric & { ad_id: string; scope_id: string }>;
  referencedDeliveries: DeliveryRecord[];
}

// Python-compatible round-half-to-even at 2 decimals, applied only at output boundaries
export function round2(n: number): number {
  const scaled = n * 100;
  const floor = Math.floor(scaled);
  const diff = scaled - floor;
  if (Math.abs(diff - 0.5) < 1e-9) {
    return (floor % 2 === 0 ? floor : floor + 1) / 100;
  }
  return Math.round(scaled) / 100;
}

function isOnOrBefore(dateStr: string | null | undefined, cutoff: string): boolean {
  if (!dateStr) return false;
  return dateStr <= cutoff;
}

function addDaysIso(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

const MONTHS: Record<string, string> = {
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

function parseMonthDayDate(text: string, fallbackYear: string): string | null {
  const isoMatch = text.match(/\b(\d{4}-\d{2}-\d{2})\b/);
  if (isoMatch) return isoMatch[1];
  const mdMatch = text.match(
    /\b(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{1,2})\b/i
  );
  if (mdMatch) {
    const mon = MONTHS[mdMatch[1].toLowerCase()];
    const day = String(Number(mdMatch[2])).padStart(2, '0');
    return `${fallbackYear}-${mon}-${day}`;
  }
  return null;
}

function parseWordNumber(token: string): number | null {
  const words: Record<string, number> = {
    one: 1,
    two: 2,
    three: 3,
    four: 4,
    five: 5,
    six: 6,
    seven: 7,
    eight: 8,
    nine: 9,
    ten: 10,
    fourteen: 14,
  };
  const low = token.toLowerCase().trim();
  if (low in words) return words[low];
  const num = Number(low);
  return Number.isFinite(num) ? num : null;
}

function compareOperator(val: number, op: string, limit: number): boolean {
  switch (op.trim()) {
    case '<=':
      return val <= limit;
    case '<':
      return val < limit;
    case '>=':
      return val >= limit;
    case '>':
      return val > limit;
    default:
      return val <= limit;
  }
}

function parsePerAdValuesFromQuestion(question: string): Map<string, number> {
  const map = new Map<string, number>();
  const regex1 = /\$(\d+(?:\.\d+)?)\s+(?:per\s+[\w\s]+?)?for\s+(ad_\d+)/gi;
  let m: RegExpExecArray | null;
  while ((m = regex1.exec(question)) !== null) {
    map.set(m[2], Number(m[1]));
  }
  const regex2 = /(ad_\d+)[^$.\n]{0,40}\$(\d+(?:\.\d+)?)/gi;
  while ((m = regex2.exec(question)) !== null) {
    if (!map.has(m[1])) {
      map.set(m[1], Number(m[2]));
    }
  }
  return map;
}

interface ParsedTestQuote {
  slotName?: string;
  totalCostUsd: number | null;
  startDate: string | null;
  requiredPerArm: number | null;
  availablePerArm: number | null;
  dailyPerArm: number | null;
  reviewDays: number | null;
  sourceId: string | null;
}

function extractSlotMetrics(
  t: string,
  year: string,
  sharedStartDate: string | null,
  sharedReviewDays: number | null,
  sourceId: string | null,
  slotName?: string
): ParsedTestQuote {
  let cost: number | null = null;
  const perArmMedia = t.match(
    /(?:media|floor|cost|fee)[^$.\n]{0,30}\$(\d+(?:\.\d+)?)\s*(?:per\s+arm|for\s+each\s+arm|each\s+arm)/i
  );
  const totalCostMatch = t.match(/costs\s+\$(\d+(?:\.\d+)?)\s+total/i);
  const setupFee = t.match(/(?:setup|readout\s+setup|one-time\s+fee)[^$.\n]{0,25}\$(\d+(?:\.\d+)?)/i);
  const genericPerArm = t.match(/\$(\d+(?:\.\d+)?)\s*(?:per\s+arm|each\s+arm)/i);

  if (totalCostMatch) {
    cost = Number(totalCostMatch[1]);
  } else if (perArmMedia || genericPerArm) {
    const armFee = Number((perArmMedia ?? genericPerArm)![1]);
    cost = armFee * 2 + (setupFee ? Number(setupFee[1]) : 0);
  }

  const startMatch =
    t.match(/(?:begins|start|slot\s+is)\s+((?:\d{4}-\d{2}-\d{2})|(?:[A-Z][a-z]+\s+\d{1,2}))/i);
  const startDate = startMatch ? parseMonthDayDate(startMatch[1], year) : sharedStartDate;

  const reqMatch =
    t.match(/(?:takes|needs|must\s+book)\s+(\d+)\s+(?:unique|distinct|assigned)?[^.\n]{0,20}?\bper\s+arm\b/i) ??
    t.match(/(\d+)\s+(?:unique|distinct|assigned)[^.\n]{0,20}?\bper\s+arm\b/i);
  const availMatch =
    t.match(/(?:with|has)\s+(\d+)\s+(?:approved\s+unique|available|unique)[^.\n]{0,30}?\bper\s+arm\b/i) ??
    t.match(/(\d+)\s+approved\s+unique/i);
  const dailyMatch =
    t.match(
      /(?:assign|delivers|deliver|room\s+to\s+assign)\s+(\d+)[^.\n]{0,25}?\bper\s+arm\b[^.\n]{0,20}?\b(?:each\s+day|per\s+day)\b/i
    ) ?? t.match(/(\d+)\s+assigned\s+per\s+arm\s+per\s+day/i);
  const revMatch = t.match(
    /allow\s+(one|two|three|four|five|six|seven|\d+)\s+(?:more\s+)?days?\s+after\s+delivery/i
  );
  const reviewDays = revMatch ? parseWordNumber(revMatch[1]) : sharedReviewDays;

  return {
    slotName,
    totalCostUsd: cost,
    startDate,
    requiredPerArm: reqMatch ? Number(reqMatch[1]) : null,
    availablePerArm: availMatch ? Number(availMatch[1]) : null,
    dailyPerArm: dailyMatch ? Number(dailyMatch[1]) : null,
    reviewDays,
    sourceId,
  };
}

function parseTestQuotes(
  question: string,
  limits: AdLimit[],
  asOf: string,
  availableBudget: number,
  explicitDeadline: string | null
): ParsedTestQuote {
  const year = asOf.slice(0, 4);
  const sortedLimits = [...limits].sort((a, b) => b.effective_on.localeCompare(a.effective_on));
  const sources: Array<{ text: string; id: string | null }> = [
    ...sortedLimits.map((l) => ({ text: l.reason || '', id: l.limit_id })),
    { text: question, id: null },
  ];

  let best: ParsedTestQuote = {
    totalCostUsd: null,
    startDate: null,
    requiredPerArm: null,
    availablePerArm: null,
    dailyPerArm: null,
    reviewDays: null,
    sourceId: null,
  };

  for (const src of sources) {
    const t = src.text;
    if (!t) continue;
    const lower = t.toLowerCase();
    const isTestSpec =
      lower.includes('per arm') ||
      lower.includes('each arm') ||
      lower.includes('experiment readout') ||
      lower.includes('test slot') ||
      lower.includes('review days');
    if (!isTestSpec && src.id !== null) continue;
    if (lower.includes('provisional') && sortedLimits.some((l) => l.reason?.toLowerCase().includes('signed'))) {
      continue;
    }

    const baseInfo = extractSlotMetrics(t, year, null, null, src.id);
    const hasMultiSlot = /\bStandard\s+costs\b/i.test(t) && /\bAccelerated\s+costs\b/i.test(t);

    if (hasMultiSlot) {
      const slotChunks = t.split(/(?=\b(?:Standard|Accelerated)\s+costs\b)/i).filter((c) =>
        /^(?:Standard|Accelerated)\s+costs/i.test(c.trim())
      );
      const parsedSlots = slotChunks.map((chunk) => {
        const slotName = chunk.trim().split(/\s+/)[0];
        return extractSlotMetrics(chunk, year, baseInfo.startDate, baseInfo.reviewDays, src.id, slotName);
      });

      const isSlotFeasible = (slot: ParsedTestQuote): boolean => {
        const fitsBudget = slot.totalCostUsd === null || availableBudget >= slot.totalCostUsd;
        const enoughRoster =
          slot.requiredPerArm === null ||
          slot.availablePerArm === null ||
          slot.availablePerArm >= slot.requiredPerArm;
        if (!fitsBudget || !enoughRoster) return false;
        if (explicitDeadline && slot.requiredPerArm && slot.dailyPerArm && slot.reviewDays !== null) {
          const dDays = Math.ceil(slot.requiredPerArm / slot.dailyPerArm);
          const resDate = addDaysIso(slot.startDate ?? asOf, dDays + slot.reviewDays);
          return resDate <= explicitDeadline;
        }
        return true;
      };

      const feasible = parsedSlots.filter(isSlotFeasible);
      feasible.sort((a, b) => (b.requiredPerArm ?? 0) - (a.requiredPerArm ?? 0));
      const chosen = feasible[0] ?? parsedSlots[0];
      if (chosen) {
        best = chosen;
        break;
      }
    }

    if (
      baseInfo.totalCostUsd !== null ||
      baseInfo.startDate !== null ||
      baseInfo.requiredPerArm !== null ||
      baseInfo.dailyPerArm !== null ||
      baseInfo.reviewDays !== null
    ) {
      best = {
        totalCostUsd: baseInfo.totalCostUsd ?? best.totalCostUsd,
        startDate: baseInfo.startDate ?? best.startDate,
        requiredPerArm: baseInfo.requiredPerArm ?? best.requiredPerArm,
        availablePerArm: baseInfo.availablePerArm ?? best.availablePerArm,
        dailyPerArm: baseInfo.dailyPerArm ?? best.dailyPerArm,
        reviewDays: baseInfo.reviewDays ?? best.reviewDays,
        sourceId: src.id ?? best.sourceId,
      };
      if (src.id !== null && (lower.includes('signed') || lower.includes('both slots'))) break;
    }
  }

  return best;
}

function parseExplicitTestDeadline(question: string, asOf: string): string | null {
  const year = asOf.slice(0, 4);
  // Look explicitly for test-result deadlines in the question, NOT rollout decision_deadline
  const directMatch = question.match(
    /(?:result|settle|settled\s+result|report|readout|review)[^.\n?]{0,35}?\bby\s+((?:that\s+review)|(?:\d{4}-\d{2}-\d{2})|(?:(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2}))/i
  );
  if (!directMatch) return null;
  if (directMatch[1].toLowerCase() === 'that review') {
    const revDateMatch = question.match(
      /review\s+is\s+(?:on\s+)?((?:\d{4}-\d{2}-\d{2})|(?:(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2}))/i
    );
    return revDateMatch ? parseMonthDayDate(revDateMatch[1], year) : null;
  }
  return parseMonthDayDate(directMatch[1], year);
}

export function buildCaseDossier(caseId: string, overrides?: AgentOverrides): CaseDossier | null {
  const found = dataStore.requestByCaseId.get(caseId);
  if (!found) return null;

  const baseReq = found.request;
  const request: MarketingRequest = {
    ...baseReq,
    budget_usd: overrides?.budget_usd !== undefined ? String(overrides.budget_usd) : baseReq.budget_usd,
    as_of: overrides?.as_of ?? baseReq.as_of,
    secondary_limit_pct:
      overrides?.secondary_limit_pct !== undefined
        ? String(overrides.secondary_limit_pct)
        : baseReq.secondary_limit_pct,
  };

  const asOf = request.as_of;
  const brief = dataStore.briefByCampaignId.get(request.campaign_id) ?? null;
  const scopes = dataStore.scopesByCaseId.get(caseId) ?? [];
  const campaignAds = dataStore.adsByCampaignId.get(request.campaign_id) ?? [];
  const limitPct = request.secondary_limit_pct ? Number(request.secondary_limit_pct) : null;
  const operator = request.secondary_operator || '<=';
  const outcomeValueDefault = request.outcome_value_usd ? Number(request.outcome_value_usd) : 0;
  const incentiveCost = request.incentive_cost_usd ? Number(request.incentive_cost_usd) : 0;
  const perAdOutcomeValues = parsePerAdValuesFromQuestion(request.question);
  const qLower = request.question.toLowerCase();
  const isDiscreteBlockQuestion =
    qLower.includes('no partial blocks') ||
    qLower.includes('no partial placement') ||
    qLower.includes('indivisible') ||
    qLower.includes('complete block') ||
    qLower.includes('signed block quotes') ||
    qLower.includes('book just one');

  // Collect deliveries inside scopes on or before asOf
  const allScopeDeliveries: DeliveryRecord[] = [];
  for (const s of scopes) {
    const dels = dataStore.deliveriesByScopeId.get(s.scope_id) ?? [];
    for (const d of dels) {
      if (isOnOrBefore(d.delivery_date, asOf)) {
        allScopeDeliveries.push(d);
      }
    }
  }

  // Also check explicit delivery_* references in question (e.g., peer benchmark extracts)
  const referencedDeliveries: DeliveryRecord[] = [];
  for (const m of request.question.matchAll(/\b(delivery_\d+)\b/g)) {
    const del = dataStore.deliveryById.get(m[1]);
    if (del && isOnOrBefore(del.delivery_date, asOf)) {
      referencedDeliveries.push(del);
    }
  }

  // Group scope deliveries by (ad_id, scope_id)
  const pairMap = new Map<string, DeliveryRecord[]>();
  for (const d of allScopeDeliveries) {
    const key = `${d.ad_id}::${d.scope_id}`;
    const list = pairMap.get(key) ?? [];
    list.push(d);
    pairMap.set(key, list);
  }

  const pairs: PairEvaluation[] = [];
  const seenAds = new Map<string, AdRecord>();
  for (const ad of campaignAds) seenAds.set(ad.ad_id, ad);
  for (const rd of referencedDeliveries) {
    const rad = dataStore.adById.get(rd.ad_id);
    if (rad) seenAds.set(rad.ad_id, rad);
  }

  for (const [key, dels] of pairMap.entries()) {
    const [adId, scopeId] = key.split('::');
    const ad = dataStore.adById.get(adId);
    const scope = dataStore.scopeById.get(scopeId);
    if (!ad || !scope) continue;
    seenAds.set(ad.ad_id, ad);

    const spendRaw = dels.reduce((acc, d) => acc + d.spend_usd, 0);
    const spendUsd = round2(spendRaw);
    const impressions = dels.reduce((acc, d) => acc + d.impressions, 0);
    const clicks = dels.reduce((acc, d) => acc + d.clicks, 0);
    const videoStarts = dels.reduce((acc, d) => acc + d.video_starts, 0);

    // Outcomes: latest report per delivery matching success_event reported on/before asOf
    let qualifyingOutcomes = 0;
    let hasConfirmedOutcome = false;
    let hasPendingOutcome = false;
    let hasPartialOutcome = false;
    const matchedOutcomeReports: OutcomeReport[] = [];

    for (const d of dels) {
      const outs = (dataStore.outcomesByDeliveryId.get(d.delivery_id) ?? []).filter(
        (o) =>
          isOnOrBefore(o.reported_on, asOf) &&
          (o.event === request.success_event || (o.stage === 'outcome' && !request.success_event))
      );
      if (outs.length === 0) continue;
      outs.sort((a, b) => b.reported_on.localeCompare(a.reported_on));
      const latest = outs[0];
      matchedOutcomeReports.push(latest);

      const isPartialDef = latest.measurement_definition?.toLowerCase().includes('partial') ?? false;
      if (latest.settles_on && latest.settles_on > asOf) {
        if (latest.count !== null && latest.count !== undefined && isPartialDef) {
          qualifyingOutcomes += Number(latest.count);
          hasPartialOutcome = true;
        } else {
          hasPendingOutcome = true;
        }
      } else if (latest.count !== null && latest.count !== undefined) {
        if (isPartialDef) {
          qualifyingOutcomes += Number(latest.count);
          hasPartialOutcome = true;
        } else {
          qualifyingOutcomes += Number(latest.count);
          hasConfirmedOutcome = true;
        }
      } else {
        hasPendingOutcome = true;
      }
    }

    const outcomeStatus: MetricStatus = hasConfirmedOutcome
      ? 'confirmed'
      : hasPartialOutcome
        ? 'partial_window'
        : hasPendingOutcome
          ? 'pending'
          : 'unavailable';

    // Secondary metric (unrounded numerator/denominator aggregation)
    let secNum = 0;
    let secDen = 0;
    let hasConfirmedSec = false;
    let hasPendingSec = false;
    let hasPartialSec = false;
    const matchedSecReports: SecondaryReport[] = [];

    for (const d of dels) {
      const secs = (dataStore.secondaryByDeliveryId.get(d.delivery_id) ?? []).filter(
        (sr) => isOnOrBefore(sr.reported_on, asOf) && sr.metric === request.secondary_metric
      );
      if (secs.length === 0) continue;
      secs.sort((a, b) => b.reported_on.localeCompare(a.reported_on));
      const latest = secs[0];
      matchedSecReports.push(latest);

      if (latest.settles_on && latest.settles_on > asOf) {
        if (latest.numerator !== null && latest.numerator !== undefined && latest.denominator) {
          secNum += Number(latest.numerator);
          secDen += Number(latest.denominator);
          hasPartialSec = true;
        } else {
          hasPendingSec = true;
        }
      } else if (latest.numerator === null || latest.numerator === undefined) {
        hasPendingSec = true;
      } else if (latest.denominator === null || latest.denominator === undefined || latest.denominator === 0) {
        // zero denominator -> unavailable unless pending elsewhere
      } else {
        secNum += Number(latest.numerator);
        secDen += Number(latest.denominator);
        hasConfirmedSec = true;
      }
    }

    const secondaryStatus: MetricStatus =
      hasPendingSec && !hasConfirmedSec && !hasPartialSec
        ? 'pending'
        : hasPartialSec && !hasConfirmedSec
          ? 'partial_window'
          : hasConfirmedSec && secDen > 0
            ? 'confirmed'
            : 'unavailable';

    // Keep unrounded percentage for limit comparison, round only at display
    const secondaryPctRaw =
      (secondaryStatus === 'confirmed' || secondaryStatus === 'partial_window') && secDen > 0
        ? (secNum / secDen) * 100
        : null;
    const secondaryPct = secondaryPctRaw !== null ? round2(secondaryPctRaw) : null;

    const meetsSecondaryLimit =
      secondaryStatus === 'confirmed' && secondaryPctRaw !== null && limitPct !== null
        ? compareOperator(secondaryPctRaw, operator, limitPct)
        : null;

    // Ad limits and scope cap
    const adLimitCandidates = (dataStore.adLimitsByScopeAd.get(`${scopeId}::${adId}`) ?? []).filter(
      (l) => isOnOrBefore(l.reported_on, asOf) && isOnOrBefore(l.effective_on, asOf)
    );
    adLimitCandidates.sort((a, b) => b.effective_on.localeCompare(a.effective_on));
    const latestAdLimit: AdLimit | undefined = adLimitCandidates[0];

    let effectiveCapUsd: number | null = scope.max_spend_usd ?? null;
    let appliedLimitReason: string | null = null;
    let appliedLimitId: string | null = null;

    if (latestAdLimit && latestAdLimit.max_spend_usd !== null) {
      if (effectiveCapUsd === null || latestAdLimit.max_spend_usd < effectiveCapUsd) {
        effectiveCapUsd = latestAdLimit.max_spend_usd;
        appliedLimitReason = latestAdLimit.reason;
        appliedLimitId = latestAdLimit.limit_id;
      }
    }

    const isIndivisibleBlock =
      isDiscreteBlockQuestion &&
      Boolean(
        latestAdLimit?.reason.toLowerCase().includes('indivisible') ||
          latestAdLimit?.reason.toLowerCase().includes('no partial') ||
          qLower.includes('no partial blocks')
      );

    const blockBudgetUsd = isIndivisibleBlock && effectiveCapUsd !== null ? effectiveCapUsd : null;

    // Primary metric computation (no intermediate rounding)
    let primaryValueRaw: number | null = null;
    let primaryUnit = 'USD';
    const primaryName = request.objective;
    let projectedOutcomes: number | null = null;

    if (outcomeStatus === 'confirmed') {
      if (blockBudgetUsd !== null && spendRaw > 0 && qLower.includes('divide its quoted budget by the historical spend')) {
        projectedOutcomes = Math.floor((blockBudgetUsd / spendRaw) * qualifyingOutcomes);
        if (request.objective === 'max_confirmed_outcomes') {
          primaryUnit = 'count';
          primaryValueRaw = projectedOutcomes;
        } else if (request.objective === 'net_value') {
          primaryUnit = 'USD';
          const unitVal = perAdOutcomeValues.get(ad.ad_id) ?? outcomeValueDefault;
          primaryValueRaw = projectedOutcomes * (unitVal - incentiveCost) - blockBudgetUsd;
        } else {
          primaryUnit = 'USD';
          primaryValueRaw = projectedOutcomes > 0 ? blockBudgetUsd / projectedOutcomes : null;
        }
      } else if (request.objective === 'cost_per_outcome') {
        primaryUnit = 'USD';
        primaryValueRaw = qualifyingOutcomes > 0 ? spendRaw / qualifyingOutcomes : null;
      } else if (request.objective === 'max_confirmed_outcomes') {
        primaryUnit = 'count';
        primaryValueRaw = qualifyingOutcomes;
      } else if (request.objective === 'net_value') {
        primaryUnit = 'USD';
        const unitVal = perAdOutcomeValues.get(ad.ad_id) ?? outcomeValueDefault;
        primaryValueRaw = qualifyingOutcomes * (unitVal - incentiveCost) - spendRaw;
      }
    }

    const primaryValue = primaryValueRaw !== null ? round2(primaryValueRaw) : null;

    const rejectionReasons: string[] = [];
    if (ad.ad_source !== 'campaign') {
      rejectionReasons.push(`Peer benchmark ad (${ad.brand}) is not eligible for client spend.`);
    }
    if (scope.eligible !== 1) {
      rejectionReasons.push(`Scope ${scope.scope_id} (${scope.region}, ${scope.audience}) is marked ineligible.`);
    }
    if (outcomeStatus !== 'confirmed') {
      rejectionReasons.push(`Primary outcome metric is ${outcomeStatus} as of ${asOf}.`);
    }
    if (request.objective === 'cost_per_outcome' && qualifyingOutcomes === 0) {
      rejectionReasons.push('Zero confirmed qualifying outcomes.');
    }
    if (request.objective === 'net_value' && primaryValueRaw !== null && primaryValueRaw <= 0) {
      rejectionReasons.push(`Negative or zero net value ($${primaryValue}).`);
    }
    if (secondaryStatus !== 'confirmed') {
      rejectionReasons.push(`Secondary metric (${request.secondary_metric}) is ${secondaryStatus} as of ${asOf}.`);
    } else if (meetsSecondaryLimit === false) {
      rejectionReasons.push(
        `Secondary metric ${secondaryPct}% violates ${operator} ${limitPct}% limit.`
      );
    }
    if (effectiveCapUsd !== null && effectiveCapUsd <= 0) {
      rejectionReasons.push('Remaining spend cap is $0.');
    }
    if (isIndivisibleBlock && blockBudgetUsd !== null && blockBudgetUsd > Number(request.budget_usd)) {
      rejectionReasons.push(`Indivisible block ($${blockBudgetUsd}) exceeds budget ($${request.budget_usd}).`);
    }

    const creativeFit = evaluatePlacementCreativeFit({
      question: request.question,
      ad,
      adLimits: adLimitCandidates,
    });
    if (!creativeFit.eligible && creativeFit.violationRule) {
      rejectionReasons.push(creativeFit.violationRule);
      if (!appliedLimitId && creativeFit.sourceLimitId) {
        appliedLimitId = creativeFit.sourceLimitId;
        appliedLimitReason = creativeFit.violationRule;
      }
    } else if (!appliedLimitId && creativeFit.sourceLimitId && creativeFit.matchedRule) {
      appliedLimitId = creativeFit.sourceLimitId;
      appliedLimitReason = creativeFit.matchedRule;
    }

    pairs.push({
      ad,
      scope,
      deliveries: dels,
      spendUsd,
      impressions,
      clicks,
      videoStarts,
      qualifyingOutcomes,
      outcomeStatus,
      outcomeReports: matchedOutcomeReports,
      secondaryNumerator: hasConfirmedSec || hasPartialSec ? secNum : null,
      secondaryDenominator: hasConfirmedSec || hasPartialSec ? secDen : null,
      secondaryPctRaw,
      secondaryPct,
      secondaryStatus,
      secondaryReports: matchedSecReports,
      meetsSecondaryLimit,
      primaryValueRaw,
      primaryValue,
      primaryUnit,
      primaryName,
      projectedOutcomes,
      blockBudgetUsd,
      isIndivisibleBlock,
      effectiveCapUsd,
      appliedLimitReason,
      appliedLimitId,
      creativeFitScore: creativeFit.score,
      allocatable: rejectionReasons.length === 0,
      rejectionReasons,
    });
  }

  // A/B Tests linked to any delivery in this case's scopes on or before asOf, pooled by (comparison_id, arm_id)
  const scopeDeliveryIds = new Set(allScopeDeliveries.map((d) => d.delivery_id));
  const relevantComparisonIds = new Set<string>();
  for (const dId of scopeDeliveryIds) {
    for (const row of dataStore.abTestsByDeliveryId.get(dId) ?? []) {
      if (isOnOrBefore(row.reported_on, asOf)) {
        relevantComparisonIds.add(row.comparison_id);
      }
    }
  }

  const abTests = [...relevantComparisonIds].map((compId) => {
    const rows: AbTestRow[] = (dataStore.abTestsByComparisonId.get(compId) ?? []).filter((r) =>
      isOnOrBefore(r.reported_on, asOf)
    );

    const rowsByArm = new Map<string, AbTestRow[]>();
    for (const r of rows) {
      const list = rowsByArm.get(r.arm_id) ?? [];
      list.push(r);
      rowsByArm.set(r.arm_id, list);
    }

    const poolable = rows.every((r) => {
      const am = r.assignment_method.toLowerCase();
      return !am.includes('overlap') && !am.includes('cannot be pooled');
    });

    const arms = [...rowsByArm.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([armId, armRows]) => {
        const deliveryIds: string[] = [];
        const adIds = new Set<string>();
        const scopeIds = new Set<string>();
        let spendSum = 0;
        let outcomesSum = 0;
        let secNumSum = 0;
        let secDenSum = 0;
        let hasConfirmedSec = false;
        let hasPendingSec = false;

        for (const r of armRows) {
          deliveryIds.push(r.delivery_id);
          const del = dataStore.deliveryById.get(r.delivery_id);
          if (del) {
            spendSum += del.spend_usd;
            adIds.add(del.ad_id);
            scopeIds.add(del.scope_id);
          }

          const outs = (dataStore.outcomesByDeliveryId.get(r.delivery_id) ?? []).filter(
            (o) =>
              isOnOrBefore(o.reported_on, asOf) &&
              (o.event === request.success_event || (o.stage === 'outcome' && !request.success_event)) &&
              (!o.settles_on || o.settles_on <= asOf)
          );
          outs.sort((a, b) => b.reported_on.localeCompare(a.reported_on));
          outcomesSum += outs[0]?.count ?? 0;

          const secs = (dataStore.secondaryByDeliveryId.get(r.delivery_id) ?? []).filter(
            (sr) => isOnOrBefore(sr.reported_on, asOf) && sr.metric === request.secondary_metric
          );
          secs.sort((a, b) => b.reported_on.localeCompare(a.reported_on));
          const latestSec = secs[0];
          if (latestSec) {
            if (
              latestSec.numerator !== null &&
              latestSec.denominator !== null &&
              latestSec.denominator > 0 &&
              (!latestSec.settles_on || latestSec.settles_on <= asOf)
            ) {
              secNumSum += Number(latestSec.numerator);
              secDenSum += Number(latestSec.denominator);
              hasConfirmedSec = true;
            } else {
              hasPendingSec = true;
            }
          }
        }

        const secStatus: MetricStatus = hasPendingSec
          ? 'pending'
          : hasConfirmedSec && secDenSum > 0
            ? 'confirmed'
            : 'unavailable';

        return {
          arm_id: armId,
          delivery_ids: deliveryIds,
          ad_ids: [...adIds],
          scope_ids: [...scopeIds],
          spend_usd: round2(spendSum),
          outcomes: outcomesSum,
          secondary_numerator: hasConfirmedSec ? secNumSum : null,
          secondary_denominator: hasConfirmedSec ? secDenSum : null,
          secondary_pct:
            secStatus === 'confirmed' && secDenSum > 0 ? round2((secNumSum / secDenSum) * 100) : null,
          secondary_status: secStatus,
          assignment_method: armRows[0]?.assignment_method ?? '',
          changed_element: armRows[0]?.changed_element ?? '',
          held_fixed: armRows[0]?.held_fixed ?? '',
        };
      });

    return {
      comparison_id: compId,
      reported_on: rows[0]?.reported_on ?? '',
      poolable,
      arms,
    };
  });

  // Video segments for deliveries in scope on or before asOf
  const videoSegments: Array<VideoSegmentMetric & { ad_id: string; scope_id: string }> = [];
  for (const d of allScopeDeliveries) {
    const segs = (dataStore.videoSegmentsByDeliveryId.get(d.delivery_id) ?? []).filter((vs) =>
      isOnOrBefore(vs.reported_on, asOf)
    );
    for (const seg of segs) {
      videoSegments.push({ ...seg, ad_id: d.ad_id, scope_id: d.scope_id });
    }
  }
  videoSegments.sort((a, b) => a.delivery_id.localeCompare(b.delivery_id) || a.segment_start_ms - b.segment_start_ms);

  return {
    request,
    dataset: found.dataset,
    brief,
    scopes,
    ads: [...seenAds.values()],
    pairs,
    abTests,
    videoSegments,
    referencedDeliveries,
  };
}

function formatMs(ms: number): string {
  const totalSec = Math.floor(ms / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function generatePlanForCase(
  caseId: string,
  overrides?: AgentOverrides
): { plan: CampaignPlan; dossier: CaseDossier; trace: AgentTraceStep[] } | null {
  const trace: AgentTraceStep[] = [];
  const dossier = buildCaseDossier(caseId, overrides);
  if (!dossier) return null;

  const { request, pairs, abTests, videoSegments, referencedDeliveries } = dossier;
  trace.push({
    step: 1,
    action: 'Load request, brief, and scopes',
    tool: 'dataStore.loadCaseContext',
    detail: `Loaded ${caseId} (${request.campaign_id}), cutoff=${request.as_of}, ${dossier.scopes.length} scopes (${dossier.scopes.filter((s) => s.eligible === 1).length} eligible).`,
  });

  const totalBudget = Number(request.budget_usd) || 0;
  const limitPct = request.secondary_limit_pct ? Number(request.secondary_limit_pct) : null;
  const operator = request.secondary_operator || '<=';
  const qLower = request.question.toLowerCase();

  // Score allocatable pairs using unrounded primary metrics, breaking ties by creative placement fit & secondary margin
  const allocatablePairs = pairs.filter((p) => p.allocatable);
  allocatablePairs.sort((a, b) => {
    let cmp = 0;
    if (request.objective === 'cost_per_outcome') {
      cmp = (a.primaryValueRaw ?? Infinity) - (b.primaryValueRaw ?? Infinity);
    } else if (a.projectedOutcomes !== null || b.projectedOutcomes !== null) {
      cmp = (b.primaryValueRaw ?? -Infinity) - (a.primaryValueRaw ?? -Infinity);
    } else {
      const effA = a.spendUsd > 0 && a.primaryValueRaw !== null ? a.primaryValueRaw / a.spendUsd : 0;
      const effB = b.spendUsd > 0 && b.primaryValueRaw !== null ? b.primaryValueRaw / b.spendUsd : 0;
      cmp = effB - effA;
    }
    if (Math.abs(cmp) > 1e-9) return cmp;
    if (a.creativeFitScore !== b.creativeFitScore) {
      return b.creativeFitScore - a.creativeFitScore;
    }
    if (a.secondaryPctRaw !== null && b.secondaryPctRaw !== null && a.secondaryPctRaw !== b.secondaryPctRaw) {
      return operator === '>='
        ? b.secondaryPctRaw - a.secondaryPctRaw
        : a.secondaryPctRaw - b.secondaryPctRaw;
    }
    return a.ad.ad_id.localeCompare(b.ad.ad_id);
  });

  const singleBlockOnly =
    qLower.includes('at most one complete block') || qLower.includes('book just one');

  let remainingBudget = totalBudget;
  const scopeRemainingCap = new Map<string, number>();
  for (const s of dossier.scopes) {
    if (s.max_spend_usd !== null && s.max_spend_usd !== undefined) {
      scopeRemainingCap.set(s.scope_id, s.max_spend_usd);
    }
  }

  const allocations_json: AllocationEntry[] = [];
  for (const p of allocatablePairs) {
    if (remainingBudget <= 0) break;
    if (singleBlockOnly && allocations_json.length >= 1) break;

    const scopeCap = scopeRemainingCap.has(p.scope.scope_id)
      ? scopeRemainingCap.get(p.scope.scope_id)!
      : Infinity;
    const pairCap = p.effectiveCapUsd !== null ? p.effectiveCapUsd : Infinity;

    let amount = 0;
    if (p.isIndivisibleBlock && p.blockBudgetUsd !== null) {
      if (p.blockBudgetUsd <= remainingBudget && p.blockBudgetUsd <= scopeCap) {
        amount = round2(p.blockBudgetUsd);
      }
    } else {
      const maxForThisPair = Math.min(remainingBudget, scopeCap, pairCap);
      if (maxForThisPair > 0) {
        amount = round2(maxForThisPair);
      }
    }

    if (amount > 0) {
      allocations_json.push({
        ad_variant_id: p.ad.ad_id,
        scope: { scope_id: p.scope.scope_id },
        allocation_usd: amount,
      });
      remainingBudget = round2(remainingBudget - amount);
      if (scopeRemainingCap.has(p.scope.scope_id)) {
        scopeRemainingCap.set(p.scope.scope_id, round2(scopeCap - amount));
      }
    }
  }

  const unallocated_budget_usd = round2(Math.max(0, remainingBudget));

  trace.push({
    step: 2,
    action: 'Rank and allocate eligible placements',
    tool: 'agentEngine.allocateBudget',
    detail: `Evaluated ${pairs.length} pairs (${allocatablePairs.length} qualified); funded ${allocations_json.length} placement(s), unallocated=$${unallocated_budget_usd}.`,
  });

  // decision_metrics_json: only eligible campaign scopes (excludes ineligible scopes & peer ads)
  const decision_metrics_json: DecisionMetricEntry[] = pairs
    .filter((p) => p.ad.ad_source === 'campaign' && p.scope.eligible === 1)
    .map((p) => {
      const primaryStatus: MetricStatus =
        p.projectedOutcomes !== null
          ? 'projected'
          : p.outcomeStatus === 'confirmed' && p.primaryValue === null
            ? 'unavailable'
            : p.outcomeStatus;

      const entry: DecisionMetricEntry = {
        ad_variant_id: p.ad.ad_id,
        scope: { scope_id: p.scope.scope_id },
        spend_usd: p.spendUsd,
        qualifying_outcomes: p.qualifyingOutcomes,
        primary: {
          name: p.primaryName,
          value: p.primaryValue,
          unit: p.primaryUnit,
          status: primaryStatus,
        },
        secondary: {
          name: request.secondary_metric,
          value: p.secondaryPct,
          unit: 'percent',
          status: p.secondaryStatus,
          operator,
          limit: limitPct,
          meets_limit: p.meetsSecondaryLimit,
        },
      };
      if (p.projectedOutcomes !== null) entry.projected_outcomes = p.projectedOutcomes;
      if (p.blockBudgetUsd !== null) entry.block_budget_usd = p.blockBudgetUsd;
      return entry;
    });

  // Collect all valid ad_limits on/before as_of for creative clearance and test quote parsing
  const caseAdLimits: AdLimit[] = [];
  for (const s of dossier.scopes) {
    for (const ad of dossier.ads) {
      const lims = (dataStore.adLimitsByScopeAd.get(`${s.scope_id}::${ad.ad_id}`) ?? []).filter(
        (l) => isOnOrBefore(l.reported_on, request.as_of) && isOnOrBefore(l.effective_on, request.as_of)
      );
      caseAdLimits.push(...lims);
    }
  }

  // Creative recommendations from video segment metrics (grounded in segment_report_id)
  const creative_recommendations_json: CreativeRecommendation[] = [];
  const segsByAd = new Map<string, Array<VideoSegmentMetric & { ad_id: string; scope_id: string }>>();
  for (const vs of videoSegments) {
    const list = segsByAd.get(vs.ad_id) ?? [];
    list.push(vs);
    segsByAd.set(vs.ad_id, list);
  }
  for (const [adId, segs] of segsByAd.entries()) {
    const ad = dataStore.adById.get(adId);
    if (!ad || ad.ad_source !== 'campaign') continue;
    const best = [...segs].sort((a, b) => b.cta_clicks - a.cta_clicks)[0];
    if (best && best.segment_start_ms > 0 && best.cta_clicks > 0) {
      const cachedMedia = getCachedMediaInspection(adId);
      creative_recommendations_json.push({
        ad_variant_id: adId,
        element: 'video opening',
        reference: `${formatMs(best.segment_start_ms)}–${formatMs(best.segment_end_ms)}`,
        proposed_change: `Open with the ${formatMs(best.segment_start_ms)}–${formatMs(best.segment_end_ms)} segment (${best.cta_clicks} CTA clicks, ${best.playbacks_at_end}/${best.playbacks_at_start} retained plays).`,
        reason: `Segment ${best.segment_report_id} drove peak CTA activity at ${formatMs(best.segment_start_ms)}–${formatMs(best.segment_end_ms)}; testing it as the opening isolates hook impact.`,
        source_id: best.segment_report_id,
        multimodal_status: cachedMedia?.status === 'verified' ? 'verified' : 'unavailable',
      });
    }
  }

  // Merge static copy, CTA, language alignment, placement clearance, peer-brief, and cached multimodal findings
  const staticFindings = analyzeStaticCreatives({
    question: request.question,
    brief: dossier.brief,
    eligibleScopes: dossier.scopes.filter((s) => s.eligible === 1),
    campaignAds: dossier.ads,
    referencedDeliveries,
    allAdsLookup: dataStore.adById,
    adLimits: caseAdLimits,
  });
  for (const sf of staticFindings) {
    const dup = creative_recommendations_json.some(
      (c) => c.ad_variant_id === sf.ad_variant_id && c.element === sf.element && c.source_id === sf.source_id
    );
    if (!dup) {
      creative_recommendations_json.push(sf);
    }
  }

  // Comparisons from analyzed A/B tests (pooled across deliveries per arm)
  const comparisons_json: ComparisonEntry[] = abTests.map((t) => {
    const armIds = t.arms.map((a) => a.arm_id);
    const allDeliveryIds = t.arms.flatMap((a) => a.delivery_ids);
    const armSummaries = t.arms.map((a) => {
      const cpa = a.outcomes > 0 ? `$${round2(a.spend_usd / a.outcomes)}/outcome` : '0 outcomes';
      const secText = a.secondary_pct !== null ? `${a.secondary_pct}%` : a.secondary_status;
      const delLabel = a.delivery_ids.length > 1 ? ` [${a.delivery_ids.join('+')}]` : ` [${a.delivery_ids[0]}]`;
      return `${a.arm_id}${delLabel} (${a.ad_ids.join('/') || 'ad'}): ${a.outcomes} outcomes ($${a.spend_usd} spend, ${cpa}), ${request.secondary_metric} ${secText}`;
    });
    return {
      status: 'analyzed',
      comparison_id: t.comparison_id,
      arms: armIds,
      varied: [t.arms.map((a) => a.changed_element).find((c) => c && !c.toLowerCase().includes('arm b contains')) || 'creative variant'],
      held_fixed: [t.arms[0]?.held_fixed || 'audience, placement, spend'],
      delivery_ids: allDeliveryIds,
      finding: `${t.poolable ? 'Pooled ' : ''}${armSummaries.join('; ')}`,
    };
  });

  // Proposed test design & feasibility (only set fits_deadline when request gives an explicit test-result deadline)
  const explicitTestDeadline = parseExplicitTestDeadline(request.question, request.as_of);
  const testQuote = parseTestQuotes(
    request.question,
    caseAdLimits,
    request.as_of,
    unallocated_budget_usd,
    explicitTestDeadline
  );
  const asksForTest =
    qLower.includes('test') ||
    qLower.includes('propose') ||
    qLower.includes('experiment') ||
    explicitTestDeadline !== null ||
    creative_recommendations_json.length > 0;

  if (asksForTest) {
    const firstRec = creative_recommendations_json[0];
    const proposed: ComparisonEntry = {
      status: 'proposed',
      comparison_id: null,
      arms: firstRec ? ['current creative', `edited ${firstRec.element}`] : ['control variant', 'challenger variant'],
      varied: [firstRec ? firstRec.element : 'isolated creative element'],
      held_fixed: ['eligible audience', 'placement', 'offer', 'CTA', 'spend per arm'],
      decision_rule: `Switch only if the challenger improves ${request.objective} and keeps ${request.secondary_metric} ${operator} ${limitPct ?? 'target'}% once both arms settle.`,
    };

    if (testQuote.totalCostUsd !== null) {
      proposed.estimated_cost_usd = testQuote.totalCostUsd;
      proposed.available_for_test_usd = unallocated_budget_usd;
      proposed.fits_budget = unallocated_budget_usd >= testQuote.totalCostUsd;
    }

    if (testQuote.requiredPerArm !== null || testQuote.availablePerArm !== null) {
      const reqN = testQuote.requiredPerArm;
      const availN = testQuote.availablePerArm;
      const hasEnoughUsers = reqN !== null && availN !== null ? availN >= reqN : true;
      proposed.sample_size_note = `Needs ${reqN ?? '?'} unique/arm; ${availN ?? '?'} available/arm${
        testQuote.dailyPerArm ? ` at ${testQuote.dailyPerArm}/arm/day` : ''
      }${!hasEnoughUsers ? ' (insufficient unique audience)' : ''}.`;
    }

    if (explicitTestDeadline !== null) {
      proposed.test_deadline = explicitTestDeadline;
      const startDate = testQuote.startDate ?? request.as_of;
      if (testQuote.requiredPerArm && testQuote.dailyPerArm && testQuote.reviewDays !== null) {
        const deliveryDays = Math.ceil(testQuote.requiredPerArm / testQuote.dailyPerArm);
        const totalDays = deliveryDays + testQuote.reviewDays;
        const resultDate = addDaysIso(startDate, totalDays);
        const enoughRoster =
          testQuote.availablePerArm === null || testQuote.availablePerArm >= testQuote.requiredPerArm;
        proposed.estimated_result_date = resultDate;
        proposed.fits_deadline = resultDate <= explicitTestDeadline && enoughRoster;
        proposed.timing_note = `Start ${startDate} + ${deliveryDays}d delivery + ${testQuote.reviewDays}d reporting = ${resultDate} (deadline ${explicitTestDeadline}).`;
      } else {
        proposed.fits_deadline = false;
        proposed.timing_note = `Test-result deadline is ${explicitTestDeadline}, but complete delivery/reporting capacity quote is missing by ${request.as_of}.`;
      }
    }

    comparisons_json.push(proposed);
  }

  // Grounded evidence_refs_json (only real source IDs visible on/before as_of)
  const evidence_refs_json: EvidenceRef[] = [
    {
      source_id: request.case_id,
      detail: `Budget $${totalBudget}, objective ${request.objective}, limit ${request.secondary_metric} ${operator} ${limitPct ?? 'N/A'}% as of ${request.as_of}.`,
    },
  ];
  const citedIds = new Set<string>([request.case_id]);

  for (const p of pairs) {
    if (p.ad.ad_source !== 'campaign') continue;
    for (const d of p.deliveries) {
      if (!citedIds.has(d.delivery_id)) {
        citedIds.add(d.delivery_id);
        evidence_refs_json.push({
          source_id: d.delivery_id,
          detail: `${p.ad.ad_id} in ${p.scope.scope_id} (${p.scope.region}) ran ${d.delivery_date}: $${d.spend_usd} spend, ${d.impressions} impr, ${d.clicks} clicks.`,
        });
      }
    }
    for (const r of p.outcomeReports.slice(0, 1)) {
      if (!citedIds.has(r.report_id)) {
        citedIds.add(r.report_id);
        evidence_refs_json.push({
          source_id: r.report_id,
          detail: `${p.ad.ad_id} in ${p.scope.scope_id}: ${r.count ?? 'pending'} ${r.event} (${p.outcomeStatus}).`,
        });
      }
    }
    for (const sr of p.secondaryReports.slice(0, 1)) {
      if (!citedIds.has(sr.report_id)) {
        citedIds.add(sr.report_id);
        evidence_refs_json.push({
          source_id: sr.report_id,
          detail: `${p.ad.ad_id} in ${p.scope.scope_id}: ${sr.metric} ${sr.numerator ?? 'pending'}/${sr.denominator ?? 0} (${p.secondaryStatus}).`,
        });
      }
    }
    if (p.appliedLimitId && p.appliedLimitReason && !citedIds.has(p.appliedLimitId)) {
      citedIds.add(p.appliedLimitId);
      evidence_refs_json.push({
        source_id: p.appliedLimitId,
        detail: p.appliedLimitReason,
      });
    }
  }

  for (const t of abTests) {
    if (!citedIds.has(t.comparison_id)) {
      citedIds.add(t.comparison_id);
      evidence_refs_json.push({
        source_id: t.comparison_id,
        detail: `Completed comparison across ${t.arms.length} arm(s) (${t.arms.flatMap((a) => a.delivery_ids).join(', ')}) reported ${t.reported_on}.`,
      });
    }
  }

  for (const rec of creative_recommendations_json) {
    if (rec.source_id && !citedIds.has(rec.source_id)) {
      citedIds.add(rec.source_id);
      evidence_refs_json.push({
        source_id: rec.source_id,
        detail: `Creative evidence for ${rec.ad_variant_id ?? 'new creative'} (${rec.reference ?? rec.element}).`,
      });
    }
  }

  for (const rd of referencedDeliveries) {
    if (!citedIds.has(rd.delivery_id)) {
      citedIds.add(rd.delivery_id);
      const rad = dataStore.adById.get(rd.ad_id);
      const rscope = dataStore.scopeById.get(rd.scope_id);
      evidence_refs_json.push({
        source_id: rd.delivery_id,
        detail: `Referenced extract ${rd.delivery_id} (${rad?.brand ?? rd.ad_id}, ${rad?.ad_source ?? 'unknown'}): $${rd.spend_usd} spend, ${rd.clicks} clicks${rscope ? ` in ${rscope.region}` : ''}.`,
      });
    }
  }

  if (testQuote.sourceId && !citedIds.has(testQuote.sourceId)) {
    citedIds.add(testQuote.sourceId);
    const lim = caseAdLimits.find((l) => l.limit_id === testQuote.sourceId);
    if (lim) {
      evidence_refs_json.push({
        source_id: lim.limit_id,
        detail: lim.reason,
      });
    }
  }

  trace.push({
    step: 3,
    action: 'Compile creative, comparison, and evidence records',
    tool: 'agentEngine.buildPlan',
    detail: `Built ${decision_metrics_json.length} eligible metric rows, ${creative_recommendations_json.length} creative recs, ${comparisons_json.length} comparisons, and ${evidence_refs_json.length} cited records.`,
  });

  const fundedSummary =
    allocations_json.length > 0
      ? allocations_json
          .map((a) => `${a.ad_variant_id} in ${a.scope.scope_id} ($${a.allocation_usd})`)
          .join(', ')
      : 'no eligible variants';
  const pendingCount = pairs.filter(
    (p) =>
      p.ad.ad_source === 'campaign' &&
      p.scope.eligible === 1 &&
      (p.secondaryStatus === 'pending' || p.outcomeStatus === 'pending')
  ).length;
  const failedLimitCount = pairs.filter(
    (p) => p.ad.ad_source === 'campaign' && p.scope.eligible === 1 && p.meetsSecondaryLimit === false
  ).length;

  const rationale =
    allocations_json.length > 0
      ? `Funded ${fundedSummary} ($${round2(totalBudget - unallocated_budget_usd)} allocated, $${unallocated_budget_usd} unallocated) based on settled ${request.as_of} metrics satisfying ${request.secondary_metric} ${operator} ${limitPct ?? 'N/A'}%. Excluded ${failedLimitCount} limit-failing and ${pendingCount} pending eligible placement(s).`
      : `Left full $${totalBudget} unallocated as of ${request.as_of}: no eligible campaign placement had both confirmed outcomes and a settled ${request.secondary_metric} passing ${operator} ${limitPct ?? 'N/A'}%.`;

  return {
    plan: {
      case_id: request.case_id,
      allocations_json,
      unallocated_budget_usd,
      decision_metrics_json,
      creative_recommendations_json,
      comparisons_json,
      evidence_refs_json,
      rationale,
    },
    dossier,
    trace,
  };
}
