// Shared by the browser app and the automation kit. No Node or DOM APIs.
// Turns raw results from each provider into one common job shape:
// { key, source, title, company, location, url, postedAt, postedText, salary, tags }

const MAX_FIELD = 300;

/** Trim, collapse whitespace, cap length. Returns '' for non-strings. */
export function clean(value, max = MAX_FIELD) {
  if (value === null || value === undefined) return '';
  const s = String(value).replace(/\s+/g, ' ').trim();
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}

/** Only allow absolute https URLs. Anything else (javascript:, data:, http:) is dropped. */
export function safeHttpsUrl(raw) {
  if (typeof raw !== 'string' || !raw) return null;
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== 'https:') return null;
    if (u.username || u.password) return null;
    return u;
  } catch {
    return null;
  }
}

/** Canonical form of a job URL so the same job isn't counted twice across runs. */
export function canonicalUrl(raw) {
  const u = safeHttpsUrl(raw);
  if (!u) return null;
  const host = u.hostname.toLowerCase();

  if (host.endsWith('linkedin.com')) {
    const m = u.pathname.match(/\/jobs\/view\/(?:[^/]*?-)?(\d{6,})/) || [];
    const id = m[1] || u.searchParams.get('currentJobId');
    if (id) return `https://www.linkedin.com/jobs/view/${id}`;
  }

  if (host.includes('indeed.')) {
    const jk = u.searchParams.get('jk') || u.searchParams.get('vjk');
    if (jk && /^[a-z0-9]+$/i.test(jk)) return `https://${host}/viewjob?jk=${jk}`;
  }

  u.hash = '';
  u.search = '';
  return u.toString();
}

/** Fast non-cryptographic 53-bit hash (cyrb53). Used only for de-duplication keys. */
export function hash(str, seed = 0) {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, '0');
}

/** Key used to spot the same job listed on both Indeed and LinkedIn. */
export function crossSourceKey(job) {
  const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const city = norm((job.location || '').split(',')[0]);
  return hash(`${norm(job.title)}|${norm(job.company)}|${city}`);
}

/** Parse "3 days ago", "30+ days ago", "Just posted", "Today", "2 weeks ago", or an ISO date. */
export function parsePostedDate(value, now = new Date()) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') {
    const d = new Date(value < 1e12 ? value * 1000 : value);
    return isNaN(d) ? null : d.toISOString();
  }
  const s = String(value).trim().toLowerCase();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) {
    const d = new Date(value);
    return isNaN(d) ? null : d.toISOString();
  }
  if (/just posted|today|just now|moments? ago/.test(s)) return now.toISOString();
  if (/yesterday/.test(s)) return new Date(now - 86400e3).toISOString();
  const m = s.match(/(\d+)\+?\s*(minute|min|hour|hr|day|week|month)s?/);
  if (!m) return null;
  const n = Number(m[1]);
  const unit = { minute: 60e3, min: 60e3, hour: 3600e3, hr: 3600e3, day: 86400e3, week: 7 * 86400e3, month: 30 * 86400e3 }[m[2]];
  return new Date(now - n * unit).toISOString();
}

function formatSalary(sal) {
  if (!sal) return '';
  if (typeof sal === 'string') return clean(sal, 80);
  if (typeof sal === 'object') {
    const { min, max, type, currency } = sal;
    const fmt = (n) => (typeof n === 'number' ? n.toLocaleString('en-GB') : clean(n, 20));
    const range = [min, max].filter((v) => v !== undefined && v !== null).map(fmt).join(' – ');
    if (!range) return '';
    return clean(`${currency ? currency + ' ' : ''}${range}${type ? ' ' + String(type).toLowerCase() : ''}`, 80);
  }
  return '';
}

function finish(job) {
  const url = canonicalUrl(job.rawUrl);
  if (!url || !job.title) return null;
  const out = {
    key: hash(url),
    source: job.source,
    title: clean(job.title, 160),
    company: clean(job.company, 120),
    location: clean(job.location, 120),
    url,
    postedAt: job.postedAt || null,
    postedText: clean(job.postedText, 40),
    salary: formatSalary(job.salary),
    tags: (job.tags || []).map((t) => clean(t, 40)).filter(Boolean).slice(0, 6),
    _text: clean(`${job.title} ${job.description || ''}`, 4000).toLowerCase(),
  };
  return out;
}

/** HasData Indeed MCP: jobs[] with title, company, location, url, date, isoDate, details[], salary{} */
export function fromHasData(item, now) {
  return finish({
    source: 'indeed',
    title: item.title,
    company: item.company,
    location: item.location,
    rawUrl: item.url,
    postedAt: parsePostedDate(item.isoDate, now) || parsePostedDate(item.date, now),
    postedText: item.date,
    salary: item.salary,
    tags: Array.isArray(item.details) ? item.details : [],
    description: item.description,
  });
}

/** Apify misceres/indeed-scraper: positionName, company, location, url, postedAt ("1 day ago"), salary, jobType[] */
export function fromApifyIndeed(item, now) {
  if (item.error) return null;
  const jobType = Array.isArray(item.jobType) ? item.jobType : item.jobType ? [item.jobType] : [];
  return finish({
    source: 'indeed',
    title: item.positionName || item.title,
    company: item.company || item.companyName,
    location: item.location,
    rawUrl: item.url || item.jobUrl,
    postedAt: parsePostedDate(item.postingDateParsed, now) || parsePostedDate(item.postedAt, now),
    postedText: typeof item.postedAt === 'string' ? item.postedAt : '',
    salary: item.salary,
    tags: jobType,
    description: item.description,
  });
}

/** Apify curious_coder/linkedin-jobs-scraper: title, companyName, location, link, postedAt, salaryInfo[], employmentType */
export function fromApifyLinkedIn(item, now) {
  const salary = Array.isArray(item.salaryInfo) ? item.salaryInfo.filter(Boolean).join(' – ') : item.salaryInfo || item.salary;
  const tags = [item.employmentType, item.seniorityLevel, item.workRemoteAllowed ? 'Remote' : null].filter(Boolean);
  return finish({
    source: 'linkedin',
    title: item.title || item.jobTitle,
    company: item.companyName || item.company,
    location: item.location,
    rawUrl: item.link || item.jobUrl || item.url,
    postedAt: parsePostedDate(item.postedAtTimestamp, now) || parsePostedDate(item.postedAt, now) || parsePostedDate(item.publishedAt, now) || parsePostedDate(item.postedAtRelative, now),
    postedText: item.postedAtRelative || '',
    salary,
    tags,
    description: item.descriptionText || item.description,
  });
}

/**
 * Apollo.io organization job postings: id, title, url, city, state, country, posted_at, last_seen_at.
 * The company comes from the organization search (attached as _company). Apollo's links
 * often point at a company careers site, so the source follows where the link goes.
 */
export function fromApollo(item, now) {
  const u = safeHttpsUrl(item.url);
  const onLinkedIn = !!u && u.hostname.toLowerCase().endsWith('linkedin.com');
  const place = [item.city, item.state, item.country].filter((v) => typeof v === 'string' && v.trim()).join(', ');
  return finish({
    source: onLinkedIn ? 'linkedin' : 'apollo',
    title: item.title,
    company: item._company,
    location: place,
    rawUrl: item.url,
    postedAt: parsePostedDate(item.posted_at, now) || parsePostedDate(item.last_seen_at, now),
    postedText: '',
    salary: '',
    tags: [],
    description: '',
  });
}
