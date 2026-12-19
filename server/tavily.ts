import {
  MAX_DIRECT_EXTRACT_LEN,
  MAX_WEB_IMAGE_CANDIDATES,
  MAX_WEB_QUERIES,
  MAX_WEB_RAW_EXCERPT_LEN,
  extractDomainLabel,
  isLikelyJunkWebImage,
  isSafeExternalUrl,
  sanitizeWebImages,
  sanitizeWebSources,
  type TavilyExecutionConfig,
} from '../shared/memoryLogic.ts';
import type {
  WebImageItem,
  WebResearchTrace,
  WebSourceItem,
} from '../shared/types.ts';

const TAVILY_ENDPOINT = 'https://api.tavily.com/search';
const TAVILY_EXTRACT_ENDPOINT = 'https://api.tavily.com/extract';
const TAVILY_TIMEOUT_MS = 25_000;
const TAVILY_EXTRACT_TIMEOUT_MS = 30_000;

interface TavilyRawImage {
  url?: unknown;
  description?: unknown;
}

interface TavilyRawResult {
  title?: unknown;
  url?: unknown;
  content?: unknown;
  raw_content?: unknown;
  score?: unknown;
  images?: unknown;
}

interface TavilyApiResponse {
  images?: unknown;
  results?: unknown;
}

export interface WebImageCandidate {
  url: string;
  description?: string;
  source_url?: string;
  source_title?: string;
  source_domain?: string;
  from_image_query: boolean;
}

export type WebImageRelevanceFilter = (
  candidates: WebImageCandidate[],
  targetImageQuery: string,
  userRequestText: string,
) => Promise<WebImageItem[]>;

export interface TavilyExecutionOptions {
  userRequestText?: string;
  filterImages?: WebImageRelevanceFilter;
  directUrls?: string[];
}

interface TavilyExtractRawResult {
  url?: unknown;
  raw_content?: unknown;
  images?: unknown;
}

interface TavilyExtractFailedResult {
  url?: unknown;
  error?: unknown;
}

interface TavilyExtractApiResponse {
  results?: unknown;
  failed_results?: unknown;
}

function getTavilyApiKey(): string | null {
  const key = process.env.TAVILY_API_KEY?.trim();
  if (!key || key === 'MY_TAVILY_API_KEY') {
    return null;
  }
  return key;
}

function extractRawExcerpt(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const cleaned = raw.replace(/\s+/g, ' ').trim();
  if (!cleaned) return undefined;
  return cleaned.slice(0, MAX_WEB_RAW_EXCERPT_LEN);
}

function parseImageEntry(
  entry: unknown,
  meta: {
    sourceUrl?: string;
    sourceTitle?: string;
    sourceDomain?: string;
    fromImageQuery: boolean;
  },
): WebImageCandidate | null {
  if (typeof entry === 'string') {
    const safeUrl = isSafeExternalUrl(entry);
    if (!safeUrl) return null;
    return {
      url: safeUrl,
      ...(meta.sourceUrl ? { source_url: meta.sourceUrl } : {}),
      ...(meta.sourceTitle ? { source_title: meta.sourceTitle } : {}),
      source_domain: meta.sourceDomain || extractDomainLabel(safeUrl),
      from_image_query: meta.fromImageQuery,
    };
  }
  if (entry && typeof entry === 'object') {
    const imgObj = entry as TavilyRawImage;
    const safeUrl = isSafeExternalUrl(imgObj.url);
    if (!safeUrl) return null;
    const description =
      typeof imgObj.description === 'string' && imgObj.description.trim()
        ? imgObj.description.trim().slice(0, 260)
        : undefined;
    return {
      url: safeUrl,
      ...(description ? { description } : {}),
      ...(meta.sourceUrl ? { source_url: meta.sourceUrl } : {}),
      ...(meta.sourceTitle ? { source_title: meta.sourceTitle } : {}),
      source_domain: meta.sourceDomain || extractDomainLabel(safeUrl),
      from_image_query: meta.fromImageQuery,
    };
  }
  return null;
}

