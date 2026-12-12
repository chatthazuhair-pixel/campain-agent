import fs from 'node:fs';
import path from 'node:path';

export interface ModelUsageRecord {
  timestamp: string;
  provider: string;
  model: string;
  caseId: string | null;
  adId: string | null;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
  cached: boolean;
}

// Conservative published-style reference rates per 1M tokens for Gemini Flash-class models
// (Only applied to actual non-cached API calls; 0 when no API calls are made)
const MODEL_RATES_PER_1M: Record<string, { input: number; output: number }> = {
  'gemini-4-hydrogen': { input: 0.15, output: 0.6 },
};

export function estimateCostUsd(model: string, inputTokens: number, outputTokens: number): number {
  const rate = MODEL_RATES_PER_1M[model] ?? { input: 0.15, output: 0.6 };
  return (inputTokens / 1_000_000) * rate.input + (outputTokens / 1_000_000) * rate.output;
}

class UsageTracker {
  private records: ModelUsageRecord[] = [];
  private runStartedAt: string = new Date().toISOString();

  resetRun(): void {
    this.records = [];
    this.runStartedAt = new Date().toISOString();
  }

  recordCall(entry: Omit<ModelUsageRecord, 'timestamp' | 'estimatedCostUsd'>): void {
    const cost = entry.cached
      ? 0
      : estimateCostUsd(entry.model, entry.inputTokens, entry.outputTokens);
    this.records.push({
      ...entry,
      timestamp: new Date().toISOString(),
      estimatedCostUsd: cost,
    });
  }

  getSummary(requestCount: number) {
    const liveCalls = this.records.filter((r) => !r.cached);
    const cachedHits = this.records.filter((r) => r.cached).length;
    const byModel = new Map<
      string,
      {
        provider: string;
        model: string;
        calls: number;
        inputTokens: number;
        outputTokens: number;
        totalTokens: number;
        estimatedCostUsd: number;
      }
    >();

    for (const r of liveCalls) {
      const key = `${r.provider}::${r.model}`;
      const cur = byModel.get(key) ?? {
        provider: r.provider,
        model: r.model,
        calls: 0,
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        estimatedCostUsd: 0,
      };
      cur.calls += 1;
      cur.inputTokens += r.inputTokens;
      cur.outputTokens += r.outputTokens;
      cur.totalTokens += r.totalTokens;
      cur.estimatedCostUsd += r.estimatedCostUsd;
      byModel.set(key, cur);
    }

    const totalCalls = liveCalls.length;
    const totalInputTokens = liveCalls.reduce((a, r) => a + r.inputTokens, 0);
    const totalOutputTokens = liveCalls.reduce((a, r) => a + r.outputTokens, 0);
    const totalTokens = liveCalls.reduce((a, r) => a + r.totalTokens, 0);
    const totalCostUsd = liveCalls.reduce((a, r) => a + r.estimatedCostUsd, 0);
    const denom = Math.max(1, requestCount);

    return {
      runStartedAt: this.runStartedAt,
      requestCount,
      totalCalls,
      cachedHits,
      totalInputTokens,
      totalOutputTokens,
      totalTokens,
      avgTokensPerRequest: Math.round((totalTokens / denom) * 100) / 100,
      totalCostUsd: Math.round(totalCostUsd * 1_000_000) / 1_000_000,
      avgCostPerRequestUsd: Math.round((totalCostUsd / denom) * 1_000_000) / 1_000_000,
      models: [...byModel.values()],
    };
  }

  renderMarkdown(
    requestCount: number,
    multimodalModeStatus: string
  ): string {
    const s = this.getSummary(requestCount);
    const lines: string[] = [
      '# Token Usage and Cost Report',
      '',
      `- **Run Timestamp**: ${s.runStartedAt}`,
      `- **Scored Requests in Run**: ${s.requestCount}`,
      `- **Multimodal Engine Status**: ${multimodalModeStatus}`,
      `- **Total Live Model Calls**: ${s.totalCalls} (Cache hits: ${s.cachedHits})`,
      `- **Total Input Tokens**: ${s.totalInputTokens}`,
      `- **Total Output Tokens**: ${s.totalOutputTokens}`,
      `- **Total Tokens**: ${s.totalTokens}`,
      `- **Average Tokens per Request**: ${s.avgTokensPerRequest}`,
      `- **Estimated Total Cost (USD)**: $${s.totalCostUsd.toFixed(6)}`,
      `- **Estimated Cost per Request (USD)**: $${s.avgCostPerRequestUsd.toFixed(6)}`,
      '',
      '## Per-Model Breakdown',
      '',
    ];

    if (s.models.length === 0) {
      lines.push(
        'No external LLM calls were executed during this run (`0` live model calls, `0` tokens, `$0.000000` cost).'
      );
      lines.push(
        'All allocations, metric evaluations, cutoff filtering, and static creative/video-segment checks ran deterministically.'
      );
    } else {
      lines.push('| Provider | Model | Calls | Input Tokens | Output Tokens | Total Tokens | Estimated Cost (USD) |');
      lines.push('| --- | --- | ---: | ---: | ---: | ---: | ---: |');
      for (const m of s.models) {
        lines.push(
          `| ${m.provider} | ${m.model} | ${m.calls} | ${m.inputTokens} | ${m.outputTokens} | ${m.totalTokens} | $${m.estimatedCostUsd.toFixed(6)} |`
        );
      }
    }

    lines.push('');
    return lines.join('\n');
  }

  writeReport(codeDir: string, requestCount: number, multimodalModeStatus: string): string {
    const evalDir = path.join(codeDir, 'evaluation');
    fs.mkdirSync(evalDir, { recursive: true });
    const outPath = path.join(evalDir, 'usage_report.md');
    fs.writeFileSync(outPath, this.renderMarkdown(requestCount, multimodalModeStatus), 'utf-8');
    return outPath;
  }
}

export const usageTracker = new UsageTracker();
