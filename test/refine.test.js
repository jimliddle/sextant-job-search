import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeRefine, linkedinFilters, apolloIndustries, indeedQuery, titleExclusions, onlyJuniorLevels, INDUSTRIES, EXPERIENCE } from '../core/refine.js';
import { linkedInSearchUrl, fetchLinkedInApollo } from '../core/sources.js';
import { applyFilters } from '../core/filters.js';
import { fromHasData } from '../core/normalize.js';
import { sanitizeSpec } from '../core/spec.js';

const now = new Date('2026-11-27T07:00:00Z');

test('sanitize keeps only known values, in level order', () => {
  const r = sanitizeRefine({ experience: ['associate', 'entry', 'entry', 'boss'], industries: ['software', 'x'], excludeSeniorTitles: 'yes' });
  assert.deepEqual(r, { experience: ['entry', 'associate'], industries: ['software'], excludeSeniorTitles: false });
  assert.deepEqual(sanitizeRefine(undefined), { experience: [], industries: [], excludeSeniorTitles: false });
});

test('LinkedIn codes: experience f_E and industry f_I', () => {
  assert.deepEqual(EXPERIENCE.map((e) => e.linkedin), ['1', '2', '3', '4', '5', '6']);
  assert.deepEqual(INDUSTRIES.find((i) => i.id === 'software').linkedin, ['4']);
  assert.deepEqual(INDUSTRIES.find((i) => i.id === 'it_services').linkedin, ['96']);
  const f = linkedinFilters(sanitizeRefine({ experience: ['entry', 'associate'], industries: ['software', 'financial'] }));
  assert.deepEqual(f, { f_E: '2,3', f_I: '4,43,41' });
  assert.deepEqual(linkedinFilters(sanitizeRefine({})), {});
  const u = new URL(linkedInSearchUrl({ keywords: 'Account Executive', location: 'London' }, { postedWithinDays: 7 }, sanitizeRefine({ experience: ['entry'], industries: ['software'] })));
  assert.equal(u.searchParams.get('f_E'), '2');
  assert.equal(u.searchParams.get('f_I'), '4');
});

test('Indeed query adds industry words as alternatives', () => {
  assert.equal(indeedQuery('Account Executive', sanitizeRefine({ industries: ['software'] })), 'Account Executive (software OR SaaS)');
  assert.equal(indeedQuery('Nurse', sanitizeRefine({ industries: ['health'] })), 'Nurse (healthcare OR "health care" OR medical)');
  assert.equal(indeedQuery('Nurse', sanitizeRefine({})), 'Nurse');
});

test('Apollo gets industry names in the company search', async () => {
  assert.deepEqual(apolloIndustries(sanitizeRefine({ industries: ['software', 'it_services'] })), ['computer software', 'information technology & services']);
  const urls = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url) => { urls.push(String(url)); return new Response(JSON.stringify({ organizations: [] }), { status: 200 }); };
  try {
    const spec = sanitizeSpec({ searches: [{ keywords: 'Account Executive' }], linkedin: { provider: 'apollo' }, refine: { industries: ['software'] } });
    await fetchLinkedInApollo(spec, 'k', { now });
  } finally {
    globalThis.fetch = real;
  }
  assert.deepEqual(new URL(urls[0]).searchParams.getAll('organization_industries[]'), ['computer software']);
});

test('senior titles and the internship exception', () => {
  const mk = (title) => fromHasData({ title, company: 'C', url: `https://www.indeed.com/viewjob?jk=${title.replace(/\W/g, '')}` }, now);
  const jobs = ['Account Executive', 'Senior Account Executive', 'Sr. Account Executive', 'Enterprise Account Executive', 'Head of Sales', 'Sales Intern', 'Team Leader'].map(mk);
  const keep = (refine, words = ['intern']) => applyFilters(jobs, { excludeTitleWords: words }, now, sanitizeRefine(refine)).map((j) => j.title);
  assert.deepEqual(keep({ excludeSeniorTitles: true }), ['Account Executive', 'Team Leader'], '"lead" is a whole word, so Team Leader stays');
  assert.deepEqual(keep({}), ['Account Executive', 'Senior Account Executive', 'Sr. Account Executive', 'Enterprise Account Executive', 'Head of Sales', 'Team Leader']);
  assert.ok(keep({ experience: ['internship'] }).includes('Sales Intern'), 'choosing Internship stops "intern" being filtered out');
  assert.deepEqual(titleExclusions(['intern', 'junior'], sanitizeRefine({ experience: ['internship'] })), ['junior']);
  assert.equal(onlyJuniorLevels(['entry', 'associate']), true);
  assert.equal(onlyJuniorLevels(['entry', 'mid_senior']), false);
  assert.equal(onlyJuniorLevels([]), false);
});
