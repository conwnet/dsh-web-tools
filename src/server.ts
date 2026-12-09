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

function handleMcpRequest(request: Request): Response | Promise<Response> {
  const apiKey = request.headers.get('X-DeepSeek-API-Key')?.trim();
  if (!apiKey) {
    return new Response('The X-DeepSeek-API-Key header is required.', {
      status: 401,
      headers: { 'WWW-Authenticate': 'ApiKey realm="DeepSeek"' },
    });
  }
  return createMcpHandler(() => createServer(apiKey)).fetch(request);
}

function allowCors(handler: typeof handleMcpRequest) {
  const headers = new Headers({ Vary: 'Origin' });

  return async (request: Request): Promise<Response> => {
    const origin = request.headers.get('Origin');

    if (request.method === 'OPTIONS') {
      headers.set('Access-Control-Allow-Origin', origin || '*');
      headers.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
      const requestHeaders = request.headers.get('Access-Control-Request-Headers');
      if (requestHeaders) headers.set('Access-Control-Allow-Headers', requestHeaders);
      headers.append('Vary', 'Access-Control-Request-Headers');
      return new Response(null, { status: 204, headers });
    }

    if (origin) {
      headers.set('Access-Control-Allow-Origin', origin);
      headers.set(
        'Access-Control-Expose-Headers',
        'Allow, MCP-Protocol-Version, MCP-Session-Id, WWW-Authenticate'
      );
    }

    const response = await handler(request);
    headers.forEach((value, name) => {
      if (name === 'vary') response.headers.append(name, value);
      else response.headers.set(name, value);
    });
    return response;
  };
}

export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname !== '/mcp') {
      return new Response('Not found', { status: 404 });
    }

    return allowCors(handleMcpRequest)(request);
  },
};
