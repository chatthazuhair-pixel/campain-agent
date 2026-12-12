import React, { useEffect, useState } from 'react';
import {
  BarChart3,
  Briefcase,
  Download,
  Play,
  Search,
  ChevronRight,
  Menu,
  X,
} from 'lucide-react';
import { CaseDetail } from './components/CaseDetail';
import { CampaignsView, type CampaignListItem } from './components/CampaignsView';

interface OverviewResponse {
  totalCampaigns: number;
  totalScoredRequests: number;
  totalSampleRequests: number;
  totalAds: number;
  totalDeliveries: number;
  totalAbTests: number;
  totalBudgetUsd: number;
  totalAllocatedUsd: number;
  evaluationSummary: {
    passCount: number;
    warnCount: number;
    failCount: number;
    passRatePct: number;
    generatedAt: string;
  };
}

interface RequestRowItem {
  case_id: string;
  campaign_id: string;
  campaignTitle: string;
  question: string;
  as_of: string;
  decision_deadline: string;
  budget_usd: string;
  objective: string;
  secondary_metric: string;
  secondary_operator: string;
  secondary_limit_pct: string;
  allocatedUsd: number;
  unallocatedUsd: number;
  verdict: 'PASS' | 'WARN' | 'FAIL';
  scorePct: number;
}

