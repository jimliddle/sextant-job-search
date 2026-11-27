// Sextant app controller.

import './guard.js'; // must stay first: hides the app inside frames
import { Session } from './session.js';
import { WrongPassphraseError, checkPassphrase } from './vault.js';
import { runSearch } from './core/pipeline.js';
import { sanitizeSpec, searchesToRun, LIMITS } from './core/spec.js';
import { h, $, $$, extLink } from './dom.js';
import { buildKit, downloadBytes } from './kit.js';
import { toCsv, exportFilename, describePlan } from './export.js';
import { isNewSince, daysAgo, foundLabel, lastSeenLabel } from './labels.js';
import { EXPERIENCE, INDUSTRIES, onlyJuniorLevels, describeRefine } from './core/refine.js';
import { siteLabel, hash } from './core/normalize.js';
import { checkKeys } from './core/check.js';

const COUNTRIES = [
  ['US', 'United States', 'www.indeed.com'], ['GB', 'United Kingdom', 'uk.indeed.com'], ['CA', 'Canada', 'ca.indeed.com'],
  ['AU', 'Australia', 'au.indeed.com'], ['IE', 'Ireland', 'ie.indeed.com'], ['NZ', 'New Zealand', 'nz.indeed.com'],
  ['IN', 'India', 'in.indeed.com'], ['SG', 'Singapore', 'sg.indeed.com'], ['ZA', 'South Africa', 'za.indeed.com'],
  ['DE', 'Germany', 'de.indeed.com'], ['FR', 'France', 'fr.indeed.com'], ['NL', 'Netherlands', 'nl.indeed.com'],
  ['ES', 'Spain', 'es.indeed.com'], ['IT', 'Italy', 'it.indeed.com'],
];
const DOMAIN = Object.fromEntries(COUNTRIES.map(([c, , d]) => [c, d]));

const MODES = [
  { value: 'session', title: 'My search, not my keys', desc: 'Your search plan and results are saved on this device. API keys are forgotten when you close the tab.', tag: 'Recommended' },
  { value: 'vault', title: 'Everything, encrypted', desc: 'Keys, searches and results are saved and locked with a passphrase only you know.' },
  { value: 'none', title: 'Nothing', desc: 'Everything is forgotten when you close this tab.' },
];
const MODE_LABEL = { none: 'Nothing saved', session: 'Keys forgotten on close', vault: 'Encrypted' };
const MODE_SHORT = { none: 'Not saved', session: 'Session keys', vault: 'Encrypted' };
const SOURCE_NAME = { indeed: 'Indeed', linkedin: 'LinkedIn', apollo: 'Apollo.io' };
const ISSUES_URL = 'https://github.com/jimliddle/sextant-job-search/issues';

const S = new Session();
const ui = { q: '', src: 'all', newOnly: false, showClosed: false, sort: 'posted' };
let running = null;
let visibleJobs = []; // the list as currently filtered and sorted, for export

/* ---------------- Utilities ---------------- */

function show(view) {
  for (const id of ['loading', 'setup', 'locked', 'stale', 'app']) $(`#view-${id}`).hidden = id !== view;
  $('#bar-actions').hidden = view !== 'app';
  window.scrollTo(0, 0);
  $('#main').focus({ preventScroll: true });
}

const narrow = () => matchMedia('(max-width: 960px)').matches;

function toast(text) {
  const t = h('div', { class: 'toast', text });
  $('#toasts').append(t);
  setTimeout(() => t.remove(), 3200);
}

function busy(btn, label) {
  const prev = btn.textContent;
  btn.disabled = true;
  btn.textContent = label;
  return () => {
    btn.disabled = false;
    btn.textContent = prev;
  };
}

/* ---------------- Checking keys ---------------- */

const KEY_NAME = { apify: 'Apify', hasdata: 'HasData', apollo: 'Apollo.io' };
// Remember which keys passed (as a fingerprint, not the key itself), so saving
// straight after "Check keys" doesn't check again.
const goodKeys = new Map();
const keyPrint = (v) => hash(`sextant-key|${v.trim()}`);

/**
 * Check the named keys and list the results in `list`.
 * Resolves to the results; a key with ok === false was rejected.
 */
async function runKeyCheck(keys, which, list) {
  const todo = which.filter((k) => goodKeys.get(k) !== keyPrint(keys[k]));
  const results = {};
  for (const k of which) if (!todo.includes(k)) results[k] = { ok: true, message: `${KEY_NAME[k]} key works.` };
  const row = (k, state, text) => h('li', { dataset: { state } }, text);
  list.hidden = false;
  list.replaceChildren(...which.map((k) => (results[k] ? row(k, 'ok', results[k].message) : row(k, 'checking', `Checking ${KEY_NAME[k]}…`))));
  Object.assign(results, await checkKeys(keys, todo));
  for (const k of which) if (results[k].ok) goodKeys.set(k, keyPrint(keys[k]));
  list.replaceChildren(...which.map((k) => row(k, results[k].ok ? 'ok' : results[k].ok === false ? 'bad' : 'unknown', results[k].message)));
  return results;
}

function setupKeysNeeded(c, keys) {
  return [(c.apifyIndeed || c.apifyLinkedIn) && 'apify', c.indeed === 'hasdata' && 'hasdata', c.needsApollo && 'apollo'].filter((k) => k && keys[k].trim());
}

function setError(el, msg) {
  el.textContent = msg || '';
  el.hidden = !msg;
}

const words = (s) => s.split(',').map((w) => w.trim()).filter(Boolean);

function fmtWhen(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  const mins = (Date.now() - d) / 60e3;
  if (mins < 1) return 'just now';
  if (mins < 60) return `${Math.round(mins)} minutes ago`;
  const sameDay = d.toDateString() === new Date().toDateString();
  const time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  if (sameDay) return `today at ${time}`;
  return `${d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })} at ${time}`;
}

