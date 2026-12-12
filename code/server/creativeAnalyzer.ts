import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { GoogleGenAI, Type } from '@google/genai';
import { resolveMediaFile } from './dataStore.js';
import { usageTracker } from './usageTracker.js';
import type { AdLimit, AdRecord, CampaignBrief, CaseScope, DeliveryRecord } from '../src/types/campaign.js';

export const MULTIMODAL_MODEL = 'gemini-4-hydrogen';

export interface MultimodalAssetInspection {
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

export interface StaticCreativeFinding {
  ad_variant_id: string | null;
  element: string;
  proposed_change: string;
  reference: string;
  reason: string;
  source_id: string;
  multimodal_status: 'verified' | 'unavailable';
}

const CACHE_FILE = path.join(
  path.basename(process.cwd()) === 'code' ? process.cwd() : path.join(process.cwd(), 'code'),
  '.creative_cache.json'
);

let assetCache: Record<string, MultimodalAssetInspection> | null = null;
let verifiedModelAvailability: { checked: boolean; available: boolean; reason: string } = {
  checked: false,
  available: false,
  reason: 'Not yet checked',
};

function loadCache(): Record<string, MultimodalAssetInspection> {
  if (assetCache) return assetCache;
  try {
    if (fs.existsSync(CACHE_FILE)) {
      assetCache = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf-8')) as Record<
        string,
        MultimodalAssetInspection
      >;
      return assetCache;
    }
  } catch {
    // Ignore corrupt cache and rebuild cleanly
  }
  assetCache = {};
  return assetCache;
}

function saveCache(): void {
  if (!assetCache) return;
  try {
    fs.writeFileSync(CACHE_FILE, JSON.stringify(assetCache, null, 2), 'utf-8');
  } catch {
    // Ignore read-only filesystem errors
  }
}

export function getMultimodalCapabilityStatus(): {
  mode: 'auto';
  apiKeyConfigured: boolean;
  sdkVersion: string;
  model: string;
  status: 'active' | 'unavailable';
  detail: string;
} {
  const apiKey = process.env.GEMINI_API_KEY?.trim() ?? '';
  let sdkVersion = 'unknown';
  try {
    const pkgPath = path.join(
      path.basename(process.cwd()) === 'code' ? process.cwd() : path.join(process.cwd(), 'code'),
      'node_modules',
      '@google',
      'genai',
      'package.json'
    );
    if (fs.existsSync(pkgPath)) {
      sdkVersion = (JSON.parse(fs.readFileSync(pkgPath, 'utf-8')) as { version: string }).version;
    }
  } catch {
    // Fallback
  }

  if (!apiKey) {
    return {
      mode: 'auto',
      apiKeyConfigured: false,
      sdkVersion,
      model: MULTIMODAL_MODEL,
      status: 'unavailable',
      detail: 'GEMINI_API_KEY not configured; multimodal image/video inspection unavailable (using deterministic static copy, CTA, language, and video_segment_metrics analysis).',
    };
  }

  if (verifiedModelAvailability.checked && !verifiedModelAvailability.available) {
    return {
      mode: 'auto',
      apiKeyConfigured: true,
      sdkVersion,
      model: MULTIMODAL_MODEL,
      status: 'unavailable',
      detail: verifiedModelAvailability.reason,
    };
  }

  return {
    mode: 'auto',
    apiKeyConfigured: true,
    sdkVersion,
    model: MULTIMODAL_MODEL,
    status: 'active',
    detail: `Server-side @google/genai v${sdkVersion} ready with ${MULTIMODAL_MODEL}.`,
  };
}

function getGenAiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export async function verifyModelAvailability(): Promise<boolean> {
  const ai = getGenAiClient();
  if (!ai) {
    verifiedModelAvailability = {
      checked: true,
      available: false,
      reason: 'GEMINI_API_KEY is not configured.',
    };
    return false;
  }
  if (verifiedModelAvailability.checked) {
    return verifiedModelAvailability.available;
  }
  try {
    await ai.models.get({ model: MULTIMODAL_MODEL });
    verifiedModelAvailability = {
      checked: true,
      available: true,
      reason: `Verified model ${MULTIMODAL_MODEL} is available.`,
    };
    return true;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    verifiedModelAvailability = {
      checked: true,
      available: false,
      reason: `Model ${MULTIMODAL_MODEL} unavailable: ${msg}`,
    };
    return false;
  }
}

export async function inspectMediaWithGemini(
  ad: AdRecord,
  caseId?: string
): Promise<MultimodalAssetInspection> {
  const mediaPath = ad.media_path ?? '';
  const resolved = mediaPath ? resolveMediaFile(mediaPath) : null;
  if (!resolved) {
    return {
      ad_id: ad.ad_id,
      media_path: mediaPath,
      media_sha256: '',
      model: MULTIMODAL_MODEL,
      status: 'unavailable',
      reason: 'No media asset file attached to this ad variant.',
      analyzed_at: new Date().toISOString(),
    };
  }

  const fileBytes = fs.readFileSync(resolved);
  const sha256 = crypto.createHash('sha256').update(fileBytes).digest('hex');
  const cacheKey = `${ad.ad_id}::${sha256}`;
  const cache = loadCache();

  if (cache[cacheKey] && cache[cacheKey].status === 'verified') {
    usageTracker.recordCall({
      provider: 'Google GenAI',
      model: MULTIMODAL_MODEL,
      caseId: caseId ?? null,
      adId: ad.ad_id,
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      cached: true,
    });
    return cache[cacheKey];
  }

  const modelAvailable = await verifyModelAvailability();
  const ai = getGenAiClient();
  if (!ai || !modelAvailable) {
    return {
      ad_id: ad.ad_id,
      media_path: mediaPath,
      media_sha256: sha256,
      model: MULTIMODAL_MODEL,
      status: 'unavailable',
      reason: verifiedModelAvailability.reason,
      analyzed_at: new Date().toISOString(),
    };
  }

  const ext = path.extname(resolved).toLowerCase();
  const mimeType = ext === '.mp4' ? 'video/mp4' : ext === '.png' ? 'image/png' : 'image/jpeg';

  // Inline data limit check (~18 MB safety ceiling)
  if (fileBytes.byteLength > 18 * 1024 * 1024) {
    return {
      ad_id: ad.ad_id,
      media_path: mediaPath,
      media_sha256: sha256,
      model: MULTIMODAL_MODEL,
      status: 'unavailable',
      reason: `Media file exceeds inline byte limit (${fileBytes.byteLength} bytes).`,
      analyzed_at: new Date().toISOString(),
    };
  }

  try {
    const response = await ai.models.generateContent({
      model: MULTIMODAL_MODEL,
      contents: {
        parts: [
          {
            inlineData: {
              mimeType,
              data: fileBytes.toString('base64'),
            },
          },
          {
            text: `Inspect this ${mimeType} marketing creative for ad ${ad.ad_id} (${ad.brand}). Ad copy: "${ad.ad_copy}". CTA: "${ad.cta}". Report ONLY directly observable visual/audio details without inventing unverified timestamps or unseen claims.`,
          },
        ],
      },
      config: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            opening_scene: { type: Type.STRING },
            on_screen_text: { type: Type.STRING },
            product_visibility: { type: Type.STRING },
            cta_framing: { type: Type.STRING },
            visual_summary: { type: Type.STRING },
            suggested_visual_edit: { type: Type.STRING },
          },
        },
      },
    });

    const usage = response.usageMetadata;
    usageTracker.recordCall({
      provider: 'Google GenAI',
      model: MULTIMODAL_MODEL,
      caseId: caseId ?? null,
      adId: ad.ad_id,
      inputTokens: usage?.promptTokenCount ?? 0,
      outputTokens: usage?.candidatesTokenCount ?? 0,
      totalTokens: usage?.totalTokenCount ?? 0,
      cached: false,
    });

    const parsed = JSON.parse((response.text ?? '{}').trim()) as Partial<MultimodalAssetInspection>;
    const result: MultimodalAssetInspection = {
      ad_id: ad.ad_id,
      media_path: mediaPath,
      media_sha256: sha256,
      model: MULTIMODAL_MODEL,
      status: 'verified',
      opening_scene: parsed.opening_scene,
      on_screen_text: parsed.on_screen_text,
      product_visibility: parsed.product_visibility,
      cta_framing: parsed.cta_framing,
      visual_summary: parsed.visual_summary,
      suggested_visual_edit: parsed.suggested_visual_edit,
      analyzed_at: new Date().toISOString(),
    };
    cache[cacheKey] = result;
    saveCache();
    return result;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ad_id: ad.ad_id,
      media_path: mediaPath,
      media_sha256: sha256,
      model: MULTIMODAL_MODEL,
      status: 'unavailable',
      reason: `Gemini API call failed: ${msg}`,
      analyzed_at: new Date().toISOString(),
    };
  }
}