export default function App() {
  const [view, setView] = useState<'requests' | 'campaigns'>('requests');
  const [selectedCaseId, setSelectedCaseId] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);

  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [campaigns, setCampaigns] = useState<CampaignListItem[]>([]);
  const [requests, setRequests] = useState<RequestRowItem[]>([]);
  const [totalRequests, setTotalRequests] = useState(0);
  const [loading, setLoading] = useState(true);

  // Filters
  const [dataset, setDataset] = useState<'scored' | 'sample'>('scored');
  const [campaignFilter, setCampaignFilter] = useState('');
  const [objectiveFilter, setObjectiveFilter] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [pageOffset, setPageOffset] = useState(0);
  const pageSize = 50;

  // Batch run state
  const [runningBatch, setRunningBatch] = useState(false);
  const [batchMessage, setBatchMessage] = useState<string | null>(null);

  const loadOverviewAndCampaigns = async () => {
    try {
      const [ovRes, campRes] = await Promise.all([
        fetch('/api/overview'),
        fetch('/api/campaigns'),
      ]);
      if (ovRes.ok) setOverview(await ovRes.json());
      if (campRes.ok) {
        const data = await campRes.json();
        setCampaigns(data.campaigns ?? []);
      }
    } catch {
      // handled gracefully via empty states
    }
  };

  const loadRequests = async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({
        dataset,
        limit: String(pageSize),
        offset: String(pageOffset),
      });
      if (campaignFilter) params.set('campaign_id', campaignFilter);
      if (objectiveFilter) params.set('objective', objectiveFilter);
      if (searchQuery.trim()) params.set('q', searchQuery.trim());

      const res = await fetch(`/api/requests?${params.toString()}`);
      if (res.ok) {
        const data = await res.json();
        setRequests(data.items ?? []);
        setTotalRequests(data.total ?? 0);
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadOverviewAndCampaigns();
  }, []);

  useEffect(() => {
    loadRequests();
  }, [dataset, campaignFilter, objectiveFilter, searchQuery, pageOffset]);

  const handleRunBatch = async () => {
    setRunningBatch(true);
    setBatchMessage(null);
    try {
      const res = await fetch('/api/run-batch', { method: 'POST' });
      const data = await res.json();
      if (res.ok) {
        setBatchMessage(
          `Generated output.csv (${data.count} rows) and evaluation.md (${data.passCount} PASS, ${data.warnCount} WARN, ${data.failCount} FAIL).`
        );
        await loadOverviewAndCampaigns();
        await loadRequests();
      }
    } finally {
      setRunningBatch(false);
    }
  };

  const handleSelectCampaign = (campaignId: string) => {
    setCampaignFilter(campaignId);
    setPageOffset(0);
    setSelectedCaseId(null);
    setView('requests');
  };

  const breadcrumb = selectedCaseId
    ? `Requests / ${selectedCaseId}`
    : view === 'campaigns'
      ? 'Client Campaigns'
      : dataset === 'sample'
        ? 'Requests / Worked Samples'
        : 'Requests / Scored Queue';

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-slate-900 flex">
      {/* Mobile Sidebar Backdrop */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-30 bg-slate-900/40 lg:hidden"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      {/* Left Sidebar (260px) */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 w-[260px] shrink-0 border-r border-slate-200 bg-white flex flex-col justify-between transition-transform duration-150 lg:static lg:translate-x-0 ${
          sidebarOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div>
          <div className="flex items-center justify-between border-b border-slate-200 px-5 h-14">
            <button
              type="button"
              onClick={() => {
                setSelectedCaseId(null);
                setView('requests');
                setSidebarOpen(false);
              }}
              className="font-display text-sm font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0 cursor-pointer"
            >
              Campaign Workbench
            </button>
            <button
              type="button"
              onClick={() => setSidebarOpen(false)}
              className="lg:hidden text-slate-500 hover:text-slate-900 cursor-pointer"
              aria-label="Close navigation"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <nav className="p-3 space-y-1">
            <button
              type="button"
              onClick={() => {
                setSelectedCaseId(null);
                setView('requests');
                setSidebarOpen(false);
              }}
              className={`flex w-full items-center gap-2.5 px-3 py-2 text-xs font-medium transition-colors cursor-pointer ${
                view === 'requests' && !selectedCaseId
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-700 hover:bg-slate-100'
              }`}
            >
              <BarChart3 className="h-4 w-4 shrink-0" />
              <span className="whitespace-nowrap">Budget Requests</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setSelectedCaseId(null);
                setView('campaigns');
                setSidebarOpen(false);
              }}
              className={`flex w-full items-center gap-2.5 px-3 py-2 text-xs font-medium transition-colors cursor-pointer ${
                view === 'campaigns' && !selectedCaseId
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-700 hover:bg-slate-100'
              }`}
            >
              <Briefcase className="h-4 w-4 shrink-0" />
              <span className="whitespace-nowrap">Campaign Briefs (30)</span>
            </button>
          </nav>

          {overview && (
            <div className="mx-3 mt-4 border-t border-slate-200 pt-4 space-y-3 text-xs">
              <div className="px-1 font-medium text-slate-500">Dataset Inventory</div>
              <div className="space-y-2 px-1 font-mono tabular-nums text-slate-700">
                <div className="flex justify-between">
                  <span>Scored requests</span>
                  <span className="font-medium text-slate-900">{overview.totalScoredRequests}</span>
                </div>
                <div className="flex justify-between">
                  <span>Worked samples</span>
                  <span className="font-medium text-slate-900">{overview.totalSampleRequests}</span>
                </div>
                <div className="flex justify-between">
                  <span>Ad variants</span>
                  <span className="font-medium text-slate-900">{overview.totalAds}</span>
                </div>
                <div className="flex justify-between">
                  <span>Delivery rows</span>
                  <span className="font-medium text-slate-900">{overview.totalDeliveries}</span>
                </div>
                <div className="flex justify-between">
                  <span>A/B comparisons</span>
                  <span className="font-medium text-slate-900">{overview.totalAbTests}</span>
                </div>
              </div>
            </div>
          )}
        </div>

        <div className="border-t border-slate-200 p-4 text-xs text-slate-500">
          <div>Agency Budget Planner</div>
          <div className="mt-0.5 text-[11px] text-slate-400">
            Cutoff-enforced deterministic allocation
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Bar */}
        <header className="sticky top-0 z-20 flex h-14 items-center justify-between gap-4 border-b border-slate-200 bg-white px-4 sm:px-6">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setSidebarOpen(true)}
              className="lg:hidden text-slate-600 hover:text-slate-900 cursor-pointer"
              aria-label="Open navigation"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="truncate text-xs font-medium text-slate-600">{breadcrumb}</div>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={handleRunBatch}
              disabled={runningBatch}
              className="inline-flex items-center gap-1.5 border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Play className="h-3.5 w-3.5" />
              <span>{runningBatch ? 'Running 500 Cases...' : 'Run Full Batch'}</span>
            </button>

            <a
              href="/api/export/output.csv"
              className="inline-flex items-center gap-1.5 bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800 whitespace-nowrap shrink-0"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Export CSV</span>
            </a>
          </div>
        </header>

        {/* Main Viewport */}
        <main className="flex-1 p-4 sm:p-6 max-w-[1440px] w-full mx-auto">
          {batchMessage && (
            <div className="mb-5 flex items-center justify-between border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs text-emerald-900">
              <span>{batchMessage}</span>
              <button
                type="button"
                onClick={() => setBatchMessage(null)}
                className="text-emerald-700 hover:text-emerald-950 font-medium cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          )}

          {selectedCaseId ? (
            <CaseDetail caseId={selectedCaseId} onBack={() => setSelectedCaseId(null)} />
          ) : view === 'campaigns' ? (
            <CampaignsView campaigns={campaigns} onSelectCampaign={handleSelectCampaign} />
          ) : (
            <div className="space-y-6">
              {/* Top 4-column KPI strip */}
              {overview && (
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                  <div className="border border-slate-200 bg-white p-4">
                    <div className="text-xs text-slate-500">Client Campaigns</div>
                    <div className="mt-1 font-mono text-2xl font-semibold text-slate-900 tabular-nums">
                      {overview.totalCampaigns}
                    </div>
                    <div className="mt-1 text-xs text-slate-500 tabular-nums">
                      {overview.totalScoredRequests} scored decision requests
                    </div>
                  </div>

                  <div className="border border-slate-200 bg-white p-4">
                    <div className="text-xs text-slate-500">Total Remaining Budget</div>
                    <div className="mt-1 font-mono text-2xl font-semibold text-slate-900 tabular-nums">
                      ${overview.totalBudgetUsd.toLocaleString()}
                    </div>
                    <div className="mt-1 text-xs text-slate-500 tabular-nums">
                      Across all 500 agency reviews
                    </div>
                  </div>

                  <div className="border border-slate-200 bg-white p-4">
                    <div className="text-xs text-slate-500">Qualified Spend Allocated</div>
                    <div className="mt-1 font-mono text-2xl font-semibold text-slate-900 tabular-nums">
                      ${overview.totalAllocatedUsd.toLocaleString()}
                    </div>
                    <div className="mt-1 text-xs text-slate-500 tabular-nums">
                      $
                      {Math.round((overview.totalBudgetUsd - overview.totalAllocatedUsd) * 100) / 100}{' '}
                      held unallocated
                    </div>
                  </div>

                  <div className="border border-slate-200 bg-white p-4">
                    <div className="text-xs text-slate-500">Evaluator Pass Rate</div>
                    <div className="mt-1 font-mono text-2xl font-semibold text-emerald-700 tabular-nums">
                      {overview.evaluationSummary.passRatePct}%
                    </div>
                    <div className="mt-1 text-xs text-slate-500 tabular-nums">
                      {overview.evaluationSummary.passCount} PASS · {overview.evaluationSummary.warnCount} WARN ·{' '}
                      {overview.evaluationSummary.failCount} FAIL
                    </div>
                  </div>
                </div>
              )}

              {/* Filter Toolbar */}
              <div className="flex flex-wrap items-center justify-between gap-3 border border-slate-200 bg-white p-3">
                <div className="flex items-center gap-1 bg-slate-100 p-1">
                  <button
                    type="button"
                    onClick={() => {
                      setDataset('scored');
                      setPageOffset(0);
                    }}
                    className={`px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                      dataset === 'scored'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Scored Requests (500)
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setDataset('sample');
                      setPageOffset(0);
                    }}
                    className={`px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                      dataset === 'sample'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Worked Samples (37)
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-2.5 flex-1 justify-end">
                  <div className="relative min-w-[200px] max-w-xs flex-1">
                    <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-400" />
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => {
                        setSearchQuery(e.target.value);
                        setPageOffset(0);
                      }}
                      placeholder="Search case ID, brand, or question..."
                      className="w-full border border-slate-300 bg-white py-1.5 pl-8 pr-3 text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
                    />
                  </div>

                  <select
                    value={campaignFilter}
                    onChange={(e) => {
                      setCampaignFilter(e.target.value);
                      setPageOffset(0);
                    }}
                    className="border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800 focus:border-slate-900 focus:outline-none"
                  >
                    <option value="">All 30 campaigns</option>
                    {campaigns.map((c) => (
                      <option key={c.campaign_id} value={c.campaign_id}>
                        {c.campaign_id} · {c.slug}
                      </option>
                    ))}
                  </select>

                  <select
                    value={objectiveFilter}
                    onChange={(e) => {
                      setObjectiveFilter(e.target.value);
                      setPageOffset(0);
                    }}
                    className="border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800 focus:border-slate-900 focus:outline-none"
                  >
                    <option value="">All objectives</option>
                    <option value="cost_per_outcome">cost_per_outcome</option>
                    <option value="max_confirmed_outcomes">max_confirmed_outcomes</option>
                    <option value="net_value">net_value</option>
                  </select>
                </div>
              </div>

              {/* High-Density Requests Table */}
              <div className="border border-slate-200 bg-white">
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                        <th className="py-2.5 pl-4 pr-3 font-medium">Case ID</th>
                        <th className="py-2.5 px-3 font-medium">Campaign</th>
                        <th className="py-2.5 px-3 font-medium">Cutoff</th>
                        <th className="py-2.5 px-3 font-medium">Objective</th>
                        <th className="py-2.5 px-3 font-medium text-right">Budget</th>
                        <th className="py-2.5 px-3 font-medium text-right">Allocated</th>
                        <th className="py-2.5 px-3 font-medium">Verdict</th>
                        <th className="py-2.5 pl-3 pr-4 font-medium text-right">Inspect</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {loading ? (
                        Array.from({ length: 8 }).map((_, i) => (
                          <tr key={i} className="h-10">
                            <td colSpan={8} className="px-4 py-2">
                              <div className="h-4 w-full bg-slate-100 animate-pulse" />
                            </td>
                          </tr>
                        ))
                      ) : requests.length === 0 ? (
                        <tr>
                          <td colSpan={8} className="px-4 py-10 text-center text-slate-500">
                            No marketing requests match the active filters.
                          </td>
                        </tr>
                      ) : (
                        requests.map((r) => (
                          <tr
                            key={r.case_id}
                            onClick={() => setSelectedCaseId(r.case_id)}
                            className="h-10 hover:bg-slate-50 cursor-pointer transition-colors"
                          >
                            <td className="py-2 pl-4 pr-3 font-mono font-medium text-slate-900 whitespace-nowrap">
                              {r.case_id}
                            </td>
                            <td className="py-2 px-3">
                              <div className="font-medium text-slate-900 truncate max-w-[260px]">
                                {r.campaignTitle}
                              </div>
                              <div className="text-[11px] font-mono text-slate-500">
                                {r.campaign_id}
                              </div>
                            </td>
                            <td className="py-2 px-3 font-mono text-slate-600 tabular-nums whitespace-nowrap">
                              {r.as_of}
                            </td>
                            <td className="py-2 px-3 font-mono text-slate-700 whitespace-nowrap">
                              {r.objective}
                            </td>
                            <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-800 whitespace-nowrap">
                              ${Number(r.budget_usd).toFixed(0)}
                            </td>
                            <td className="py-2 px-3 text-right font-mono font-medium tabular-nums text-slate-900 whitespace-nowrap">
                              ${r.allocatedUsd.toFixed(0)}
                            </td>
                            <td className="py-2 px-3 font-mono whitespace-nowrap">
                              <span
                                className={
                                  r.verdict === 'PASS'
                                    ? 'text-emerald-700 font-semibold'
                                    : r.verdict === 'WARN'
                                      ? 'text-amber-700 font-semibold'
                                      : 'text-red-700 font-semibold'
                                }
                              >
                                {r.verdict}
                              </span>
                            </td>
                            <td className="py-2 pl-3 pr-4 text-right">
                              <span className="inline-flex items-center gap-1 text-slate-600 hover:text-slate-900">
                                <span>Open</span>
                                <ChevronRight className="h-3.5 w-3.5" />
                              </span>
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>

                {/* Pagination */}
                <div className="flex items-center justify-between border-t border-slate-200 px-4 py-2.5 text-xs text-slate-600">
                  <span className="font-mono tabular-nums">
                    Showing {totalRequests === 0 ? 0 : pageOffset + 1}–
                    {Math.min(pageOffset + pageSize, totalRequests)} of {totalRequests}
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={pageOffset === 0}
                      onClick={() => setPageOffset(Math.max(0, pageOffset - pageSize))}
                      className="border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
                    >
                      Previous
                    </button>
                    <button
                      type="button"
                      disabled={pageOffset + pageSize >= totalRequests}
                      onClick={() => setPageOffset(pageOffset + pageSize)}
                      className="border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
                    >
                      Next
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
