// Holds the user's keys, search plan and job history, and decides what is saved where.
//
// Storage modes
//   none     Nothing is saved. Closing the tab forgets everything.
//   session  The search plan and job history are saved on this device. API keys are
//            kept in memory only, so they are gone when the tab closes.
//   vault    Everything (keys included) is saved, encrypted with the user's passphrase.
import * as store from './store.js';
import { deriveKey, seal, unseal, randomBytes, KDF_ITERATIONS } from './vault.js';
import { defaultSpec, sanitizeSpec } from './core/spec.js';

// viewedThrough: the latest search whose results the user has actually seen on screen.
// employers: the person's corrections, { [companyKey]: 'agency' | 'employer' }.
const emptyHistory = () => ({ jobs: [], seen: {}, runAt: null, viewedThrough: null, sources: [], employers: {} });
const emptyKeys = () => ({ apify: '', hasdata: '', apollo: '' });

function cleanKeys(k = {}) {
  const tidy = (v) => (typeof v === 'string' ? v.trim().slice(0, 200) : '');
  return { apify: tidy(k.apify), hasdata: tidy(k.hasdata), apollo: tidy(k.apollo) };
}

const MAX_JOBS = 3000;
const MAX_SEEN = 20000;
const txt = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
const iso = (v) => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? v : null);
const SOURCES = new Set(['indeed', 'linkedin', 'apollo']);
const ALSO_SOURCES = new Set([...SOURCES, 'web']);

/** Rebuild a stored job field by field, so corrupted or tampered data can't break the page. */
function cleanJob(j) {
  if (!j || typeof j !== 'object' || typeof j.key !== 'string' || typeof j.title !== 'string') return null;
  if (!SOURCES.has(j.source) || typeof j.url !== 'string') return null;
  return {
    key: txt(j.key, 40),
    source: j.source,
    title: txt(j.title, 200),
    company: txt(j.company, 160),
    location: txt(j.location, 160),
    url: txt(j.url, 600),
    postedAt: iso(j.postedAt),
    postedText: txt(j.postedText, 40),
    salary: txt(j.salary, 100),
    tags: Array.isArray(j.tags) ? j.tags.filter((t) => typeof t === 'string').slice(0, 6).map((t) => t.slice(0, 40)) : [],
    alsoOn: Array.isArray(j.alsoOn)
      ? j.alsoOn.filter((a) => a && ALSO_SOURCES.has(a.source) && typeof a.url === 'string').slice(0, 5).map((a) => ({ source: a.source, url: a.url.slice(0, 600) }))
      : [],
    altKeys: Array.isArray(j.altKeys) ? j.altKeys.filter((k) => typeof k === 'string').slice(0, 20).map((k) => k.slice(0, 40)) : [],
    firstSeen: iso(j.firstSeen),
    lastSeen: iso(j.lastSeen),
    active: j.active === true,
    ...(j.agency === true ? { agency: true } : {}),
    ...(cleanMark(j.mark) ? { mark: cleanMark(j.mark) } : {}),
  };
}

/** { status: 'applied' | 'rejected', appliedAt, rejectedAt } or null. */
function cleanMark(m) {
  if (!m || typeof m !== 'object' || !['applied', 'rejected'].includes(m.status) || !iso(m.appliedAt)) return null;
  return { status: m.status, appliedAt: m.appliedAt, rejectedAt: m.status === 'rejected' ? iso(m.rejectedAt) : null };
}

const MAX_EMPLOYERS = 500;
function cleanEmployers(e) {
  const out = {};
  if (e && typeof e === 'object') {
    for (const [k, v] of Object.entries(e).slice(0, MAX_EMPLOYERS)) if (typeof k === 'string' && k && (v === 'agency' || v === 'employer')) out[k.slice(0, 160)] = v;
  }
  return out;
}

function cleanHistory(h) {
  if (!h || typeof h !== 'object') return emptyHistory();
  const seen = {};
  if (h.seen && typeof h.seen === 'object') {
    for (const [k, v] of Object.entries(h.seen).slice(0, MAX_SEEN)) if (typeof k === 'string' && iso(v)) seen[k.slice(0, 40)] = v;
  }
  return {
    jobs: capJobs((Array.isArray(h.jobs) ? h.jobs : []).map(cleanJob).filter(Boolean)),
    employers: cleanEmployers(h.employers),
    seen,
    runAt: iso(h.runAt),
    viewedThrough: iso(h.viewedThrough),
    sources: (Array.isArray(h.sources) ? h.sources : [])
      .filter((x) => x && SOURCES.has(x.source))
      .map((x) => ({ source: x.source, ok: x.ok === true, error: txt(x.error, 300) || null, warning: txt(x.warning, 400) || null })),
  };
}