function shortAge(iso) {
  if (!iso) return '';
  const hrs = (Date.now() - new Date(iso)) / 3600e3;
  if (!Number.isFinite(hrs)) return '';
  if (hrs < 1) return 'now';
  if (hrs < 24) return `${Math.floor(hrs)}h`;
  const days = Math.floor(hrs / 24);
  if (days < 14) return `${days}d`;
  if (days < 60) return `${Math.floor(days / 7)}w`;
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/** Pill-style checkboxes for a list of { id, label }. */
function fillChips(container, items, checked = []) {
  container.replaceChildren(
    ...items.map((it) =>
      h('label', { class: 'chip-check' }, h('input', { type: 'checkbox', value: it.id, checked: checked.includes(it.id) }), h('span', { text: it.label }))
    )
  );
}
const checkedValues = (container) => $$('input:checked', container).map((i) => i.value);

function fillCountries(select, value) {
  select.replaceChildren(...COUNTRIES.map(([code, name]) => h('option', { value: code, text: name })));
  select.value = value || 'US';
}

function modeChoices(container, name, current, { disabled = false } = {}) {
  container.replaceChildren(
    ...MODES.map((m) =>
      h('label', { class: 'choice' },
        h('input', { type: 'radio', name, value: m.value, checked: m.value === current, disabled: disabled && m.value !== 'none' }),
        h('strong', {}, m.title, m.tag ? h('span', { class: 'tag', text: m.tag }) : null),
        h('p', { text: m.desc })
      )
    )
  );
}

/* ---------------- Dialogs ---------------- */

function openDialog(id) {
  const d = $(`#${id}`);
  if (!d.open) d.showModal();
  return d;
}

document.addEventListener('click', (e) => {
  const closer = e.target.closest('[data-close]');
  if (closer) closer.closest('dialog')?.close();
});

function confirmDialog({ title, body, ok }) {
  const d = $('#dlg-confirm');
  $('#confirm-title').textContent = title;
  $('#confirm-body').textContent = body;
  $('#confirm-ok').textContent = ok;
  d.returnValue = '';
  openDialog('dlg-confirm');
  return new Promise((resolve) => d.addEventListener('close', () => resolve(d.returnValue === 'ok'), { once: true }));
}

/** Passphrase dialog. onSubmit receives { current, next } and may throw to show an error. */
function passDialog({ change = false, onSubmit }) {
  const d = $('#dlg-pass');
  const form = $('#pass-form');
  const fields = ['#pass-current', '#pass-new1', '#pass-new2'].map((s) => $(s));
  fields.forEach((f) => (f.value = ''));
  $('#dlg-pass-title').textContent = change ? 'Change passphrase' : 'Set a passphrase';
  $('#pass-go').textContent = change ? 'Change passphrase' : 'Encrypt and save';
  $('#pass-current-field').hidden = !change;
  setError($('#pass-error'), '');
  $('#pass-hint').textContent = 'Use at least 10 characters.';
  openDialog('dlg-pass');
  (change ? fields[0] : fields[1]).focus();

  return new Promise((resolve) => {
    let done = false;
    const onInput = () => ($('#pass-hint').textContent = checkPassphrase(fields[1].value).hint);
    const submit = async (e) => {
      e.preventDefault();
      const [cur, p1, p2] = fields.map((f) => f.value);
      const check = checkPassphrase(p1);
      if (!check.ok) return setError($('#pass-error'), check.hint);
      if (p1 !== p2) return setError($('#pass-error'), "The passphrases don't match.");
      const restore = busy($('#pass-go'), 'Encrypting…');
      try {
        await onSubmit({ current: cur, next: p1 });
        done = true;
        d.close();
      } catch (err) {
        setError($('#pass-error'), err.message);
      } finally {
        restore();
      }
    };
    form.addEventListener('submit', submit);
    fields[1].addEventListener('input', onInput);
    d.addEventListener('close', () => {
      form.removeEventListener('submit', submit);
      fields[1].removeEventListener('input', onInput);
      fields.forEach((f) => (f.value = ''));
      resolve(done);
    }, { once: true });
  });
}

/* ---------------- Setup ---------------- */

function initSetup() {
  modeChoices($('#setup-modes'), 'setup-mode', S.storageOk ? 'session' : 'none', { disabled: !S.storageOk });
  if (!S.storageOk) {
    $('#setup-modes').append(h('p', { class: 'hint', text: "This browser isn't letting Sextant save data (private browsing can do this), so nothing will be kept." }));
  }
  fillCountries($('#setup-country'), 'US');
  fillChips($('#setup-exp'), EXPERIENCE);
  $('#setup-industry').replaceChildren(h('option', { value: '', text: 'Any industry' }), ...INDUSTRIES.map((i) => h('option', { value: i.id, text: i.label })));
  $('#setup-senior').checked = false;
  seniorTouched = false;
  for (const id of ['#setup-apify', '#setup-hasdata', '#setup-apollo', '#setup-pass1', '#setup-pass2', '#setup-keywords', '#setup-location']) $(id).value = '';
  $('#setup-pass').hidden = true;
  $('input[name="setup-provider"][value="apify"]').checked = true;
  $('input[name="setup-li-provider"][value="apify"]').checked = true;
  $('#setup-linkedin').checked = true;
  updateSetupKeys();
  setError($('#setup-error'), '');
}

$('#setup-modes').addEventListener('change', () => {
  $('#setup-pass').hidden = $('input[name="setup-mode"]:checked')?.value !== 'vault';
});
$('#setup-pass1').addEventListener('input', (e) => ($('#setup-pass-hint').textContent = checkPassphrase(e.target.value).hint + " If you forget it, your saved data can't be recovered."));
/** Show only the key fields the chosen sources need, and say why each is needed. */
function setupChoices() {
  const indeed = $('input[name="setup-provider"]:checked').value;
  const linkedin = $('#setup-linkedin').checked;
  const liProvider = $('input[name="setup-li-provider"]:checked').value;
  return {
    indeed,
    linkedin,
    liProvider,
    apifyIndeed: indeed === 'apify',
    apifyLinkedIn: linkedin && liProvider === 'apify',
    needsApollo: linkedin && liProvider === 'apollo',
  };
}

function updateSetupKeys() {
  const c = setupChoices();
  setError($('#setup-error'), '');
  $('#setup-keycheck').hidden = true;
  $('#setup-li-provider-field').hidden = !c.linkedin;
  $('#setup-hasdata-field').hidden = c.indeed !== 'hasdata';
  $('#setup-apollo-field').hidden = !c.needsApollo;
  $('#setup-apify-field').hidden = !(c.apifyIndeed || c.apifyLinkedIn);
  const uses = [c.apifyIndeed && 'Indeed', c.apifyLinkedIn && 'LinkedIn'].filter(Boolean);
  $('#setup-apify-why').textContent = `Searches ${uses.join(' and ') || 'Indeed'}.`;
}
for (const r of $$('input[name="setup-provider"], input[name="setup-li-provider"]')) r.addEventListener('change', updateSetupKeys);

// Picking only junior levels ticks "Leave out senior titles", unless the user has set it themselves.
let seniorTouched = false;
$('#setup-senior').addEventListener('change', () => (seniorTouched = true));
$('#setup-exp').addEventListener('change', () => {
  if (!seniorTouched) $('#setup-senior').checked = onlyJuniorLevels(checkedValues($('#setup-exp')));
});
$('#setup-linkedin').addEventListener('change', updateSetupKeys);
for (const id of ['#setup-apify', '#setup-hasdata', '#setup-apollo']) $(id).addEventListener('input', () => ($('#setup-keycheck').hidden = true));
$('#setup-check').addEventListener('click', async () => {
  const c = setupChoices();
  const keys = { apify: $('#setup-apify').value, hasdata: $('#setup-hasdata').value, apollo: $('#setup-apollo').value };
  const which = setupKeysNeeded(c, keys);
  if (!which.length) return setError($('#setup-error'), 'Enter the key for each service you chose, then check them.');
  setError($('#setup-error'), '');
  const restore = busy($('#setup-check'), 'Checking…');
  try {
    await runKeyCheck(keys, which, $('#setup-keycheck'));
  } finally {
    restore();
  }
});

async function completeSetup(searchAfter) {
  const err = $('#setup-error');
  const mode = $('input[name="setup-mode"]:checked')?.value || 'session';
  const c = setupChoices();
  const provider = c.indeed;
  const keys = { apify: $('#setup-apify').value, hasdata: $('#setup-hasdata').value, apollo: $('#setup-apollo').value };
  const keywords = $('#setup-keywords').value.trim();
  const country = $('#setup-country').value;

  if (mode === 'vault') {
    const p1 = $('#setup-pass1').value;
    const check = checkPassphrase(p1);
    if (!check.ok) return setError(err, `Passphrase: ${check.hint}`);
    if (p1 !== $('#setup-pass2').value) return setError(err, "The passphrases don't match.");
  }
  const linkedin = c.linkedin;
  if (provider === 'hasdata' && !keys.hasdata.trim()) return setError(err, 'Add your HasData API key, or choose Apify for Indeed.');
  if (c.apifyIndeed && !keys.apify.trim()) return setError(err, 'Add your Apify API token to search Indeed, or choose HasData.');
  if (c.apifyLinkedIn && !keys.apify.trim()) return setError(err, 'Add your Apify API token to search LinkedIn, choose Apollo.io, or turn off LinkedIn.');
  if (c.needsApollo && !keys.apollo.trim()) return setError(err, 'Add your Apollo.io API key, choose Apify for LinkedIn, or turn off LinkedIn.');
  // Keep only the keys the chosen sources use.
  if (!c.apifyIndeed && !c.apifyLinkedIn) keys.apify = '';
  if (provider !== 'hasdata') keys.hasdata = '';
  if (!c.needsApollo) keys.apollo = '';
  if (!keywords) return setError(err, 'Add a job title or keywords to search for.');
  setError(err, '');

  const btn = searchAfter ? $('#setup-go') : $('#setup-save');
  const restoreCheck = busy(btn, 'Checking keys…');
  let checked;
  try {
    checked = await runKeyCheck(keys, setupKeysNeeded(c, keys), $('#setup-keycheck'));
  } finally {
    restoreCheck();
  }
  const rejected = Object.keys(checked).filter((k) => checked[k].ok === false);
  if (rejected.length) {
    $('#setup-keycheck').scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    return setError(err, `${rejected.map((k) => KEY_NAME[k]).join(' and ')} rejected ${rejected.length === 1 ? 'the key' : 'the keys'}. Check the key${rejected.length === 1 ? '' : 's'} in step 2 and try again.`);
  }

  const restore = busy(btn, mode === 'vault' ? 'Encrypting…' : 'Saving…');
  try {
    await S.setup({
      mode,
      passphrase: $('#setup-pass1').value,
      keys,
      spec: {
        ...S.spec,
        searches: [{ keywords, location: $('#setup-location').value }],
        refine: {
          experience: checkedValues($('#setup-exp')),
          industries: $('#setup-industry').value ? [$('#setup-industry').value] : [],
          excludeSeniorTitles: $('#setup-senior').checked,
        },
        indeed: { ...S.spec.indeed, provider, country, domain: DOMAIN[country] },
        linkedin: { ...S.spec.linkedin, enabled: linkedin, provider: c.liProvider },
      },
    });
    $('#setup-pass1').value = $('#setup-pass2').value = $('#setup-apify').value = $('#setup-hasdata').value = $('#setup-apollo').value = '';
    enterApp();
    if (searchAfter) startSearch();
  } catch (e) {
    setError(err, e.message || 'Setup failed.');
  } finally {
    restore();
  }
}

$('#setup-form').addEventListener('submit', (e) => {
  e.preventDefault();
  completeSetup(true);
});
$('#setup-save').addEventListener('click', () => completeSetup(false));

/* ---------------- Unlock ---------------- */

$('#unlock-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const field = $('#unlock-pass');
  if (!field.value) return setError($('#unlock-error'), 'Enter your passphrase.');
  const restore = busy($('#unlock-go'), 'Unlocking…');
  try {
    await S.unlock(field.value);
    field.value = '';
    setError($('#unlock-error'), '');
    enterApp();
  } catch (err) {
    setError($('#unlock-error'), err instanceof WrongPassphraseError ? err.message : err.message || 'Unlock failed.');
    field.select();
  } finally {
    restore();
  }
});

