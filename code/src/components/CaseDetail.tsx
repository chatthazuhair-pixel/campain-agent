import React, { useEffect, useState } from 'react';
import { ArrowLeft, CheckCircle2, AlertTriangle, XCircle, Play, RotateCcw } from 'lucide-react';
import type {
  AdRecord,
  CampaignBrief,
  CampaignPlan,
  CaseEvaluation,
  CaseScope,
  MarketingRequest,
  VideoSegmentMetric,
} from '../types/campaign';

interface PairView {
  ad: AdRecord;
  scope: CaseScope;
  spendUsd: number;
  impressions: number;
  clicks: number;
  videoStarts: number;
  qualifyingOutcomes: number;
  outcomeStatus: string;
  secondaryNumerator: number | null;
  secondaryDenominator: number | null;
  secondaryPct: number | null;
  secondaryStatus: string;
  meetsSecondaryLimit: boolean | null;
  primaryValue: number | null;
  primaryUnit: string;
  primaryName: string;
  effectiveCapUsd: number | null;
  appliedLimitReason: string | null;
  allocatable: boolean;
  rejectionReasons: string[];
}

interface MultimodalInspectionView {
  ad_id: string;
  media_path: string;
  media_sha256: string;
  model: string;
  status: 'verified' | 'unavailable';
  reason?: string;
  opening_scene?: string;
  on_screen_text?: string;
  product_visibility?: string;
  cta_framing?: string;
  visual_summary?: string;
  suggested_visual_edit?: string;
  analyzed_at: string;
}

interface MultimodalCapabilityView {
  mode: 'auto';
  apiKeyConfigured: boolean;
  sdkVersion: string;
  model: string;
  status: 'active' | 'unavailable';
  detail: string;
}

interface CaseApiResponse {
  dossier: {
    request: MarketingRequest;
    dataset: 'scored' | 'sample';
    brief: CampaignBrief | null;
    scopes: CaseScope[];
    ads: Array<AdRecord & { media_url: string | null; cachedInspection?: MultimodalInspectionView | null }>;
    pairs: PairView[];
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
        secondary_pct: number | null;
        secondary_status: string;
        assignment_method: string;
        changed_element: string;
        held_fixed: string;
      }>;
    }>;
    videoSegments: Array<VideoSegmentMetric & { ad_id: string; scope_id: string }>;
  };
  plan: CampaignPlan;
  evaluation: CaseEvaluation;
  workedReference: CampaignPlan | null;
  multimodalStatus?: MultimodalCapabilityView;
}

interface CaseDetailProps {
  caseId: string;
  onBack: () => void;
}

