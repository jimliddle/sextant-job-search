import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fromGoogleJobs, fromApifyLinkedIn, fromHasData, fromApollo, canonicalUrl, normCompany, normTitle, siteLabel, crossSourceKey } from '../core/normalize.js';
import { dedupe } from '../core/filters.js';
import { merge } from '../core/merge.js';

const now = new Date('2026-11-27T07:00:00Z');
const li = (title, company, id, location = 'London') => fromApifyLinkedIn({ title, companyName: company, location, link: `https://www.linkedin.com/jobs/view/${id}` }, now);
const ind = (title, company, jk, location = 'London') => fromHasData({ title, company, location, url: `https://uk.indeed.com/viewjob?jk=${jk}` }, now);

test('links on other sites keep job IDs but lose tracking', () => {
  assert.equal(canonicalUrl('https://careers.acme.com/job?id=123&utm_source=g&ref=x'), 'https://careers.acme.com/job?id=123');
  assert.notEqual(canonicalUrl('https://careers.acme.com/job?id=1'), canonicalUrl('https://careers.acme.com/job?id=2'));
  assert.equal(canonicalUrl('https://boards.greenhouse.io/acme/jobs/5?gh_src=abc'), 'https://boards.greenhouse.io/acme/jobs/5');
  assert.equal(canonicalUrl('https://jobs.lever.co/acme/abc-123?lever-source=Google'), 'https://jobs.lever.co/acme/abc-123');
});

test('name tidying', () => {
  assert.equal(normCompany('The Acme Ltd.'), 'acme');
  assert.equal(normCompany('Acme Holdings Inc'), 'acme holdings');
  assert.equal(normTitle('Sr. Account Exec'), 'senior account executive');
  assert.equal(siteLabel('https://boards.greenhouse.io/x'), 'company site');
  assert.equal(siteLabel('https://www.glassdoor.co.uk/job'), 'Glassdoor');
  assert.equal(crossSourceKey({ title: 'Account Executive', company: '', location: 'London' }), null, 'no company, no near-match');
});

test('Google Jobs: employer page is the main link; LinkedIn and Indeed kept as also-on', () => {
  const g = fromGoogleJobs({
    title: 'Account Executive', companyName: 'Acme', location: 'London, UK', postedDate: '2026-11-25',
    applyUrl: 'https://www.linkedin.com/jobs/view/4098765432/',
    applyLinks: [
      { board: 'LinkedIn', url: 'https://www.linkedin.com/jobs/view/4098765432/?trk=g' },
      { board: 'Acme', url: 'https://jobs.lever.co/acme/abc?lever-source=Google' },
      { board: 'Indeed', url: 'https://uk.indeed.com/viewjob?jk=abc&from=g' },
    ],
  }, now);
  assert.equal(g.source, 'google');
  assert.equal(g.url, 'https://jobs.lever.co/acme/abc');
  assert.deepEqual(g.alsoOn.map((a) => a.source), ['linkedin', 'indeed']);
  assert.equal(g.postedAt, '2026-11-25T00:00:00.000Z');
  // datalume format, with a mismatched link dropped
  const d = fromGoogleJobs({ title: 'AE', company: 'B', applyUrl: 'https://b.example/jobs/1', applyLinks: [{ site: 'X', url: 'https://other.example/9', titleMatch: false }] }, now);
  assert.equal(d.url, 'https://b.example/jobs/1');
  assert.equal(d.alsoOn, undefined);
  assert.equal(fromGoogleJobs({ title: 'No links' }, now), null);
});

test('same job matched through a shared link even when the titles differ', () => {
  const linked = li('Account Executive - SMB', 'Acme', '4098765432');
  const google = fromGoogleJobs({ title: 'SMB Account Executive (London)', companyName: 'Acme Inc', location: 'London',
    applyLinks: [{ board: 'Acme', url: 'https://jobs.lever.co/acme/abc' }, { board: 'LinkedIn', url: 'https://www.linkedin.com/jobs/view/4098765432' }] }, now);
  const out = dedupe([linked, google]);
  assert.equal(out.length, 1);
  assert.equal(out[0].source, 'google', 'the employer page wins');
  assert.equal(out[0].url, 'https://jobs.lever.co/acme/abc');
  assert.ok(out[0].alsoOn.some((a) => a.url === 'https://www.linkedin.com/jobs/view/4098765432'));
  assert.ok(out[0].altKeys.includes(linked.key));
});

test('near matches and reposts fold; different cities and unknown companies do not', () => {
  const out = dedupe([
    ind('Sr. Account Executive', 'Acme Ltd', 'a1'),
    li('Senior Account Executive', 'Acme', '1111111'),
    li('Senior Account Executive', 'Acme', '2222222'), // repost on the same site
    li('Senior Account Executive', 'Acme', '3333333', 'Manchester'),
    ind('Account Executive', '', 'x1'),
    ind('Account Executive', '', 'x2'),
  ]);
  assert.equal(out.length, 4);
  const london = out.find((j) => j.location === 'London' && j.company);
  assert.equal(london.source, 'linkedin');
  assert.equal(london.alsoOn.length, 2);
});

test('a job seen through one listing is not new when another listing of it appears', () => {
  const linked = li('Account Executive', 'Acme', '4098765432');
  const run1 = merge(dedupe([linked]), { jobs: [] }, {}, { now, keepOnSiteDays: 14, rememberSeenDays: 180 });
  const later = new Date(now.getTime() + 86400e3);
  const google = fromGoogleJobs({ title: 'Account Executive (SMB)', companyName: 'Acme', location: 'London',
    applyLinks: [{ board: 'Acme', url: 'https://jobs.lever.co/acme/abc' }, { board: 'LinkedIn', url: 'https://www.linkedin.com/jobs/view/4098765432' }] }, later);
  const run2 = merge(dedupe([google]), { jobs: run1.jobs }, run1.seen, { now: later, keepOnSiteDays: 14, rememberSeenDays: 180 });
  assert.equal(run2.newJobs.length, 0);
  assert.equal(run2.jobs.length, 1, 'the LinkedIn listing is folded, not shown as closed');
  // Apollo result linking to the same LinkedIn job is folded by ID too
  const ap = fromApollo({ title: 'Account Exec', url: 'https://www.linkedin.com/jobs/view/4098765432', _company: 'Acme' }, now);
  assert.equal(dedupe([linked, ap]).length, 1);
});
