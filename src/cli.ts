#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { ZodError } from 'zod';
import { defaultFetchTextChars, fetchInput, webFetch } from './tools/fetch.js';
import { formatSearchResult, searchInput, webSearch } from './tools/search.js';

const help = `Usage
  dsh-web-tools search [--json] [--original-question <text>] <words...>
  dsh-web-tools search [--json] [--original-question <text>] -q <query> [-q <query> ...]
  dsh-web-tools fetch [--json] [--max-chars <n>] <url>
  dsh-web-tools mcp

search  Search for a phrase and print source links and summaries.
        Each -q or --query adds an independent query (up to ten total).
        --original-question supplies the user's question as search context.
fetch   Write the page's Markdown to standard output.
        --max-chars limits the returned Markdown, including in JSON output.
mcp     Serve both tools over standard input and output.

Use --json for structured search or fetch results. Use -h or --help for help.
Set DEEPSEEK_API_KEY to run a command.`;

function getApiKey(): string {
  const apiKey = process.env.DEEPSEEK_API_KEY?.trim();
  if (!apiKey) throw new Error('Set DEEPSEEK_API_KEY to run dsh-web-tools.');
  return apiKey;
}

function writeOutput(text: string): void {
  process.stdout.once('error', (error: NodeJS.ErrnoException) => {
    if (error.code === 'EPIPE') return;
    console.error(error.message);
    process.exitCode = 1;
  });
  process.stdout.write(text);
}

async function main() {
  const args = process.argv.slice(2);
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      json: { type: 'boolean' },
      query: { type: 'string', short: 'q', multiple: true },
      'original-question': { type: 'string' },
      'max-chars': { type: 'string' },
    },
  });
  if (values.help || (args.length === 0 && process.stdin.isTTY)) {
    writeOutput(help + '\n');
    return;
  }

  const [command = 'mcp', ...operands] = positionals;
  if (values.query && command !== 'search') throw new Error('Use --query with the search command.');
  if (values['original-question'] !== undefined && command !== 'search') throw new Error('Use --original-question with the search command.');
  if (values['max-chars'] !== undefined && command !== 'fetch') throw new Error('Use --max-chars with the fetch command.');
  switch (command) {
    case 'search': {
      const phrase = operands.length ? [operands.join(' ')] : [];
      const input = searchInput.parse({
        queries: [...phrase, ...(values.query ?? [])],
        ori_question: values['original-question'],
      });
      const result = await webSearch(getApiKey(), input);
      writeOutput((values.json ? JSON.stringify(result) : formatSearchResult(result)) + '\n');
      return;
    }
    case 'fetch': {
      if (operands.length !== 1) throw new Error('Usage: dsh-web-tools fetch [--json] [--max-chars <n>] <url>');
      const limit = values['max-chars'];
      const input = fetchInput.parse({ url: operands[0], max_chars: limit === undefined ? undefined : Number(limit) });
      if (!values.json) input.max_chars ??= defaultFetchTextChars;
      const page = await webFetch(getApiKey(), input);
      if (values.json) {
        writeOutput(JSON.stringify(page) + '\n');
      } else {
        writeOutput(page.body.content);
        if (page.truncated) console.error('Page content truncated.');
      }
      return;
    }
    case 'mcp': {
      if (operands.length || values.json) throw new Error('Usage: dsh-web-tools mcp');
      const apiKey = getApiKey();
      const { serveStdio } = await import('@modelcontextprotocol/server/stdio');
      const { createServer } = await import('./server.js');
      serveStdio(() => createServer(apiKey));
      return;
    }
    default:
      throw new Error(`Unknown command "${command}". Run dsh-web-tools --help for usage.`);
  }
}

try {
  await main();
} catch (error) {
  if (error instanceof ZodError) console.error(error.issues[0]?.message);
  else console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