async function runSingleTavilySearch(
  apiKey: string,
  query: string,
  options: {
    searchDepth: 'basic' | 'advanced';
    maxResults: number;
    includeRawContent: boolean;
    includeImages: boolean;
    fromImageQuery: boolean;
  },
): Promise<{ sources: WebSourceItem[]; images: WebImageCandidate[] }> {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new Error(`Tavily search timed out after ${TAVILY_TIMEOUT_MS}ms`));
  }, TAVILY_TIMEOUT_MS);

  try {
    const res = await fetch(TAVILY_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        query,
        search_depth: options.searchDepth,
        max_results: options.maxResults,
        include_images: options.includeImages,
        include_image_descriptions: options.includeImages,
        include_raw_content: options.includeRawContent,
      }),
      signal: controller.signal,
    });

    if (!res.ok) {
      const bodyText = await res.text().catch(() => '');
      const snippet = bodyText.replace(/\s+/g, ' ').trim().slice(0, 180);
      throw new Error(
        `Tavily API returned HTTP ${res.status}${snippet ? `: ${snippet}` : ''}`,
      );
    }

    const payload = (await res.json()) as TavilyApiResponse;
    const rawResults = Array.isArray(payload.results)
      ? (payload.results as TavilyRawResult[])
      : [];

    const sources: WebSourceItem[] = [];
    const images: WebImageCandidate[] = [];

    // Top-level aggregated images
    if (options.includeImages && Array.isArray(payload.images)) {
      for (const entry of payload.images) {
        const candidate = parseImageEntry(entry, { fromImageQuery: options.fromImageQuery });
        if (candidate) images.push(candidate);
      }
    }

    for (const item of rawResults) {
      const safeUrl = isSafeExternalUrl(item.url);
      if (!safeUrl) continue;
      const domain = extractDomainLabel(safeUrl);
      const title =
        typeof item.title === 'string' && item.title.trim()
          ? item.title.trim().slice(0, 220)
          : domain || 'Web source';
      const snippet =
        typeof item.content === 'string'
          ? item.content.replace(/\s+/g, ' ').trim().slice(0, 600)
          : '';
      const rawExcerpt = options.includeRawContent
        ? extractRawExcerpt(item.raw_content)
        : undefined;
      const score =
        typeof item.score === 'number' && Number.isFinite(item.score)
          ? Math.max(0, Math.min(1, item.score))
          : 0;

      sources.push({
        title,
        url: safeUrl,
        domain,
        snippet,
        ...(rawExcerpt ? { raw_excerpt: rawExcerpt } : {}),
        score,
      });

      // Per-result scraped images (linked directly to the source page!)
      if (options.includeImages && Array.isArray(item.images)) {
        for (const entry of item.images) {
          const candidate = parseImageEntry(entry, {
            sourceUrl: safeUrl,
            sourceTitle: title,
            sourceDomain: domain,
            fromImageQuery: options.fromImageQuery,
          });
          if (candidate) images.push(candidate);
        }
      }
    }

    return { sources, images };
  } finally {
    clearTimeout(timer);
  }
}

function dedupeAndFilterImageCandidates(
  rawCandidates: WebImageCandidate[],
  targetQuery: string,
  seenUrls?: Set<string>,
): WebImageCandidate[] {
  const seen = seenUrls ?? new Set<string>();
  const filtered: WebImageCandidate[] = [];

  for (const candidate of rawCandidates) {
    const key = candidate.url.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    if (isLikelyJunkWebImage(candidate.url, candidate.description, targetQuery)) {
      continue;
    }
    filtered.push(candidate);
  }

  filtered.sort((a, b) => {
    const aScore =
      (a.from_image_query ? 4 : 0) + (a.description ? 2 : 0) + (a.source_url ? 1 : 0);
    const bScore =
      (b.from_image_query ? 4 : 0) + (b.description ? 2 : 0) + (b.source_url ? 1 : 0);
    return bScore - aScore;
  });

  return filtered.slice(0, MAX_WEB_IMAGE_CANDIDATES);
}

