import { hash } from './normalize.js';

// Merges this run's jobs with what the site already shows, and works out which jobs are new.

/**
 * @param {object[]} current   jobs found this run (normalized, filtered, deduped)
 * @param {object}   prevSite  previous site/data/jobs.json ({ jobs: [] })
 * @param {object}   seen      state/seen.json ({ key: firstSeenISO })
 * @param {object}   opts      { now, keepOnSiteDays, rememberSeenDays, failedSources: Set }
 */
/** Every key a job is known by: its own, and those of the listings folded into it. */
export const aliasKeys = (j) => [...new Set([j.key, ...(j.altKeys || []), ...(j.alsoOn || []).map((a) => hash(a.url))])];

/**
 * After a search, apply the applied/rejected marks as they are now, in case the
 * person changed one while the search was running. Marked jobs the search no
 * longer returned are kept.
 */
export function carryMarks(jobs, latest) {
  const latestByAlias = new Map();
  for (const j of latest) for (const k of aliasKeys(j)) if (!latestByAlias.has(k)) latestByAlias.set(k, j);
  const used = new Set();
  const out = jobs.map((j) => {
    const now = aliasKeys(j).map((k) => latestByAlias.get(k)).find(Boolean);
    if (!now) return j;
    used.add(now.key);
    const { mark, ...rest } = j;
    return now.mark ? { ...rest, mark: now.mark } : rest;
  });
  for (const j of latest) if (j.mark && !used.has(j.key)) out.push(j);
  return out;
}

export function merge(current, prevSite, seen, opts) {
  const now = opts.now;
  const nowIso = now.toISOString();
  const failed = opts.failedSources || new Set();
  const prevByKey = new Map((prevSite?.jobs || []).map((j) => [j.key, j]));
  // A job listed on both sites is shown once; remember the other listing's key too,
  // so it isn't reported as new if it later turns up on its own.
  const prevByAlias = new Map();
  for (const p of prevByKey.values()) for (const k of aliasKeys(p)) if (!prevByAlias.has(k)) prevByAlias.set(k, p);
  const nextSeen = { ...(seen || {}) };
  const out = new Map();
  const consumed = new Set();
  const newJobs = [];

  for (const j of current) {
    const { _text, ...job } = j;
    const keys = aliasKeys(job);
    const prev = keys.map((k) => prevByAlias.get(k)).find(Boolean);
    const seenAt = keys.map((k) => nextSeen[k]).filter(Boolean).sort()[0];
    const firstSeen = prev?.firstSeen || seenAt || nowIso;
    const isNew = !prev && !seenAt;
    const merged = { ...job, firstSeen, lastSeen: nowIso, active: true };
    // Applied / rejected marks follow the job, even when it's now listed under another link.
    if (prev?.mark) merged.mark = prev.mark;
    out.set(job.key, merged);
    if (prev) consumed.add(prev.key);
    for (const k of keys) nextSeen[k] = nextSeen[k] && nextSeen[k] < firstSeen ? nextSeen[k] : firstSeen;
    if (isNew) newJobs.push(merged);
  }

  // Keep older jobs on the site for a while. If their source failed this run,
  // we don't know whether they closed, so leave them marked active. Jobs the
  // person marked as applied or rejected are kept until they remove the mark.
  const keepMs = opts.keepOnSiteDays * 86400e3;
  for (const [key, prev] of prevByKey) {
    if (out.has(key) || consumed.has(key)) continue;
    if (!prev.mark && now - new Date(prev.lastSeen) > keepMs) continue;
    out.set(key, { ...prev, active: failed.has(prev.source) ? prev.active : false });
  }

  const rememberMs = opts.rememberSeenDays * 86400e3;
  for (const [key, first] of Object.entries(nextSeen)) {
    if (now - new Date(first) > rememberMs && !out.has(key)) delete nextSeen[key];
  }

  const jobs = [...out.values()].sort(
    (a, b) => (b.postedAt || b.firstSeen).localeCompare(a.postedAt || a.firstSeen)
  );
  return { jobs, newJobs, seen: nextSeen };
}
