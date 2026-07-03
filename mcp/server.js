#!/usr/bin/env node
// yes-chef MCP server (stdio transport).
//
// A thin adapter over the yes-chef agent API (/api/v1/agent/*). It lets an MCP
// client — Claude Desktop, Claude Code, etc. — plan meals, log what you ate,
// get recommendations, and generate dish images through your existing bearer
// token. Tool definitions live in ./tools.cjs, shared with the streamable-HTTP
// transport that the web app itself hosts at /mcp/<token> (see routes/mcp.js).
//
// Configuration (environment variables):
//   YESCHEF_BASE_URL   Base URL of your yes-chef server, e.g.
//                      https://menu.example.com  or  http://localhost:3000
//   YESCHEF_TOKEN      An agent API token (Settings -> Agent API tokens)
//
// Run:  YESCHEF_BASE_URL=... YESCHEF_TOKEN=... node server.js

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { registerTools, TOOL_COUNT } from './tools.cjs';

const BASE = (process.env.YESCHEF_BASE_URL || '').replace(/\/+$/, '');
const TOKEN = process.env.YESCHEF_TOKEN || '';

if (!BASE || !TOKEN) {
  // Write to stderr (stdout is the JSON-RPC channel) and exit.
  console.error('[yes-chef-mcp] Missing config. Set YESCHEF_BASE_URL and YESCHEF_TOKEN.');
  process.exit(1);
}

// ---- tiny HTTP client over the agent API ----
async function call(method, path, body) {
  let res;
  try {
    res = await fetch(BASE + path, {
      method,
      headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
      body: body != null ? JSON.stringify(body) : undefined,
    });
  } catch (err) {
    throw new Error(`Could not reach yes-chef at ${BASE}: ${err.message}`);
  }
  const text = await res.text();
  let data;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) {
    const msg = data && typeof data === 'object' ? (data.error || JSON.stringify(data)) : String(data);
    const detail = data && data.detail ? ` — ${data.detail}` : '';
    throw new Error(`HTTP ${res.status}: ${msg}${detail}`);
  }
  return data;
}

const server = new McpServer({ name: 'yes-chef', version: '0.2.0' });
registerTools(server, call);

const transport = new StdioServerTransport();
await server.connect(transport);
console.error(`[yes-chef-mcp] connected to ${BASE} — ${TOOL_COUNT} tools ready.`);
