import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import server from '../dist/server.js';
import { webFetch } from '../dist/tools/fetch.js';
import { formatSearchResult, webSearch } from '../dist/tools/search.js';

// Read the lazy fetch getter on Node 22.0 so node:test can mock the function.
void globalThis.fetch;

const endpoint = new URL('https://mcp.example/mcp');
const identity = { name: 'test-client', version: '1.0.0' };
const clientOrigin = 'https://client.example';

async function connectHttp(t, key, headers = {}) {
  const client = new Client(identity, { versionNegotiation: { mode: 'auto' } });
  t.after(() => client.close());
  await client.connect(new StreamableHTTPClientTransport(endpoint, {
    requestInit: { headers: { ...headers, 'X-DeepSeek-API-Key': key } },
    fetch: (url, init) => server.fetch(new Request(url, init)),
  }));
  return client;
}

test('untitled search results show the hostname or the original URL', () => {
  const sources = [{ url: 'https://example.com/article' }, { url: 'relative/path' }];
  assert.deepEqual(formatSearchResult({ sources, truncated: false }).split('\n'), [
    '- [example.com](https://example.com/article)',
    '- [relative/path](relative/path)',
  ]);
});

test('HTTP searches use the caller\'s key and merge unique sources by rank', async t => {
  const calls = [];
  const originalQuestion = '  Find\n\t' + '🐋'.repeat(130);
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url, 'https://api.deepseek.com/v1/tools/search');
    assert.equal(init.method, 'POST');
    assert.equal(init.redirect, 'error');
    const body = JSON.parse(init.body);
    const context = init.headers.Authorization === 'Bearer alice-key' ? { ori_question: 'Find ' + '🐋'.repeat(123) } : {};
    assert.deepEqual(body, { query: body.query, count: 10, need_content: false, ...context });
    calls.push([body.query, init.headers.Authorization]);
    const ids = body.query === 'first' ? ['shared', 'a'] : ['b', 'shared', 'c'];
    return Response.json({ results: ids.map(id => ({
      url: `https://example.com/${id}`, title: id, snippet: 'short', summary: 'a\nsummary', date: '2026-10-01',
    })) });
  });
  const alice = await connectHttp(t, 'alice-key', { Origin: clientOrigin });
  const bob = await connectHttp(t, 'bob-key');
  const [first, second] = await Promise.all([
    alice.callTool({ name: 'web_search', arguments: { queries: ['first', 'second', 'first'], ori_question: originalQuestion } }),
    bob.callTool({ name: 'web_search', arguments: { queries: ['another'] } }),
  ]);
  assert.deepEqual(calls.sort(), [
    ['another', 'Bearer bob-key'], ['first', 'Bearer alice-key'], ['second', 'Bearer alice-key'],
  ]);
  assert.equal(first.structuredContent.truncated, false);
  assert.deepEqual(first.structuredContent.sources.map(s => s.title), ['shared', 'b', 'a', 'c']);
  assert.equal(second.structuredContent.sources[0].publishedAt, '2026-10-01');
  assert.match(first.content[0].text, /a summary/);
});

test('one distinct query retains duplicate URLs and each query\'s result cap applies before merging', async t => {
  const client = await connectHttp(t, 'duplicates-key');
  const upstream = t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const body = JSON.parse(init.body);
    assert.ok(!('ori_question' in body));
    const ids = body.query === 'a' ? [...Array(10).fill('same'), 'overflow'] : ['other'];
    return Response.json({ results: ids.map(id => ({ url: 'https://example.com/' + id, title: id, snippet: '', date: null })) });
  });
  const single = await client.callTool({ name: 'web_search', arguments: { queries: ['a', 'a'], ori_question: '  ' } });
  assert.equal(upstream.mock.callCount(), 1);
  assert.deepEqual(single.structuredContent.sources.map(s => s.title), Array(10).fill('same'));
  assert.equal(single.structuredContent.truncated, true);
  const multi = await client.callTool({ name: 'web_search', arguments: { queries: ['a', 'b'], ori_question: null } });
  assert.deepEqual(multi.structuredContent.sources.map(s => s.title), ['same', 'other']);
  assert.equal(multi.structuredContent.truncated, true);
});