$('#unlock-forgot').addEventListener('click', async () => {
  const ok = await confirmDialog({
    title: 'Delete saved data?',
    body: "Without the passphrase, your saved keys and searches can't be opened. This deletes them from this device so you can start again.",
    ok: 'Delete and start again',
  });
  if (!ok) return;
  await S.deleteEverything();
  initSetup();
  show('setup');
  toast('Saved data deleted');
});

/** Remove everything the workspace is displaying, including form values. */
function clearWorkspace() {
  running?.abort();
  goodKeys.clear();
  for (const d of $$('dialog[open]')) d.close();
  $('#jobs').replaceChildren();
  $('#searches').replaceChildren();
  $('#plan-form').reset();
  $('#toolbar').reset();
  $('#summary').replaceChildren();
  $('#print-head').replaceChildren();
  $('#export').hidden = true;
  $('#btn-clear-results').hidden = true;
  visibleJobs = [];
  baseline = null;
  $('#notice').hidden = true;
}

S.addEventListener('locked', () => {
  clearWorkspace();
  show('locked');
  $('#unlock-pass').focus();
  toast('Sextant locked');
});

S.addEventListener('stale', () => {
  clearWorkspace();
  show('stale');
});
S.addEventListener('deleted', () => {
  clearWorkspace();
  initSetup();
  show('setup');
  toast('Your data was deleted in another tab');
});
$('#stale-reload').addEventListener('click', () => location.reload());

