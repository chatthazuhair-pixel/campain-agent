# Campaign Allocation Agent & Independent Evaluator

Node.js 22 + TypeScript solution for the HackerRank Orchestrate December 2026 challenge (*Are the Campaigns Working?*).

## Prerequisites

- **Node.js 22+** (uses built-in `node:sqlite` `DatabaseSync` to read the supplied `.sqlite` tables directly with zero native C++ compilation)
- **npm 10+**

## Dataset Resolution

The solution keeps the supplied dataset out of `code/` and `code.zip`. At runtime, `server/dataStore.ts` resolves the dataset directory in this order:

1. `DATASET_DIR` environment variable (if set)
2. `../dataset` relative to `code/` (official checkout layout containing `*.sqlite`, `marketing_requests.csv`, `campaign_briefs/`, `media/`)
3. `..` relative to `code/` (flattened repository layout where dataset files reside at the repository root)

## Setup & Reproduction Commands

From inside `code/`:

```bash
npm install
npm run lint
npm run build
npm test
```

### Generate Root `output.csv`, Evaluation Reports, and Scored Traces

```bash
npm run run:batch
```

This single command invokes `cli.ts` (`server/batchRunner.ts`) to:
- Execute all 500 scored requests in `marketing_requests.csv` strictly honoring each request's `as_of` cutoff.
- Run the independent evaluator across all 500 plans.
- Validate the generated CSV schema, row count (500 unique scored `case_id`s), LF endings, compact JSON arrays, and budget reconciliation.
- Write `../output.csv` (at repository root), `evaluation/evaluation.md`, `evaluation/usage_report.md`, and `evaluation/traces/scored_traces.jsonl`.

### Start Web Workbench & API (Port 3000)

```bash
npm run dev
```

Or trigger batch execution through the HTTP API:

```bash
curl -X POST http://127.0.0.1:3000/api/run-batch
```

## Architecture & Methodology

- **Comparisons (`server/agentEngine.ts`)**: Evaluates `ab_tests.sqlite` records with `reported_on <= as_of`, pools multi-delivery A/B arms by `(comparison_id, arm_id)` when assignment rules permit, separates varied vs. held-fixed dimensions, and parses signed `ad_limits` test quotes (`fits_budget`, sample capacity, and `fits_deadline` strictly when an explicit test-result deadline is requested).
- **Creative Analysis (`server/creativeAnalyzer.ts`)**: Applies deterministic static copy, CTA, language alignment, `ad_limits` placement clearance, and `video_segment_metrics` inspection. Multimodal image/video analysis uses `auto` configuration (`@google/genai` + `gemini-4-hydrogen`): when `GEMINI_API_KEY` is configured and verified, asset findings are cached by `(ad_id, sha256)` and logged in `evaluation/usage_report.md`; when unavailable, multimodal inspection is explicitly marked `unavailable` with `0` API calls and no fabricated visual observations.
- **Independent Evaluator (`server/evaluator.ts`)**: Queries raw `dataStore` tables independently (decoupled from `agentEngine`), recomputes spend/primary/secondary/guardrail metrics, validates every cited `source_id` and `as_of` cutoff, verifies A/B arm arithmetic and creative timestamps, checks eligibility and caps, and runs counterfactual allocation efficiency checks (`server/evaluator.test.ts` includes mutation tests).
- **Reproducibility & Nondeterminism**: With `GEMINI_API_KEY` unset (offline deterministic mode), every metric, allocation, comparison, evaluation verdict, and `output.csv` output is 100% deterministic with `$0.000000` model cost. When Gemini multimodal inspection is active, responses are cached by asset SHA-256 to stabilize repeated runs.
