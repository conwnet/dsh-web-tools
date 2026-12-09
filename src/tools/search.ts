import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { contentNotice, post, truncateText, withTimeout } from './shared.js';

const maxSources = 10;
const maxSummaryChars = 800;

const query = z.string()
  .regex(/\S/u, 'Each query must contain non-whitespace text.')
  .refine(value => [...value].length <= 128, 'Each query must be at most 128 characters.');
export const searchInput = z.object({
  queries: z.array(query)
    .min(1, 'Provide at least one search query.')
    .max(10, 'Provide at most ten search queries.')
    .describe('One to ten search queries of up to 128 characters each.'),
  ori_question: z.string().nullish().describe('The user\'s original question that prompted this search.'),
});
const searchOutput = z.object({
  sources: z.array(z.object({
    url: z.string(),
    title: z.string().optional(),
    snippet: z.string().optional(),
    summary: z.string().optional(),
    publishedAt: z.string().optional(),
  })),
  truncated: z.boolean(),
});

const searchResponse = z.object({
  results: z.array(z.object({
    url: z.string().min(1),
    title: z.string(),
    snippet: z.string(),
    summary: z.string().optional(),
    date: z.string().nullish(),
  })),
});

function sourceSummary(value = ''): string | undefined {
  const summary = value.replace(/\s+/gu, ' ').trim();
  if (summary.length > maxSummaryChars) return truncateText(summary, maxSummaryChars - 1) + '…';
  return summary || undefined;
}

export async function webSearch(
  apiKey: string, { queries, ori_question }: z.infer<typeof searchInput>, signal?: AbortSignal,
) {
  const batch = new AbortController();
  const batchSignal = AbortSignal.any([batch.signal, withTimeout(60_000, signal)]);
  batchSignal.throwIfAborted();
  const question = Array.from(ori_question?.replace(/\s+/gu, ' ').trim() ?? '').slice(0, 128).join('');
  const requests = [...new Set(queries)].map(query => post('search', apiKey, {
    query, count: maxSources, need_content: false, ori_question: question || undefined,
  }, batchSignal, searchResponse));
  const pages = await Promise.all(requests).catch(async error => {
    batch.abort(error);
    await Promise.allSettled(requests);
    throw error;
  });

  let hits = pages[0]!.results;
  if (pages.length > 1) {
    const ranked = new Map<string, (typeof hits)[number]>();
    for (let rank = 0; rank < maxSources; rank++) {
      for (const page of pages) {
        const hit = page.results[rank];
        if (hit && !ranked.has(hit.url)) ranked.set(hit.url, hit);
      }
    }
    hits = [...ranked.values()];
  }

  const sources = hits.slice(0, maxSources).map(hit => ({
    url: hit.url,
    title: hit.title || undefined,
    snippet: hit.snippet || undefined,
    summary: sourceSummary(hit.summary),
    publishedAt: hit.date || undefined,
  }));
  const truncated = hits.length > maxSources || pages.some(page => page.results.length > maxSources);
  return { sources, truncated };
}

export function formatSearchResult({ sources, truncated }: z.infer<typeof searchOutput>): string {
  const lines = sources.map(source => {
    const label = source.title ?? (URL.canParse(source.url) ? new URL(source.url).hostname : source.url);
    const excerpt = source.summary ?? source.snippet;
    const metadata = [excerpt, source.publishedAt && `(${source.publishedAt})`].filter(Boolean).join(' ');
    return `- [${label}](${source.url})${metadata ? ` — ${metadata}` : ''}`;
  });
  const list = lines.length ? lines.join('\n') : 'No results found.';
  return truncated ? `${list}\n\n(Showing the first ${sources.length} sources. Refine the query for more.)` : list;
}

export function registerSearchTool(server: McpServer, apiKey: string): void {
  server.registerTool('web_search', {
    description: 'Search the web for source links and summaries. Use web_fetch to read a source.',
    inputSchema: searchInput,
    outputSchema: searchOutput,
    annotations: { readOnlyHint: true, openWorldHint: true },
  }, async (input, ctx) => {
    const result = await webSearch(apiKey, input, ctx.mcpReq.signal);
    const list = formatSearchResult(result);
    const text = result.sources.length
      ? [contentNotice, `Sources:\n${list}`, 'Cite the relevant URLs above as markdown links in your answer.'].join('\n\n')
      : list;
    return { content: [{ type: 'text', text }], structuredContent: result };
  });
}
