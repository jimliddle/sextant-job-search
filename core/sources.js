// Fetching from Apify (Indeed + LinkedIn actors) and HasData (Indeed MCP).
// Works in browsers and Node 20+. Every function accepts an AbortSignal.
import { McpHttpClient, toolJson } from './mcp.js';

const APIFY = 'https://api.apify.com/v2';
export const HASDATA_MCP_URL = 'https://mcp.hasdata.com/mcp?apis=indeed';
const TERMINAL = new Set(['SUCCEEDED', 'FAILED', 'ABORTED', 'TIMED-OUT']);

export class SourceError extends Error {
  constructor(message, { auth = false, network = false } = {}) {
    super(message);
    this.name = 'SourceError';
    this.auth = auth;
    this.network = network;
  }
}

async function apifyFetch(path, token, init = {}, signal) {
  let res;
  try {
    res = await fetch(`${APIFY}${path}`, {
      ...init,
      signal,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    });
  } catch (e) {
    if (e?.name === 'AbortError') throw e;
    throw new SourceError('Could not reach Apify. Check your connection.', { network: true });
  }
  if (res.status === 401 || res.status === 403) throw new SourceError('Apify rejected the API token.', { auth: true });
  if (res.status === 402) throw new SourceError('Your Apify account is out of credit or needs a paid plan for this actor.');
  if (!res.ok) {
    let msg = '';
    try {
      msg = (await res.json())?.error?.message || '';
    } catch {
      /* not json */
    }
    throw new SourceError(`Apify returned ${res.status}${msg ? `: ${msg.slice(0, 200)}` : ''}`);
  }
  return res.json();
}

/** Start an actor, wait for it, return dataset items. */
export async function runActor(actorId, input, token, { maxMinutes = 10, maxItems = 200, signal, onStatus } = {}) {
  if (!token) throw new SourceError('Add your Apify API token first.', { auth: true });
  if (!/^[\w.-]+~[\w.-]+$/.test(actorId)) throw new SourceError(`"${actorId}" isn't a valid Apify actor id (use owner~name).`);

  let run = (await apifyFetch(`/acts/${actorId}/runs?waitForFinish=30`, token, { method: 'POST', body: JSON.stringify(input) }, signal)).data;
  const deadline = Date.now() + maxMinutes * 60e3;
  const abortRun = () => apifyFetch(`/actor-runs/${run.id}/abort`, token, { method: 'POST' }).catch(() => {});
  signal?.addEventListener('abort', abortRun, { once: true });
  try {
    while (!TERMINAL.has(run.status)) {
      onStatus?.(run.status);
      if (Date.now() > deadline) {
        await abortRun();
        throw new SourceError(`The Apify run took longer than ${maxMinutes} minutes and was stopped.`);
      }
      run = (await apifyFetch(`/actor-runs/${run.id}?waitForFinish=30`, token, {}, signal)).data;
    }
  } finally {
    signal?.removeEventListener('abort', abortRun);
  }
  if (run.status !== 'SUCCEEDED') throw new SourceError(`The Apify run ended with status ${run.status}.`);
  const items = await apifyFetch(`/datasets/${run.defaultDatasetId}/items?clean=true&format=json&limit=${maxItems}`, token, {}, signal);
  return Array.isArray(items) ? items : [];
}

export function linkedInSearchUrl(search, li) {
  const u = new URL('https://www.linkedin.com/jobs/search/');
  u.searchParams.set('keywords', search.keywords);
  const remote = /^remote$/i.test(search.location || '');
  if (search.location && !remote) u.searchParams.set('location', search.location);
  if (li.postedWithinDays) u.searchParams.set('f_TPR', `r${Math.round(li.postedWithinDays * 86400)}`);
  if (li.remoteOnly || remote) u.searchParams.set('f_WT', '2');
  u.searchParams.set('sortBy', 'DD');
  return u.toString();
}

export async function fetchLinkedIn(spec, token, { signal, log = () => {} } = {}) {
  const li = spec.linkedin;
  const all = [];
  for (const search of spec.searches) {
    const input = {
      urls: [linkedInSearchUrl(search, li)],
      count: li.maxResultsPerSearch,
      scrapeCompany: false,
      ...spec.apify.linkedinInputOverrides,
    };
    const items = await runActor(spec.apify.linkedinActor, input, token, {
      maxMinutes: spec.apify.maxRunMinutes,
      maxItems: li.maxResultsPerSearch,
      signal,
    });
    log(`LinkedIn "${search.keywords}": ${items.length}`);
    all.push(...items);
  }
  return all;
}

export async function fetchIndeedApify(spec, token, { signal, log = () => {} } = {}) {
  const ind = spec.indeed;
  const all = [];
  for (const search of spec.searches) {
    const input = {
      position: search.keywords,
      location: search.location,
      country: ind.country,
      maxItems: ind.maxResultsPerSearch,
      saveOnlyUniqueItems: true,
      parseCompanyDetails: false,
      followApplyRedirects: false,
      ...spec.apify.indeedInputOverrides,
    };
    const items = await runActor(spec.apify.indeedActor, input, token, {
      maxMinutes: spec.apify.maxRunMinutes,
      maxItems: ind.maxResultsPerSearch,
      signal,
    });
    log(`Indeed "${search.keywords}": ${items.length}`);
    all.push(...items);
  }
  return all;
}

export async function fetchIndeedHasData(spec, apiKey, { signal, log = () => {}, url = HASDATA_MCP_URL } = {}) {
  if (!apiKey) throw new SourceError('Add your HasData API key, or switch Indeed to Apify.', { auth: true });
  const client = new McpHttpClient(url, { 'x-api-key': apiKey }, { signal });
  try {
    try {
      await client.connect();
    } catch (e) {
      if (e?.name === 'AbortError') throw e;
      if (e.network) {
        throw new SourceError(
          'HasData could not be reached from this browser. It may not accept browser requests. Switch Indeed to Apify, or use the email alerts kit, which runs on a server.',
          { network: true }
        );
      }
      if (e.code === 401 || e.code === 403) throw new SourceError('HasData rejected the API key.', { auth: true });
      throw new SourceError(`HasData: ${e.message}`);
    }
    const tools = await client.listTools();
    const tool = tools.find((t) => /getJobListings/i.test(t.name));
    if (!tool) throw new SourceError('HasData did not offer an Indeed job search tool.');

    const all = [];
    for (const search of spec.searches) {
      let start = 0;
      let got = 0;
      for (let page = 0; page < spec.indeed.pagesPerSearch; page++) {
        const args = { keyword: search.keywords, location: search.location || '', sort: spec.indeed.sort };
        if (spec.indeed.domain) args.domain = spec.indeed.domain;
        if (start) args.start = start;
        const data = toolJson(await client.callTool(tool.name, args));
        const jobs = Array.isArray(data.jobs) ? data.jobs : [];
        all.push(...jobs);
        got += jobs.length;
        log(`Indeed "${search.keywords}" page ${page + 1}: ${jobs.length}`);
        start = nextStart(data);
        if (!start || got >= spec.indeed.maxResultsPerSearch) break;
      }
    }
    return all;
  } finally {
    await client.close();
  }
}

function nextStart(data) {
  const next = data?.pagination?.nextPage;
  if (!next) return null;
  try {
    const v = new URL(next).searchParams.get('start');
    return v ? Number(v) : null;
  } catch {
    return null;
  }
}
