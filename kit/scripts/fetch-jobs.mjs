#!/usr/bin/env node
// Sextant email alerts: run the saved search and email jobs that haven't been sent before.
//
// Nothing about the jobs is stored in the repository. Between runs the kit keeps only
// state/seen.json, a list of opaque job keys and dates, in the GitHub Actions cache.
//
// Secrets (GitHub Actions → Settings → Secrets and variables → Actions):
//   APIFY_TOKEN       Apify (Indeed and LinkedIn, depending on the plan)
//   HASDATA_API_KEY   Indeed when indeed.provider = "hasdata"
//   APOLLO_API_KEY    LinkedIn when linkedin.provider = "apollo"
//   RESEND_API_KEY, EMAIL_TO, EMAIL_FROM
// Local testing: MOCK=1 uses test/fixtures and never sends email; DRY_RUN=1 skips sending.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sanitizeSpec, searchesToRun } from './lib/core/spec.js';
import { runSearch } from './lib/core/pipeline.js';
import { buildEmail, sendWithResend } from './lib/email.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const env = process.env;
const P = {
  config: join(ROOT, env.CONFIG_PATH || 'config/search.json'),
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

async function main() {
  const now = new Date();
  const cfg = await readJson(P.config);
  const spec = sanitizeSpec(cfg);
  if (!spec.searches.length) throw new Error('config/search.json has no searches with keywords');

  const fixture = (name) => async () => readJson(join(P.fixtures, `${name}.json`), []);
  const fetchers = MOCK
    ? { indeedApify: fixture('indeed-apify'), indeedHasData: fixture('indeed-hasdata'), linkedin: fixture('linkedin-apify'), linkedinApollo: fixture('linkedin-apollo') }
    : undefined;

  const seen = await readJson(P.seen, {});
  log(`Searching ${searchesToRun(spec.searches).list.length} search(es)${MOCK ? ' [MOCK]' : ''}; ${Object.keys(seen).length} jobs already sent`);

  const result = await runSearch(
    spec,
    { apify: env.APIFY_TOKEN, hasdata: env.HASDATA_API_KEY, apollo: env.APOLLO_API_KEY },
    { jobs: [], seen },
    { now, fetchers, log, retention: cfg.retention }
  );
  for (const s of result.sources) log(`${s.ok ? '✓' : '✗'} ${s.source}${s.error ? `: ${s.error}` : ` (${s.read} of ${s.raw} results read)`}${s.warning ? `\n  ${s.warning}` : ''}`);

  const { jobs, newJobs } = result;
  const failed = result.sources.filter((s) => !s.ok).map((s) => s.source);
  const warnings = result.sources.filter((s) => s.ok && s.warning).map((s) => s.warning);
  log(`${jobs.length} jobs found, ${newJobs.length} not sent before`);

  const email = cfg.email || {};
  if (email.enabled !== false && (newJobs.length || email.sendWhenNoNewJobs)) {
    const msg = buildEmail({ newJobs, totalActive: jobs.length, appUrl: email.appUrl, failedSources: failed, warnings, cfg: { email }, now });
    if (DRY_RUN) {
      await mkdir(dirname(P.preview), { recursive: true });
      await writeFile(P.preview, msg.html);
      log(`Email not sent (dry run). Preview: ${P.preview}`);
    } else {
      await sendWithResend(msg, { apiKey: env.RESEND_API_KEY, from: env.EMAIL_FROM, to: env.EMAIL_TO });
      log(`Emailed ${newJobs.length} job(s)`);
    }
  } else {
    log('No email this run');
  }

  // Save the seen record only after the email has gone, so a failed send is retried next time.
  await mkdir(dirname(P.seen), { recursive: true });
  await writeFile(P.seen, JSON.stringify(result.seen) + '\n');

  if (failed.length && env.GITHUB_ACTIONS) console.log(`::warning::Sextant could not reach: ${failed.join(', ')}`);
  if (env.GITHUB_ACTIONS) for (const w of warnings) console.log(`::warning::${w}`);
  if (env.GITHUB_STEP_SUMMARY) {
    const lines = ['### Sextant run', `- Jobs found: ${jobs.length}`, `- Emailed: **${newJobs.length}**`,
      ...result.sources.map((s) => `- ${s.source}: ${s.ok ? `ok, ${s.read} of ${s.raw} results read` : `failed (${s.error})`}${s.warning ? `. ${s.warning}` : ''}`)];
    await writeFile(env.GITHUB_STEP_SUMMARY, lines.join('\n') + '\n', { flag: 'a' });
  }
}

main().catch((e) => {
  console.error(`Sextant failed: ${e.message}`);
  process.exit(1);
});
