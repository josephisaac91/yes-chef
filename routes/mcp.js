// Remote MCP endpoint (streamable HTTP) at /mcp/<agent-token>.
//
// Lets URL-based MCP clients — claude.ai custom connectors, Claude Desktop
// Cowork, etc. — talk to yes-chef without a locally-installed stdio server.
// The token segment of the URL is the credential (those clients have no way
// to send a static bearer header): it is validated against the same
// agent_tokens table as the agent API, so revoking the token in Settings
// kills the connector immediately. Serve this ONLY over HTTPS (the
// Cloudflare tunnel does), since the URL is the secret.
//
// Stateless mode: each POST creates a fresh McpServer + transport, handles
// the one JSON-RPC message, and tears down. No session bookkeeping; fits
// personal-scale traffic. Tool calls are dispatched by looping back to the
// agent HTTP API on 127.0.0.1 with the caller's own token, so authorization
// and behaviour are identical to every other client of the API.

const express = require('express');
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const { registerTools } = require('../mcp/tools.cjs');
const { verifyAgentToken } = require('../db');

const APP_VERSION = require('../package.json').version;

function buildMcpRouter({ port }) {
  const router = express.Router({ mergeParams: true });

  router.post('/', async (req, res) => {
    const token = req.params.token || '';
    if (!verifyAgentToken(token)) {
      return res.status(401).json({
        jsonrpc: '2.0',
        error: { code: -32001, message: 'invalid or revoked token' },
        id: null,
      });
    }

    // Loop back to our own agent API with the caller's token. One extra local
    // hop, but it keeps a single code path for validation/behaviour across
    // stdio MCP, HTTP MCP, and plain API clients.
    const base = `http://127.0.0.1:${port}`;
    async function call(method, path, body) {
      const r = await fetch(base + path, {
        method,
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: body != null ? JSON.stringify(body) : undefined,
      });
      const text = await r.text();
      let data;
      try { data = text ? JSON.parse(text) : null; } catch { data = text; }
      if (!r.ok) {
        const msg = data && typeof data === 'object' ? (data.error || JSON.stringify(data)) : String(data);
        const detail = data && data.detail ? ` — ${data.detail}` : '';
        throw new Error(`HTTP ${r.status}: ${msg}${detail}`);
      }
      return data;
    }

    try {
      const server = new McpServer({ name: 'yes-chef', version: APP_VERSION });
      registerTools(server, call);
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      res.on('close', () => { transport.close(); server.close(); });
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      console.error('[mcp-http] request failed:', err.message);
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: '2.0',
          error: { code: -32603, message: 'internal server error' },
          id: null,
        });
      }
    }
  });

  // Stateless server: no SSE resumption stream, no sessions to delete.
  const methodNotAllowed = (_req, res) => res.status(405).set('Allow', 'POST').json({
    jsonrpc: '2.0',
    error: { code: -32000, message: 'method not allowed — stateless server, POST only' },
    id: null,
  });
  router.get('/', methodNotAllowed);
  router.delete('/', methodNotAllowed);

  return router;
}

module.exports = { buildMcpRouter };
