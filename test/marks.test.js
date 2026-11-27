import { test } from 'node:test';
import assert from 'node:assert/strict';
import { employerOf } from '../core/employer.js';
import { merge, carryMarks } from '../core/merge.js';
import { dedupe } from '../core/filters.js';
import { fromApifyLinkedIn, fromHasData, fromApollo } from '../core/normalize.js';

const now = new Date('2026-11-27T07:00:00Z');
const kind = (company, extra = {}, overrides) => employerOf({ company, ...extra }, overrides).kind;

test('real employers are linked; agencies, descriptions and blanks are not', () => {
  for (const c of ['Anthropic', 'Monzo Bank Ltd', 'The Hut Group', 'Hays Travel', 'Reed Smith LLP', 'Octopus Energy']) assert.equal(kind(c), 'employer', c);
  for (const c of ['Hays', 'Hays Specialist Recruitment Limited', 'Michael Page International', 'Robert Half', 'Randstad Technologies',
    'Acme Recruitment', 'Bright Staffing Solutions', 'Nexus Resourcing', 'TechTalent Executive Search', 'Reed']) assert.equal(kind(c), 'agency', c);
  for (const c of ['A startup in London', 'An award-winning fintech', 'Confidential', 'Our client', 'Leading SaaS business',
    'Stealth Startup', 'Fast-growing scale-up', 'Global technology company', 'Undisclosed', 'N/A']) assert.equal(kind(c), 'generic', c);
  assert.equal(kind(''), 'none');
  assert.equal(kind('   '), 'none');
  assert.equal(employerOf({ company: 'Anthropic' }).key, 'anthropic');
  assert.equal(employerOf({ company: 'Hays' }).key, null, 'no key unless it is an employer');
});

test('LinkedIn and Apollo industries mark agencies', () => {
  const li = fromApifyLinkedIn({ title: 'AE', companyName: 'Smith & Partners', link: 'https://www.linkedin.com/jobs/view/1', industries: 'Staffing and Recruiting' }, now);
  assert.equal(li.agency, true);
  assert.equal(kind(li.company, { agency: li.agency }), 'agency');
  const ap = fromApollo({ title: 'AE', url: 'https://www.linkedin.com/jobs/view/2', _company: 'Jones Talent', _industry: 'staffing & recruiting' }, now);
  assert.equal(ap.agency, true);
  const plain = fromApifyLinkedIn({ title: 'AE', companyName: 'Anthropic', link: 'https://www.linkedin.com/jobs/view/3', industries: 'Research Services' }, now);
  assert.equal(plain.agency, undefined);
  // an agency listing folded into an Indeed one keeps the hint
  const ind = fromHasData({ title: 'AE', company: 'Smith & Partners', location: 'London', url: 'https://uk.indeed.com/viewjob?jk=s1' }, now);
  const li2 = fromApifyLinkedIn({ title: 'AE', companyName: 'Smith & Partners', location: 'London', link: 'https://www.linkedin.com/jobs/view/4', industries: 'Staffing and Recruiting' }, now);
  assert.equal(dedupe([ind, li2])[0].agency, true);
});

test('the person can correct the guess either way, per company', () => {
  assert.equal(kind('Smith & Partners', {}, { 'smith and partners': 'agency' }), 'agency');
  assert.equal(kind('A Million Ads', {}, { 'a million ads': 'employer' }), 'employer');
  assert.equal(employerOf({ company: 'Hays' }, { hays: 'employer' }).key, 'hays');
  assert.equal(employerOf({ company: 'Monzo' }, { monzo: 'agency' }).overridden, true);
});

const li = (id, title = 'Account Executive', company = 'Acme') =>
  fromApifyLinkedIn({ title, companyName: company, location: 'London', link: `https://www.linkedin.com/jobs/view/${id}` }, now);
const opts = (when) => ({ now: when, keepOnSiteDays: 14, rememberSeenDays: 180 });

test('marked jobs keep their mark across searches and are never dropped', () => {
  const run1 = merge(dedupe([li(1000001), li(1000002, 'SDR')]), { jobs: [] }, {}, opts(now));
  const marked = run1.jobs.map((j) => (j.title === 'SDR' ? { ...j, mark: { status: 'applied', appliedAt: now.toISOString(), rejectedAt: null } } : j));
  // next day: both still listed, mark carried
  const day2 = new Date(now.getTime() + 86400e3);
  const run2 = merge(dedupe([li(1000001), li(1000002, 'SDR')]), { jobs: marked }, run1.seen, opts(day2));
  assert.equal(run2.jobs.find((j) => j.title === 'SDR').mark.status, 'applied');
  // two months later, neither listed: the unmarked one is gone, the marked one stays as closed
  const later = new Date(now.getTime() + 60 * 86400e3);
  const run3 = merge([], { jobs: run2.jobs }, run2.seen, opts(later));
  assert.deepEqual(run3.jobs.map((j) => [j.title, j.active]), [['SDR', false]]);
});

test('a mark follows the job when it is folded under another listing', () => {
  const linked = li(4098765432);
  const run1 = merge(dedupe([linked]), { jobs: [] }, {}, opts(now));
  const marked = run1.jobs.map((j) => ({ ...j, mark: { status: 'rejected', appliedAt: '2026-11-20T00:00:00Z', rejectedAt: '2026-11-26T00:00:00Z' } }));
  const later = new Date(now.getTime() + 86400e3);
  const employer = fromApollo({ title: 'Account Executive', url: 'https://jobs.lever.co/acme/abc', city: 'London', _company: 'Acme' }, later);
  const run2 = merge(dedupe([li(4098765432), employer]), { jobs: marked }, run1.seen, opts(later));
  assert.equal(run2.jobs.length, 1);
  assert.equal(run2.jobs[0].url, 'https://jobs.lever.co/acme/abc');
  assert.equal(run2.jobs[0].mark.status, 'rejected');
});

test('marks changed during a search win over the copy the search started from', () => {
  const a = { ...li(1), mark: { status: 'applied', appliedAt: '2026-11-01T00:00:00Z', rejectedAt: null } };
  const b = li(2);
  const c = { ...li(3, 'Gone'), mark: { status: 'applied', appliedAt: '2026-11-02T00:00:00Z', rejectedAt: null } };
  // the search started when a was applied and b unmarked; meanwhile a was cleared, b applied, c applied
  const result = [a, b];
  const latest = [li(1), { ...b, mark: { status: 'applied', appliedAt: '2026-11-27T00:00:00Z', rejectedAt: null } }, c];
  const out = carryMarks(result, latest);
  assert.equal(out.find((j) => j.key === a.key).mark, undefined);
  assert.equal(out.find((j) => j.key === b.key).mark.status, 'applied');
  assert.ok(out.some((j) => j.key === c.key && j.mark), 'a marked job the search no longer returned is kept');
});