test('search sends a full batch concurrently and reports the upstream rate limit', async t => {
  const client = await connectHttp(t, 'search-key');
  const queries = Array.from({ length: 10 }, (_, i) => String(i));
  const upstream = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ error: 'Too many searches' }, { status: 429 }));
  const result = await client.callTool({ name: 'web_search', arguments: { queries } });
  assert.equal(upstream.mock.callCount(), queries.length);
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /HTTP 429.*Too many searches/);
});

test('search bounds the merged results and cancels the batch on an upstream failure', async t => {
  const client = await connectHttp(t, 'batch-key');
  let siblingAborted = false;
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const { query } = JSON.parse(init.body);
    if (query === 'fail') return new Response(null, { status: 402 });
    if (query === 'pending') {
      return new Promise((_, reject) => init.signal.addEventListener('abort', () => {
        siblingAborted = true;
        reject(init.signal.reason);
      }, { once: true }));
    }
    return Response.json({ results: Array.from({ length: 10 }, (_, i) => ({
      url: `https://example.com/${query}/${i}`, title: query, snippet: 'short', summary: 'x'.repeat(801),
    })) });
  });
  const search = queries => client.callTool({ name: 'web_search', arguments: { queries } });
  const { sources, truncated } = (await search(['a', 'b'])).structuredContent;
  assert.equal(truncated, true);
  assert.equal(sources.length, 10);
  assert.equal(sources.at(-1).url, 'https://example.com/b/4');
  assert.equal(sources[0].summary, 'x'.repeat(799) + '…');

  const failed = await search(['pending', 'fail']);
  assert.equal(failed.isError, true);
  assert.match(failed.content[0].text, /HTTP 402/);
  assert.equal(siblingAborted, true);
});

test('the 60-second search and 30-second fetch deadlines cancel the upstream request', async t => {
  const budgets = [];
  let deadline;
  t.mock.method(AbortSignal, 'timeout', ms => {
    budgets.push(ms);
    deadline = new AbortController();
    return deadline.signal;
  });
  t.mock.method(globalThis, 'fetch', (_url, { signal }) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    deadline.abort(new DOMException('Deadline reached', 'TimeoutError'));
  }));
  await assert.rejects(webSearch('timeout-key', { queries: ['example'] }), { name: 'TimeoutError' });
  await assert.rejects(webFetch('timeout-key', { url: 'https://example.com/' }), { name: 'TimeoutError' });
  assert.deepEqual(budgets, [60_000, 30_000]);
});

test('fetch keeps full structured Markdown, bounds rendered text and reports upstream errors', async t => {
  const client = await connectHttp(t, 'fetch-key');
  const pageUrl = 'https://example.com/article';
  const markdown = '🐋'.repeat(110_000);
  let response = Response.json({ title: 'Page', content: markdown });
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url, 'https://api.deepseek.com/v1/tools/fetch');
    assert.equal(init.headers.Authorization, 'Bearer fetch-key');
    assert.deepEqual(JSON.parse(init.body), { url: pageUrl });
    return response;
  });
  const call = (options = {}) => client.callTool({ name: 'web_fetch', arguments: { url: pageUrl, ...options } });
  const page = await call();
  assert.deepEqual(page.structuredContent, {
    url: pageUrl, body: { kind: 'text', content: markdown }, truncated: false,
  });
  const text = page.content[0].text;
  assert.ok(text.startsWith(`Fetched ${pageUrl}\n\n`));
  assert.ok(text.length >= 199_999 && text.length <= 200_000);
  assert.ok(text.isWellFormed());
  assert.ok(text.endsWith('(Content truncated.)'));
  response = Response.json({ content: markdown });
  const limited = await call({ max_chars: 3 });
  assert.equal(limited.structuredContent.truncated, true);
  assert.equal(limited.structuredContent.body.content, '🐋');
  assert.ok(limited.content[0].text.endsWith('(Content truncated.)'));
  response = Response.json({ error: { message: 'Rate limit exceeded for fetch-key' } }, { status: 429 });
  const failed = await call();
  assert.equal(failed.isError, true);
  assert.match(failed.content[0].text, /HTTP 429.*Rate limit exceeded/);
  assert.doesNotMatch(failed.content[0].text, /fetch-key/);
  response = new Response('fetch-key');
  const malformed = await call();
  assert.equal(malformed.isError, true);
  assert.match(malformed.content[0].text, /invalid fetch response/);
  assert.doesNotMatch(malformed.content[0].text, /fetch-key/);
  response = Response.json({ message: 'Unavailable' }, { status: 503 });
  assert.match((await call()).content[0].text, /HTTP 503.*Unavailable/);
  response = new Response('fetch-key', { status: 502 });
  const gateway = await call();
  assert.match(gateway.content[0].text, /HTTP 502/);
  assert.doesNotMatch(gateway.content[0].text, /fetch-key/);
});

