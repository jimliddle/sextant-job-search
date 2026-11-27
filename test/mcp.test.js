// Runs our minimal MCP client against a real MCP server built with the official SDK,
// in both JSON and SSE response modes, with an API key check like HasData's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { McpHttpClient, toolJson } from '../core/mcp.js';
import { fetchIndeedHasData } from '../core/sources.js';
import { sanitizeSpec } from '../core/spec.js';

function fakeHasData() {
  const server = new McpServer({ name: 'fake-hasdata', version: '1.0.0' });
  server.registerTool(
    'hasdata_indeed_listing_getJobListings',
    { description: 'Indeed listings', inputSchema: { keyword: z.string(), location: z.string(), sort: z.string().optional(), domain: z.string().optional(), start: z.number().optional() } },
    async ({ keyword, start = 0 }) => {
      const jobs = [0, 1].map((i) => ({ title: `${keyword} ${start + i}`, company: 'Acme', location: 'London', url: `https://uk.indeed.com/viewjob?jk=k${start + i}` }));
      const pagination = start < 10 ? { nextPage: `https://uk.indeed.com/jobs?q=x&start=${start + 10}` } : {};
      return { content: [{ type: 'text', text: JSON.stringify({ json: { jobs, pagination } }) }] };
    }
  );
  return server;
}

async function startServer({ json }) {
  const sessions = new Map();
  const srv = http.createServer(async (req, res) => {
    if (req.headers['x-api-key'] !== 'good-key') {
      res.writeHead(401).end('bad key');
      return;
    }
    let body = '';
    for await (const c of req) body += c;
    const parsed = body ? JSON.parse(body) : undefined;
    const sid = req.headers['mcp-session-id'];
    let transport = sid && sessions.get(sid);
    if (!transport) {
      transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        enableJsonResponse: json,
        onsessioninitialized: (id) => sessions.set(id, transport),
      });
      await fakeHasData().connect(transport);
    }
    await transport.handleRequest(req, res, parsed);
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${srv.address().port}/mcp`, close: () => srv.close() };
}

for (const json of [true, false]) {
  test(`MCP client works against SDK server (${json ? 'JSON' : 'SSE'} responses)`, async () => {
    const s = await startServer({ json });
    try {
      const c = new McpHttpClient(s.url, { 'x-api-key': 'good-key' });
      await c.connect();
      assert.ok(c.sessionId, 'session id captured');
      const tools = await c.listTools();
      assert.ok(tools.some((t) => t.name === 'hasdata_indeed_listing_getJobListings'));
      const data = toolJson(await c.callTool('hasdata_indeed_listing_getJobListings', { keyword: 'Eng', location: 'London' }));
      assert.equal(data.jobs.length, 2);
      await c.close();

      // Through the real source function, with paging.
      const spec = sanitizeSpec({ searches: [{ keywords: 'Designer', location: 'London' }], indeed: { provider: 'hasdata', pagesPerSearch: 3, maxResultsPerSearch: 50 } });
      const items = await fetchIndeedHasData(spec, 'good-key', { url: s.url });
      assert.deepEqual(items.map((j) => j.title), ['Designer 0', 'Designer 1', 'Designer 10', 'Designer 11']);

      await assert.rejects(fetchIndeedHasData(spec, 'bad-key', { url: s.url }), /rejected the API key/);
    } finally {
      s.close();
    }
  });
}

test('unreachable MCP server gives a helpful error', async () => {
  const spec = sanitizeSpec({ searches: [{ keywords: 'x' }], indeed: { provider: 'hasdata' } });
  await assert.rejects(fetchIndeedHasData(spec, 'k', { url: 'http://127.0.0.1:9/mcp' }), /could not be reached/);
});