// Timers are slowed down in background tabs, so check the idle limit whenever the tab comes back.
addEventListener('visibilitychange', () => document.visibilityState === 'visible' && S.checkIdle());
addEventListener('pageshow', () => S.checkIdle());
addEventListener('focus', () => S.checkIdle());

let lastTouch = 0;
for (const ev of ['pointerdown', 'keydown', 'wheel', 'touchstart']) {
  addEventListener(ev, () => {
    if (Date.now() - lastTouch > 5000) {
      lastTouch = Date.now();
      S.touch();
    }
  }, { passive: true });
}

/* ---------------- Workspace ---------------- */

function enterApp() {
  baseline = S.history.viewedThrough || null;
  fillPlan(S.spec);
  if (narrow() && S.history.runAt) for (const d of $$('#plan-form details')) d.open = false;
  renderBar();
  renderResults();
  show('app');
  markViewed(); // the results are on screen only now
}

function renderBar() {
  const chip = $('#btn-privacy');
  chip.dataset.mode = S.mode || 'none';
  $('#privacy-label').textContent = MODE_LABEL[S.mode] || MODE_LABEL.none;
  $('#privacy-short').textContent = MODE_SHORT[S.mode] || MODE_SHORT.none;
  chip.setAttribute('aria-label', `Privacy and storage: ${MODE_LABEL[S.mode] || MODE_LABEL.none}`);
  $('#btn-lock').hidden = S.mode !== 'vault';
  updateRunHint();
}

function searchRow(s, index, total) {
  const n = index + 1;
  return h('div', { class: 'search-row' },
    h('input', { type: 'text', class: 'kw', value: s.keywords, maxlength: LIMITS.keywordLen, placeholder: 'Job titles, separated by commas', 'aria-label': `Search ${n}: job title or keywords`, autocomplete: 'off' }),
    h('input', { type: 'text', class: 'loc', value: s.location, maxlength: LIMITS.locationLen, placeholder: 'Location or Remote', 'aria-label': `Search ${n}: location`, autocomplete: 'off' }),
    total > 1 ? h('button', { type: 'button', class: 'remove', 'aria-label': `Remove search ${n}`, title: 'Remove', text: '×', onclick: () => removeSearch(index) }) : null
  );
}

function renderSearches(list) {
  const rows = list.length ? list : [{ keywords: '', location: '' }];
  $('#searches').replaceChildren(...rows.map((s, i) => searchRow(s, i, rows.length)));
  $('#add-search').hidden = rows.length >= LIMITS.searches;
}

const currentRows = () => $$('#searches .search-row').map((r) => ({ keywords: $('.kw', r).value, location: $('.loc', r).value }));

function removeSearch(i) {
  const rows = currentRows();
  rows.splice(i, 1);
  renderSearches(rows);
  planChanged();
}

$('#add-search').addEventListener('click', () => {
  const rows = currentRows();
  rows.push({ keywords: '', location: '' });
  renderSearches(rows);
  $$('#searches .kw').at(-1).focus();
});

function fillPlan(spec) {
  renderSearches(spec.searches);
  fillChips($('#r-exp'), EXPERIENCE, spec.refine.experience);
  fillChips($('#r-ind'), INDUSTRIES, spec.refine.industries);
  $('#r-senior').checked = spec.refine.excludeSeniorTitles;
  updateRefineNote(spec);
  $('#f-exclude').value = spec.filters.excludeTitleWords.join(', ');
  $('#f-companies').value = spec.filters.excludeCompanies.join(', ');
  $('#f-include').value = spec.filters.includeAny.join(', ');
  const age = String(spec.filters.maxAgeDays);
  if (![...$('#f-age').options].some((o) => o.value === age)) $('#f-age').append(h('option', { value: age, text: `${age} days` }));
  $('#f-age').value = age;
  $('#s-indeed').checked = spec.indeed.enabled;
  $('#s-indeed-provider').value = spec.indeed.provider;
  fillCountries($('#s-indeed-country'), spec.indeed.country);
  $('#s-indeed-max').value = spec.indeed.maxResultsPerSearch;
  $('#s-linkedin').checked = spec.linkedin.enabled;
  $('#s-linkedin-provider').value = spec.linkedin.provider;
  $('#s-linkedin-companies').value = spec.linkedin.apolloCompaniesPerSearch;
  $('#s-linkedin-max').value = spec.linkedin.maxResultsPerSearch;
  $('#s-linkedin-remote').checked = spec.linkedin.remoteOnly;
  updateLinkedInOptions();
}

/** Show Apollo's extra setting and explain what the chosen LinkedIn provider does. */
function updateLinkedInOptions() {
  const apollo = $('#s-linkedin-provider').value === 'apollo';
  $('#s-linkedin-companies-field').hidden = !apollo;
  $('#s-linkedin-remote').closest('.field').hidden = apollo;
  $('#linkedin-note').textContent = apollo
    ? 'Apollo.io finds companies hiring for your job title, then reads their openings. Each search uses one credit plus one per company checked. Links go to wherever the company advertises the job.'
    : 'Searched through Apify with your Apify token.';
}
$('#s-linkedin-provider').addEventListener('change', updateLinkedInOptions);

function readPlan() {
  const country = $('#s-indeed-country').value;
  return sanitizeSpec({
    ...S.spec,
    searches: currentRows(),
    refine: {
      experience: checkedValues($('#r-exp')),
      industries: checkedValues($('#r-ind')),
      excludeSeniorTitles: $('#r-senior').checked,
    },
    filters: {
      excludeTitleWords: words($('#f-exclude').value),
      excludeCompanies: words($('#f-companies').value),
      includeAny: words($('#f-include').value),
      maxAgeDays: $('#f-age').value,
    },
    indeed: {
      ...S.spec.indeed,
      enabled: $('#s-indeed').checked,
      provider: $('#s-indeed-provider').value,
      country,
      domain: DOMAIN[country],
      maxResultsPerSearch: $('#s-indeed-max').value,
    },
    linkedin: {
      ...S.spec.linkedin,
      enabled: $('#s-linkedin').checked,
      provider: $('#s-linkedin-provider').value,
      apolloCompaniesPerSearch: $('#s-linkedin-companies').value,
      maxResultsPerSearch: $('#s-linkedin-max').value,
      remoteOnly: $('#s-linkedin-remote').checked,
    },
  });
}

