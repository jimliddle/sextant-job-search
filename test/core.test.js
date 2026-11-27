import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hash, canonicalUrl, safeHttpsUrl, parsePostedDate, fromHasData, fromApifyLinkedIn, fromApifyIndeed } from '../core/normalize.js';
import { applyFilters, dedupe } from '../core/filters.js';
import { merge } from '../core/merge.js';
import { buildEmail } from '../kit/scripts/lib/email.mjs';
import { linkedInSearchUrl } from '../core/sources.js';

const now = new Date('2026-11-27T07:00:00Z');

test('only https URLs are accepted', () => {
  assert.equal(safeHttpsUrl('javascript:alert(1)'), null);
  assert.equal(safeHttpsUrl('http://indeed.com/x'), null);
  assert.equal(safeHttpsUrl('data:text/html,hi'), null);
  assert.equal(safeHttpsUrl('https://user:pw@evil.com'), null);
  assert.ok(safeHttpsUrl('https://uk.indeed.com/viewjob?jk=1'));
});

test('canonical URLs strip tracking', () => {
  assert.equal(canonicalUrl('https://uk.indeed.com/rc/clk?jk=abc123&bb=zz'), 'https://uk.indeed.com/viewjob?jk=abc123');
  assert.equal(
    canonicalUrl('https://uk.linkedin.com/jobs/view/senior-eng-at-monzo-4012345678?refId=x&trackingId=y'),
    'https://www.linkedin.com/jobs/view/4012345678'
  );
  assert.equal(canonicalUrl('https://www.linkedin.com/jobs/view/4098765432/'), 'https://www.linkedin.com/jobs/view/4098765432');
  assert.equal(canonicalUrl('https://jobs.example.com/a?utm_source=x#top'), 'https://jobs.example.com/a');
});

test('relative dates parse', () => {
  assert.equal(parsePostedDate('Just posted', now), now.toISOString());
  assert.equal(parsePostedDate('3 days ago', now), '2026-11-24T07:00:00.000Z');
  assert.equal(parsePostedDate('30+ days ago', now), '2026-10-28T07:00:00.000Z');
  assert.equal(parsePostedDate('2 weeks ago', now), '2026-11-13T07:00:00.000Z');
  assert.equal(parsePostedDate('2026-11-20', now), '2026-11-20T00:00:00.000Z');
  assert.equal(parsePostedDate(1764226800000, now), '2025-11-27T07:00:00.000Z');
  assert.equal(parsePostedDate('sometime', now), null);
});

test('normalizers map each provider', () => {
  const h = fromHasData({ title: 'Eng', company: 'A', location: 'London', url: 'https://uk.indeed.com/viewjob?jk=x1', isoDate: '2026-11-25T00:00:00Z', salary: { min: 1, max: 2, type: 'YEARLY' } }, now);
  assert.equal(h.source, 'indeed');
  assert.equal(h.salary, '1 – 2 a year');
  const g = fromHasData({ title: 'Eng', url: 'https://uk.indeed.com/viewjob?jk=x9', salary: { min: 90000, max: 115000, currency: 'GBP', type: 'YEARLY' } }, now);
  assert.equal(g.salary, '£90,000 – £115,000 a year');
  const i = fromApifyIndeed({ positionName: 'Eng', company: 'A', url: 'https://uk.indeed.com/viewjob?jk=x2', postedAt: '1 day ago' }, now);
  assert.equal(i.title, 'Eng');
  assert.equal(fromApifyIndeed({ error: 'FOUND_NO_RESULTS' }, now), null);
  const l = fromApifyLinkedIn({ title: 'Eng', companyName: 'B', link: 'https://www.linkedin.com/jobs/view/1234567', salaryInfo: ['£1', '£2'] }, now);
  assert.equal(l.source, 'linkedin');
  assert.equal(l.salary, '£1 – £2');
  assert.equal(fromHasData({ title: 'x', url: 'javascript:alert(1)' }, now), null);
});

test('filters exclude words, companies, old posts', () => {
  const mk = (title, company = 'Co', days = 1) =>
    fromHasData({ title, company, url: `https://uk.indeed.com/viewjob?jk=${encodeURIComponent(title).replace(/\W/g, '')}`, isoDate: new Date(now - days * 86400e3).toISOString() }, now);
  const jobs = [mk('Senior Engineer'), mk('Junior Engineer'), mk('Internal Tools Engineer'), mk('Eng', 'Bad Co'), mk('Old Eng', 'Co', 60)];
  const out = applyFilters(jobs, { excludeTitleWords: ['junior', 'intern'], excludeCompanies: ['bad co'], maxAgeDays: 30 }, now);
  assert.deepEqual(out.map((j) => j.title), ['Senior Engineer', 'Internal Tools Engineer']); // "intern" doesn't match "Internal"
});

