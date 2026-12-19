#!/usr/bin/env node
// Entry-point del MCP server stdio para Eco. Lo lanza Claude Code cuando se
// registra con:
//
//   claude mcp add eco -- node /path/to/mcp-server/dist/index.js
//
// Las tools quedan disponibles en cualquier sesión de Claude Code como
// `mcp__eco__<nombre>` (ver TOOLS en tools.ts).

import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

import { createEcoServer } from './server.js';
import { TOOLS } from './tools.js';

const server = createEcoServer();

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  // Log a stderr (no stdout — stdout es el canal MCP) para que aparezca en
  // los logs de Claude Code sin romper el protocolo.
  process.stderr.write(`[eco-mcp] listo (stdio) — ${TOOLS.length} tools\n`);
}

main().catch((err) => {
  process.stderr.write(`[eco-mcp] fatal: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