function planChanged() {
  if (S.locked) return;
  S.setSpec(readPlan());
  updateRefineNote(S.spec);
  updateRunHint();
}

/** Say how the chosen refinements reach each enabled source. */
function updateRefineNote(spec) {
  const r = spec.refine;
  const note = $('#refine-note');
  if (!r.experience.length && !r.industries.length && !r.excludeSeniorTitles) {
    note.textContent = 'Nothing picked: every level and industry is searched.';
    return;
  }
  const parts = [];
  if (spec.linkedin.enabled && spec.linkedin.provider === 'apify') parts.push('LinkedIn applies experience level and industry itself.');
  if (spec.linkedin.enabled && spec.linkedin.provider === 'apollo' && r.industries.length) parts.push('Apollo.io applies the industry; it has no experience filter.');
  if (spec.indeed.enabled && r.industries.length) parts.push('Indeed gets the industry’s words added to the search.');
  if (spec.indeed.enabled && r.experience.length && !r.excludeSeniorTitles) parts.push('Indeed has no experience filter, so consider leaving out senior titles.');
  if (r.excludeSeniorTitles) parts.push('Senior titles are removed from every source.');
  note.textContent = parts.join(' ');
}
$('#plan-form').addEventListener('input', planChanged);
$('#plan-form').addEventListener('change', planChanged);

const usesApifyIndeed = (spec) => spec.indeed.enabled && spec.indeed.provider === 'apify';
const usesApifyLinkedIn = (spec) => spec.linkedin.enabled && spec.linkedin.provider === 'apify';
const usesApollo = (spec) => spec.linkedin.enabled && spec.linkedin.provider === 'apollo';
const anySource = (spec) => spec.indeed.enabled || spec.linkedin.enabled;

function missingKey(spec) {
  if (spec.indeed.enabled && spec.indeed.provider === 'hasdata' && !S.keys.hasdata) return 'hasdata';
  if ((usesApifyIndeed(spec) || usesApifyLinkedIn(spec)) && !S.keys.apify) return 'apify';
  if (usesApollo(spec) && !S.keys.apollo) return 'apollo';
  return null;
}

function updateRunHint() {
  if (S.locked) return;
  const spec = S.spec;
  const hint = $('#run-hint');
  const btn = $('#run');
  const missing = missingKey(spec);
  const { list, skipped } = searchesToRun(spec.searches);
  const n = list.length;
  if (!anySource(spec)) {
    hint.textContent = 'Turn on Indeed or LinkedIn to search.';
  } else if (!n) {
    hint.textContent = 'Add a job title or keywords to search for.';
  } else if (missing) {
    hint.textContent =
      missing === 'hasdata'
        ? 'Add your HasData key under Keys, or switch Indeed to Apify.'
        : missing === 'apollo'
          ? 'Add your Apollo.io key under Keys, or switch LinkedIn to Apify.'
          : usesApifyLinkedIn(spec) && !usesApifyIndeed(spec)
            ? 'LinkedIn with Apify needs an Apify token. Add one under Keys, or switch LinkedIn to Apollo.io or off.'
            : 'Add your Apify token under Keys to search.';
  } else {
    const apifyRuns = n * ((usesApifyLinkedIn(spec) ? 1 : 0) + (usesApifyIndeed(spec) ? 1 : 0));
    const hasdataCalls = spec.indeed.enabled && spec.indeed.provider === 'hasdata' ? n * spec.indeed.pagesPerSearch : 0;
    const apolloCredits = usesApollo(spec) ? n * (1 + spec.linkedin.apolloCompaniesPerSearch) : 0;
    const parts = [];
    if (apifyRuns) parts.push(`${apifyRuns} Apify run${apifyRuns === 1 ? '' : 's'}`);
    if (hasdataCalls) parts.push(`up to ${hasdataCalls} HasData call${hasdataCalls === 1 ? '' : 's'}`);
    if (apolloCredits) parts.push(`up to ${apolloCredits} Apollo credits`);
    const count = n > 1 ? `${n} searches. ` : '';
    const capped = skipped ? ` Only the first ${LIMITS.searches} roles are searched; ${skipped} more ${skipped === 1 ? 'is' : 'are'} left out.` : '';
    hint.textContent = `${count}Uses ${parts.join(' and ')}, charged to your accounts.${capped}`;
  }
  btn.disabled = !!running || !n || !!missing || !anySource(spec);
}

/* ---------------- Running a search ---------------- */

$('#plan-form').addEventListener('submit', (e) => {
  e.preventDefault();
  startSearch();
});
$('#cancel').addEventListener('click', () => running?.abort());
addEventListener('beforeunload', (e) => {
  if (running) e.preventDefault();
});

function sourceLabel(spec, source) {
  if (source === 'linkedin') return spec.linkedin.provider === 'apollo' ? 'LinkedIn via Apollo.io' : 'LinkedIn via Apify';
  return `Indeed via ${spec.indeed.provider === 'hasdata' ? 'HasData' : 'Apify'}`;
}