test('dedupe folds the same job across sources', () => {
  const a = fromHasData({ title: 'Senior Engineer', company: 'Monzo', location: 'London', url: 'https://uk.indeed.com/viewjob?jk=aa' }, now);
  const b = fromApifyLinkedIn({ title: 'Senior Engineer', companyName: 'Monzo', location: 'London, England', link: 'https://www.linkedin.com/jobs/view/1234567' }, now);
  const c = fromApifyLinkedIn({ title: 'Senior Engineer', companyName: 'Monzo', location: 'Manchester', link: 'https://www.linkedin.com/jobs/view/7654321' }, now);
  const out = dedupe([a, b, a, c]);
  assert.equal(out.length, 2);
  assert.equal(out[0].source, 'linkedin', 'LinkedIn ranks above Indeed as the main listing');
  assert.equal(out[0].alsoOn[0].source, 'indeed');
});

test('merge finds new jobs and remembers seen ones', () => {
  const j = (id) => ({ ...fromHasData({ title: `Job ${id}`, company: 'C', url: `https://uk.indeed.com/viewjob?jk=${id}` }, now) });
  const run1 = merge([j('a'), j('b')], { jobs: [] }, {}, { now, keepOnSiteDays: 14, rememberSeenDays: 180 });
  assert.equal(run1.newJobs.length, 2);

  const later = new Date(now.getTime() + 86400e3);
  const run2 = merge([j('b'), j('c')], { jobs: run1.jobs }, run1.seen, { now: later, keepOnSiteDays: 14, rememberSeenDays: 180 });
  assert.deepEqual(run2.newJobs.map((x) => x.title), ['Job c']);
  assert.equal(run2.jobs.find((x) => x.title === 'Job a').active, false);

  // A job that drops off the site and comes back isn't emailed again.
  const run3 = merge([j('a')], { jobs: [] }, run2.seen, { now: later, keepOnSiteDays: 14, rememberSeenDays: 180 });
  assert.equal(run3.newJobs.length, 0);

  // If a source fails, its old jobs stay active.
  const run4 = merge([], { jobs: run1.jobs }, run1.seen, { now: later, keepOnSiteDays: 14, rememberSeenDays: 180, failedSources: new Set(['indeed']) });
  assert.ok(run4.jobs.every((x) => x.active));
});