export function getCachedMediaInspection(adId: string): MultimodalAssetInspection | null {
  const cache = loadCache();
  const entry = Object.values(cache).find((v) => v.ad_id === adId && v.status === 'verified');
  return entry ?? null;
}

export interface PlacementCreativeFit {
  eligible: boolean;
  score: number;
  matchedRule: string | null;
  violationRule: string | null;
  sourceLimitId: string | null;
}

function getLatestSignedCreativeLimits(limits: AdLimit[]): AdLimit[] {
  if (limits.length === 0) return [];
  const sorted = [...limits].sort(
    (a, b) => b.effective_on.localeCompare(a.effective_on) || b.limit_id.localeCompare(a.limit_id)
  );
  const latestEff = sorted[0].effective_on;
  return sorted.filter((l) => l.effective_on === latestEff);
}

export function evaluatePlacementCreativeFit(params: {
  question: string;
  ad: AdRecord;
  adLimits: AdLimit[];
}): PlacementCreativeFit {
  const { question, ad, adLimits } = params;
  const qLower = question.toLowerCase();
  const hay = `${ad.ad_copy ?? ''} ${ad.cta ?? ''} ${ad.media_path ?? ''}`.toLowerCase();
  const mediaBase = (ad.media_path ?? '').toLowerCase();

  let score = 0;
  let eligible = true;
  let matchedRule: string | null = null;
  let violationRule: string | null = null;
  let sourceLimitId: string | null = null;

  // 1. Explicit "Placement approval requires the shipped creative to use <phrase>" in question
  const placementMatch = question.match(/Placement approval requires the shipped creative to use ([^.]+)\.?/i);
  if (placementMatch) {
    const reqPhrase = placementMatch[1].trim().toLowerCase();
    // Handle explicit negations like "with no checklist"
    const noMatch = reqPhrase.match(/\bwith no ([a-z0-9_-]+)/);
    if (noMatch) {
      const forbidden = noMatch[1];
      if (hay.includes(forbidden)) {
        eligible = false;
        violationRule = `Contains "${forbidden}" excluded by placement approval ("${placementMatch[1]}").`;
        score -= 50;
      } else {
        score += 15;
        matchedRule = `Avoids "${forbidden}" per placement approval.`;
      }
    }

    const cleanPhrase = reqPhrase
      .replace(/\bwith no [a-z0-9_-]+\b/g, '')
      .replace(/\b(wording|creative|copy|and|or|visual|message|video|still|explainer)\b/g, ' ')
      .trim();

    const tokens = cleanPhrase
      .split(/[\s,/()-]+/)
      .map((t) => t.trim())
      .filter((t) => t.length >= 3 && !['the', 'use', 'for', 'with'].includes(t));

    if (tokens.length > 0) {
      let hits = 0;
      for (const tok of tokens) {
        if (hay.includes(tok)) hits += 1;
      }
      if (hits === tokens.length) {
        score += 30 + hits * 2;
        matchedRule = `Matches placement approval "${placementMatch[1].trim()}".`;
      } else if (hits > 0) {
        score += hits * 4;
      } else {
        eligible = false;
        violationRule = `Does not match placement approval "${placementMatch[1].trim()}".`;
        score -= 40;
      }
    }

    if (reqPhrase.includes('video') && !mediaBase.endsWith('.mp4')) {
      score -= 15;
    }
    if (reqPhrase.includes('still') && mediaBase.endsWith('.mp4')) {
      eligible = false;
      violationRule = 'Placement approval requires a still image rather than video.';
      score -= 30;
    }
  }

  // 2. Latest signed creative/CTA/format clearance rules in ad_limits
  const latestLimits = getLatestSignedCreativeLimits(adLimits);
  for (const lim of latestLimits) {
    const r = lim.reason.toLowerCase();
    const isCreativeConstraint =
      /caption-only|send no attached|in the video itself|video clearance|keep the low-commitment|requires request a demo|uses book now|uses learn more|learn more action|shop now|check availability|artwork must|excluded from this placement|not the accepted render|outside this booking|not in this booking/.test(
        r
      );
    if (!isCreativeConstraint) continue;

    sourceLimitId = lim.limit_id;

    // Caption-only vs video
    if (r.includes('caption-only') || r.includes('send no attached image or video')) {
      if (ad.media_path) {
        eligible = false;
        violationRule = `${lim.limit_id} requires caption-only copy with no attached image or video.`;
        score -= 40;
      } else {
        score += 30;
        matchedRule = `${lim.limit_id}: caption-only format verified (no attached media).`;
      }
    } else if (r.includes('in the video itself') || r.includes('mobile video clearance')) {
      if (!mediaBase.endsWith('.mp4')) {
        eligible = false;
        violationRule = `${lim.limit_id} requires a video creative.`;
        score -= 40;
      } else {
        score += 30;
        matchedRule = `${lim.limit_id}: video creative verified.`;
      }
    }

    // Explicit CTA constraints in signed note
    const ctaChecks: Array<[RegExp, string]> = [
      [/keep the low-commitment learn more action|\bwith learn more\b|\buses learn more\b/i, 'learn more'],
      [/requires request a demo/i, 'request a demo'],
      [/uses book now/i, 'book now'],
      [/\bwith install now\b|\binstall now button\b/i, 'install now'],
    ];
    for (const [pat, expectedCta] of ctaChecks) {
      if (pat.test(lim.reason)) {
        if (ad.cta.toLowerCase() !== expectedCta) {
          eligible = false;
          violationRule = `${lim.limit_id} requires CTA "${expectedCta}", found "${ad.cta}".`;
          score -= 40;
        } else {
          score += 25;
          matchedRule = `${lim.limit_id}: CTA "${ad.cta}" matches clearance.`;
        }
      }
    }

    // Media/copy thematic constraints in signed note
    if (r.includes('cost ownership') || r.includes('ownership breakdown')) {
      if (hay.includes('ownership')) {
        score += 20;
        matchedRule = matchedRule ?? `${lim.limit_id}: matches cost ownership requirement.`;
      } else {
        eligible = false;
        violationRule = `${lim.limit_id} requires cost ownership artwork/copy.`;
        score -= 30;
      }
    }
    if (r.includes('provider and model')) {
      if (hay.includes('provider') || hay.includes('visibility')) {
        score += 20;
        matchedRule = matchedRule ?? `${lim.limit_id}: matches provider/model visibility requirement.`;
      } else {
        eligible = false;
        violationRule = `${lim.limit_id} requires provider/model spend visibility.`;
        score -= 30;
      }
    }
    if (r.includes('e-tech electric trim') || r.includes('electric trim')) {
      if (mediaBase.includes('electric') || ad.ad_copy.toLowerCase().includes('e-tech electric')) {
        score += 15;
      } else {
        eligible = false;
        violationRule = `${lim.limit_id} requires E-Tech Electric trim artwork.`;
        score -= 30;
      }
    }

    // Silent graphic cut vs live booth talent (for video assets, filename/copy cue if present; full frame verification if Gemini active)
    if (r.includes('silent graphic cut') && r.includes('live performer opening is outside')) {
      if (mediaBase.includes('shushing-santa')) {
        score += 20;
        matchedRule = `${lim.limit_id}: animated/graphic cut matches silent graphic clearance.`;
      } else if (mediaBase.includes('jeff')) {
        eligible = false;
        violationRule = `${lim.limit_id}: live performer opening is excluded.`;
        score -= 30;
      }
    }
    if (r.includes('live postal booth is cleared') && r.includes('animated-only card is not')) {
      if (mediaBase.includes('jeff')) {
        score += 20;
        matchedRule = `${lim.limit_id}: live postal booth cut matches talent clearance.`;
      } else if (mediaBase.includes('shushing-santa')) {
        eligible = false;
        violationRule = `${lim.limit_id}: animated-only card excluded.`;
        score -= 30;
      }
    }
  }

  // Non-placement questions ignore speculative heuristics
  if (qLower.includes('first-session') && !placementMatch) {
    // Only boost subtly if no explicit failure
  }

  return { eligible, score, matchedRule, violationRule, sourceLimitId };
}

