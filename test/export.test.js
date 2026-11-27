import { test } from 'node:test';
import assert from 'node:assert/strict';
import { csvCell, toCsv, describePlan, exportFilename } from '../app/js/export.js';
import { sanitizeSpec } from '../core/spec.js';

test('CSV cells neutralise spreadsheet formulas', () => {
  for (const evil of ['=HYPERLINK("http://x","click")', '+1+1', '-2+3', '@SUM(A1)', '\tx', '\r=1', '\n=1', '  =1']) {
    assert.match(csvCell(evil), /^"'/, `${JSON.stringify(evil)} should be prefixed`);
  }
  assert.equal(csvCell('Senior "Lead" engineer'), '"Senior ""Lead"" engineer"');
  assert.equal(csvCell(null), '""');
  assert.equal(csvCell('a\r\nb'), '"a\nb"');
  assert.equal(csvCell('£90,000 - £115,000'), '"£90,000 - £115,000"', 'ranges in the middle are untouched');
});

test('toCsv builds a header, one row per job, BOM and CRLF', () => {
  const jobs = [
    { title: '=cmd|calc', company: 'Acme', location: 'London', salary: '', source: 'indeed', url: 'https://uk.indeed.com/viewjob?jk=1', postedAt: '2026-11-25T00:00:00Z', firstSeen: '2026-11-27T06:41:00Z', active: true, alsoOn: [{ source: 'linkedin', url: 'https://www.linkedin.com/jobs/view/1' }] },
    { title: 'Designer', company: 'B', location: '', source: 'linkedin', url: 'https://www.linkedin.com/jobs/view/2', postedText: '3 days ago', firstSeen: '2026-11-20T06:41:00Z', active: false,
      mark: { status: 'rejected', appliedAt: '2026-11-21T09:00:00Z', rejectedAt: '2026-11-26T15:00:00Z' } },
  ];
  const csv = toCsv(jobs, { isNew: (j) => j.title.startsWith('=') });
  assert.ok(csv.startsWith('﻿"Title","Company"'));
  const lines = csv.slice(1).trimEnd().split('\r\n');
  assert.equal(lines.length, 3);
  assert.match(lines[0], /"First found","Listing","Status","Applied date","Rejected date","New since last viewed","Link"/);
  assert.match(lines[1], /^"'=cmd\|calc","Acme","London","","Indeed","LinkedIn: https:\/\/www.linkedin.com\/jobs\/view\/1","2026-11-25","2026-11-27","Open","","","","Yes","https:\/\/uk.indeed.com/);
  assert.match(lines[2], /"3 days ago","2026-11-20","No longer listed","Rejected","2026-11-21","2026-11-26",""/);
});

test('plan description and filenames', () => {
  const d = describePlan(sanitizeSpec({ searches: [{ keywords: 'Designer', location: 'Remote' }, { keywords: 'UX' }], indeed: { country: 'GB' }, linkedin: { remoteOnly: true }, filters: { excludeCompanies: ['Acme'] } }));
  assert.deepEqual(d.searches, ['Designer in Remote', 'UX']);
  assert.equal(d.sources, 'Indeed (GB) and LinkedIn (remote only)');
  assert.match(d.filters, /leaving out Acme/);
  assert.equal(exportFilename('csv', new Date('2026-11-27T10:00:00Z')), 'sextant-jobs-2026-11-27.csv');
});