function buildFallbackImageQuery(baseQuery: string): string {
  const clean = baseQuery.trim();
  if (!clean) return '';
  if (/\b(photo|photograph|picture|image|diagram|schematic|pinout|chart|map|illustration)\b/i.test(clean)) {
    return `${clean} real photography`.slice(0, 220);
  }
  return `${clean} photo`.slice(0, 220);
}

async function resolveFilteredImages(
  candidates: WebImageCandidate[],
  targetQuery: string,
  config: TavilyExecutionConfig,
  options?: TavilyExecutionOptions,
): Promise<WebImageItem[]> {
  if (candidates.length === 0) return [];
  if (options?.filterImages) {
    return options.filterImages(candidates, targetQuery, options.userRequestText ?? '');
  }
  return sanitizeWebImages(
    candidates.map((c) => ({
      url: c.url,
      ...(c.description ? { description: c.description } : {}),
      ...(c.source_url ? { source_url: c.source_url } : {}),
    })),
  ).slice(0, config.maxImages);
}

function extractPageTitleFromMarkdown(markdown: string, fallbackUrl: string): string {
  const headingMatch = markdown.match(/^\s*#{1,3}\s+([^\n#]{3,160})/m);
  if (headingMatch?.[1]) {
    return headingMatch[1].replace(/\s+/g, ' ').trim().slice(0, 220);
  }
  const firstLine = markdown
    .split(/\r?\n/)
    .map((line) => line.replace(/[#*_`[\]]+/g, '').trim())
    .find((line) => line.length >= 12 && line.length <= 160);
  if (firstLine) {
    return firstLine.slice(0, 220);
  }
  try {
    const u = new URL(fallbackUrl);
    const slug = u.pathname
      .split('/')
      .filter(Boolean)
      .pop()
      ?.replace(/[-_]+/g, ' ')
      .trim();
    if (slug && slug.length >= 4) {
      return `${slug.slice(0, 140)} (${extractDomainLabel(fallbackUrl)})`.slice(0, 220);
    }
  } catch {
    // Fallback below
  }
  return extractDomainLabel(fallbackUrl) || 'Extracted webpage';
}

async function runTavilyExtractPass(
  apiKey: string,
  urls: string[],
  extractDepth: 'basic' | 'advanced',
  includeImages: boolean,
): Promise<{
  sources: WebSourceItem[];
  images: WebImageCandidate[];
  failed: Array<{ url: string; error: string }>;
}> {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(
      new Error(`Tavily extract timed out after ${TAVILY_EXTRACT_TIMEOUT_MS}ms`),
    );
  }, TAVILY_EXTRACT_TIMEOUT_MS);

  try {
    const res = await fetch(TAVILY_EXTRACT_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        urls,
        extract_depth: extractDepth,
        format: 'markdown',
        include_images: includeImages,
        ...(extractDepth === 'advanced' ? { timeout: 25 } : { timeout: 15 }),
      }),
      signal: controller.signal,
    });

    if (!res.ok) {
      const bodyText = await res.text().catch(() => '');
      const snippet = bodyText.replace(/\s+/g, ' ').trim().slice(0, 180);
      throw new Error(
        `Tavily extract API returned HTTP ${res.status}${snippet ? `: ${snippet}` : ''}`,
      );
    }

    const payload = (await res.json()) as TavilyExtractApiResponse;
    const rawResults = Array.isArray(payload.results)
      ? (payload.results as TavilyExtractRawResult[])
      : [];
    const rawFailed = Array.isArray(payload.failed_results)
      ? (payload.failed_results as TavilyExtractFailedResult[])
      : [];

    const sources: WebSourceItem[] = [];
    const images: WebImageCandidate[] = [];
    const failed: Array<{ url: string; error: string }> = [];

    for (const item of rawResults) {
      const safeUrl = isSafeExternalUrl(item.url);
      if (!safeUrl) continue;
      const rawMarkdown = typeof item.raw_content === 'string' ? item.raw_content.trim() : '';
      if (!rawMarkdown) {
        failed.push({ url: safeUrl, error: 'Page returned empty readable content' });
        continue;
      }
      const domain = extractDomainLabel(safeUrl);
      const title = extractPageTitleFromMarkdown(rawMarkdown, safeUrl);
      const snippet = rawMarkdown.replace(/\s+/g, ' ').trim().slice(0, 520);
      const rawExcerpt = rawMarkdown.slice(0, MAX_DIRECT_EXTRACT_LEN);

      sources.push({
        title,
        url: safeUrl,
        domain,
        snippet,
        raw_excerpt: rawExcerpt,
        score: 1,
      });

      if (includeImages && Array.isArray(item.images)) {
        for (const entry of item.images) {
          const candidate = parseImageEntry(entry, {
            sourceUrl: safeUrl,
            sourceTitle: title,
            sourceDomain: domain,
            fromImageQuery: true,
          });
          if (candidate) images.push(candidate);
        }
      }
    }

    for (const fail of rawFailed) {
      const safeUrl = isSafeExternalUrl(fail.url);
      if (!safeUrl) continue;
      const errMsg =
        typeof fail.error === 'string' && fail.error.trim()
          ? fail.error.trim().slice(0, 220)
          : 'Failed to retrieve content';
      failed.push({ url: safeUrl, error: errMsg });
    }

    return { sources, images, failed };
  } finally {
    clearTimeout(timer);
  }
}