test('email escapes job text', () => {
  const job = { title: '<img src=x onerror=alert(1)>', company: 'A & B', location: '', url: 'https://x.com/"onmouseover=1', source: 'indeed' };
  const { html, subject } = buildEmail({ newJobs: [job], totalActive: 1, appUrl: 'javascript:bad', failedSources: [], cfg: { email: {} }, now });
  assert.ok(!html.includes('<img src=x'));
  assert.ok(html.includes('&lt;img'));
  assert.ok(html.includes('A &amp; B'));
  assert.ok(!html.includes('"onmouseover'));
  assert.ok(!html.includes('javascript:'));
  assert.match(subject, /1 new job \(/);
});

test('LinkedIn search URL', () => {
  const u = new URL(linkedInSearchUrl({ keywords: 'Staff Engineer', location: 'Remote' }, { postedWithinDays: 7 }));
  assert.equal(u.searchParams.get('keywords'), 'Staff Engineer');
  assert.equal(u.searchParams.get('f_WT'), '2');
  assert.equal(u.searchParams.get('f_TPR'), 'r604800');
  assert.equal(u.searchParams.get('location'), null);
});

import { sanitizeSpec, defaultSpec, expandSearches, searchesToRun } from '../core/spec.js';
import { runSearch } from '../core/pipeline.js';

test('hash is stable and well spread', () => {
  assert.equal(hash('abc'), hash('abc'));
  assert.notEqual(hash('abc'), hash('abd'));
  assert.match(hash('x'), /^[0-9a-f]{14}$/);
});

test('spec sanitizer bounds and cleans input', () => {
  const s = sanitizeSpec({
    searches: [{ keywords: '  Designer\u0000 ', location: 'Remote' }, { keywords: '' }, ...Array(20).fill({ keywords: 'x' })],
    filters: { excludeTitleWords: 'junior, , intern', maxAgeDays: 9999 },
    indeed: { provider: 'evil', domain: 'evil.com', country: 'gb', maxResultsPerSearch: 100000 },
    linkedin: { postedWithinDays: -5 },
    apify: { linkedinActor: '../../etc', indeedInputOverrides: [1, 2] },
  });
  assert.equal(s.searches.length, 10);
  assert.equal(s.searches[0].keywords, 'Designer');
  assert.deepEqual(s.filters.excludeTitleWords, ['junior', 'intern']);
  assert.equal(s.filters.maxAgeDays, 365);
  assert.equal(s.indeed.provider, 'apify');
  assert.equal(s.indeed.domain, 'www.indeed.com');
  assert.equal(s.indeed.country, 'GB');
  assert.equal(s.indeed.maxResultsPerSearch, 200);
  assert.equal(s.linkedin.postedWithinDays, 1);
  assert.equal(s.apify.linkedinActor, defaultSpec().apify.linkedinActor);
  assert.deepEqual(s.apify.indeedInputOverrides, {});
  assert.equal(sanitizeSpec({ indeed: { domain: 'uk.indeed.com' } }).indeed.domain, 'uk.indeed.com');
});

test('pipeline: one source failing keeps the other', async () => {
  const spec = sanitizeSpec({ searches: [{ keywords: 'Eng', location: 'London' }] });
  const res = await runSearch(spec, { apify: 't' }, { jobs: [], seen: {} }, {
    now,
    fetchers: {
      indeedApify: async () => { throw new Error('Apify rejected the API token.'); },
      linkedin: async () => [{ title: 'Eng', companyName: 'A', link: 'https://www.linkedin.com/jobs/view/1234567' }],
    },
  });
  assert.equal(res.newJobs.length, 1);
  assert.deepEqual(res.sources.map((s) => s.ok), [false, true]);
  assert.match(res.sources[0].error, /rejected/);
  await assert.rejects(
    runSearch(spec, {}, {}, { fetchers: { indeedApify: async () => { throw new Error('a'); }, linkedin: async () => { throw new Error('b'); } } }),
    /a/
  );
});

test('roles separated by commas become one search each', () => {
  assert.deepEqual(expandSearches([
    { keywords: 'Account Executive, Business Development Representative;  SDR ,, ', location: 'London' },
    { keywords: 'account executive', location: 'london' }, // same role and place again
    { keywords: 'Account Executive', location: 'Remote' },
  ]), [
    { keywords: 'Account Executive', location: 'London' },
    { keywords: 'Business Development Representative', location: 'London' },
    { keywords: 'SDR', location: 'London' },
    { keywords: 'Account Executive', location: 'Remote' },
  ]);
  const many = searchesToRun([{ keywords: Array.from({ length: 13 }, (_, i) => `Role ${i}`).join(', ') }]);
  assert.equal(many.list.length, 10);
  assert.equal(many.skipped, 3);
});

test('pipeline searches each comma-separated role and shows shared jobs once', async () => {
  const spec = sanitizeSpec({ searches: [{ keywords: 'Account Executive, Business Development Representative', location: 'London' }], indeed: { enabled: false } });
  let asked;
  const res = await runSearch(spec, { apify: 't' }, { jobs: [], seen: {} }, {
    now,
    fetchers: {
      linkedin: async (s) => {
        asked = s.searches.map((x) => x.keywords);
        // the same job comes back for both roles
        return [
          { title: 'Account Executive', companyName: 'A', location: 'London', link: 'https://www.linkedin.com/jobs/view/1000001' },
          { title: 'Account Executive', companyName: 'A', location: 'London', link: 'https://www.linkedin.com/jobs/view/1000001' },
          { title: 'Business Development Representative', companyName: 'B', location: 'London', link: 'https://www.linkedin.com/jobs/view/1000002' },
        ];
      },
    },
  });
  assert.deepEqual(asked, ['Account Executive', 'Business Development Representative']);
  assert.equal(res.jobs.length, 2);
});

test('pipeline drops sponsored Indeed ads by default', async () => {
  const spec = sanitizeSpec({ searches: [{ keywords: 'Eng' }], indeed: { provider: 'hasdata' }, linkedin: { enabled: false } });
  const res = await runSearch(spec, { hasdata: 'k' }, {}, {
    now,
    fetchers: { indeedHasData: async () => [
      { title: 'Ad', url: 'https://www.indeed.com/viewjob?jk=ad1', sponsored: true },
      { title: 'Real', url: 'https://www.indeed.com/viewjob?jk=re1' },
    ] },
  });
  assert.deepEqual(res.jobs.map((j) => j.title), ['Real']);
});

test('a job folded across sources is not new again when one listing disappears', () => {
  const ind = fromHasData({ title: 'Eng', company: 'Monzo', location: 'London', url: 'https://uk.indeed.com/viewjob?jk=mm1' }, now);
  const li = fromApifyLinkedIn({ title: 'Eng', companyName: 'Monzo', location: 'London', link: 'https://www.linkedin.com/jobs/view/7777777' }, now);
  const run1 = merge(dedupe([ind, li]), { jobs: [] }, {}, { now, keepOnSiteDays: 14, rememberSeenDays: 180 });
  assert.equal(run1.jobs.length, 1);
  const later = new Date(now.getTime() + 86400e3);
  const run2 = merge(dedupe([li]), { jobs: run1.jobs }, run1.seen, { now: later, keepOnSiteDays: 14, rememberSeenDays: 180 });
  assert.equal(run2.newJobs.length, 0);
  assert.equal(run2.jobs.length, 1, 'no duplicate closed entry');
  assert.equal(run2.jobs[0].firstSeen, run1.jobs[0].firstSeen);
});

import { checkApify, checkApollo, checkKeys } from '../core/check.js';
import { sourceWarning } from '../core/pipeline.js';

test('key checks: accepted, rejected, unreachable', async () => {
  const real = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push([String(url), init.headers]);
    if (String(url).includes('apify.com/v2/users/me')) {
      const auth = init.headers.Authorization;
      return new Response(auth === 'Bearer good' ? '{"data":{"username":"x"}}' : '{}', { status: auth === 'Bearer good' ? 200 : auth === 'Bearer limited' ? 403 : 401 });
    }
    if (String(url).includes('apollo.io/api/v1/auth/health')) {
      if (init.headers['x-api-key'] === 'down') throw new TypeError('Failed to fetch');
      return new Response(JSON.stringify({ healthy: true, is_logged_in: init.headers['x-api-key'] === 'good' }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  };
  try {
    assert.equal((await checkApify('good')).ok, true);
    assert.equal((await checkApify('bad')).ok, false);
    assert.equal((await checkApify('limited')).ok, null, 'a limited token is not blocked');
    assert.equal((await checkApollo('good')).ok, true);
    assert.equal((await checkApollo('bad')).ok, false, 'is_logged_in false means rejected');
    assert.equal((await checkApollo('down')).ok, null, "unreachable isn't treated as rejected");
    const both = await checkKeys({ apify: ' good ', apollo: 'bad' }, ['apify', 'apollo']);
    assert.deepEqual([both.apify.ok, both.apollo.ok], [true, false]);
    assert.ok(calls.every(([u]) => /\/users\/me$|\/auth\/health$/.test(u)), 'only the free endpoints are called');
  } finally {
    globalThis.fetch = real;
  }
});

test('source warnings: unreadable, partly readable, empty, fine', () => {
  assert.match(sourceWarning('linkedin', 'apify', { raw: 12, read: 0 }), /sent back 12 results, but Sextant couldn't read any.*Apify actor/);
  assert.match(sourceWarning('indeed', 'hasdata', { raw: 10, read: 3 }), /read only 3 of the 10 results from Indeed via HasData/);
  assert.match(sourceWarning('linkedin', 'apollo', { raw: 0, read: 0 }), /LinkedIn via Apollo.io found no jobs.*Apollo.io may have stopped/);
  assert.equal(sourceWarning('indeed', 'apify', { raw: 10, read: 9 }), null);
  assert.equal(sourceWarning('indeed', 'apify', { raw: 3, read: 1 }), null, 'too few results to judge');
});

test('pipeline reports how many results each source sent and how many were read', async () => {
  const spec = sanitizeSpec({ searches: [{ keywords: 'Eng' }] });
  const res = await runSearch(spec, { apify: 't' }, {}, {
    now,
    fetchers: {
      indeedApify: async () => [{ positionName: 'Eng', company: 'A', url: 'https://www.indeed.com/viewjob?jk=a1' }],
      // the actor changed its field names: nothing can be read
      linkedin: async () => Array.from({ length: 5 }, (_, i) => ({ job_name: 'Eng', job_link: `https://www.linkedin.com/jobs/view/90000${i}` })),
    },
  });
  const by = Object.fromEntries(res.sources.map((s) => [s.source, s]));
  assert.deepEqual([by.indeed.raw, by.indeed.read, by.indeed.warning], [1, 1, null]);
  assert.deepEqual([by.linkedin.raw, by.linkedin.read], [5, 0]);
  assert.match(by.linkedin.warning, /couldn't read any/);
});