async function startSearch() {
  if (running) return;
  const spec = readPlan();
  S.setSpec(spec);
  if (!spec.searches.length || missingKey(spec)) return updateRunHint();

  running = new AbortController();
  const btn = $('#run');
  btn.disabled = true;
  btn.textContent = 'Searching…';
  $('#scale').classList.add('running');
  $('#notice').hidden = true;

  const items = {};
  const list = $('#runsources');
  list.replaceChildren();
  for (const src of ['indeed', 'linkedin']) {
    if (!spec[src].enabled) continue;
    const status = h('span', { text: 'waiting' });
    items[src] = { li: h('li', { dataset: { state: 'waiting' } }, h('strong', { text: sourceLabel(spec, src) }), status), status };
    list.append(items[src].li);
  }
  $('#runstate').hidden = false;

  const onSource = (src, state, info = {}) => {
    const it = items[src];
    if (!it) return;
    it.li.dataset.state = state;
    it.status.textContent =
      state === 'running' ? 'searching, this can take a few minutes'
        : state === 'done' ? `${info.count} found`
          : state === 'failed' ? 'failed'
            : state;
  };

  try {
    const result = await runSearch(spec, S.keys, S.history, { signal: running.signal, onSource });
    if (S.locked) return;
    S.setHistory({ jobs: result.jobs, seen: result.seen, runAt: result.runAt, viewedThrough: S.history.viewedThrough, sources: result.sources });
    // Save straight away: results that cost money to fetch shouldn't wait for the debounce.
    await S.saveNow().catch((e) => toast(`Couldn’t save results: ${e.message}`));
    renderResults();
    if (narrow()) $('#results-title').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    const n = result.newJobs.length;
    toast(n ? `${n} new job${n === 1 ? '' : 's'} found` : 'No new jobs in this search');
  } catch (e) {
    if (e?.name === 'AbortError') {
      toast('Search cancelled');
    } else if (!S.locked) {
      showNotice('error', 'The search didn’t finish', e.errors ? Object.entries(e.errors).map(([s, m]) => `${SOURCE_NAME[s]}: ${m}`) : [e.message]);
    }
  } finally {
    running = null;
    btn.textContent = 'Run search';
    $('#scale').classList.remove('running');
    $('#runstate').hidden = true;
    updateRunHint();
  }
}

function showNotice(kind, title, lines = [], extra = null) {
  const n = $('#notice');
  n.className = `notice${kind === 'error' ? ' error' : ''}`;
  n.replaceChildren(h('strong', { text: title }), ...lines.map((l) => h('span', { text: l })), ...(extra ? [h('span', {}, extra)] : []));
  n.hidden = false;
}

/* ---------------- Results ---------------- */

$('#toolbar').addEventListener('submit', (e) => e.preventDefault());
$('#toolbar').addEventListener('input', readToolbar);
$('#toolbar').addEventListener('change', readToolbar);
function readToolbar() {
  ui.q = $('#q').value.trim().toLowerCase();
  ui.src = $('input[name="src"]:checked')?.value || 'all';
  ui.newOnly = $('#new-only').checked;
  ui.showClosed = $('#show-closed').checked;
  ui.sort = $('#sort').value;
  renderList();
}

/* "New" means new since the user last looked. The baseline is fixed when the app
   opens or unlocks, so labels don't vanish while someone is reading, and they
   survive several searches in one visit. */
let baseline = null;
const isNew = (j) => isNewSince(j, baseline);

/** Record that the latest results have been seen, but only if they're really on screen. */
function markViewed() {
  const h = S.history;
  if (!h.runAt || S.locked || S.stale || document.visibilityState !== 'visible' || $('#view-app').hidden) return;
  if (h.viewedThrough === h.runAt) return;
  S.setHistory({ ...h, viewedThrough: h.runAt });
  S.saveNow().catch(() => {});
}
addEventListener('visibilitychange', markViewed);
// Best effort: flush any pending save when the page is closed or hidden.
addEventListener('pagehide', () => S.saveNow().catch(() => {}));

function markAllSeen() {
  baseline = S.history.runAt;
  markViewed();
  renderResults();
  toast('All jobs marked as seen');
}

