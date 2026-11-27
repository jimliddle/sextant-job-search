// Quick, free checks that each API key works, before the first search.
// Each check makes one request that costs no credits:
//   Apify     GET  /v2/users/me
//   HasData   MCP initialize + tools/list (the same handshake a search starts with)
//   Apollo.io GET  /api/v1/auth/health
// A result is { ok: true | false | null, message }. ok is null when the key
// couldn't be tested (the service couldn't be reached), so it isn't blocked.
import { McpHttpClient } from './mcp.js';
import { HASDATA_MCP_URL, APOLLO_API } from './sources.js';

const APIFY = 'https://api.apify.com/v2';

async function get(url, headers, signal) {
  try {
    return await fetch(url, { headers, signal });
  } catch (e) {
    if (e?.name === 'AbortError') throw e;
    return null;
  }
}

export async function checkApify(token, { signal } = {}) {
  if (!token) return { ok: false, message: 'No Apify token entered.' };
  const res = await get(`${APIFY}/users/me`, { Authorization: `Bearer ${token}` }, signal);
  if (!res) return { ok: null, message: "Couldn't reach Apify to check the token. Check your connection." };
  if (res.status === 401) return { ok: false, message: 'Apify rejected this token. Copy it again from Apify → Settings → API & Integrations.' };
  // A token limited to certain permissions can't read account details, but may still run actors.
  if (res.status === 403) return { ok: null, message: "This Apify token is limited, so Sextant can't check it fully. If a search fails, give the token permission to run actors." };
  if (!res.ok) return { ok: null, message: `Apify answered ${res.status}, so the token couldn't be checked.` };
  return { ok: true, message: 'Apify token works. The first time, open each Apify actor Sextant uses and accept its terms.' };
}

export async function checkHasData(apiKey, { signal, url = HASDATA_MCP_URL } = {}) {
  if (!apiKey) return { ok: false, message: 'No HasData key entered.' };
  const client = new McpHttpClient(url, { 'x-api-key': apiKey }, { signal });
  try {
    await client.connect();
    const tools = await client.listTools();
    if (!tools.some((t) => /getJobListings/i.test(t.name))) return { ok: null, message: 'HasData accepted the key but offered no Indeed job search.' };
    return { ok: true, message: 'HasData key works.' };
  } catch (e) {
    if (e?.name === 'AbortError') throw e;
    if (e?.network) return { ok: null, message: "Couldn't reach HasData from this browser. It may not accept browser requests; Apify works instead." };
    if (e?.code === 401 || e?.code === 403) return { ok: false, message: 'HasData rejected this key. Copy it again from your HasData dashboard.' };
    return { ok: null, message: `HasData couldn't be checked: ${String(e?.message || e).slice(0, 160)}` };
  } finally {
    await client.close().catch(() => {});
  }
}

export async function checkApollo(apiKey, { signal } = {}) {
  if (!apiKey) return { ok: false, message: 'No Apollo.io key entered.' };
  const res = await get(`${APOLLO_API}/auth/health`, { 'x-api-key': apiKey, Accept: 'application/json', 'Cache-Control': 'no-cache' }, signal);
  if (!res) return { ok: null, message: "Couldn't reach Apollo.io from this browser. It may not accept browser requests; Apify works instead for LinkedIn." };
  if (res.status === 401 || res.status === 403) return { ok: false, message: 'Apollo.io rejected this key.' };
  if (!res.ok) return { ok: null, message: `Apollo.io answered ${res.status}, so the key couldn't be checked.` };
  let body = {};
  try {
    body = await res.json();
  } catch {
    /* not json */
  }
  if (body?.is_logged_in === false) return { ok: false, message: 'Apollo.io rejected this key.' };
  return {
    ok: true,
    message: 'Apollo.io key works. Company search still needs a paid plan or a free account registered with a work email.',
  };
}

const CHECKS = { apify: checkApify, hasdata: checkHasData, apollo: checkApollo };

/**
 * Check the given keys in parallel. `which` lists the services to check, such
 * as ['apify', 'apollo']. Returns { apify: {ok, message}, ... }.
 * Gives up on any check still running after `timeoutMs`.
 */
export async function checkKeys(keys, which, { signal, timeoutMs = 20000 } = {}) {
  const ctrl = new AbortController();
  const stop = () => ctrl.abort();
  signal?.addEventListener('abort', stop, { once: true });
  const timer = setTimeout(stop, timeoutMs);
  try {
    const entries = await Promise.all(
      which.map(async (name) => {
        try {
          return [name, await CHECKS[name](String(keys[name] || '').trim(), { signal: ctrl.signal })];
        } catch (e) {
          if (signal?.aborted) throw e;
          return [name, { ok: null, message: 'The check took too long, so the key was not tested.' }];
        }
      })
    );
    return Object.fromEntries(entries);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
  }
}