function formatMs(ms: number): string {
  const s = Math.floor(ms / 1000);
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

export const CaseDetail: React.FC<CaseDetailProps> = ({ caseId, onBack }) => {
  const [data, setData] = useState<CaseApiResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // What-if simulator state
  const [simBudget, setSimBudget] = useState('');
  const [simAsOf, setSimAsOf] = useState('');
  const [simLimit, setSimLimit] = useState('');
  const [simulating, setSimulating] = useState(false);
  const [inspectingMedia, setInspectingMedia] = useState(false);
  const [mediaNotice, setMediaNotice] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<'evidence' | 'creatives' | 'evaluation' | 'json'>('evidence');

  const fetchCase = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/cases/${encodeURIComponent(caseId)}`);
      if (!res.ok) throw new Error(`Failed to load ${caseId}`);
      const json: CaseApiResponse = await res.json();
      setData(json);
      setSimBudget(json.dossier.request.budget_usd);
      setSimAsOf(json.dossier.request.as_of);
      setSimLimit(json.dossier.request.secondary_limit_pct);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load case');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchCase();
  }, [caseId]);

  const handleSimulate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!data) return;
    setSimulating(true);
    try {
      const res = await fetch(`/api/cases/${encodeURIComponent(caseId)}/simulate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          budget_usd: simBudget !== '' ? Number(simBudget) : undefined,
          as_of: simAsOf || undefined,
          secondary_limit_pct: simLimit !== '' ? Number(simLimit) : undefined,
        }),
      });
      if (!res.ok) throw new Error('Simulation failed');
      const sim = await res.json();
      setData((prev) =>
        prev
          ? {
              ...prev,
              plan: sim.plan,
              evaluation: sim.evaluation,
              dossier: {
                ...prev.dossier,
                pairs: sim.pairs,
                request: {
                  ...prev.dossier.request,
                  budget_usd: simBudget,
                  as_of: simAsOf,
                  secondary_limit_pct: simLimit,
                },
              },
            }
          : null
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Simulation failed');
    } finally {
      setSimulating(false);
    }
  };

  const handleInspectMedia = async () => {
    if (!data) return;
    setInspectingMedia(true);
    setMediaNotice(null);
    try {
      const res = await fetch(`/api/cases/${encodeURIComponent(caseId)}/inspect-media`, {
        method: 'POST',
      });
      if (!res.ok) throw new Error('Media inspection request failed');
      const json = await res.json();
      const byAd = new Map<string, MultimodalInspectionView>();
      for (const item of json.inspections ?? []) {
        byAd.set(item.ad_id, item);
      }
      setData((prev) =>
        prev
          ? {
              ...prev,
              multimodalStatus: json.status,
              plan: json.plan ?? prev.plan,
              evaluation: json.evaluation ?? prev.evaluation,
              dossier: {
                ...prev.dossier,
                ads: prev.dossier.ads.map((ad) => ({
                  ...ad,
                  cachedInspection: byAd.get(ad.ad_id) ?? ad.cachedInspection ?? null,
                })),
              },
            }
          : null
      );
      setMediaNotice(json.status?.detail ?? 'Completed media inspection check.');
    } catch (err) {
      setMediaNotice(err instanceof Error ? err.message : 'Unable to inspect media');
    } finally {
      setInspectingMedia(false);
    }
  };

  if (loading) {
    return (
      <div className="space-y-4">
        <div className="h-8 w-48 bg-slate-200 animate-pulse" />
        <div className="h-40 w-full bg-slate-200 animate-pulse" />
        <div className="h-64 w-full bg-slate-200 animate-pulse" />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="border border-red-200 bg-white p-6">
        <p className="text-sm font-medium text-red-700">{error ?? 'Case not found'}</p>
        <button
          type="button"
          onClick={onBack}
          className="mt-3 inline-flex items-center gap-1.5 border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 cursor-pointer"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          <span>Back to requests</span>
        </button>
      </div>
    );
  }

  const { dossier, plan, evaluation, workedReference } = data;
  const req = dossier.request;
  const totalBudget = Number(req.budget_usd) || 0;
  const allocatedSum = Math.round(
    plan.allocations_json.reduce((a, x) => a + x.allocation_usd, 0) * 100
  ) / 100;

  return (
    <div className="space-y-6">
      {/* Header & Back */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-4">
        <div>
          <button
            type="button"
            onClick={onBack}
            className="mb-2 inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer whitespace-nowrap"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Back to requests</span>
          </button>
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 font-mono">
            <span className="font-semibold text-slate-900">{req.case_id}</span>
            <span aria-hidden="true">·</span>
            <span>{req.campaign_id}</span>
            <span aria-hidden="true">·</span>
            <span>Cutoff {req.as_of}</span>
            <span aria-hidden="true">·</span>
            <span>Deadline {req.decision_deadline}</span>
            <span aria-hidden="true">·</span>
            <span>{dossier.dataset === 'sample' ? 'Worked Sample' : 'Scored Request'}</span>
          </div>
          <h1 className="mt-1 text-xl font-semibold text-slate-900">
            {dossier.brief?.title ?? req.campaign_id}
          </h1>
        </div>

        <div className="flex items-center gap-3">
          <div className="border border-slate-200 bg-white px-3.5 py-2 text-right">
            <div className="text-xs text-slate-500">Evaluator Verdict</div>
            <div className="mt-0.5 flex items-center justify-end gap-1.5 text-sm font-semibold tabular-nums">
              {evaluation.verdict === 'PASS' ? (
                <CheckCircle2 className="h-4 w-4 text-emerald-600" />
              ) : evaluation.verdict === 'WARN' ? (
                <AlertTriangle className="h-4 w-4 text-amber-600" />
              ) : (
                <XCircle className="h-4 w-4 text-red-600" />
              )}
              <span
                className={
                  evaluation.verdict === 'PASS'
                    ? 'text-emerald-700'
                    : evaluation.verdict === 'WARN'
                      ? 'text-amber-700'
                      : 'text-red-700'
                }
              >
                {evaluation.verdict} ({evaluation.score_pct}%)
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Client Request & Budget Summary */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <div className="border border-slate-200 bg-white p-5 lg:col-span-2">
          <h2 className="text-sm font-semibold text-slate-900">Client Brief & Decision Prompt</h2>
          <p className="mt-2 text-sm leading-relaxed text-slate-700">{req.question}</p>
          <div className="mt-4 grid grid-cols-2 gap-4 border-t border-slate-100 pt-4 sm:grid-cols-4">
            <div>
              <div className="text-xs text-slate-500">Objective</div>
              <div className="mt-0.5 font-mono text-xs font-medium text-slate-900">{req.objective}</div>
            </div>
            <div>
              <div className="text-xs text-slate-500">Qualifying Event</div>
              <div className="mt-0.5 font-mono text-xs font-medium text-slate-900 truncate" title={req.success_event}>
                {req.success_event}
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500">Secondary Guardrail</div>
              <div className="mt-0.5 font-mono text-xs font-medium text-slate-900">
                {req.secondary_metric} {req.secondary_operator} {req.secondary_limit_pct}%
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500">Budget Reconciliation</div>
              <div className="mt-0.5 font-mono text-xs font-medium text-slate-900 tabular-nums">
                ${allocatedSum} / ${totalBudget} (${plan.unallocated_budget_usd} left)
              </div>
            </div>
          </div>
        </div>

        {/* What-If Simulator */}
        <form onSubmit={handleSimulate} className="border border-slate-200 bg-white p-5">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900">What-If Policy Simulator</h2>
            <button
              type="button"
              onClick={fetchCase}
              className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-slate-900 cursor-pointer"
            >
              <RotateCcw className="h-3 w-3" />
              <span>Reset</span>
            </button>
          </div>
          <div className="mt-3 space-y-3">
            <div>
              <label className="block text-xs text-slate-600">Budget (USD)</label>
              <input
                type="number"
                step="1"
                value={simBudget}
                onChange={(e) => setSimBudget(e.target.value)}
                className="mt-1 w-full border border-slate-300 px-2.5 py-1.5 font-mono text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-600">Cutoff Date (as_of)</label>
              <input
                type="date"
                value={simAsOf}
                onChange={(e) => setSimAsOf(e.target.value)}
                className="mt-1 w-full border border-slate-300 px-2.5 py-1.5 font-mono text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-600">
                Secondary Limit ({req.secondary_operator} %)
              </label>
              <input
                type="number"
                step="0.5"
                value={simLimit}
                onChange={(e) => setSimLimit(e.target.value)}
                className="mt-1 w-full border border-slate-300 px-2.5 py-1.5 font-mono text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
              />
            </div>
            <button
              type="submit"
              disabled={simulating}
              className="inline-flex w-full items-center justify-center gap-1.5 bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
            >
              <Play className="h-3.5 w-3.5" />
              <span>{simulating ? 'Recalculating...' : 'Recompute Plan'}</span>
            </button>
          </div>
        </form>
      </div>

      {/* Recommended Allocations & Rationale */}
      <div className="border border-slate-200 bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-900">Recommended Budget Allocation</h2>
          <span className="font-mono text-xs text-slate-500 tabular-nums">
            {plan.allocations_json.length} funded placement(s) · ${plan.unallocated_budget_usd} unallocated
          </span>
        </div>
        <p className="mt-2 text-sm text-slate-700 leading-relaxed">{plan.rationale}</p>

        {plan.allocations_json.length > 0 ? (
          <div className="mt-4 overflow-x-auto border-t border-slate-100 pt-3">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-2 pr-4 font-medium">Ad Variant</th>
                  <th className="py-2 pr-4 font-medium">Scope</th>
                  <th className="py-2 pr-4 font-medium">Market & Audience</th>
                  <th className="py-2 pr-4 font-medium text-right">Allocation</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {plan.allocations_json.map((alloc) => {
                  const scope = dossier.scopes.find((s) => s.scope_id === alloc.scope.scope_id);
                  return (
                    <tr key={`${alloc.ad_variant_id}-${alloc.scope.scope_id}`}>
                      <td className="py-2.5 pr-4 font-mono font-medium text-slate-900">
                        {alloc.ad_variant_id}
                      </td>
                      <td className="py-2.5 pr-4 font-mono text-slate-700">{alloc.scope.scope_id}</td>
                      <td className="py-2.5 pr-4 text-slate-600">
                        {scope ? `${scope.region} (${scope.country}) · ${scope.channel} · ${scope.audience}` : '—'}
                      </td>
                      <td className="py-2.5 pr-4 text-right font-mono font-semibold text-slate-900 tabular-nums">
                        ${alloc.allocation_usd.toFixed(2)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="mt-4 border-t border-slate-100 pt-3 text-xs text-slate-500">
            No placements qualified under the current cutoff and guardrail constraints; entire ${totalBudget} remains unallocated.
          </div>
        )}
      </div>

      {/* Tabbed Inspection Area */}
      <div className="border border-slate-200 bg-white">
        <div className="flex flex-wrap items-center gap-1 border-b border-slate-200 bg-slate-50 p-1.5">
          {(
            [
              ['evidence', `Evidence Matrix (${dossier.pairs.length})`],
              ['creatives', `Creatives & A/B Tests (${dossier.ads.length})`],
              ['evaluation', `Evaluator Audit (${evaluation.checks.length})`],
              ['json', 'Output Contract JSON'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setActiveTab(key)}
              className={`px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                activeTab === key
                  ? 'bg-white text-slate-900 border border-slate-200'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="p-5">
          {activeTab === 'evidence' && (
            <div className="space-y-6">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-500">
                      <th className="py-2 pr-3 font-medium">Ad</th>
                      <th className="py-2 pr-3 font-medium">Scope</th>
                      <th className="py-2 pr-3 font-medium">Eligible</th>
                      <th className="py-2 pr-3 font-medium text-right">Spend</th>
                      <th className="py-2 pr-3 font-medium text-right">Outcomes</th>
                      <th className="py-2 pr-3 font-medium text-right">Primary</th>
                      <th className="py-2 pr-3 font-medium text-right">Secondary</th>
                      <th className="py-2 pr-3 font-medium text-right">Cap</th>
                      <th className="py-2 font-medium">Status / Reason</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {dossier.pairs.map((p) => (
                      <tr key={`${p.ad.ad_id}-${p.scope.scope_id}`} className="hover:bg-slate-50">
                        <td className="py-2.5 pr-3 font-mono font-medium text-slate-900">
                          {p.ad.ad_id}
                          <div className="text-[11px] font-sans font-normal text-slate-500">
                            {p.ad.ad_source} · {p.ad.brand}
                          </div>
                        </td>
                        <td className="py-2.5 pr-3">
                          <div className="font-mono text-slate-800">{p.scope.scope_id}</div>
                          <div className="text-[11px] text-slate-500">
                            {p.scope.region} · {p.scope.channel}
                          </div>
                        </td>
                        <td className="py-2.5 pr-3 font-mono text-slate-700">
                          {p.scope.eligible === 1 ? 'Yes' : 'No'}
                        </td>
                        <td className="py-2.5 pr-3 text-right font-mono tabular-nums text-slate-800">
                          ${p.spendUsd.toFixed(2)}
                        </td>
                        <td className="py-2.5 pr-3 text-right font-mono tabular-nums text-slate-800">
                          {p.outcomeStatus === 'confirmed' ? p.qualifyingOutcomes : p.outcomeStatus}
                        </td>
                        <td className="py-2.5 pr-3 text-right font-mono tabular-nums text-slate-900">
                          {p.primaryValue !== null
                            ? p.primaryUnit === 'USD'
                              ? `$${p.primaryValue}`
                              : p.primaryValue
                            : p.outcomeStatus}
                        </td>
                        <td className="py-2.5 pr-3 text-right font-mono tabular-nums">
                          {p.secondaryPct !== null ? (
                            <span
                              className={
                                p.meetsSecondaryLimit ? 'text-emerald-700 font-medium' : 'text-red-700 font-medium'
                              }
                            >
                              {p.secondaryPct}%
                            </span>
                          ) : (
                            <span className="text-amber-700">{p.secondaryStatus}</span>
                          )}
                        </td>
                        <td className="py-2.5 pr-3 text-right font-mono tabular-nums text-slate-700">
                          {p.effectiveCapUsd !== null ? `$${p.effectiveCapUsd}` : '—'}
                        </td>
                        <td className="py-2.5 text-xs">
                          {p.allocatable ? (
                            <span className="font-medium text-emerald-700">Qualified</span>
                          ) : (
                            <span className="text-slate-600">{p.rejectionReasons[0]}</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {plan.evidence_refs_json.length > 0 && (
                <div className="border-t border-slate-200 pt-4">
                  <h3 className="text-xs font-semibold text-slate-900">Cited Evidence Records</h3>
                  <ul className="mt-2 grid grid-cols-1 gap-2 md:grid-cols-2">
                    {plan.evidence_refs_json.map((ref, idx) => (
                      <li key={`${ref.source_id}-${idx}`} className="border border-slate-200 p-2.5 text-xs">
                        <span className="font-mono font-medium text-slate-900">{ref.source_id}</span>
                        <span className="mx-1.5 text-slate-400">·</span>
                        <span className="text-slate-700">{ref.detail}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}

          {activeTab === 'creatives' && (
            <div className="space-y-6">
              {/* Multimodal Capability Banner */}
              <div className="flex flex-wrap items-center justify-between gap-3 border border-slate-200 bg-slate-50 px-4 py-3 text-xs">
                <div className="space-y-0.5">
                  <div className="font-mono font-semibold text-slate-900">
                    Multimodal Inspection (auto):{' '}
                    <span
                      className={
                        dossier && data.multimodalStatus?.status === 'active'
                          ? 'text-emerald-700'
                          : 'text-amber-700'
                      }
                    >
                      {data.multimodalStatus?.status ?? 'unavailable'}
                    </span>{' '}
                    · {data.multimodalStatus?.model ?? 'gemini-4-hydrogen'}
                  </div>
                  <div className="text-slate-600">
                    {mediaNotice ?? data.multimodalStatus?.detail ?? 'Static copy, CTA, language alignment, and video_segment_metrics telemetry always verified deterministically.'}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleInspectMedia}
                  disabled={inspectingMedia}
                  className="border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-100 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {inspectingMedia ? 'Inspecting Assets...' : 'Run Media Inspection'}
                </button>
              </div>

              {/* Ad Creatives Grid */}
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                {dossier.ads.map((ad) => {
                  const isVideo = ad.media_url?.endsWith('.mp4');
                  const segs = dossier.videoSegments.filter((s) => s.ad_id === ad.ad_id);
                  const insp = ad.cachedInspection;
                  return (
                    <div key={ad.ad_id} className="border border-slate-200 p-4 space-y-3">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-mono font-semibold text-slate-900">
                          {ad.ad_id} · {ad.brand}
                        </span>
                        <span className="text-slate-500">
                          {ad.ad_source === 'campaign' ? 'Client Ad' : 'Peer Benchmark'} · CTA: {ad.cta}
                        </span>
                      </div>

                      {ad.media_url && (
                        <div className="aspect-video w-full overflow-hidden border border-slate-200 bg-slate-950">
                          {isVideo ? (
                            <video
                              src={ad.media_url}
                              controls
                              preload="metadata"
                              className="h-full w-full object-contain"
                            />
                          ) : (
                            <img
                              src={ad.media_url}
                              alt={`${ad.brand} creative ${ad.ad_id}`}
                              referrerPolicy="no-referrer"
                              className="h-full w-full object-cover"
                            />
                          )}
                        </div>
                      )}

                      <p className="text-xs leading-relaxed text-slate-700">{ad.ad_copy}</p>

                      {insp && (
                        <div className="border-t border-slate-100 pt-2 text-[11px] space-y-1">
                          <div className="font-mono font-medium text-slate-800">
                            Visual Inspection ({insp.model}):{' '}
                            <span className={insp.status === 'verified' ? 'text-emerald-700' : 'text-amber-700'}>
                              {insp.status}
                            </span>
                          </div>
                          {insp.status === 'verified' ? (
                            <div className="text-slate-600 space-y-0.5">
                              {insp.opening_scene && <div>Opening: {insp.opening_scene}</div>}
                              {insp.on_screen_text && <div>Text: {insp.on_screen_text}</div>}
                              {insp.visual_summary && <div>Summary: {insp.visual_summary}</div>}
                            </div>
                          ) : (
                            insp.reason && <div className="text-slate-500">{insp.reason}</div>
                          )}
                        </div>
                      )}

                      {segs.length > 0 && (
                        <div className="border-t border-slate-100 pt-2">
                          <div className="text-[11px] font-medium text-slate-600 mb-1">
                            Video Segment Telemetry ({segs.length} segments)
                          </div>
                          <div className="space-y-1">
                            {segs.map((s) => (
                              <div
                                key={s.segment_report_id}
                                className="flex items-center justify-between font-mono text-[11px] text-slate-700 tabular-nums"
                              >
                                <span>
                                  {formatMs(s.segment_start_ms)}–{formatMs(s.segment_end_ms)} ({s.segment_report_id})
                                </span>
                                <span>
                                  {s.playbacks_at_start}→{s.playbacks_at_end} plays · {s.cta_clicks} CTA clicks
                                </span>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* Comparisons & Creative Recommendations */}
              {plan.comparisons_json.length > 0 && (
                <div className="border-t border-slate-200 pt-4 space-y-3">
                  <h3 className="text-xs font-semibold text-slate-900">A/B Comparisons & Proposed Tests</h3>
                  {plan.comparisons_json.map((c, idx) => (
                    <div key={idx} className="border border-slate-200 p-3 text-xs space-y-1">
                      <div className="font-mono font-medium text-slate-900">
                        {c.status.toUpperCase()} {c.comparison_id ? `· ${c.comparison_id}` : ''} · Arms:{' '}
                        {c.arms.join(' vs ')}
                        {c.delivery_ids && c.delivery_ids.length > 0 ? ` · Deliveries: ${c.delivery_ids.join(', ')}` : ''}
                      </div>
                      <div className="text-slate-600">
                        Varied: {c.varied.join(', ')} · Held fixed: {c.held_fixed.join(', ')}
                      </div>
                      <div className="text-slate-800">{c.finding ?? c.decision_rule}</div>
                      {(c.estimated_cost_usd !== undefined || c.fits_deadline !== undefined || c.sample_size_note) && (
                        <div className="pt-1 font-mono text-[11px] text-slate-700 space-y-0.5 tabular-nums">
                          {c.estimated_cost_usd !== undefined && (
                            <div>
                              Test Cost: ${c.estimated_cost_usd} · Available Unallocated: ${c.available_for_test_usd ?? 0} ·{' '}
                              <span className={c.fits_budget ? 'text-emerald-700 font-semibold' : 'text-red-700 font-semibold'}>
                                {c.fits_budget ? 'Fits Budget' : 'Exceeds Budget'}
                              </span>
                            </div>
                          )}
                          {c.fits_deadline !== undefined && (
                            <div>
                              Deadline Feasibility:{' '}
                              <span className={c.fits_deadline ? 'text-emerald-700 font-semibold' : 'text-red-700 font-semibold'}>
                                {c.fits_deadline ? 'Fits Deadline' : 'Misses Deadline'}
                              </span>
                              {c.timing_note ? ` · ${c.timing_note}` : ''}
                            </div>
                          )}
                          {c.sample_size_note && <div>Sample Size: {c.sample_size_note}</div>}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {plan.creative_recommendations_json.length > 0 && (
                <div className="border-t border-slate-200 pt-4 space-y-2">
                  <h3 className="text-xs font-semibold text-slate-900">Creative Recommendations</h3>
                  {plan.creative_recommendations_json.map((rec, idx) => (
                    <div key={idx} className="border border-slate-200 p-3 text-xs">
                      <div className="font-mono font-medium text-slate-900">
                        {rec.ad_variant_id ?? 'New Creative'} · {rec.element}{' '}
                        {rec.reference ? `(${rec.reference})` : ''}
                        {rec.source_id ? ` · ${rec.source_id}` : ''}
                        {rec.multimodal_status ? ` · multimodal: ${rec.multimodal_status}` : ''}
                      </div>
                      <p className="mt-1 text-slate-800">{rec.proposed_change}</p>
                      {rec.reason && <p className="mt-1 text-slate-500">{rec.reason}</p>}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {activeTab === 'evaluation' && (
            <div className="space-y-4">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-500">
                      <th className="py-2 pr-4 font-medium">Pillar</th>
                      <th className="py-2 pr-4 font-medium">Check</th>
                      <th className="py-2 pr-4 font-medium">Status</th>
                      <th className="py-2 font-medium">Detail</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {evaluation.checks.map((chk) => (
                      <tr key={chk.name}>
                        <td className="py-2.5 pr-4 font-medium text-slate-700">{chk.pillar}</td>
                        <td className="py-2.5 pr-4 font-medium text-slate-900">{chk.name}</td>
                        <td className="py-2.5 pr-4 font-mono">
                          <span className={chk.passed ? 'text-emerald-700 font-semibold' : 'text-red-700 font-semibold'}>
                            {chk.passed ? 'PASS' : 'FAIL'}
                          </span>
                        </td>
                        <td className="py-2.5 text-slate-600">{chk.detail}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {workedReference && (
                <div className="border-t border-slate-200 pt-4">
                  <h3 className="text-xs font-semibold text-slate-900">
                    Worked Sample Reference Comparison (sample_output.csv)
                  </h3>
                  <div className="mt-2 grid grid-cols-1 gap-4 md:grid-cols-2 text-xs">
                    <div className="border border-slate-200 p-3">
                      <div className="font-medium text-slate-900 mb-1">Live Agent Plan</div>
                      <div className="font-mono text-slate-700">
                        Allocations: {JSON.stringify(plan.allocations_json)}
                      </div>
                      <div className="mt-1 font-mono text-slate-700">
                        Unallocated: ${plan.unallocated_budget_usd}
                      </div>
                      <p className="mt-2 text-slate-600">{plan.rationale}</p>
                    </div>
                    <div className="border border-slate-200 p-3 bg-slate-50">
                      <div className="font-medium text-slate-900 mb-1">Dataset Worked Sample</div>
                      <div className="font-mono text-slate-700">
                        Allocations: {JSON.stringify(workedReference.allocations_json)}
                      </div>
                      <div className="mt-1 font-mono text-slate-700">
                        Unallocated: ${workedReference.unallocated_budget_usd}
                      </div>
                      <p className="mt-2 text-slate-600">{workedReference.rationale}</p>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {activeTab === 'json' && (
            <pre className="max-h-[480px] overflow-auto border border-slate-200 bg-slate-950 p-4 text-xs text-slate-100">
              {JSON.stringify(plan, null, 2)}
            </pre>
          )}
        </div>
      </div>
    </div>
  );
};
