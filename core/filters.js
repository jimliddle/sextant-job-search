// Applies the user's job spec filters and removes duplicates.
import { crossSourceKey, boardOf } from './normalize.js';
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

/** Which listing to keep as the main one: the employer's own page, then LinkedIn, then Indeed. */
function priority(job) {
  if (!boardOf(job.url)) return 0;
  return { linkedin: 1, indeed: 2 }[job.source] ?? 3;
}

/**
 * Shows each job once. Two listings are the same job when:
 *   - they share a job link or ID (an Apollo.io result can carry the same
 *     LinkedIn link as an Apify one), or
 *   - they have the same title, company and city after tidying, on any site
 *     (which also folds reposts of the same job).
 * The other listings are kept as "also on" links, and their keys are remembered
 * so the job isn't reported as new when it turns up somewhere else later.
 */
export function dedupe(jobs) {
  const ordered = jobs.map((j, i) => [j, i]).sort((a, b) => priority(a[0]) - priority(b[0]) || a[1] - b[1]).map(([j]) => j);
  const byKey = new Map();
  const byNear = new Map();
  const out = [];

  for (const j of ordered) {
    const keys = [j.key, ...(j.altKeys || [])];
    const near = crossSourceKey(j);
    const twin = keys.map((k) => byKey.get(k)).find(Boolean) || (near && byNear.get(near));
    if (twin) {
      absorb(twin, j);
      for (const k of keys) if (!byKey.has(k)) byKey.set(k, twin);
      continue;
    }
    const kept = { ...j, alsoOn: [...(j.alsoOn || [])], altKeys: [...(j.altKeys || [])] };
    out.push(kept);
    for (const k of keys) byKey.set(k, kept);
    if (near) byNear.set(near, kept);
  }
  for (const j of out) {
    if (!j.alsoOn.length) delete j.alsoOn;
    if (!j.altKeys.length) delete j.altKeys;
  }
  return out;
}

function absorb(main, other) {
  const add = (source, url) => {
    if (url === main.url || main.alsoOn.some((a) => a.url === url) || main.alsoOn.length >= 5) return;
    main.alsoOn.push({ source: boardOf(url)?.source || source, url });
  };
  add(other.source, other.url);
  for (const a of other.alsoOn || []) add(a.source, a.url);
  for (const k of [other.key, ...(other.altKeys || [])]) {
    if (k !== main.key && !main.altKeys.includes(k) && main.altKeys.length < 20) main.altKeys.push(k);
  }
  if (!main.salary && other.salary) main.salary = other.salary;
  if (!main.postedAt && other.postedAt) main.postedAt = other.postedAt;
  if (!main.tags?.length && other.tags?.length) main.tags = other.tags;
  if (other.agency) main.agency = true;
}
