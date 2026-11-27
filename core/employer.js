// Works out whether a listing names the real employer, so jobs you've applied
// for can be linked to other jobs at the same company.
//
// A listing only counts when the company is a real, named employer. These don't:
//   agency   a recruitment agency posting for an unnamed client
//   generic  a description instead of a name ("A fast-growing startup", "Confidential")
//   none     no company given
// The person can correct either way, per company name (see `overrides`).
import { normCompany } from './normalize.js';

// Well-known agencies, as normCompany() leaves them. Matched exactly, because
// several are also ordinary words or other companies' names ("Reed Smith",
// "Hays Travel", "Hudson's Bay").
const AGENCIES_EXACT = new Set([
  'hays', 'hays specialist recruitment', 'reed', 'reed global', 'hudson', 'salt', 'cpl', 'experis', 'modis', 'akkodis',
  'computer futures', 'real staffing', 'progressive recruitment', 'huxley', 'harnham', 'sanderson', 'gattaca',
  'office angels', 'blue arrow', 'search consultancy', 'la fosse', 'oliver bernard', 'venn group', 'empiric',
  'square one resources', 'hamilton barnes', 'nigel frank', 'jefferson frank', 'mason frank', 'tenth revolution group',
  'lorien', 'investigo', 'sthree', 'jobot', 'hirewell', 'kelly', 'kelly services', 'hydrogen group', 'goodman masson',
]);
// Distinctive names, matched at the start so "Randstad Technologies" or
// "Michael Page International" are caught too.
const AGENCIES_PREFIX = [
  'michael page', 'page personnel', 'page executive', 'pagegroup', 'robert half', 'robert walters', 'randstad', 'adecco',
  'manpower', 'harvey nash', 'morgan mckinley', 'spencer ogden', 'teksystems', 'kforce', 'aerotek', 'allegis',
  'insight global', 'korn ferry', 'heidrick and struggles', 'spencer stuart', 'pertemps', 'apex systems',
  'motion recruitment', 'express employment', 'frank recruitment', 'cognitive group', 'understanding recruitment',
];
const AGENCY_WORDS = /\b(recruit(ment|ing|ers?)?|staffing|resourcing|personnel|headhunt\w*|executive search|search and selection|talent (solutions|partners|acquisition|group)|employment (agency|services|solutions))\b/;

const GENERIC = [
  /^(a|an)\s/, // "A startup in London", "An award-winning fintech"
  /\b(confidential|undisclosed|not disclosed|anonymous|stealth|our client|my client|client of|hiring company|private company)\b/,
  /\b(leading|well known|fast growing|rapidly growing|award winning|startup|start up|scale ?up)\b/,
  /\b(global|international|multinational|uk|us|european) (\w+ ){0,2}(company|organisation|organization|business|brand|leader|firm)$/,
  /^(company|employer|various|unknown|private|n a|na|tbc|tba|hidden)$/,
];

/** The key used to find other jobs at this company, from the tidied name. */
export const companyKey = (name) => normCompany(name);

/**
 * @param {object} job        a normalized job ({ company, agency? })
 * @param {object} overrides  { [companyKey]: 'agency' | 'employer' }, the person's corrections
 * @returns {{ key: string|null, kind: 'employer'|'agency'|'generic'|'none', overridden: boolean }}
 *   key is set only when kind is 'employer'.
 */
export function employerOf(job, overrides = {}) {
  const raw = String(job?.company || '').trim();
  const key = raw ? companyKey(raw) : '';
  if (!key) return { key: null, kind: 'none', overridden: false };
  const o = Object.prototype.hasOwnProperty.call(overrides, key) ? overrides[key] : null;
  if (o === 'employer') return { key, kind: 'employer', overridden: true };
  if (o === 'agency') return { key: null, kind: 'agency', overridden: true };
  const kind = guess(key, job);
  return { key: kind === 'employer' ? key : null, kind, overridden: false };
}

function guess(key, job) {
  if (job?.agency === true) return 'agency';
  if (AGENCIES_EXACT.has(key) || AGENCIES_PREFIX.some((p) => key === p || key.startsWith(`${p} `)) || AGENCY_WORDS.test(key)) return 'agency';
  // Descriptions are checked before "Ltd", "Company" and the like are trimmed off.
  const plain = String(job?.company || '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();
  if (GENERIC.some((re) => re.test(plain) || re.test(key))) return 'generic';
  return 'employer';
}
