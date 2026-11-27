// Experience level and industry: what the user picks, and how each source applies it.
//
//   LinkedIn (Apify)  applies both itself, through its search link (f_E and f_I).
//   Apollo.io         applies industry in its company search (organization_industries[]).
//   Indeed            has no industry filter; the industry's words are added to the search
//                     as alternatives, e.g. Account Executive (software OR SaaS).
//   All sources       can drop senior job titles afterwards ("Leave out senior titles").

export const EXPERIENCE = [
  { id: 'internship', label: 'Internship', linkedin: '1' },
  { id: 'entry', label: 'Entry level', linkedin: '2' },
  { id: 'associate', label: 'Associate', linkedin: '3' },
  { id: 'mid_senior', label: 'Mid-senior', linkedin: '4' },
  { id: 'director', label: 'Director', linkedin: '5' },
  { id: 'executive', label: 'Executive', linkedin: '6' },
];

// LinkedIn codes are from LinkedIn's industry codes table (all still valid in V2).
// Apollo names follow Apollo's documented examples: LinkedIn's names, lower case, "&" for "and".
export const INDUSTRIES = [
  { id: 'software', label: 'Software', linkedin: ['4'], apollo: ['computer software'], indeed: ['software', 'SaaS'] },
  { id: 'it_services', label: 'IT services', linkedin: ['96'], apollo: ['information technology & services'], indeed: ['IT services'] },
  { id: 'internet', label: 'Internet', linkedin: ['6'], apollo: ['internet'], indeed: ['internet', 'online'] },
  { id: 'security', label: 'Cybersecurity', linkedin: ['118'], apollo: ['computer & network security'], indeed: ['cybersecurity'] },
  { id: 'financial', label: 'Financial services', linkedin: ['43', '41'], apollo: ['financial services', 'banking'], indeed: ['financial services', 'banking', 'fintech'] },
  { id: 'insurance', label: 'Insurance', linkedin: ['42'], apollo: ['insurance'], indeed: ['insurance'] },
  { id: 'health', label: 'Healthcare', linkedin: ['14', '17'], apollo: ['hospital & health care', 'medical devices'], indeed: ['healthcare', 'health care', 'medical'] },
  { id: 'pharma', label: 'Pharmaceuticals', linkedin: ['15'], apollo: ['pharmaceuticals'], indeed: ['pharmaceutical', 'biotech'] },
  { id: 'marketing', label: 'Marketing and advertising', linkedin: ['80'], apollo: ['marketing & advertising'], indeed: ['marketing', 'advertising'] },
  { id: 'consulting', label: 'Consulting', linkedin: ['11'], apollo: ['management consulting'], indeed: ['consulting'] },
  { id: 'retail', label: 'Retail and consumer goods', linkedin: ['27', '25'], apollo: ['retail', 'consumer goods'], indeed: ['retail', 'consumer goods'] },
  { id: 'education', label: 'Education', linkedin: ['68', '132', '69'], apollo: ['higher education', 'e-learning', 'education management'], indeed: ['education', 'edtech'] },
  { id: 'telecoms', label: 'Telecoms', linkedin: ['8'], apollo: ['telecommunications'], indeed: ['telecommunications', 'telecoms'] },
  { id: 'staffing', label: 'Staffing and recruiting', linkedin: ['104'], apollo: ['staffing & recruiting'], indeed: ['recruitment', 'staffing'] },
  { id: 'real_estate', label: 'Real estate', linkedin: ['44'], apollo: ['real estate'], indeed: ['real estate', 'property'] },
  { id: 'logistics', label: 'Logistics', linkedin: ['116'], apollo: ['logistics & supply chain'], indeed: ['logistics', 'supply chain'] },
  { id: 'energy', label: 'Energy', linkedin: ['57', '144'], apollo: ['oil & energy', 'renewables & environment'], indeed: ['energy', 'renewables'] },
];

/** Words that mark a job as senior, for the "Leave out senior titles" rule. */
export const SENIOR_TITLE_WORDS = ['senior', 'sr', 'lead', 'principal', 'director', 'head of', 'vp', 'vice president', 'chief', 'enterprise'];

const EXP_IDS = new Set(EXPERIENCE.map((e) => e.id));
const IND_IDS = new Set(INDUSTRIES.map((i) => i.id));
const ENTRY_LEVELS = new Set(['internship', 'entry', 'associate']);

export function defaultRefine() {
  return { experience: [], industries: [], excludeSeniorTitles: false };
}

export function sanitizeRefine(r = {}) {
  const pick = (v, ids) => [...new Set((Array.isArray(v) ? v : []).filter((x) => typeof x === 'string' && ids.has(x)))];
  return {
    experience: pick(r?.experience, EXP_IDS).sort((a, b) => [...EXP_IDS].indexOf(a) - [...EXP_IDS].indexOf(b)),
    industries: pick(r?.industries, IND_IDS),
    excludeSeniorTitles: r?.excludeSeniorTitles === true,
  };
}

/** True when every chosen level is junior, so leaving out senior titles makes sense. */
export const onlyJuniorLevels = (experience) => experience.length > 0 && experience.every((e) => ENTRY_LEVELS.has(e));

const industriesOf = (refine) => INDUSTRIES.filter((i) => refine.industries.includes(i.id));

/** LinkedIn search link parameters: f_E (experience) and f_I (industry). */
export function linkedinFilters(refine) {
  const out = {};
  const e = EXPERIENCE.filter((x) => refine.experience.includes(x.id)).map((x) => x.linkedin);
  const i = [...new Set(industriesOf(refine).flatMap((x) => x.linkedin))];
  if (e.length) out.f_E = e.join(',');
  if (i.length) out.f_I = i.join(',');
  return out;
}

export const apolloIndustries = (refine) => [...new Set(industriesOf(refine).flatMap((x) => x.apollo))];

/** Indeed search text: the keywords, plus the industry's words as alternatives. */
export function indeedQuery(keywords, refine) {
  const terms = [...new Set(industriesOf(refine).flatMap((x) => x.indeed))];
  if (!terms.length) return keywords;
  const q = terms.map((t) => (/\s/.test(t) ? `"${t}"` : t)).join(' OR ');
  return `${keywords} (${q})`;
}

/** Title words to leave out, adjusted for the chosen levels. */
export function titleExclusions(excludeWords, refine) {
  let words = [...excludeWords];
  // Someone looking for internships shouldn't have "intern" filtered out by the default list.
  if (refine.experience.includes('internship')) words = words.filter((w) => !/^intern(ship)?s?$/i.test(w));
  if (refine.excludeSeniorTitles) words.push(...SENIOR_TITLE_WORDS);
  return [...new Set(words)];
}

/** Short plain-language summary, for printouts and the plan. */
export function describeRefine(refine) {
  const exp = EXPERIENCE.filter((x) => refine.experience.includes(x.id)).map((x) => x.label);
  const ind = industriesOf(refine).map((x) => x.label);
  return {
    experience: exp.length ? exp.join(', ') : 'Any',
    industries: ind.length ? ind.join(', ') : 'Any',
    seniorTitles: refine.excludeSeniorTitles,
  };
}