test('HTTP allows cross-origin MCP requests and requires an API key', async () => {
  const preflight = await server.fetch(new Request(endpoint, {
    method: 'OPTIONS',
    headers: {
      Origin: clientOrigin,
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'x-deepseek-api-key',
    },
  }));
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), clientOrigin);
  assert.match(preflight.headers.get('Access-Control-Allow-Headers'), /\bx-deepseek-api-key\b/i);

  const response = await server.fetch(new Request(endpoint, { method: 'POST', headers: { Origin: clientOrigin } }));
  assert.equal(response.status, 401);
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), clientOrigin);
});

test('HTTP rejects missing keys and invalid tool arguments before searching', async t => {
  assert.equal((await server.fetch(new Request(endpoint))).status, 401);
  assert.equal((await server.fetch(new Request(new URL('/', endpoint)))).status, 404);
  const client = await connectHttp(t, 'validation-key');
  const upstream = t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url.endsWith('/search')) return Response.json({ results: [] });
    assert.deepEqual(JSON.parse(init.body), { url: 'example.com' });
    return Response.json({ error: { message: 'Provide an HTTP or HTTPS URL' } }, { status: 400 });
  });
  for (const queries of [[], ['  '], ['x'.repeat(129)], Array(11).fill('same')]) {
    const result = await client.callTool({ name: 'web_search', arguments: { queries } });
    assert.equal(result.isError, true);
  }
  for (const args of [{ url: '' }, { url: '  ' }, { url: 'https://example.com', max_chars: 0 }]) {
    const result = await client.callTool({ name: 'web_fetch', arguments: args });
    assert.equal(result.isError, true);
  }
  assert.equal(upstream.mock.callCount(), 0);
  const empty = await client.callTool({ name: 'web_search', arguments: { queries: ['🐋'.repeat(128)] } });
  assert.deepEqual(empty.structuredContent, { sources: [], truncated: false });
  assert.equal(empty.content[0].text, 'No results found.');
  const bare = await client.callTool({ name: 'web_fetch', arguments: { url: 'example.com' } });
  assert.equal(bare.isError, true);
  assert.match(bare.content[0].text, /HTTP 400.*HTTP or HTTPS URL/);
  assert.equal(upstream.mock.callCount(), 2);
});

test('explicit and implicit stdio commands advertise both tools and require DEEPSEEK_API_KEY', async t => {
  const args = ['dist/cli.js'];
  const missingKey = spawnSync(process.execPath, args, { env: { DEEPSEEK_API_KEY: '' }, encoding: 'utf8' });
  assert.equal(missingKey.status, 1);
  assert.equal(missingKey.stdout, '');
  assert.match(missingKey.stderr, /DEEPSEEK_API_KEY/);

  for (const commandArgs of [[...args, 'mcp'], args]) {
    const client = new Client(identity);
    t.after(() => client.close());
    await client.connect(new StdioClientTransport({
      command: process.execPath, args: commandArgs, env: { DEEPSEEK_API_KEY: 'stdio-key' },
    }));
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map(tool => tool.name).sort(), ['web_fetch', 'web_search']);
    const invalid = await client.callTool({ name: 'web_fetch', arguments: { url: '' } });
    assert.equal(invalid.isError, true);
  }
});
