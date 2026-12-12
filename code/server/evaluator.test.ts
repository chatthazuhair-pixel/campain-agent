import assert from 'node:assert/strict';
import { dataStore } from './dataStore.js';
import { generatePlanForCase } from './agentEngine.js';
import { evaluatePlan } from './evaluator.js';
import type { CampaignPlan } from '../src/types/campaign.js';

function clonePlan(plan: CampaignPlan): CampaignPlan {
  return JSON.parse(JSON.stringify(plan)) as CampaignPlan;
}

function runMutationTests(): void {
  const base01 = generatePlanForCase('case_01');
  assert(base01, 'case_01 must exist');
  assert.equal(evaluatePlan(base01.plan).verdict, 'PASS', 'baseline case_01 should PASS');

  // 1. Fabricated evidence citation
  {
    const mutated = clonePlan(base01.plan);
    mutated.evidence_refs_json.push({ source_id: 'fake-report_9999', detail: 'Fabricated evidence' });
    const res = evaluatePlan(mutated);
    assert.equal(res.verdict, 'FAIL', 'Must FAIL on fabricated source_id');
    assert(
      res.checks.some((c) => c.name === 'Cutoff & Citation Integrity' && !c.passed),
      'Cutoff & Citation Integrity must fail on fabricated source_id'
    );
  }

  // 2. Future evidence citation (reported_on > as_of)
  {
    const asOf = base01.dossier.request.as_of;
    const futureOutcome = dataStore.outcomes.find((o) => o.reported_on > asOf);
    assert(futureOutcome, 'Need at least one outcome reported after case_01 as_of');
    const mutated = clonePlan(base01.plan);
    mutated.evidence_refs_json.push({ source_id: futureOutcome.report_id, detail: 'Leaked future record' });
    const res = evaluatePlan(mutated);
    assert.equal(res.verdict, 'FAIL', 'Must FAIL on future citation');
    assert(
      res.checks.some((c) => c.name === 'Cutoff & Citation Integrity' && !c.passed),
      'Cutoff & Citation Integrity must fail on future citation'
    );
  }

  // 3. Corrupted primary metric in decision_metrics_json
  {
    const mutated = clonePlan(base01.plan);
    assert(mutated.decision_metrics_json.length > 0);
    mutated.decision_metrics_json[0].primary.value = 999.99;
    const res = evaluatePlan(mutated);
    assert.equal(res.verdict, 'FAIL', 'Must FAIL on wrong decision_metrics_json primary value');
    assert(
      res.checks.some((c) => c.name === 'Independent Metric Recomputation' && !c.passed),
      'Independent Metric Recomputation must catch wrong CPA/metric'
    );
  }

  // 4. Budget reconciliation mismatch
  {
    const mutated = clonePlan(base01.plan);
    mutated.unallocated_budget_usd += 50;
    const res = evaluatePlan(mutated);
    assert.equal(res.verdict, 'FAIL', 'Must FAIL on budget reconciliation mismatch');
    assert(
      res.checks.some((c) => c.name === 'Budget Reconciliation' && !c.passed),
      'Budget Reconciliation must catch mismatch'
    );
  }

  // 5. Invalid peer ad / ineligible scope in allocations_json
  {
    const peerCase = generatePlanForCase('case_68');
    assert(peerCase, 'case_68 must exist');
    const peerAd = peerCase.dossier.ads.find((a) => a.ad_source === 'peer');
    assert(peerAd, 'case_68 has a peer ad');
    const mutated = clonePlan(peerCase.plan);
    if (mutated.allocations_json.length > 0) {
      mutated.allocations_json[0].ad_variant_id = peerAd.ad_id;
    }
    const res = evaluatePlan(mutated);
    assert.equal(res.verdict, 'FAIL', 'Must FAIL if peer ad is funded');
    assert(
      res.checks.some((c) => c.name === 'Eligibility, Guardrails & Caps' && !c.passed),
      'Eligibility check must reject peer ad allocation'
    );
  }

  // 6. Invalid A/B comparison arm outcomes & false fits_budget
  {
    const c50 = generatePlanForCase('case_50');
    assert(c50, 'case_50 must exist');
    const mutated = clonePlan(c50.plan);
    const prop = mutated.comparisons_json.find((c) => c.status === 'proposed');
    assert(prop && prop.fits_budget === true, 'case_50 has proposed test with fits_budget=true');
    prop.fits_budget = false;
    const res = evaluatePlan(mutated);
    assert.equal(res.verdict, 'FAIL', 'Must FAIL on wrong fits_budget');
    assert(
      res.checks.some((c) => c.name === 'Comparison & Test Feasibility Audit' && !c.passed),
      'Comparison audit must catch wrong fits_budget'
    );
  }

  // 7. Unrequested fits_deadline on a case without a test-result deadline
  {
    const mutated = clonePlan(base01.plan);
    const prop = mutated.comparisons_json.find((c) => c.status === 'proposed');
    assert(prop, 'case_01 has proposed comparison');
    prop.fits_deadline = true;
    const res = evaluatePlan(mutated);
    assert.equal(res.verdict, 'FAIL', 'Must FAIL if fits_deadline is emitted without test-result deadline');
  }

  // 8. Fabricated video timestamp & ungrounded multimodal_status='verified'
  {
    const mutated = clonePlan(base01.plan);
    assert(mutated.creative_recommendations_json.length > 0);
    mutated.creative_recommendations_json[0].reference = '09:59–10:15';
    mutated.creative_recommendations_json[0].multimodal_status = 'verified';
    const res = evaluatePlan(mutated);
    assert.equal(res.verdict, 'FAIL', 'Must FAIL on fabricated timestamp or unverified multimodal claim');
    assert(
      res.checks.some((c) => c.name === 'Creative Recommendation Grounding' && !c.passed),
      'Creative Recommendation Grounding must catch timestamp/multimodal lies'
    );
  }

  // 9. Counterfactual suboptimal allocation (leaving qualified budget unallocated)
  {
    const mutated = clonePlan(base01.plan);
    assert(mutated.allocations_json.length > 0);
    mutated.allocations_json[0].allocation_usd = Math.max(
      1,
      mutated.allocations_json[0].allocation_usd - 10
    );
    mutated.unallocated_budget_usd += 10;
    const res = evaluatePlan(mutated);
    assert.equal(res.verdict, 'FAIL', 'Must FAIL when leaving qualified budget under-allocated');
    assert(
      res.checks.some((c) => c.name === 'Counterfactual Allocation Efficiency' && !c.passed),
      'Counterfactual check must catch under-allocation'
    );
  }

  // 10. Full baseline sanity across all 500 scored cases and 37 samples
  let scoredPass = 0;
  for (const r of dataStore.scoredRequests) {
    const out = generatePlanForCase(r.case_id);
    assert(out, `Plan missing for ${r.case_id}`);
    const ev = evaluatePlan(out.plan);
    if (ev.verdict === 'PASS') scoredPass++;
  }
  assert.equal(scoredPass, 500, `Expected 500/500 PASS, got ${scoredPass}`);

  console.log('All 9 mutation tests + 500/500 full-dataset independent evaluator assertions PASSED.');
}

runMutationTests();
