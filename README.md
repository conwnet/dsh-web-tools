# dsh-web-tools

Use [DeepSeek's Search & Fetch APIs](https://api-docs.deepseek.com/guides/search/) from the command line or a Model Context Protocol (MCP) client.

- `web_search` takes a list of `queries` and returns source links and summaries.
- `web_fetch` takes a `url` and returns Markdown. Set `max_chars` to limit the length.

## Deploy

[<img src="https://deploy.workers.cloudflare.com/button" alt="Deploy to Cloudflare Workers" height="32">](https://deploy.workers.cloudflare.com/?url=https://github.com/conwnet/dsh-web-tools) &nbsp; [<img src="https://vercel.com/button" alt="Deploy with Vercel" height="32">](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fconwnet%2Fdsh-web-tools)

Connect your repository's `main` branch for automatic deployments.

Configure your agent with the deployed `/mcp` URL and your own DeepSeek API key.

```json
{
  "mcpServers": {
    "dsh-web-tools": {
      "type": "http",
      "url": "https://<your-deployment-host>/mcp",
      "headers": { "X-DeepSeek-API-Key": "<your DeepSeek API key>" }
    }
  }
}
```

A rate-limited live demo is available at <https://dsh-web-tools.vercel.app/mcp>.

## CLI

The CLI requires Node.js 20.10 or later.

```sh
export DEEPSEEK_API_KEY='<your DeepSeek API key>'

npx dsh-web-tools search 'DeepSeek Search API'
npx dsh-web-tools fetch 'https://www.deepseek.com/' > page.md
```

Add `--json` for structured output. See `npx dsh-web-tools --help` for all options.

## Local MCP

For standard input/output (stdio), configure your agent to run the CLI with `npx`. The `-y` flag accepts the package installation prompt.

```json
{
  "mcpServers": {
    "dsh-web-tools": {
      "command": "npx",
      "args": ["-y", "dsh-web-tools", "mcp"],
      "env": { "DEEPSEEK_API_KEY": "<your DeepSeek API key>" }
    }
  }
}
```
