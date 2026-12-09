import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import pkg from '#package.json' with { type: 'json' };
import { registerFetchTool } from './tools/fetch.js';
import { registerSearchTool } from './tools/search.js';

export function createServer(apiKey: string): McpServer {
  const server = new McpServer({ name: pkg.name, version: pkg.version });
  registerSearchTool(server, apiKey);
  registerFetchTool(server, apiKey);
  return server;
}

export default {
  fetch(request: Request): Response | Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname !== '/mcp') return new Response('Not found', { status: 404 });

    const origin = request.headers.get('Origin');
    if (origin !== null && origin !== url.origin) return new Response('Forbidden origin', { status: 403 });

    const apiKey = request.headers.get('X-DeepSeek-API-Key')?.trim();
    if (!apiKey) {
      return new Response('Supply your DeepSeek API key in X-DeepSeek-API-Key.', {
        status: 401,
        headers: { 'WWW-Authenticate': 'ApiKey realm="DeepSeek"' },
      });
    }
    return createMcpHandler(() => createServer(apiKey)).fetch(request);
  },
};
