import React from 'react';
import { ArrowRight, FileText } from 'lucide-react';

export interface CampaignListItem {
  campaign_id: string;
  slug: string;
  title: string;
  markdown: string;
  scoredRequestCount: number;
  adCount: number;
  peerAdCount: number;
  previewMedia: string | null;
}

interface CampaignsViewProps {
  campaigns: CampaignListItem[];
  onSelectCampaign: (campaignId: string) => void;
}

export const CampaignsView: React.FC<CampaignsViewProps> = ({ campaigns, onSelectCampaign }) => {
  return (
    <div className="space-y-6">
      <div className="flex items-end justify-between border-b border-slate-200 pb-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
            Client Campaign Briefs
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            30 client campaigns with creative inventories, qualifying outcome definitions, and budget rules.
          </p>
        </div>
        <span className="text-xs font-mono text-slate-500 tabular-nums">
          {campaigns.length} briefs indexed
        </span>
      </div>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
        {campaigns.map((c) => {
          const isVideo = c.previewMedia?.endsWith('.mp4');
          const excerpt =
            c.markdown
              .split('\n')
              .find((l) => l.trim().length > 25 && !l.startsWith('#') && !l.startsWith('-')) ??
            'Campaign brief and success criteria.';
          return (
            <div
              key={c.campaign_id}
              className="flex flex-col justify-between border border-slate-200 bg-white transition-colors hover:border-slate-300"
            >
              <div>
                <div className="aspect-video w-full overflow-hidden border-b border-slate-200 bg-slate-100">
                  {c.previewMedia ? (
                    isVideo ? (
                      <video
                        src={c.previewMedia}
                        className="h-full w-full object-cover"
                        muted
                        playsInline
                        preload="metadata"
                      />
                    ) : (
                      <img
                        src={c.previewMedia}
                        alt={c.title}
                        referrerPolicy="no-referrer"
                        className="h-full w-full object-cover"
                      />
                    )
                  ) : (
                    <div className="flex h-full w-full items-center justify-center text-slate-400">
                      <FileText className="h-6 w-6" />
                    </div>
                  )}
                </div>

                <div className="p-4">
                  <div className="flex items-center gap-2 text-xs text-slate-500 font-mono">
                    <span>{c.campaign_id}</span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">{c.scoredRequestCount} requests</span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">{c.adCount} ads</span>
                  </div>
                  <h2 className="mt-1.5 text-base font-semibold text-slate-900 leading-snug">
                    {c.title}
                  </h2>
                  <p className="mt-2 line-clamp-2 text-sm text-slate-600 leading-relaxed">
                    {excerpt}
                  </p>
                </div>
              </div>

              <div className="border-t border-slate-100 px-4 py-3">
                <button
                  type="button"
                  onClick={() => onSelectCampaign(c.campaign_id)}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-900 hover:text-slate-600 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <span>Inspect campaign requests</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
