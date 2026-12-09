import assert from 'node:assert/strict';

globalThis.fetch = async (endpoint, { headers, body }) => {
  assert.equal(headers.Authorization, 'Bearer cli-key');
  const request = JSON.parse(body);

  if (endpoint === 'https://api.deepseek.com/v1/tools/search') {
    const source = {
      title: request.query,
      url: `https://example.com/${encodeURIComponent(request.query)}`,
      snippet: request.ori_question ?? 'A match',
    };
    return Response.json({ results: [source] });
  }

  assert.equal(endpoint, 'https://api.deepseek.com/v1/tools/fetch');
  assert.deepEqual(Object.keys(request), ['url']);
  if (request.url === 'example.com') {
    return Response.json({ error: 'Use an HTTP or HTTPS URL' }, { status: 400 });
  }
  if (request.url === 'https://example.com/busy') {
    return Response.json({ error: { message: 'Try again later' } }, { status: 429 });
  }
  const content = request.url === 'https://example.com/long' ? 'x'.repeat(201_000) : '# Example';
  return Response.json({ content });
};