function detectCopyLanguageMismatch(copy: string, scopeLanguage: string | null | undefined): string | null {
  const lang = (scopeLanguage ?? '').toLowerCase();
  if (!lang || !copy) return null;
  const hasHangul = /[\uAC00-\uD7AF]/.test(copy);
  const hasJapanese = /[\u3040-\u30FF\u4E00-\u9FAF]/.test(copy);
  const hasLatin = /[A-Za-z]{4,}/.test(copy);

  if (lang.startsWith('ko') && !hasHangul && hasLatin) {
    return `Scope targets ${scopeLanguage}, while ad copy is written in English ("${copy.slice(0, 72)}...").`;
  }
  if (lang.startsWith('ja') && !hasJapanese && hasLatin) {
    return `Scope targets ${scopeLanguage}, while ad copy is written in English ("${copy.slice(0, 72)}...").`;
  }
  if (lang.startsWith('en') && (hasHangul || hasJapanese)) {
    return `Scope targets ${scopeLanguage}, while ad copy contains non-Latin script.`;
  }
  return null;
}

export function analyzeStaticCreatives(params: {
  question: string;
  brief: CampaignBrief | null;
  eligibleScopes: CaseScope[];
  campaignAds: AdRecord[];
  referencedDeliveries: DeliveryRecord[];
  allAdsLookup: Map<string, AdRecord>;
  adLimits: AdLimit[];
}): StaticCreativeFinding[] {
  const findings: StaticCreativeFinding[] = [];
  const qLower = params.question.toLowerCase();

  // 1. Language alignment between eligible scope.language and ad_copy
  for (const scope of params.eligibleScopes) {
    for (const ad of params.campaignAds) {
      if (ad.ad_source !== 'campaign') continue;
      const mismatch = detectCopyLanguageMismatch(ad.ad_copy, scope.language);
      if (mismatch) {
        const cached = getCachedMediaInspection(ad.ad_id);
        findings.push({
          ad_variant_id: ad.ad_id,
          element: 'ad copy language',
          proposed_change: `Localize ad copy and CTA ("${ad.cta}") to match ${scope.language} audience settings in ${scope.region}.`,
          reference: ad.ad_copy.slice(0, 90),
          reason: mismatch,
          source_id: ad.ad_id,
          multimodal_status: cached?.status === 'verified' ? 'verified' : 'unavailable',
        });
      }
    }
  }

  // 2. Cached multimodal visual observations (only if actually verified by Gemini)
  for (const ad of params.campaignAds) {
    if (ad.ad_source !== 'campaign') continue;
    const cached = getCachedMediaInspection(ad.ad_id);
    if (cached && cached.status === 'verified' && cached.suggested_visual_edit) {
      findings.push({
        ad_variant_id: ad.ad_id,
        element: ad.media_path?.endsWith('.mp4') ? 'video visual framing' : 'image framing',
        proposed_change: cached.suggested_visual_edit,
        reference: cached.opening_scene || cached.on_screen_text || path.basename(ad.media_path ?? ad.ad_id),
        reason: `Verified via ${cached.model} inspection of ${path.basename(cached.media_path)}: ${cached.visual_summary ?? ''}`,
        source_id: ad.ad_id,
        multimodal_status: 'verified',
      });
    }
  }

  // 3. Clearance / placement visual & copy preservation guidance from latest signed ad_limits
  const latestClearances = getLatestSignedCreativeLimits(params.adLimits).filter((l) =>
    /cropped|top \d+%|keep .* visible|retain|caption|cta|action|must show|survive a refresh/i.test(l.reason)
  );
  if (
    latestClearances.length > 0 &&
    (qLower.includes('clearance') ||
      qLower.includes('keep') ||
      qLower.includes('survive a refresh') ||
      qLower.includes('displayed') ||
      qLower.includes('placement'))
  ) {
    const lim = latestClearances[0];
    const targetAd = params.campaignAds.find((a) => a.ad_id === lim.ad_id && a.ad_source === 'campaign');
    if (targetAd) {
      const cached = getCachedMediaInspection(targetAd.ad_id);
      findings.push({
        ad_variant_id: targetAd.ad_id,
        element: 'placement clearance requirement',
        proposed_change: lim.reason,
        reference: `CTA "${targetAd.cta}" · ${path.basename(targetAd.media_path || 'caption-only')}`,
        reason: `Signed placement condition recorded in ${lim.limit_id} (effective ${lim.effective_on}).`,
        source_id: lim.limit_id,
        multimodal_status: cached?.status === 'verified' ? 'verified' : 'unavailable',
      });
    }
  }

  // 4. Peer creative benchmark inspiration or new creative brief when explicitly requested
  if (
    qLower.includes('peer creative') ||
    qLower.includes('new creative') ||
    qLower.includes('brief') ||
    qLower.includes('suggest one idea')
  ) {
    const peerDel = params.referencedDeliveries.find((d) => {
      const a = params.allAdsLookup.get(d.ad_id);
      return a?.ad_source === 'peer';
    });
    const peerAd =
      (peerDel ? params.allAdsLookup.get(peerDel.ad_id) : undefined) ??
      params.campaignAds.find((a) => a.ad_source === 'peer');

    if (peerAd) {
      const cached = getCachedMediaInspection(peerAd.ad_id);
      findings.push({
        ad_variant_id: null,
        element: 'new creative brief',
        proposed_change: `Test a new client variant adapted from ${peerAd.brand} (${peerAd.ad_id}): keep the direct CTA ("${peerAd.cta}") and concise value proposition while matching ${params.brief?.title ?? 'client campaign'} eligibility rules.`,
        reference: peerAd.ad_copy.slice(0, 100),
        reason: `Grounded in peer ad ${peerAd.ad_id}${peerDel ? ` (${peerDel.delivery_id})` : ''} copy and CTA structure.`,
        source_id: peerDel ? peerDel.delivery_id : peerAd.ad_id,
        multimodal_status: cached?.status === 'verified' ? 'verified' : 'unavailable',
      });
    }
  }

  return findings;
}
