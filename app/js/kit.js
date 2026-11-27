// Builds the "email alerts" kit: a GitHub Actions project pre-filled with the
// user's search plan. API keys are never included.
import { makeZip } from './zip.js';

const ROOT = 'sextant-email-alerts';
const SAFE_PATH = /^[\w.-]+(\/[\w.-]+)*$/;

/** The address of this Sextant site, for the "Open Sextant" link in each email (https only). */
function appUrl() {
  try {
    const u = new URL('./', location.href);
    return u.protocol === 'https:' ? u.href : undefined;
  } catch {
    return undefined;
  }
}

export function kitConfig(spec) {
  return {
    _readme: 'Your Sextant search plan. Edit it here or download a fresh kit from Sextant. See README.md for every field.',
    searches: spec.searches,
    refine: spec.refine,
    filters: spec.filters,
    indeed: spec.indeed,
    linkedin: spec.linkedin,
    google: spec.google,
    apify: spec.apify,
    email: { enabled: true, subjectPrefix: 'Sextant', maxJobsInEmail: 40, sendWhenNoNewJobs: false, appUrl: appUrl() },
  };
}

export async function buildKit(spec) {
  const res = await fetch('kit/manifest.json', { cache: 'no-store' });
  if (!res.ok) throw new Error("The kit files couldn't be loaded. Try again in a moment.");
  const manifest = await res.json();

  const files = [];
  for (const f of manifest.files || []) {
    if (!SAFE_PATH.test(f.src) || !SAFE_PATH.test(f.path) || f.src.includes('..') || f.path.includes('..')) continue;
    if (f.path === 'config/search.json') continue;
    const r = await fetch(`kit/${f.src}`, { cache: 'no-store' });
    if (!r.ok) throw new Error(`Missing kit file: ${f.path}`);
    files.push({ path: `${ROOT}/${f.path}`, data: new Uint8Array(await r.arrayBuffer()) });
  }
  files.push({ path: `${ROOT}/config/search.json`, data: JSON.stringify(kitConfig(spec), null, 2) + '\n' });
  return makeZip(files);
}

export function downloadBytes(bytes, filename, type = 'application/zip') {
  const url = URL.createObjectURL(new Blob([bytes], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
