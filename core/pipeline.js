// One search run, shared by the browser app and the automation kit:
// fetch from each enabled source, normalize, filter, dedupe, merge with history.
import { fromHasData, fromApifyIndeed, fromApifyLinkedIn, fromApollo } from './normalize.js';
import { applyFilters, dedupe } from './filters.js';
import { merge } from './merge.js';
import { searchesToRun } from './spec.js';
import { fetchIndeedApify, fetchIndeedHasData, fetchLinkedIn, fetchLinkedInApollo } from './sources.js';

/**
 * @param {object} spec      sanitized spec
 * @param {object} keys      { apify, hasdata }
 * @param {object} history   { jobs: [], seen: {} }
 * @param {object} opts      { signal, onSource(source, state, info), now, fetchers (for tests), retention }
 */
export async function runSearch(plan, keys, history, opts = {}) {
  // Each comma-separated role is searched on its own.
  const spec = { ...plan, searches: searchesToRun(plan.searches).list };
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
  const counts = {};
  const found = [];
  results.forEach((r, i) => {
    const t = tasks[i];
    if (r.status === 'rejected') {
      failed.add(t.source);
      for (const extra of t.also || []) failed.add(extra);
      errors[t.source] = r.reason?.message || String(r.reason);
      return;
    }
    const c = (counts[t.source] = { raw: 0, read: 0 });
    for (const item of r.value || []) {
      if (!item || (item.sponsored === true && !spec.indeed.includeSponsored)) continue;
      c.raw++;
      const job = t.normalize(item, now);
      if (job) {
        c.read++;
        found.push(job);
      }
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
    sources: tasks.map((t) => {
      const provider = { linkedin: spec.linkedin.provider, indeed: spec.indeed.provider }[t.source];
      const c = counts[t.source] || { raw: 0, read: 0 };
      const ok = !failed.has(t.source);
      return { source: t.source, provider, ok, error: errors[t.source] || null, ...c, warning: ok ? sourceWarning(t.source, provider, c) : null };
    }),
    rawCount: found.length,
  };
}

const SOURCE = { indeed: 'Indeed', linkedin: 'LinkedIn' };
const PROVIDER = { apify: 'Apify', hasdata: 'HasData', apollo: 'Apollo.io' };

/**
 * A plain-language warning when a source answered but its results look wrong.
 * Third-party scrapers change their output without notice; when that happens
 * Sextant can't read the results and would otherwise just show fewer jobs.
 *   - results came back but none could be read: almost certainly a format change
 *   - fewer than half could be read: probably a partial format change
 *   - nothing came back at all: often just no matching jobs, so a gentler note
 */
export function sourceWarning(source, provider, { raw, read }) {
  const via = `${SOURCE[source] || source} via ${PROVIDER[provider] || provider}`;
  const who = provider === 'apify' ? 'The Apify actor' : PROVIDER[provider] || provider;
  if (raw > 0 && read === 0) {
    return `${via} sent back ${raw} result${raw === 1 ? '' : 's'}, but Sextant couldn't read any of them. ${who} has probably changed the format of its results, so Sextant needs an update.`;
  }
  if (raw >= 4 && read < raw / 2) {
    return `Sextant could read only ${read} of the ${raw} results from ${via}. ${who} may have changed the format of its results, so some jobs could be missing.`;
  }
  if (raw === 0) {
    return `${via} found no jobs. That may just mean there are none for these searches, but if searches that used to find jobs now find nothing, ${provider === 'apify' ? 'the Apify actor' : who} may have stopped working.`;
  }
  return null;
}
