// Fetching from Apify (Indeed + LinkedIn actors) and HasData (Indeed MCP).
// Works in browsers and Node 20+. Every function accepts an AbortSignal.
import { McpHttpClient, toolJson } from './mcp.js';
import { linkedinFilters, apolloIndustries, indeedQuery, defaultRefine } from './refine.js';

const APIFY = 'https://api.apify.com/v2';
export const HASDATA_MCP_URL = 'https://mcp.hasdata.com/mcp?apis=indeed';
export const APOLLO_API = 'https://api.apollo.io/api/v1';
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

export function linkedInSearchUrl(search, li, refine = defaultRefine()) {
  const u = new URL('https://www.linkedin.com/jobs/search/');
  u.searchParams.set('keywords', search.keywords);
  const remote = /^remote$/i.test(search.location || '');
  if (search.location && !remote) u.searchParams.set('location', search.location);
  if (li.postedWithinDays) u.searchParams.set('f_TPR', `r${Math.round(li.postedWithinDays * 86400)}`);
  if (li.remoteOnly || remote) u.searchParams.set('f_WT', '2');
  for (const [k, v] of Object.entries(linkedinFilters(refine))) u.searchParams.set(k, v);
  u.searchParams.set('sortBy', 'DD');
  return u.toString();
}

export async function fetchLinkedIn(spec, token, { signal, log = () => {} } = {}) {
  const li = spec.linkedin;
  const all = [];
  for (const search of spec.searches) {
    const input = {
      urls: [linkedInSearchUrl(search, li, spec.refine)],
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
      position: indeedQuery(search.keywords, spec.refine),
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
        const args = { keyword: indeedQuery(search.keywords, spec.refine), location: search.location || '', sort: spec.indeed.sort };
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

/* ---------------- Apollo.io ---------------- */

async function apolloFetch(path, apiKey, init = {}, signal) {
  let res;
  try {
    res = await fetch(`${APOLLO_API}${path}`, {
      ...init,
      signal,
      headers: { 'x-api-key': apiKey, 'Content-Type': 'application/json', Accept: 'application/json', 'Cache-Control': 'no-cache' },
    });
  } catch (e) {
    if (e?.name === 'AbortError') throw e;
    throw new SourceError(
      'Apollo.io could not be reached from this browser. It may not accept browser requests. Switch LinkedIn to Apify, or use the email alerts kit, which runs on a server.',
      { network: true }
    );
  }
  if (res.ok) return res.json();
  let msg = '';
  try {
    const body = await res.json();
    msg = body?.error || body?.message || '';
  } catch {
    /* not json */
  }
  msg = String(msg).slice(0, 200);
  if (res.status === 401) throw new SourceError('Apollo.io rejected the API key.', { auth: true });
  if (res.status === 403) {
    throw new SourceError(
      `Apollo.io refused the request${msg ? `: ${msg}` : ''}. Company search needs a paid Apollo plan (or a free account registered with a work email), and a scoped key must allow mixed_companies/search and organizations/job_postings.`,
      { auth: true }
    );
  }
  if (res.status === 429) throw new SourceError('Apollo.io rate limit reached. Try again later.');
  throw new SourceError(`Apollo.io returned ${res.status}${msg ? `: ${msg}` : ''}`);
}

const STOP = new Set(['and', 'or', 'the', 'a', 'an', 'of', 'in', 'for', 'to', 'with', 'at']);

/** Does a posting title contain every meaningful word of the search keywords? */
export function titleMatches(title, keywords) {
  const t = String(title || '').toLowerCase();
  const words = String(keywords || '').toLowerCase().split(/[^a-z0-9+#.]+/).filter((w) => w && !STOP.has(w));
  return words.length > 0 && words.every((w) => t.includes(w));
}

/**
 * Apollo has no keyword job search. Find companies with matching open roles,
 * then read each company's postings and keep those whose title matches.
 * Credits: 1 for the company search plus 1 per company checked.
 */
export async function fetchLinkedInApollo(spec, apiKey, { signal, log = () => {}, now = new Date() } = {}) {
  if (!apiKey) throw new SourceError('Add your Apollo.io API key, or switch LinkedIn to Apify.', { auth: true });
  const li = spec.linkedin;
  const since = new Date(now.getTime() - li.postedWithinDays * 86400e3).toISOString().slice(0, 10);
  const all = [];
  for (const search of spec.searches) {
    const q = new URLSearchParams();
    q.append('q_organization_job_titles[]', search.keywords);
    const remote = /^remote$/i.test(search.location || '');
    if (search.location && !remote) q.append('organization_job_locations[]', search.location);
    q.append('organization_job_posted_at_range[min]', since);
    for (const name of apolloIndustries(spec.refine || defaultRefine())) q.append('organization_industries[]', name);
    q.append('per_page', String(li.apolloCompaniesPerSearch));
    q.append('page', '1');
    const found = await apolloFetch(`/mixed_companies/search?${q}`, apiKey, { method: 'POST', body: '{}' }, signal);
    const orgs = [...(found.organizations || []), ...(found.accounts || [])]
      .filter((o) => o && typeof o.id === 'string' && /^[a-f0-9]{8,40}$/i.test(o.organization_id || o.id))
      .slice(0, li.apolloCompaniesPerSearch);
    let kept = 0;
    for (const org of orgs) {
      if (kept >= li.maxResultsPerSearch) break;
      const id = encodeURIComponent(org.organization_id || org.id);
      const data = await apolloFetch(`/organizations/${id}/job_postings?per_page=100&page=1`, apiKey, {}, signal);
      for (const p of data.organization_job_postings || []) {
        if (!titleMatches(p.title, search.keywords)) continue;
        all.push({ ...p, _company: org.name || '' });
        if (++kept >= li.maxResultsPerSearch) break;
      }
    }
    log(`Apollo "${search.keywords}": ${orgs.length} companies, ${kept} matching jobs`);
  }
  return all;
}

/* ---------------- Google Jobs (Apify) ---------------- */

/** Google Jobs' date filter values, from the plan's "Posted within" days. */
export function googleDatePosted(days) {
  if (days <= 1) return 'today';
  if (days <= 3) return '3days';
  if (days <= 7) return 'week';
  return 'month';
}

/** Google uses "uk" rather than "gb" for the United Kingdom. */
export const googleCountry = (code) => (String(code || 'US').toUpperCase() === 'GB' ? 'uk' : String(code || 'us').toLowerCase());

export function googleJobsInput(spec, search) {
  const remote = /^remote$/i.test(search.location || '');
  const max = spec.google.maxResultsPerSearch;
  return {
    keywords: [indeedQuery(search.keywords, spec.refine || defaultRefine())],
    locations: search.location && !remote ? [search.location] : [],
    country: googleCountry(spec.indeed.country),
    datePosted: googleDatePosted(spec.filters.maxAgeDays),
    maxItems: max,
    maxPagesPerQuery: Math.min(20, Math.max(1, Math.ceil(max / 10))),
    ...(remote ? { workFromHome: true } : {}),
    ...spec.apify.googleInputOverrides,
  };
}

export async function fetchGoogleJobs(spec, token, { signal, log = () => {} } = {}) {
  const all = [];
  for (const search of spec.searches) {
    const items = await runActor(spec.apify.googleActor, googleJobsInput(spec, search), token, {
      maxMinutes: spec.apify.maxRunMinutes,
      maxItems: spec.google.maxResultsPerSearch,
      signal,
    });
    log(`Google Jobs "${search.keywords}": ${items.length}`);
    all.push(...items);
  }
  return all;
}