/** At most MAX_JOBS jobs, never dropping ones the person has marked. */
function capJobs(jobs) {
  if (jobs.length <= MAX_JOBS) return jobs;
  let room = MAX_JOBS - jobs.filter((j) => j.mark).length;
  return jobs.filter((j) => j.mark || room-- > 0);
}

export class Session extends EventTarget {
  constructor() {
    super();
    this.mode = null;
    this.locked = false;
    this.autoLockMin = 15;
    this.storageOk = store.storageAvailable();
    this._key = null;
    this._kdf = null;
    this._idleTimer = null;
    this._saveTimer = null;
    this._lastActive = Date.now();
    this._gen = null; // identifies this tab's view of the stored settings
    this.stale = false;
    this._channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('sextant') : null;
    this._channel?.addEventListener('message', (e) => this._onPeer(e.data));
    this._reset();
  }

  /** Another tab changed storage settings or deleted data. */
  _onPeer(msg) {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'deleted') {
      this._forget();
      this.mode = null;
      this._emit('deleted');
    } else if (msg.type === 'changed' && this.mode && msg.gen !== this._gen) {
      this._markStale();
    }
  }

  _broadcast(type) {
    try {
      this._channel?.postMessage({ type, gen: this._gen });
    } catch {
      /* ignore */
    }
  }

  _markStale() {
    if (this.stale) return;
    this.stale = true;
    clearTimeout(this._saveTimer);
    this._forget();
    this._emit('stale');
  }

  _forget() {
    clearTimeout(this._saveTimer);
    clearTimeout(this._idleTimer);
    this._key = null;
    this._kdf = null;
    this._reset();
  }

  _newGen() {
    this._gen = Array.from(randomBytes(8), (b) => b.toString(16).padStart(2, '0')).join('');
  }

  _reset() {
    this.keys = emptyKeys();
    this.spec = defaultSpec();
    this.history = emptyHistory();
  }

  _emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  get hasKeys() {
    return !!this.keys.apify || !!this.keys.hasdata || !!this.keys.apollo;
  }

  /** Returns 'setup', 'locked' or 'ready'. */
  async init() {
    if (!this.storageOk) return 'setup';
    let meta;
    try {
      meta = await store.get('meta');
    } catch {
      this.storageOk = false;
      return 'setup';
    }
    if (!meta || !['session', 'vault'].includes(meta.mode)) return 'setup';
    this.mode = meta.mode;
    this._gen = meta.gen || null;
    this.autoLockMin = Number.isFinite(meta.autoLockMin) ? meta.autoLockMin : 15;
    if (this.mode === 'vault') {
      this.locked = true;
      return 'locked';
    }
    const plain = await store.get('plain');
    this.spec = sanitizeSpec(plain?.spec || defaultSpec());
    if (!this.spec.searches.length) this.spec.searches = defaultSpec().searches;
    this.history = cleanHistory(plain?.history);
    return 'ready';
  }

  async setup({ mode, passphrase, keys, spec }) {
    this.mode = mode;
    this.keys = cleanKeys(keys);
    this.spec = sanitizeSpec(spec);
    if (!this.spec.searches.length) this.spec.searches = defaultSpec().searches;
    this.history = emptyHistory();
    this.stale = false;
    if (mode === 'vault') await this._newVaultKey(passphrase);
    this._newGen();
    await this.saveNow({ claim: true });
    if (mode !== 'none') store.requestPersistence();
    this._broadcast('changed');
    this._armIdle();
  }

  async _newVaultKey(passphrase) {
    const salt = randomBytes(16);
    this._kdf = { salt, iterations: KDF_ITERATIONS };
    this._key = await deriveKey(passphrase, salt, KDF_ITERATIONS);
  }

  async unlock(passphrase) {
    const rec = await store.get('vault');
    if (!rec) throw new Error('No saved data was found on this device.');
    const key = await deriveKey(passphrase, rec.salt, rec.iterations);
    const data = await unseal(key, rec); // throws WrongPassphraseError
    this._key = key;
    this._kdf = { salt: rec.salt, iterations: rec.iterations };
    this.keys = cleanKeys(data.keys);
    this.spec = sanitizeSpec(data.spec);
    if (!this.spec.searches.length) this.spec.searches = defaultSpec().searches;
    this.history = cleanHistory(data.history);
    this.locked = false;
    this._lastActive = Date.now();
    // Raise the work factor for old vaults.
    if (rec.iterations < KDF_ITERATIONS) await this._rekey(passphrase);
    this._armIdle();
  }

  /** Forget the decryption key and everything decrypted with it. */
  lock() {
    if (this.mode !== 'vault') return;
    this._forget();
    this.locked = true;
    this._emit('locked');
  }

  /** Call on user activity so auto-lock counts idle time only. */
  touch() {
    if (this.mode !== 'vault' || this.locked) return;
    if (this.checkIdle()) return;
    this._lastActive = Date.now();
    this._armIdle();
  }

  /** Lock if the idle limit has passed. Timers are throttled in background tabs,
   *  so this is also called when the tab becomes visible again. Returns true if it locked. */
  checkIdle() {
    if (this.mode !== 'vault' || this.locked || !this.autoLockMin) return false;
    if (Date.now() - this._lastActive >= this.autoLockMin * 60e3) {
      this.lock();
      return true;
    }
    return false;
  }

  _armIdle() {
    clearTimeout(this._idleTimer);
    if (this.mode !== 'vault' || !this.autoLockMin) return;
    const left = Math.max(1000, this.autoLockMin * 60e3 - (Date.now() - this._lastActive));
    this._idleTimer = setTimeout(() => this.checkIdle() || this._armIdle(), left);
  }

  /** Debounced save. */
  save() {
    clearTimeout(this._saveTimer);
    this._saveTimer = setTimeout(() => this.saveNow().catch((e) => this._emit('error', e)), 400);
  }

  async saveNow({ claim = false } = {}) {
    clearTimeout(this._saveTimer);
    if (this.stale || !this.storageOk || this.mode === 'none' || !this.mode) return;
    // Never overwrite settings another tab has changed (or data it has deleted).
    if (!claim) {
      const stored = await store.get('meta');
      if (!stored || (stored.gen ?? null) !== this._gen) return this._markStale();
    }
    const meta = { v: 1, mode: this.mode, autoLockMin: this.autoLockMin, gen: this._gen };
    if (this.mode === 'session') {
      await store.put('plain', { spec: this.spec, history: this.history });
      await store.del('vault');
    } else if (this.mode === 'vault') {
      if (this.locked || !this._key) return;
      const rec = await seal(this._key, this._kdf, { keys: this.keys, spec: this.spec, history: this.history });
      await store.put('vault', rec);
      await store.del('plain');
    }
    await store.put('meta', meta);
  }

  setKeys(keys) {
    this.keys = cleanKeys({ ...this.keys, ...keys });
    this.save();
  }

  async clearKeys() {
    this.keys = emptyKeys();
    await this.saveNow();
  }

  setSpec(spec) {
    this.spec = sanitizeSpec(spec);
    this.save();
  }

  setHistory(history) {
    this.history = cleanHistory(history);
    this.save();
  }

  /** Clear results, keeping jobs marked applied or rejected and employer corrections. */
  clearResults() {
    const kept = this.history.jobs.filter((j) => j.mark);
    this.history = { ...emptyHistory(), jobs: kept, employers: this.history.employers };
    this.save();
  }

  async setAutoLock(min) {
    this.autoLockMin = Math.max(0, Math.min(240, Math.round(Number(min) || 0)));
    this._armIdle();
    await this.saveNow();
  }

  /** Switch storage mode. Passphrase required when switching to vault. */
  async setMode(mode, passphrase) {
    if (mode === this.mode) return;
    this._newGen();
    if (mode === 'none') {
      await store.wipe();
      this.mode = 'none';
      this._key = null;
      this._broadcast('changed');
      return;
    }
    if (mode === 'vault') await this._newVaultKey(passphrase);
    if (mode === 'session') this._key = null;
    this.mode = mode;
    await this.saveNow({ claim: true });
    store.requestPersistence();
    this._broadcast('changed');
    this._lastActive = Date.now();
    this._armIdle();
  }

  async _rekey(passphrase) {
    await this._newVaultKey(passphrase);
    this._newGen(); // other open tabs hold the old key, so they must stop saving
    await this.saveNow({ claim: true });
    this._broadcast('changed');
  }


  async changePassphrase(current, next) {
    const rec = await store.get('vault');
    await unseal(await deriveKey(current, rec.salt, rec.iterations), rec); // verify current
    await this._rekey(next);
  }

  /** Delete everything Sextant has stored on this device and in memory. */
  async deleteEverything() {
    this._forget();
    if (this.storageOk) await store.wipe();
    this.mode = null;
    this.locked = false;
    this.stale = false;
    this._gen = null;
    this._broadcast('deleted');
  }
}
