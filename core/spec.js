import { defaultRefine, sanitizeRefine } from './refine.js';

// The search plan ("spec"): defaults, and a sanitizer that turns any input
// (form fields, stored data, a config file) into a safe, bounded spec.

export const LIMITS = { searches: 10, words: 30, wordLen: 60, keywordLen: 200, locationLen: 120, perSearch: 200 };

export function defaultSpec() {
  return {
    searches: [{ keywords: '', location: '' }],
    refine: defaultRefine(),
    filters: { includeAny: [], excludeTitleWords: ['intern', 'internship'], excludeCompanies: [], maxAgeDays: 30 },
    indeed: { enabled: true, provider: 'apify', domain: 'www.indeed.com', country: 'US', sort: 'date', pagesPerSearch: 2, maxResultsPerSearch: 30, includeSponsored: false },
    linkedin: { enabled: true, provider: 'apify', postedWithinDays: 7, remoteOnly: false, maxResultsPerSearch: 30, apolloCompaniesPerSearch: 10 },
    apify: {
      indeedActor: 'misceres~indeed-scraper',
      linkedinActor: 'curious_coder~linkedin-jobs-scraper',
      maxRunMinutes: 10,
      indeedInputOverrides: {},
      linkedinInputOverrides: {},
    },
  };
}

/**
 * The searches actually run. A search with several roles separated by commas
 * ("Account Executive, Business Development Representative") becomes one search
 * per role, each with the same location. Repeats are dropped, and the total is
 * capped at LIMITS.searches so a long list can't run up a big bill.
 */
export function expandSearches(searches = []) {
  const out = [];
  const seen = new Set();
  for (const s of searches) {
    for (const role of String(s?.keywords || '').split(/[,;]/)) {
      const keywords = role.replace(/\s+/g, ' ').trim();
      if (!keywords) continue;
      const location = s.location || '';
      const id = `${keywords.toLowerCase()}|${location.toLowerCase()}`;
      if (seen.has(id)) continue;
      seen.add(id);
      out.push({ keywords, location });
    }
  }
  return out;
}

/** expandSearches, capped, plus how many roles were left out by the cap. */
export function searchesToRun(searches) {
  const all = expandSearches(searches);
  return { list: all.slice(0, LIMITS.searches), skipped: Math.max(0, all.length - LIMITS.searches) };
}

const str = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '');
const int = (v, min, max, dflt) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : dflt;
};
const bool = (v, dflt) => (typeof v === 'boolean' ? v : dflt);
const words = (v) =>
  (Array.isArray(v) ? v : typeof v === 'string' ? v.split(',') : [])
    .map((w) => str(w, LIMITS.wordLen))
    .filter(Boolean)
    .slice(0, LIMITS.words);
const plainObject = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? JSON.parse(JSON.stringify(v)) : {});

const DOMAIN_RE = /^([a-z]{2}\.|www\.)?indeed\.com$|^[a-z]{2,3}\.indeed\.(com|co\.[a-z]{2}|[a-z]{2})$|^www\.indeed\.[a-z.]{2,6}$/;
const ACTOR_RE = /^[\w.-]{1,60}~[\w.-]{1,80}$/;

export function sanitizeSpec(input = {}) {
  const d = defaultSpec();
  const i = input || {};

  const searches = (Array.isArray(i.searches) ? i.searches : [])
    .map((s) => ({ keywords: str(s?.keywords, LIMITS.keywordLen), location: str(s?.location, LIMITS.locationLen) }))
    .filter((s) => s.keywords)
    .slice(0, LIMITS.searches);

  const f = i.filters || {};
  const ind = i.indeed || {};
  const li = i.linkedin || {};
  const ap = i.apify || {};
  const domain = str(ind.domain, 40).toLowerCase();

  return {
    searches,
    refine: sanitizeRefine(i.refine),
    filters: {
      includeAny: words(f.includeAny),
      excludeTitleWords: words(f.excludeTitleWords ?? d.filters.excludeTitleWords),
      excludeCompanies: words(f.excludeCompanies),
      maxAgeDays: int(f.maxAgeDays, 1, 365, d.filters.maxAgeDays),
    },
    indeed: {
      enabled: bool(ind.enabled, true),
      provider: ind.provider === 'hasdata' ? 'hasdata' : 'apify',
      domain: DOMAIN_RE.test(domain) ? domain : d.indeed.domain,
      country: /^[A-Za-z]{2}$/.test(ind.country || '') ? ind.country.toUpperCase() : d.indeed.country,
      sort: ind.sort === 'relevance' ? 'relevance' : 'date',
      pagesPerSearch: int(ind.pagesPerSearch, 1, 5, d.indeed.pagesPerSearch),
      maxResultsPerSearch: int(ind.maxResultsPerSearch, 5, LIMITS.perSearch, d.indeed.maxResultsPerSearch),
      includeSponsored: bool(ind.includeSponsored, false),
    },
    linkedin: {
      enabled: bool(li.enabled, true),
      provider: li.provider === 'apollo' ? 'apollo' : 'apify',
      apolloCompaniesPerSearch: int(li.apolloCompaniesPerSearch, 1, 25, d.linkedin.apolloCompaniesPerSearch),
      postedWithinDays: int(li.postedWithinDays, 1, 30, d.linkedin.postedWithinDays),
      remoteOnly: bool(li.remoteOnly, false),
      maxResultsPerSearch: int(li.maxResultsPerSearch, 5, LIMITS.perSearch, d.linkedin.maxResultsPerSearch),
    },
    apify: {
      indeedActor: ACTOR_RE.test(ap.indeedActor || '') ? ap.indeedActor : d.apify.indeedActor,
      linkedinActor: ACTOR_RE.test(ap.linkedinActor || '') ? ap.linkedinActor : d.apify.linkedinActor,
      maxRunMinutes: int(ap.maxRunMinutes, 1, 30, d.apify.maxRunMinutes),
      indeedInputOverrides: plainObject(ap.indeedInputOverrides),
      linkedinInputOverrides: plainObject(ap.linkedinInputOverrides),
    },
  };
}
