export interface MarketingRequest {
  case_id: string;
  campaign_id: string;
  question: string;
  as_of: string;
  decision_deadline: string;
  budget_usd: string;
  objective: 'cost_per_outcome' | 'max_confirmed_outcomes' | 'net_value' | string;
  success_event: string;
  outcome_value_usd: string;
  incentive_cost_usd: string;
  secondary_metric: string;
  secondary_operator: string;
  secondary_limit_pct: string;
}

export interface CampaignBrief {
  campaign_id: string;
  slug: string;
  title: string;
  markdown: string;
}

export interface CaseScope {
  scope_id: string;
  case_id: string;
  country: string;
  region: string;
  audience: string;
  platform: string;
  channel: string;
  device: string;
  os: string;
  language: string;
  age_band: string;
  eligible: number;
  max_spend_usd: number | null;
}

export interface AdRecord {
  ad_id: string;
  campaign_id: string;
  ad_copy: string;
  cta: string;
  media_path: string | null;
  ad_source: 'campaign' | 'peer' | string;
  brand: string;
}

export interface DeliveryRecord {
  delivery_id: string;
  scope_id: string;
  delivery_date: string;
  impressions: number;
  clicks: number;
  interactions: number;
  video_starts: number;
  spend_usd: number;
  ad_id: string;
}

export interface OutcomeReport {
  report_id: string;
  delivery_id: string;
  event: string;
  stage: 'funnel' | 'outcome' | string;
  count: number | null;
  reported_on: string;
  settles_on: string | null;
  measurement_definition: string | null;
}

export interface SecondaryReport {
  report_id: string;
  delivery_id: string;
  metric: string;
  numerator: number | null;
  denominator: number | null;
  window_days: number;
  reported_on: string;
  settles_on: string | null;
}

export interface AdLimit {
  limit_id: string;
  scope_id: string;
  ad_id: string;
  max_spend_usd: number | null;
  remaining_capacity: number | null;
  effective_on: string;
  reported_on: string;
  reason: string;
}

export interface AbTestRow {
  comparison_id: string;
  arm_id: string;
  delivery_id: string;
  assignment_method: string;
  changed_element: string;
  held_fixed: string;
  reported_on: string;
}

export interface VideoSegmentMetric {
  segment_report_id: string;
  delivery_id: string;
  segment_start_ms: number;
  segment_end_ms: number;
  playbacks_at_start: number;
  playbacks_at_end: number;
  cta_clicks: number;
  reported_on: string;
}

export interface AllocationEntry {
  ad_variant_id: string;
  scope: { scope_id: string };
  allocation_usd: number;
}

export type MetricStatus = 'confirmed' | 'pending' | 'unavailable' | 'partial_window' | 'projected';

export interface DecisionMetricEntry {
  ad_variant_id: string;
  scope: { scope_id: string };
  spend_usd?: number;
  qualifying_outcomes?: number;
  projected_outcomes?: number;
  block_budget_usd?: number;
  primary: {
    name: string;
    value: number | null;
    unit: string;
    status: MetricStatus;
  };
  secondary: {
    name: string;
    value: number | null;
    unit: string;
    status: MetricStatus;
    operator: string;
    limit: number | null;
    meets_limit: boolean | null;
  };
}

export interface CreativeRecommendation {
  ad_variant_id: string | null;
  element: string;
  proposed_change: string;
  reference?: string;
  reason?: string;
  source_id?: string;
  multimodal_status?: 'verified' | 'unavailable';
}

export interface ComparisonEntry {
  status: 'analyzed' | 'proposed';
  comparison_id: string | null;
  arms: string[];
  varied: string[];
  held_fixed: string[];
  delivery_ids?: string[];
  finding?: string;
  decision_rule?: string;
  estimated_cost_usd?: number;
  available_for_test_usd?: number;
  fits_budget?: boolean;
  fits_deadline?: boolean;
  estimated_result_date?: string;
  test_deadline?: string;
  timing_note?: string;
  sample_size_note?: string;
}

export interface EvidenceRef {
  source_id: string;
  detail: string;
}

export interface AgentTraceStep {
  step: number;
  action: string;
  tool: string;
  detail: string;
}

export interface CampaignPlan {
  case_id: string;
  allocations_json: AllocationEntry[];
  unallocated_budget_usd: number;
  decision_metrics_json: DecisionMetricEntry[];
  creative_recommendations_json: CreativeRecommendation[];
  comparisons_json: ComparisonEntry[];
  evidence_refs_json: EvidenceRef[];
  rationale: string;
}

export interface EvalCheckResult {
  pillar: 'Evidence' | 'Reasoning' | 'Decision';
  name: string;
  passed: boolean;
  detail: string;
}

export interface CaseEvaluation {
  case_id: string;
  verdict: 'PASS' | 'WARN' | 'FAIL';
  score_pct: number;
  checks: EvalCheckResult[];
}
