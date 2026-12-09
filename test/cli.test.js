import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { text } from 'node:stream/consumers';
import { test } from 'node:test';

const cli = ['--import', './fixtures/deepseek-api.js', 'dist/cli.js'];

function run(args, key = 'cli-key') {
  return spawnSync(process.execPath, [...cli, ...args], {
    encoding: 'utf8',
    env: { DEEPSEEK_API_KEY: key },
    timeout: 5000,
  });
}

test('search treats positional words as one query and prints sources', () => {
  const { status, stdout, stderr } = run(['search', 'DeepSeek', 'API']);
  assert.equal(status, 0, stderr);
  assert.equal(stdout, '- [DeepSeek API](https://example.com/DeepSeek%20API) — A match\n');
  assert.equal(stderr, '');
});

test('search accepts additional queries and returns structured JSON', () => {
  const { status, stdout, stderr } = run([
    'search', 'first', 'query', '-q', 'second', '--query', 'third',
    '--original-question', '  What   changed? ', '--json',
  ]);
  assert.equal(status, 0, stderr);
  const result = JSON.parse(stdout);
  assert.deepEqual(result.sources.map(source => source.title), ['first query', 'second', 'third']);
  assert.ok(result.sources.every(source => source.snippet === 'What changed?'));
  assert.equal(result.truncated, false);
  assert.equal(stderr, '');
});

test('fetch bounds displayed Markdown, returns full JSON and honors an explicit body limit', () => {
  const url = 'https://example.com/';
  const page = run(['fetch', url]);
  assert.equal(page.status, 0, page.stderr);
  assert.equal(page.stdout, '# Example');
  assert.equal(page.stderr, '');

  const longUrl = 'https://example.com/long';
  const longPage = run(['fetch', longUrl]);
  assert.equal(longPage.status, 0, longPage.stderr);
  assert.match(longPage.stderr, /truncated/);
  assert.equal(longPage.stdout.length, 200_000);

  const json = run(['fetch', '--json', longUrl]);
  assert.equal(json.status, 0, json.stderr);
  assert.equal(json.stderr, '');
  const result = JSON.parse(json.stdout);
  assert.equal(result.url, longUrl);
  assert.equal(result.truncated, false);
  assert.equal(result.body.content, 'x'.repeat(201_000));

  const limited = run(['fetch', url, '--max-chars', '3', '--json']);
  assert.equal(limited.status, 0, limited.stderr);
  const limitedPage = JSON.parse(limited.stdout);
  assert.equal(limitedPage.truncated, true);
  assert.equal(limitedPage.body.content, '# E');
});

test('fetch exits cleanly when a downstream reader closes the pipe', async () => {
  const child = spawn(process.execPath, [...cli, 'fetch', 'https://example.com/'], {
    env: { DEEPSEEK_API_KEY: 'cli-key' }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.destroy();
  const stderr = text(child.stderr);
  const [status] = await once(child, 'close');
  assert.equal(await stderr, '');
  assert.equal(status, 0);
});

test('help works without credentials and command errors use stderr', () => {
  const help = run(['--help'], '');
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /dsh-web-tools mcp/);
  assert.equal(help.stderr, '');

  function expectError(args, message, key = '') {
    const result = run(args, key);
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, message);
  }

  const url = 'https://example.com/';
  expectError(['unknown'], /Unknown command/);
  expectError(['search'], /at least one/);
  expectError(['fetch', '  '], /URL/i);
  expectError(['fetch', url, '--max-chars', '0'], /positive|greater|small/i);
  expectError(['fetch', url, '--original-question', 'what'], /with the search command/);
  expectError(['search', 'what', '--max-chars', '1'], /with the fetch command/);
  expectError(['fetch', url, 'extra'], /Usage/);
  expectError(['mcp', '--json'], /Usage/);
  expectError(['search', '--bad-option'], /Unknown option/);
  expectError(['fetch', url], /DEEPSEEK_API_KEY/);
  expectError(['fetch', 'example.com'], /HTTP 400.*Use an HTTP or HTTPS URL/, 'cli-key');
  expectError(['fetch', 'https://example.com/busy'], /HTTP 429.*Try again later/, 'cli-key');
});
