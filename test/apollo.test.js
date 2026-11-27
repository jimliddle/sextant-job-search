import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fetchLinkedInApollo, titleMatches } from '../core/sources.js';
import { fromApollo } from '../core/normalize.js';
import { sanitizeSpec } from '../core/spec.js';
import { runSearch } from '../core/pipeline.js';

const realFetch = globalThis.fetch;
afterEach(() => (globalThis.fetch = realFetch));
const now = new Date('2026-11-27T07:00:00Z');
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

test('title matching uses every meaningful keyword', () => {
  assert.equal(titleMatches('Senior Product Designer (Mobile)', 'product designer'), true);
  assert.equal(titleMatches('Designer', 'product designer'), false);
  assert.equal(titleMatches('Head of Sales', 'head of sales'), true);
  assert.equal(titleMatches('Anything', ''), false);
});

test('Apollo: company search, then postings per company, filtered by title', async () => {
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || 'GET', key: init.headers?.['x-api-key'] });
    if (String(url).includes('/mixed_companies/search')) {
      return json({ organizations: [
        { id: '5e66b6381e05b4008c8331b8', name: 'Octopus Energy' },
        { id: '5e66b6381e05b4008c8331b9', name: 'Example Ltd' },
        { id: 'not-an-id!', name: 'Bad' },
      ] });
    }
    if (String(url).includes('5e66b6381e05b4008c8331b8/job_postings')) {
      return json({ organization_job_postings: [
        { id: 'a', title: 'Senior Software Engineer', url: 'https://www.linkedin.com/jobs/view/4100000001', city: 'London', state: null, country: 'United Kingdom', posted_at: '2026-11-25T00:00:00Z' },
        { id: 'b', title: 'Office Manager', url: 'https://www.linkedin.com/jobs/view/4100000002', country: 'United Kingdom' },
      ] });
    }
    return json({ organization_job_postings: [
      { id: 'c', title: 'Software Engineer', url: 'https://careers.example.com/123', city: 'London', country: 'United Kingdom', posted_at: '2026-11-26T00:00:00Z' },
    ] });
  };
  const spec = sanitizeSpec({ searches: [{ keywords: 'Software Engineer', location: 'London' }], linkedin: { provider: 'apollo', apolloCompaniesPerSearch: 5, postedWithinDays: 7 } });
  const items = await fetchLinkedInApollo(spec, 'k123', { now });

  const search = new URL(calls[0].url);
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].key, 'k123');
  assert.equal(search.searchParams.get('q_organization_job_titles[]'), 'Software Engineer');
  assert.equal(search.searchParams.get('organization_job_locations[]'), 'London');
  assert.equal(search.searchParams.get('organization_job_posted_at_range[min]'), '2026-11-20');
  assert.equal(search.searchParams.get('per_page'), '5');
  assert.equal(calls.length, 3, 'one search + one call per valid company (bad id skipped)');
  assert.deepEqual(items.map((i) => i.title), ['Senior Software Engineer', 'Software Engineer']);
  assert.equal(items[0]._company, 'Octopus Energy');

  const jobs = items.map((i) => fromApollo(i, now));
  assert.equal(jobs[0].source, 'linkedin', 'LinkedIn links are labelled LinkedIn');
  assert.equal(jobs[0].url, 'https://www.linkedin.com/jobs/view/4100000001');
  assert.equal(jobs[0].location, 'London, United Kingdom');
  assert.equal(jobs[1].source, 'apollo', 'other links are labelled Apollo.io');
});

test('Apollo: remote searches send no location; credit cap respected', async () => {
  const urls = [];
  globalThis.fetch = async (url) => {
    urls.push(String(url));
    if (String(url).includes('/mixed_companies/search')) {
      return json({ organizations: Array.from({ length: 30 }, (_, i) => ({ id: `5e66b6381e05b4008c83${String(i).padStart(4, '0')}`, name: `Co ${i}` })) });
    }
    return json({ organization_job_postings: [] });
  };
  const spec = sanitizeSpec({ searches: [{ keywords: 'Designer', location: 'Remote' }], linkedin: { provider: 'apollo', apolloCompaniesPerSearch: 3 } });
  await fetchLinkedInApollo(spec, 'k', { now });
  assert.equal(new URL(urls[0]).searchParams.get('organization_job_locations[]'), null);
  assert.equal(urls.length, 4, 'stops at apolloCompaniesPerSearch');
});

test('Apollo: helpful errors', async () => {
  const spec = sanitizeSpec({ searches: [{ keywords: 'x' }], linkedin: { provider: 'apollo' } });
  await assert.rejects(fetchLinkedInApollo(spec, ''), /Add your Apollo.io API key/);
  globalThis.fetch = async () => json({ error: 'Invalid access credentials.' }, 401);
  await assert.rejects(fetchLinkedInApollo(spec, 'k', { now }), /rejected the API key/);
  globalThis.fetch = async () => json({ error: 'This endpoint is only available to Apollo users on paid plans.' }, 403);
  await assert.rejects(fetchLinkedInApollo(spec, 'k', { now }), /paid plans.*paid Apollo plan/s);
  globalThis.fetch = async () => { throw new TypeError('Failed to fetch'); };
  await assert.rejects(fetchLinkedInApollo(spec, 'k', { now }), /could not be reached from this browser/);
});

test('pipeline: Apollo failure keeps its earlier jobs open', async () => {
  const spec = sanitizeSpec({ searches: [{ keywords: 'Eng' }], indeed: { enabled: false }, linkedin: { provider: 'apollo' } });
  const prev = { jobs: [{ key: 'k1', source: 'apollo', title: 'Eng', company: 'A', url: 'https://x.example/1', firstSeen: '2026-11-20T00:00:00.000Z', lastSeen: '2026-11-26T00:00:00.000Z', active: true }], seen: {} };
  await assert.rejects(runSearch(spec, { apollo: 'k' }, prev, { now, fetchers: { linkedinApollo: async () => { throw new Error('boom'); } } }), /boom/);
  const spec2 = sanitizeSpec({ searches: [{ keywords: 'Eng' }], indeed: { provider: 'apify' }, linkedin: { provider: 'apollo' } });
  const res = await runSearch(spec2, { apify: 't', apollo: 'k' }, prev, {
    now,
    fetchers: { indeedApify: async () => [], linkedinApollo: async () => { throw new Error('Apollo down'); } },
  });
  assert.equal(res.jobs.find((j) => j.key === 'k1').active, true);
  assert.equal(res.sources.find((s) => s.source === 'linkedin').provider, 'apollo');
});
