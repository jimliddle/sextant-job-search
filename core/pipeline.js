// One search run, shared by the browser app and the automation kit:
// fetch from each enabled source, normalize, filter, dedupe, merge with history.
import { fromHasData, fromApifyIndeed, fromApifyLinkedIn, fromApollo, fromGoogleJobs } from './normalize.js';
import { applyFilters, dedupe } from './filters.js';
import { merge } from './merge.js';
import { fetchIndeedApify, fetchIndeedHasData, fetchLinkedIn, fetchLinkedInApollo, fetchGoogleJobs } from './sources.js';

/**
 * @param {object} spec      sanitized spec
 * @param {object} keys      { apify, hasdata }
 * @param {object} history   { jobs: [], seen: {} }
 * @param {object} opts      { signal, onSource(source, state, info), now, fetchers (for tests), retention }
 */
export async function runSearch(spec, keys, history, opts = {}) {
  const now = opts.now || new Date();
  const notify = opts.onSource || (() => {});
  const f = opts.fetchers || {};
  const tasks = [];

  if (spec.indeed.enabled) {
    const hasdata = spec.indeed.provider === 'hasdata';
    tasks.push({
      source: 'indeed',
      normalize: hasdata ? fromHasData : fromApifyIndeed,
      run: hasdata
        ? () => (f.indeedHasData || fetchIndeedHasData)(spec, keys.hasdata, { signal: opts.signal, log: opts.log })
        : () => (f.indeedApify || fetchIndeedApify)(spec, keys.apify, { signal: opts.signal, log: opts.log }),
    });
  }
  if (spec.linkedin.enabled) {
    const apollo = spec.linkedin.provider === 'apollo';
    tasks.push({
      source: 'linkedin',
      also: apollo ? ['apollo'] : [], // Apollo results that link elsewhere are labelled 'apollo'
      normalize: apollo ? fromApollo : fromApifyLinkedIn,
      run: apollo
        ? () => (f.linkedinApollo || fetchLinkedInApollo)(spec, keys.apollo, { signal: opts.signal, log: opts.log, now })
        : () => (f.linkedin || fetchLinkedIn)(spec, keys.apify, { signal: opts.signal, log: opts.log }),
    });
  }
  if (spec.google.enabled) {
    tasks.push({
      source: 'google',
      normalize: fromGoogleJobs,
      run: () => (f.google || fetchGoogleJobs)(spec, keys.apify, { signal: opts.signal, log: opts.log }),
    });
  }
  if (!tasks.length) throw new Error('Turn on at least one source.');
  if (!spec.searches.length) throw new Error('Add at least one search.');

  const results = await Promise.allSettled(
    tasks.map(async (t) => {
      notify(t.source, 'running');
      try {
        const raw = await t.run();
        notify(t.source, 'done', { count: raw.length });
        return raw;
      } catch (e) {
        notify(t.source, e?.name === 'AbortError' ? 'cancelled' : 'failed', { error: e });
        throw e;
      }
    })
  );
  if (opts.signal?.aborted) {
    const err = new Error('Search cancelled');
    err.name = 'AbortError';
    throw err;
  }

  const failed = new Set();
  const errors = {};
  const found = [];
  results.forEach((r, i) => {
    const t = tasks[i];
    if (r.status === 'rejected') {
      failed.add(t.source);
      for (const extra of t.also || []) failed.add(extra);
      errors[t.source] = r.reason?.message || String(r.reason);
      return;
    }
    for (const item of r.value || []) {
      if (!item || (item.sponsored === true && !spec.indeed.includeSponsored)) continue;
      const job = t.normalize(item, now);
      if (job) found.push(job);
    }
  });
  if (results.every((r) => r.status === 'rejected')) {
    const err = new Error(Object.values(errors)[0] || 'Every source failed');
    err.errors = errors;
    throw err;
  }

  const unique = dedupe(applyFilters(found, spec.filters, now, spec.refine));
  const merged = merge(unique, { jobs: history?.jobs || [] }, history?.seen || {}, {
    now,
    keepOnSiteDays: opts.retention?.keepOnSiteDays ?? 14,
    rememberSeenDays: opts.retention?.rememberSeenDays ?? 180,
    failedSources: failed,
  });
  return {
    ...merged,
    runAt: now.toISOString(),
    sources: tasks.map((t) => ({ source: t.source, provider: { linkedin: spec.linkedin.provider, indeed: spec.indeed.provider, google: 'apify' }[t.source], ok: !failed.has(t.source), error: errors[t.source] || null })),
    rawCount: found.length,
  };
}
