// Applies the user's job spec filters and removes duplicates.
import { crossSourceKey } from './normalize.js';
import { titleExclusions, defaultRefine } from './refine.js';

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const wordRe = (w) => new RegExp(`\\b${escapeRe(w.toLowerCase())}\\b`, 'i');

export function applyFilters(jobs, filters = {}, now = new Date(), refine = defaultRefine()) {
  const exclTitle = titleExclusions((filters.excludeTitleWords || []).filter(Boolean), refine).map(wordRe);
  const exclCompany = new Set((filters.excludeCompanies || []).map((c) => c.toLowerCase().trim()));
  const includeAny = (filters.includeAny || []).filter(Boolean).map(wordRe);
  const maxAgeMs = filters.maxAgeDays ? filters.maxAgeDays * 86400e3 : null;

  return jobs.filter((j) => {
    if (exclTitle.some((re) => re.test(j.title))) return false;
    if (exclCompany.has(j.company.toLowerCase())) return false;
    if (includeAny.length && !includeAny.some((re) => re.test(j._text))) return false;
    if (maxAgeMs && j.postedAt && now - new Date(j.postedAt) > maxAgeMs) return false;
    return true;
  });
}

/**
 * Removes exact duplicates (same canonical URL) and folds the same job seen on
 * both sources into one entry, remembering the other link in `alsoOn`.
 */
export function dedupe(jobs) {
  const byKey = new Map();
  const byCross = new Map();
  for (const j of jobs) {
    if (byKey.has(j.key)) continue;
    const ck = crossSourceKey(j);
    const twin = byCross.get(ck);
    if (twin && twin.source !== j.source) {
      twin.alsoOn = twin.alsoOn || [];
      if (!twin.alsoOn.some((a) => a.source === j.source)) twin.alsoOn.push({ source: j.source, url: j.url });
      byKey.set(j.key, twin);
      continue;
    }
    byKey.set(j.key, j);
    if (!byCross.has(ck)) byCross.set(ck, j);
  }
  return [...new Set(byKey.values())];
}