function renderResults() {
  const hist = S.history;
  const open = hist.jobs.filter((j) => j.active).length;
  const fresh = hist.jobs.filter(isNew).length;
  const sum = $('#summary');
  if (hist.runAt) {
    const parts = [h('strong', { text: open }), ' open, '];
    if (!baseline && fresh === open) parts.push('all new.');
    else parts.push(h('strong', { class: 'new', text: fresh }), ' new since you last looked.');
    parts.push(` Last searched ${fmtWhen(hist.runAt)}.`);
    if (fresh) parts.push(' ', h('button', { type: 'button', class: 'link', id: 'mark-seen', text: 'Mark all as seen', onclick: markAllSeen }));
    sum.replaceChildren(...parts);
  } else {
    sum.textContent = '';
  }

  const failed = (hist.sources || []).filter((s) => !s.ok);
  const warned = (hist.sources || []).filter((s) => s.ok && s.warning);
  if (failed.length || warned.length) {
    const unreadable = warned.some((s) => /couldn't read|could read only/.test(s.warning));
    const title = failed.length
      ? `The last search couldn’t reach ${failed.map((s) => SOURCE_NAME[s.source]).join(' or ')}`
      : unreadable
        ? 'Some results couldn’t be read'
        : `${warned.map((s) => SOURCE_NAME[s.source]).join(' and ')} found no jobs`;
    const report = unreadable
      ? [document.createTextNode('If this keeps happening, '), extLink(ISSUES_URL, 'report it on GitHub'), document.createTextNode('.')]
      : null;
    showNotice('warn', title, [...failed.map((s) => s.error).filter(Boolean), ...warned.map((s) => s.warning)], report);
  } else {
    $('#notice').hidden = true;
  }
  renderList();
  markViewed();
}

function jobRow(j) {
  const when = j.postedAt || j.firstSeen;
  const li = h('li', { class: `job${j.active ? '' : ' closed'}${isNew(j) ? ' is-new' : ''}` });
  li.append(
    h('span', {
      class: 'age',
      title: `Posted ${j.postedAt ? daysAgo(j.postedAt) : j.postedText || 'date unknown'}`,
      'aria-label': `Posted ${j.postedAt ? daysAgo(j.postedAt) : j.postedText || 'date unknown'}`,
      text: shortAge(when),
    }),
    extLink(j.url, j.title, 'title'),
    h('div', { class: 'meta' },
      j.company ? h('span', { class: 'company', text: j.company }) : null,
      j.location ? h('span', { text: j.location }) : null,
      j.salary ? h('span', { text: j.salary }) : null
    )
  );
  if (j.tags?.length) li.append(h('div', { class: 'tags' }, j.tags.slice(0, 4).map((t) => h('span', { class: 'tag-pill', text: t }))));
  const printable = extLink(j.url, j.url, 'print-url');
  if (printable.href) li.append(printable);
  const side = h('div', { class: 'side' });
  if (isNew(j)) side.append(h('span', { class: 'badge-new', text: 'New' }));
  else if (j.active) side.append(h('span', { class: 'found', text: foundLabel(j) }));
  else side.append(h('span', { class: 'badge-closed', text: 'No longer listed' }), h('span', { class: 'found', text: lastSeenLabel(j) }));
  side.append(h('span', { class: 'via', text: `via ${SOURCE_NAME[j.source] || j.source}` }));
  const also = (j.alsoOn || []).map((a) => extLink(a.url, siteLabel(a.url)));
  if (also.length) side.append(h('span', { class: 'also' }, 'also on ', also.flatMap((el, i) => (i ? [', ', el] : [el]))));
  li.append(side);
  return li;
}

function renderList() {
  const hist = S.history;
  const terms = ui.q.split(/\s+/).filter(Boolean);
  const order = {
    posted: (a, b) => (b.postedAt || b.firstSeen || '').localeCompare(a.postedAt || a.firstSeen || ''),
    found: (a, b) => (b.firstSeen || '').localeCompare(a.firstSeen || ''),
    company: (a, b) => (a.company || '').localeCompare(b.company || '') || a.title.localeCompare(b.title),
  };
  const list = hist.jobs
    .filter((j) => {
      if (!ui.showClosed && !j.active) return false;
      if (ui.src !== 'all' && j.source !== ui.src && !(j.alsoOn || []).some((a) => a.source === ui.src)) return false;
      if (ui.newOnly && !isNew(j)) return false;
      if (terms.length) {
        const hay = `${j.title} ${j.company} ${j.location} ${(j.tags || []).join(' ')}`.toLowerCase();
        if (!terms.every((t) => hay.includes(t))) return false;
      }
      return true;
    })
    .sort(order[ui.sort] || order.posted);

  visibleJobs = list;
  $('#jobs').replaceChildren(...list.map(jobRow));
  $('#toolbar').hidden = !hist.jobs.length;
  $('#export').hidden = !list.length;
  $('#btn-clear-results').hidden = !hist.jobs.length;

  const empty = $('#empty');
  empty.hidden = list.length > 0;
  if (list.length) return;
  if (!hist.runAt && !S.hasKeys) {
    empty.replaceChildren(
      h('strong', { text: 'Add your API keys to start' }),
      h('p', { text: S.mode === 'session' ? 'Keys are forgotten when you close the tab, so add them again each visit.' : 'Sextant uses your own Apify key, and optionally HasData, to search.' }),
      h('button', { type: 'button', class: 'btn primary', text: 'Add keys', onclick: openKeys })
    );
  } else if (!hist.runAt) {
    empty.replaceChildren(h('strong', { text: 'No results yet' }), h('p', { text: 'Run your search plan to see matching jobs here.' }));
  } else if (!hist.jobs.length) {
    empty.replaceChildren(h('strong', { text: 'Nothing matched your plan' }), h('p', { text: 'Try broader keywords, another location, or a longer posting window.' }));
  } else {
    empty.replaceChildren(h('strong', { text: 'No jobs match these filters' }), h('p', { text: 'Clear the filter box or switch off New only.' }));
  }
}

/* ---------------- Export ---------------- */

function filterDescription() {
  const parts = [];
  if (ui.src !== 'all') parts.push(`${SOURCE_NAME[ui.src]} only`);
  if (ui.newOnly) parts.push('new jobs only');
  if (ui.showClosed) parts.push('including jobs no longer listed');
  if (ui.q) parts.push(`matching "${ui.q}"`);
  return parts.join(', ');
}

/** Fill the header that only appears in print, so the PDF says what it contains. */
function preparePrint() {
  const plan = describePlan(S.spec);
  const total = S.history.jobs.filter((j) => ui.showClosed || j.active).length;
  const shown = visibleJobs.length;
  const fresh = visibleJobs.filter(isNew).length;
  const view = filterDescription();
  const printed = new Date().toLocaleString(undefined, { dateStyle: 'long', timeStyle: 'short' });
  $('#print-head').replaceChildren(
    h('p', { class: 'print-brand', text: 'Sextant' }),
    h('h1', { text: `Job search results, ${new Date().toLocaleDateString(undefined, { dateStyle: 'long' })}` }),
    h('dl', {},
      h('dt', { text: 'Searches' }), h('dd', { text: plan.searches.join('; ') }),
      h('dt', { text: 'Sources' }), h('dd', { text: plan.sources }),
      h('dt', { text: 'Experience' }), h('dd', { text: plan.experience }),
      h('dt', { text: 'Industry' }), h('dd', { text: plan.industries }),
      h('dt', { text: 'Filters' }), h('dd', { text: plan.filters }),
      h('dt', { text: 'Showing' }), h('dd', { text: `${shown} of ${total} jobs, ${fresh} new since last viewed${view ? `; ${view}` : ''}` }),
      h('dt', { text: 'Last searched' }), h('dd', { text: S.history.runAt ? new Date(S.history.runAt).toLocaleString(undefined, { dateStyle: 'long', timeStyle: 'short' }) : 'Never' }),
      h('dt', { text: 'Printed' }), h('dd', { text: printed })
    )
  );
}

// The browser's print dialog suggests the page title as the PDF file name.
let titleBeforePrint = null;
addEventListener('beforeprint', () => {
  preparePrint();
  titleBeforePrint = document.title;
  document.title = exportFilename('pdf').replace(/\.pdf$/, '');
});
addEventListener('afterprint', () => {
  if (titleBeforePrint !== null) document.title = titleBeforePrint;
  titleBeforePrint = null;
});

$('#btn-pdf').addEventListener('click', () => {
  preparePrint();
  window.print();
});

$('#btn-csv').addEventListener('click', () => {
  const csv = toCsv(visibleJobs, { isNew });
  downloadBytes(new TextEncoder().encode(csv), exportFilename('csv'), 'text/csv;charset=utf-8');
  toast(`Downloaded ${visibleJobs.length} job${visibleJobs.length === 1 ? '' : 's'} as CSV`);
});

/* ---------------- Keys ---------------- */

function openKeys() {
  $('#k-apify').value = S.keys.apify;
  $('#k-hasdata').value = S.keys.hasdata;
  $('#k-apollo').value = S.keys.apollo;
  $('#k-show').checked = false;
  setKeyVisibility(false);
  $('#keys-where').textContent = {
    session: 'Kept in this tab’s memory only. They’re cleared when you close the tab.',
    vault: 'Saved on this device, encrypted with your passphrase.',
    none: 'Kept in this tab’s memory only. Nothing is saved.',
  }[S.mode || 'none'];
  $('#k-keycheck').hidden = true;
  openDialog('dlg-keys');
  $('#k-apify').focus();
}
function setKeyVisibility(on) {
  for (const id of ['#k-apify', '#k-hasdata', '#k-apollo']) $(id).type = on ? 'text' : 'password';
}
$('#btn-keys').addEventListener('click', openKeys);
$('#k-show').addEventListener('change', (e) => setKeyVisibility(e.target.checked));
$('#dlg-keys').addEventListener('close', () => {
  $('#k-apify').value = $('#k-hasdata').value = $('#k-apollo').value = '';
  $('#k-keycheck').replaceChildren();
  setKeyVisibility(false);
});
$('#k-check').addEventListener('click', async () => {
  const keys = { apify: $('#k-apify').value, hasdata: $('#k-hasdata').value, apollo: $('#k-apollo').value };
  const which = ['apify', 'hasdata', 'apollo'].filter((k) => keys[k].trim());
  const list = $('#k-keycheck');
  if (!which.length) {
    list.hidden = false;
    list.replaceChildren(h('li', { dataset: { state: 'unknown' }, text: 'Enter a key to check it.' }));
    return;
  }
  const restore = busy($('#k-check'), 'Checking…');
  try {
    await runKeyCheck(keys, which, list);
  } finally {
    restore();
  }
});
for (const id of ['#k-apify', '#k-hasdata', '#k-apollo']) $(id).addEventListener('input', () => ($('#k-keycheck').hidden = true));
$('#keys-form').addEventListener('submit', (e) => {
  e.preventDefault();
  S.setKeys({ apify: $('#k-apify').value, hasdata: $('#k-hasdata').value, apollo: $('#k-apollo').value });
  $('#dlg-keys').close();
  updateRunHint();
  renderList();
  toast(S.mode === 'vault' ? 'Keys saved and encrypted' : 'Keys added for this session');
});
$('#k-clear').addEventListener('click', async () => {
  await S.clearKeys();
  goodKeys.clear();
  $('#dlg-keys').close();
  updateRunHint();
  renderList();
  toast('Keys cleared');
});

/* ---------------- Privacy ---------------- */

function openPrivacy() {
  modeChoices($('#privacy-modes'), 'privacy-mode', S.mode || 'none', { disabled: !S.storageOk });
  $('#vault-opts').hidden = S.mode !== 'vault';
  $('#autolock').value = String(S.autoLockMin);
  openDialog('dlg-privacy');
}
$('#btn-privacy').addEventListener('click', openPrivacy);

$('#privacy-modes').addEventListener('change', async (e) => {
  const target = e.target.value;
  const from = S.mode;
  let changed = false;
  if (target === 'vault') {
    changed = await passDialog({ onSubmit: ({ next }) => S.setMode('vault', next) });
    if (changed) toast('Everything is now encrypted on this device');
  } else if (target === 'session') {
    changed = from !== 'vault' || (await confirmDialog({
      title: 'Stop saving your keys?',
      body: 'Your keys will be removed from this device and kept only until you close this tab. Your search plan and results stay saved.',
      ok: 'Stop saving keys',
    }));
    if (changed) {
      await S.setMode('session');
      toast('Keys will be forgotten when you close the tab');
    }
  } else if (target === 'none') {
    changed = await confirmDialog({
      title: 'Stop saving anything?',
      body: 'Saved data is deleted from this device now. Sextant keeps working until you close the tab, then forgets everything.',
      ok: 'Delete saved data',
    });
    if (changed) {
      await S.setMode('none');
      toast('Nothing is saved on this device');
    }
  }
  if (!openPrivacyStillOpen()) return renderBar();
  modeChoices($('#privacy-modes'), 'privacy-mode', S.mode, { disabled: !S.storageOk });
  $('#vault-opts').hidden = S.mode !== 'vault';
  renderBar();
});
const openPrivacyStillOpen = () => $('#dlg-privacy').open;

$('#autolock').addEventListener('change', (e) => S.setAutoLock(e.target.value));
$('#btn-change-pass').addEventListener('click', async () => {
  const ok = await passDialog({ change: true, onSubmit: ({ current, next }) => S.changePassphrase(current, next) });
  if (ok) toast('Passphrase changed');
});
$('#btn-lock').addEventListener('click', () => S.lock());

/** Remove saved results only. The search plan and keys stay. */
async function clearResults() {
  const ok = await confirmDialog({
    title: 'Clear your results?',
    body: 'Saved jobs and the record of which ones you’ve seen are removed from this device. Your search plan and keys stay. The next search treats every job as new.',
    ok: 'Clear results',
  });
  if (!ok) return;
  S.clearHistory();
  await S.saveNow().catch((e) => toast(`Couldn’t save: ${e.message}`));
  baseline = null;
  $('#q').value = '';
  readToolbar();
  renderResults();
  toast('Results cleared');
}
$('#btn-clear-history').addEventListener('click', clearResults);
$('#btn-clear-results').addEventListener('click', clearResults);

async function deleteAllData() {
  const ok = await confirmDialog({
    title: 'Delete all your data?',
    body: 'This removes your keys, search plan and results from this browser on this device. It can’t be undone.',
    ok: 'Delete everything',
  });
  if (!ok) return;
  clearWorkspace();
  await S.deleteEverything();
  initSetup();
  show('setup');
  toast('All data deleted');
}
$('#btn-delete-all').addEventListener('click', deleteAllData);
$('#btn-clear-data').addEventListener('click', deleteAllData);

/* ---------------- Email alerts kit ---------------- */

$('#btn-kit').addEventListener('click', () => {
  setError($('#kit-error'), '');
  openDialog('dlg-kit');
});
$('#kit-download').addEventListener('click', async () => {
  const spec = readPlan();
  if (!spec.searches.length) return setError($('#kit-error'), 'Add at least one search to your plan first.');
  setError($('#kit-error'), '');
  const restore = busy($('#kit-download'), 'Preparing…');
  try {
    downloadBytes(await buildKit(spec), 'sextant-email-alerts.zip');
    toast('Kit downloaded');
  } catch (e) {
    setError($('#kit-error'), e.message);
  } finally {
    restore();
  }
});

/* ---------------- Start ---------------- */

S.addEventListener('error', (e) => toast(`Couldn’t save: ${e.detail?.message || 'storage error'}`));

(async () => {
  try {
    const state = await S.init();
    if (state === 'ready') enterApp();
    else if (state === 'locked') {
      show('locked');
      $('#unlock-pass').focus();
    } else {
      initSetup();
      show('setup');
    }
  } catch (e) {
    initSetup();
    show('setup');
    setError($('#setup-error'), `Saved data couldn't be read (${e.message}). You can start again.`);
  }
})();