function buildDomainFallbackQuery(urlStr: string): { domain: string; query: string } | null {
  try {
    const parsed = new URL(urlStr);
    const domain = parsed.hostname.replace(/^www\./i, '').trim();
    if (!domain) return null;
    const pathTokens = parsed.pathname
      .split('/')
      .filter((seg) => seg && !/^\d{1,4}$/.test(seg) && !/^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)$/i.test(seg))
      .join(' ')
      .replace(/[-_]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const query = pathTokens.length >= 4 ? pathTokens.slice(0, 180) : urlStr;
    return { domain, query };
  } catch {
    return null;
  }
}

function normalizeComparableUrl(urlStr: string): string {
  try {
    const u = new URL(urlStr);
    return `${u.hostname.replace(/^www\./i, '').toLowerCase()}${u.pathname.replace(/\/+$/, '').toLowerCase()}`;
  } catch {
    return urlStr.toLowerCase();
  }
}

async function recoverUrlViaDomainSearch(
  apiKey: string,
  targetUrl: string,
): Promise<WebSourceItem | null> {
  const info = buildDomainFallbackQuery(targetUrl);
  if (!info) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new Error('Tavily domain fallback search timed out'));
  }, TAVILY_TIMEOUT_MS);

  try {
    const res = await fetch(TAVILY_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        query: info.query,
        include_domains: [info.domain],
        search_depth: 'advanced',
        max_results: 4,
        include_raw_content: true,
        include_images: false,
      }),
      signal: controller.signal,
    });
    if (!res.ok) return null;

    const payload = (await res.json()) as TavilyApiResponse;
    const rawResults = Array.isArray(payload.results)
      ? (payload.results as TavilyRawResult[])
      : [];
    if (rawResults.length === 0) return null;

    const targetNorm = normalizeComparableUrl(targetUrl);
    const exactMatch = rawResults.find(
      (item) => typeof item.url === 'string' && normalizeComparableUrl(item.url) === targetNorm,
    );
    const chosen = exactMatch ?? rawResults[0];
    const safeUrl = isSafeExternalUrl(chosen?.url);
    if (!safeUrl) return null;

    const rawContent =
      typeof chosen.raw_content === 'string' && chosen.raw_content.trim()
        ? chosen.raw_content.trim().slice(0, MAX_DIRECT_EXTRACT_LEN)
        : undefined;
    const snippet =
      typeof chosen.content === 'string'
        ? chosen.content.replace(/\s+/g, ' ').trim().slice(0, 600)
        : rawContent?.replace(/\s+/g, ' ').trim().slice(0, 520) ?? '';
    if (!rawContent && !snippet) return null;

    const domain = extractDomainLabel(safeUrl);
    const title =
      typeof chosen.title === 'string' && chosen.title.trim()
        ? chosen.title.trim().slice(0, 220)
        : extractPageTitleFromMarkdown(rawContent ?? '', safeUrl);

    return {
      title,
      url: safeUrl,
      domain,
      snippet,
      ...(rawContent ? { raw_excerpt: rawContent } : {}),
      score: 1,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function executeTavilyExtract(
  apiKey: string,
  urls: string[],
  includeImages: boolean,
): Promise<{
  sources: WebSourceItem[];
  images: WebImageCandidate[];
  failed: Array<{ url: string; error: string }>;
}> {
  const safeUrls = Array.from(
    new Set(urls.map((u) => isSafeExternalUrl(u)).filter((u): u is string => Boolean(u))),
  ).slice(0, 3);
  if (safeUrls.length === 0) {
    return { sources: [], images: [], failed: [] };
  }

  let primary: {
    sources: WebSourceItem[];
    images: WebImageCandidate[];
    failed: Array<{ url: string; error: string }>;
  } = { sources: [], images: [], failed: [] };

  let advancedThrew = false;
  try {
    primary = await runTavilyExtractPass(apiKey, safeUrls, 'advanced', includeImages);
  } catch (err) {
    advancedThrew = true;
    const msg = err instanceof Error ? err.message : 'Tavily advanced extract failed';
    primary.failed = safeUrls.map((u) => ({ url: u, error: msg.slice(0, 220) }));
  }

  const collectedSources = [...primary.sources];
  const collectedImages = [...primary.images];
  const extractedSet = new Set(collectedSources.map((s) => normalizeComparableUrl(s.url)));
  const missingUrls = safeUrls.filter((u) => !extractedSet.has(normalizeComparableUrl(u)));
  let remainingFailed = primary.failed;

  // Retry ANY missing URLs with minimal basic extract (even if all URLs failed advanced!)
  if (missingUrls.length > 0) {
    try {
      const retry = await runTavilyExtractPass(apiKey, missingUrls, 'basic', false);
      collectedSources.push(...retry.sources);
      collectedImages.push(...retry.images);
      for (const s of retry.sources) {
        extractedSet.add(normalizeComparableUrl(s.url));
      }
      remainingFailed = retry.failed;
    } catch (err) {
      if (advancedThrew) {
        const msg = err instanceof Error ? err.message : 'Tavily extract failed';
        remainingFailed = missingUrls.map((u) => ({ url: u, error: msg.slice(0, 220) }));
      }
    }
  }

  // Final resilient fallback: search specifically inside the same domain for any URL Tavily /extract couldn't read
  const stillMissing = safeUrls.filter((u) => !extractedSet.has(normalizeComparableUrl(u)));
  if (stillMissing.length > 0) {
    const recovered = await Promise.all(
      stillMissing.map(async (u) => ({
        targetUrl: u,
        source: await recoverUrlViaDomainSearch(apiKey, u),
      })),
    );
    const recoveredSet = new Set<string>();
    for (const r of recovered) {
      if (r.source) {
        collectedSources.push(r.source);
        extractedSet.add(normalizeComparableUrl(r.source.url));
        recoveredSet.add(normalizeComparableUrl(r.targetUrl));
      }
    }
    remainingFailed = remainingFailed.filter(
      (f) => !recoveredSet.has(normalizeComparableUrl(f.url)),
    );
  }

  return {
    sources: collectedSources,
    images: collectedImages,
    failed: remainingFailed,
  };
}

export async function executeTavilyWebResearch(
  config: TavilyExecutionConfig,
  plannedQueries: string[],
  imageQuery?: string,
  options?: TavilyExecutionOptions,
): Promise<WebResearchTrace> {
  const uniqueQueries = Array.from(
    new Set(plannedQueries.map((q) => q.trim()).filter(Boolean)),
  ).slice(0, config.queryCount);
  const directUrls = Array.from(
    new Set(
      (options?.directUrls ?? [])
        .map((u) => isSafeExternalUrl(u))
        .filter((u): u is string => Boolean(u)),
    ),
  ).slice(0, 3);
  const traceQueries = [
    ...directUrls.map((u) => `read:${u}`.slice(0, 240)),
    ...uniqueQueries,
  ].slice(0, MAX_WEB_QUERIES);
  const cleanImageQuery = imageQuery?.trim() || undefined;
  const effectiveImageQuery = cleanImageQuery || uniqueQueries[0] || '';

  const apiKey = getTavilyApiKey();
  if (!apiKey) {
    return {
      status: 'not_configured',
      depth: config.depth,
      needs_images: config.includeImages,
      queries: traceQueries,
      ...(cleanImageQuery ? { image_query: cleanImageQuery } : {}),
      sources: [],
      images: [],
      latency_ms: 0,
      error: 'TAVILY_API_KEY is not configured in Settings > Secrets.',
    };
  }

  if (uniqueQueries.length === 0 && !cleanImageQuery && directUrls.length === 0) {
    return {
      status: 'skipped',
      depth: config.depth,
      needs_images: config.includeImages,
      queries: [],
      sources: [],
      images: [],
      latency_ms: 0,
    };
  }

  const startedAt = performance.now();

  const extractPromise =
    directUrls.length > 0
      ? executeTavilyExtract(apiKey, directUrls, config.includeImages)
      : null;

  const hasDedicatedImageQuery = Boolean(
    config.includeImages &&
      cleanImageQuery &&
      !uniqueQueries.some((q) => q.toLowerCase() === cleanImageQuery.toLowerCase()),
  );

  const tasks: Array<Promise<{ sources: WebSourceItem[]; images: WebImageCandidate[] }>> = [];
  for (const q of uniqueQueries) {
    const isImageMatch =
      config.includeImages &&
      Boolean(cleanImageQuery && q.toLowerCase() === cleanImageQuery.toLowerCase());
    // When a dedicated image_query runs in parallel, keep research queries text-only
    // so unrelated blog avatars/logos do not contaminate the image gallery.
    const shouldFetchImagesHere =
      config.includeImages && (!hasDedicatedImageQuery || isImageMatch);

    tasks.push(
      runSingleTavilySearch(apiKey, q, {
        searchDepth: config.searchDepth,
        maxResults: shouldFetchImagesHere
          ? Math.max(config.maxResultsPerQuery, 8)
          : config.maxResultsPerQuery,
        includeRawContent: config.includeRawContent,
        includeImages: shouldFetchImagesHere,
        fromImageQuery: isImageMatch,
      }),
    );
  }

  if (hasDedicatedImageQuery && cleanImageQuery) {
    tasks.push(
      runSingleTavilySearch(apiKey, cleanImageQuery, {
        searchDepth: config.searchDepth,
        maxResults: 10,
        includeRawContent: false,
        includeImages: true,
        fromImageQuery: true,
      }),
    );
  }

  const [settled, extractOutcome] = await Promise.all([
    Promise.allSettled(tasks),
    extractPromise
      ? extractPromise.then(
          (val) => ({ ok: true as const, value: val }),
          (reason: unknown) => ({ ok: false as const, reason }),
        )
      : Promise.resolve(null),
  ]);

  const directSources: WebSourceItem[] = [];
  const collectedSources: WebSourceItem[] = [];
  const collectedImages: WebImageCandidate[] = [];
  const errors: string[] = [];

  if (extractOutcome) {
    if (extractOutcome.ok) {
      directSources.push(...extractOutcome.value.sources);
      collectedImages.push(...extractOutcome.value.images);
      for (const f of extractOutcome.value.failed) {
        errors.push(`Could not read ${f.url}: ${f.error}`);
      }
    } else {
      const msg =
        extractOutcome.reason instanceof Error
          ? extractOutcome.reason.message
          : 'Tavily URL extract failed';
      errors.push(msg);
    }
  }

  for (const outcome of settled) {
    if (outcome.status === 'fulfilled') {
      collectedSources.push(...outcome.value.sources);
      collectedImages.push(...outcome.value.images);
    } else {
      const msg =
        outcome.reason instanceof Error ? outcome.reason.message : 'Tavily search failed';
      errors.push(msg);
    }
  }

  // Keep directly extracted user-provided URLs FIRST with their full MAX_DIRECT_EXTRACT_LEN text
  const seenSourceUrls = new Set<string>();
  const orderedDirectSources: WebSourceItem[] = [];
  for (const src of directSources) {
    const key = src.url.toLowerCase();
    if (seenSourceUrls.has(key)) continue;
    seenSourceUrls.add(key);
    orderedDirectSources.push(src);
  }
  const searchSources = sanitizeWebSources(
    [...collectedSources]
      .filter((s) => !seenSourceUrls.has(s.url.toLowerCase()))
      .sort((a, b) => b.score - a.score),
  );
  const mergedSources = [...orderedDirectSources, ...searchSources].slice(
    0,
    Math.max(config.maxSources, orderedDirectSources.length),
  );

  // Deduplicate, drop obvious junk (logos/favicons/avatars/SVGs), and verify semantic relevance
  let mergedImages: WebImageItem[] = [];
  if (config.includeImages) {
    const seenUrls = new Set<string>();
    const initialCandidates = dedupeAndFilterImageCandidates(
      collectedImages,
      effectiveImageQuery,
      seenUrls,
    );
    mergedImages = await resolveFilteredImages(
      initialCandidates,
      effectiveImageQuery,
      config,
      options,
    );

    // If too few images survived relevance filtering, run one clean fallback visual query
    if (mergedImages.length < 2 && effectiveImageQuery) {
      const fallbackQuery = buildFallbackImageQuery(effectiveImageQuery);
      if (fallbackQuery && fallbackQuery.toLowerCase() !== effectiveImageQuery.toLowerCase()) {
        try {
          const retryRes = await runSingleTavilySearch(apiKey, fallbackQuery, {
            searchDepth: 'basic',
            maxResults: 10,
            includeRawContent: false,
            includeImages: true,
            fromImageQuery: true,
          });
          const retryCandidates = dedupeAndFilterImageCandidates(
            retryRes.images,
            effectiveImageQuery,
            seenUrls,
          );
          if (retryCandidates.length > 0) {
            const retryVerified = await resolveFilteredImages(
              retryCandidates,
              effectiveImageQuery,
              config,
              options,
            );
            mergedImages = sanitizeWebImages([...mergedImages, ...retryVerified]).slice(
              0,
              config.maxImages,
            );
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Tavily fallback image search failed';
          errors.push(msg);
        }
      }
    }
  }

  const latencyMs = Math.round(performance.now() - startedAt);

  if (mergedSources.length === 0 && mergedImages.length === 0 && errors.length > 0) {
    return {
      status: 'error',
      depth: config.depth,
      needs_images: config.includeImages,
      queries: traceQueries,
      ...(cleanImageQuery ? { image_query: cleanImageQuery } : {}),
      sources: [],
      images: [],
      latency_ms: latencyMs,
      error: errors[0].slice(0, 400),
    };
  }

  return {
    status: 'completed',
    depth: config.depth,
    needs_images: config.includeImages,
    queries: traceQueries,
    ...(cleanImageQuery ? { image_query: cleanImageQuery } : {}),
    sources: mergedSources,
    images: mergedImages,
    latency_ms: latencyMs,
    ...(errors.length > 0 ? { error: `Partial web error: ${errors[0].slice(0, 300)}` } : {}),
  };
}

export function formatWebResearchForPrompt(webResearch?: WebResearchTrace): string {
  if (!webResearch || webResearch.status === 'skipped') {
    return '';
  }

  if (webResearch.status === 'not_configured') {
    return (
      '\n\nLIVE WEB SEARCH & IMAGE SCRAPER STATUS:\n' +
      '- Decision 2 requested live Tavily web research/images for this turn, but TAVILY_API_KEY is not configured yet in Settings > Secrets.\n' +
      '- Honesty rule: Do NOT pretend you browsed live sources or invent current numbers, URLs, or image links. Clearly mention briefly if a live fact requires verification once web search is enabled.'
    );
  }

  if (webResearch.status === 'error') {
    return (
      '\n\nLIVE WEB SEARCH STATUS:\n' +
      `- Live Tavily web search encountered an error (${webResearch.error ?? 'unknown error'}).\n` +
      '- Honesty rule: Do NOT invent live web results or image URLs. Answer cautiously from established knowledge and note what could not be verified live.'
    );
  }

  const directReadUrlSet = new Set(
    webResearch.queries
      .filter((q) => q.startsWith('read:'))
      .map((q) => q.slice('read:'.length).trim().toLowerCase()),
  );
  const directExtractedSources = webResearch.sources.filter(
    (s) =>
      directReadUrlSet.has(s.url.toLowerCase()) ||
      (s.raw_excerpt && s.raw_excerpt.length > MAX_WEB_RAW_EXCERPT_LEN),
  );
  const otherSources = webResearch.sources.filter(
    (s) => !directExtractedSources.includes(s),
  );

  const parts: string[] = [
    '\n\nLIVE TAVILY WEB RESEARCH & PAGE EXTRACTION RESULTS (use these authoritative up-to-date sources carefully — synthesize and cross-check before answering):',
    `- Research depth: ${webResearch.depth}`,
    `- Operations executed: ${webResearch.queries.join(' | ')}`,
  ];

  if (directExtractedSources.length > 0) {
    parts.push('- DIRECTLY EXTRACTED WEBPAGE CONTENT (fetched live from the exact URL(s) pasted by the user — you CAN read and quote from this text directly!):');
    directExtractedSources.forEach((src, idx) => {
      parts.push(
        `  [Page ${idx + 1}] ${src.title} (${src.domain}) — ${src.url}\n` +
          `      Full extracted content:\n${src.raw_excerpt || src.snippet || '(empty)'}`,
      );
    });
  }

  if (webResearch.error) {
    parts.push(`- Note / partial extraction error: ${webResearch.error}`);
  }

  if (otherSources.length > 0) {
    parts.push('- Additional Search Sources:');
    otherSources.forEach((src, idx) => {
      const pct = Math.round(src.score * 100);
      parts.push(
        `  [${idx + 1}] ${src.title} (${src.domain}, relevance ${pct}%) — ${src.url}\n` +
          `      Snippet: ${src.snippet || '(no snippet)'}` +
          (src.raw_excerpt ? `\n      Extracted content: ${src.raw_excerpt}` : ''),
      );
    });
  } else if (directExtractedSources.length === 0) {
    parts.push('- Sources: (no web pages returned)');
  }

  if (webResearch.images.length > 0) {
    parts.push(
      `- Verified relevant scraped images attached below the message (${webResearch.images.length} images displayed automatically in UI):`,
    );
    webResearch.images.forEach((img, idx) => {
      parts.push(
        `  [Image ${idx + 1}] ${img.description ? img.description : 'Visual reference'} (${img.url})`,
      );
    });
    parts.push(
      '- Note: The UI renders these scraped images directly beneath your reply, so you can reference them naturally without pasting raw image URLs or Markdown image syntax.',
    );
  } else if (webResearch.needs_images) {
    parts.push(
      '- Scraped images: (none displayed — Tavily candidates did not pass visual relevance filtering, so no images were attached below this message.)',
    );
  }

  parts.push(
    '- Citation rule: Ground factual claims in these sources and mention the source domain/name naturally where helpful (do NOT fabricate facts or URLs absent above).',
  );

  return parts.join('\n');
}
