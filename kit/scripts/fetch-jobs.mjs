#!/usr/bin/env node
// Sextant automation: run the saved search, update the dashboard data, email new jobs.
//
// Secrets (GitHub Actions → Settings → Secrets and variables → Actions):
//   APIFY_TOKEN       LinkedIn, and Indeed when indeed.provider = "apify"
//   HASDATA_API_KEY   Indeed when indeed.provider = "hasdata"
//   APOLLO_API_KEY    LinkedIn when linkedin.provider = "apollo"
//   RESEND_API_KEY, EMAIL_TO, EMAIL_FROM
// Variables: SITE_URL (optional, linked from the email)
// Local testing: MOCK=1 uses test/fixtures and never sends email; DRY_RUN=1 skips sending.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sanitizeSpec } from './lib/core/spec.js';
import { runSearch } from './lib/core/pipeline.js';
import { buildEmail, sendWithResend } from './lib/email.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const env = process.env;
const P = {
  config: join(ROOT, env.CONFIG_PATH || 'config/search.json'),
  site: join(ROOT, 'site/data/jobs.json'),
  seen: join(ROOT, 'state/seen.json'),
  fixtures: join(ROOT, 'test/fixtures'),
  preview: join(ROOT, 'out/email-preview.html'),
};
const MOCK = env.MOCK === '1';
const DRY_RUN = MOCK || env.DRY_RUN === '1';
const log = (...a) => console.log(...a);

async function readJson(path, fallback) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT' && fallback !== undefined) return fallback;
    throw new Error(`Could not read ${path}: ${e.message}`);
  }
}
async function writeJson(path, data) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(data, null, 1) + '\n');
}

async function main() {
  const now = new Date();
  const cfg = await readJson(P.config);
  const spec = sanitizeSpec(cfg);
  if (!spec.searches.length) throw new Error('config/search.json has no searches with keywords');

  const fixture = (name) => async () => readJson(join(P.fixtures, `${name}.json`), []);
  const fetchers = MOCK
    ? { indeedApify: fixture('indeed-apify'), indeedHasData: fixture('indeed-hasdata'), linkedin: fixture('linkedin-apify'), linkedinApollo: fixture('linkedin-apollo'), google: fixture('google-apify') }
    : undefined;

  const prevSite = await readJson(P.site, { jobs: [] });
  const seen = await readJson(P.seen, {});
  log(`Searching ${spec.searches.length} search(es)${MOCK ? ' [MOCK]' : ''}`);

  const result = await runSearch(
    spec,
    { apify: env.APIFY_TOKEN, hasdata: env.HASDATA_API_KEY, apollo: env.APOLLO_API_KEY },
    { jobs: prevSite.jobs, seen },
    { now, fetchers, log, retention: cfg.retention }
  );
  for (const s of result.sources) log(`${s.ok ? '✓' : '✗'} ${s.source}${s.error ? `: ${s.error}` : ''}`);

  const { jobs, newJobs } = result;
  const totalActive = jobs.filter((j) => j.active).length;
  const failed = result.sources.filter((s) => !s.ok).map((s) => s.source);
  log(`${newJobs.length} new, ${totalActive} open, ${jobs.length} on the dashboard`);

  await writeJson(P.site, { generatedAt: result.runAt, sources: result.sources.map(({ source, ok }) => ({ source, ok })), jobs });
  await writeJson(P.seen, result.seen);

  const email = cfg.email || {};
  if (email.enabled !== false && (newJobs.length || email.sendWhenNoNewJobs)) {
    const msg = buildEmail({ newJobs, totalActive, siteUrl: env.SITE_URL, failedSources: failed, cfg: { email }, now });
    if (DRY_RUN) {
      await mkdir(dirname(P.preview), { recursive: true });
      await writeFile(P.preview, msg.html);
      log(`Email not sent (dry run). Preview: ${P.preview}`);
    } else {
      await sendWithResend(msg, { apiKey: env.RESEND_API_KEY, from: env.EMAIL_FROM, to: env.EMAIL_TO });
      log(`Emailed ${newJobs.length} new job(s)`);
    }
  } else {
    log('No email this run');
  }

  if (failed.length && env.GITHUB_ACTIONS) console.log(`::warning::Sextant could not reach: ${failed.join(', ')}`);
  if (env.GITHUB_STEP_SUMMARY) {
    const lines = ['### Sextant run', `- New jobs: **${newJobs.length}**`, `- Open jobs: ${totalActive}`,
      ...result.sources.map((s) => `- ${s.source}: ${s.ok ? 'ok' : `failed (${s.error})`}`)];
    await writeFile(env.GITHUB_STEP_SUMMARY, lines.join('\n') + '\n', { flag: 'a' });
  }
}

main().catch((e) => {
  console.error(`Sextant failed: ${e.message}`);
  process.exit(1);
});
