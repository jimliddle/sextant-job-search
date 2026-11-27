// How jobs are labelled: what counts as new, and the "found" / "last seen" wording.
// Kept free of DOM code so it can be unit tested.

/**
 * A job is new to the user if it's still listed and was first found after the
 * last search whose results they actually saw. With no baseline (first use, or
 * the "Nothing" storage mode) every open job is new.
 */
export function isNewSince(job, baseline) {
  if (!job || !job.active || !job.firstSeen) return false;
  return !baseline || job.firstSeen > baseline;
}

/** "today", "yesterday", "3 days ago", "2 weeks ago", "4 months ago". */
export function daysAgo(iso, now = new Date()) {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '';
  const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((startOfDay(now) - startOfDay(new Date(t))) / 86400e3);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 14) return `${days} days ago`;
  if (days < 60) return `${Math.floor(days / 7)} weeks ago`;
  return `${Math.floor(days / 30)} months ago`;
}

export const foundLabel = (job, now) => (job.firstSeen ? `Found ${daysAgo(job.firstSeen, now)}` : '');
export const lastSeenLabel = (job, now) => (job.lastSeen ? `Last seen ${daysAgo(job.lastSeen, now)}` : '');
