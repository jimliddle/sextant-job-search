import { describeRefine } from './core/refine.js';
import { siteLabel } from './core/normalize.js';

// CSV export, and the details printed at the top of a PDF.
// Job text comes from scraped pages, so every CSV cell is guarded against
// spreadsheet formula injection: a cell that starts with = + - @ tab or return
// is prefixed with an apostrophe so Excel, Sheets and Numbers treat it as text.

const SOURCE_NAME = { indeed: 'Indeed', linkedin: 'LinkedIn', apollo: 'Apollo.io' };

export function csvCell(value) {
  let s = value === null || value === undefined ? '' : String(value);
  // Leading whitespace can hide a formula character from a naive check, so look past it.
  if (/^[\s]*[=+\-@]/.test(s) || /^[\t\r\n]/.test(s)) s = `'${s}`;
  s = s.replace(/\r\n?/g, '\n');
  return `"${s.replace(/"/g, '""')}"`;
}

const day = (iso) => (iso ? iso.slice(0, 10) : '');

export function toCsv(jobs, { isNew = () => false } = {}) {
  const header = ['Title', 'Company', 'Location', 'Salary', 'Source', 'Also on', 'Posted', 'First found', 'Listing', 'Status', 'Applied date', 'Rejected date', 'New since last viewed', 'Link'];
  const rows = jobs.map((j) => [
    j.title,
    j.company,
    j.location,
    j.salary,
    SOURCE_NAME[j.source] || j.source,
    (j.alsoOn || []).map((a) => `${siteLabel(a.url)}: ${a.url}`).join('\n'),
    j.postedAt ? day(j.postedAt) : j.postedText || '',
    day(j.firstSeen),
    j.active ? 'Open' : 'No longer listed',
    { applied: 'Applied', rejected: 'Rejected' }[j.mark?.status] || '',
    day(j.mark?.appliedAt),
    day(j.mark?.rejectedAt),
    isNew(j) && !j.mark ? 'Yes' : '',
    j.url,
  ]);
  // Byte order mark so Excel opens the file as UTF-8 (salaries in £, € and so on).
  return '﻿' + [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

export function exportFilename(ext, date = new Date()) {
  return `sextant-jobs-${date.toISOString().slice(0, 10)}.${ext}`;
}

/** Plain-language description of the search plan for the top of a printout. */
export function describePlan(spec) {
  const searches = spec.searches.map((s) => (s.location ? `${s.keywords} in ${s.location}` : s.keywords));
  const sources = [];
  if (spec.indeed.enabled) sources.push(`Indeed (${spec.indeed.country})`);
  if (spec.linkedin.enabled) {
    const via = spec.linkedin.provider === 'apollo' ? 'LinkedIn via Apollo.io' : 'LinkedIn';
    sources.push(spec.linkedin.remoteOnly && spec.linkedin.provider !== 'apollo' ? `${via} (remote only)` : via);
  }
  const filters = [`posted within ${spec.filters.maxAgeDays} days`];
  if (spec.filters.excludeTitleWords.length) filters.push(`leaving out titles with ${spec.filters.excludeTitleWords.join(', ')}`);
  if (spec.filters.excludeCompanies.length) filters.push(`leaving out ${spec.filters.excludeCompanies.join(', ')}`);
  if (spec.filters.includeAny.length) filters.push(`mentioning ${spec.filters.includeAny.join(' or ')}`);
  const r = describeRefine(spec.refine);
  if (r.seniorTitles) filters.push('leaving out senior titles');
  const list = sources.length > 1 ? `${sources.slice(0, -1).join(', ')} and ${sources.at(-1)}` : sources[0] || '';
  return { searches, sources: list, filters: filters.join('; '), experience: r.experience, industries: r.industries };
}
