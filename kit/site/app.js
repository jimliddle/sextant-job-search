// Sextant alerts dashboard. Reads data/jobs.json (written by the scheduled job) and renders it.
// All job text goes into the page with textContent, never innerHTML, and links are
// only used if they are https URLs.
(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const els = {
    stats: $('stats'), notice: $('notice'), list: $('jobs'), empty: $('empty'), count: $('count'),
    q: $('q'), newOnly: $('newOnly'), showClosed: $('showClosed'), sort: $('sort'), controls: $('controls'),
  };
  const SOURCE = { indeed: 'Indeed', linkedin: 'LinkedIn', apollo: 'Apollo.io', google: 'Google Jobs' };
  const BOARDS = [[/(^|\.)linkedin\.com$/, 'LinkedIn'], [/(^|\.)indeed\./, 'Indeed'], [/(^|\.)glassdoor\./, 'Glassdoor'], [/(^|\.)ziprecruiter\./, 'ZipRecruiter'], [/(^|\.)reed\.co\.uk$/, 'Reed'], [/(^|\.)totaljobs\.com$/, 'Totaljobs'], [/(^|\.)monster\./, 'Monster']];
  const siteLabel = (url) => {
    try {
      const host = new URL(url).hostname.toLowerCase();
      return (BOARDS.find(([re]) => re.test(host)) || [null, 'company site'])[1];
    } catch {
      return 'company site';
    }
  };
  const NEW_WINDOW_MS = 26 * 3600e3; // "new" = found in the latest daily run
  const PREFS_KEY = 'sextant.dash.v1';

  let data = { jobs: [], generatedAt: null, sources: [] };

  const store = {
    get() { try { return JSON.parse(localStorage.getItem(PREFS_KEY)) || {}; } catch { return {}; } },
    set(v) { try { localStorage.setItem(PREFS_KEY, JSON.stringify(v)); } catch { /* storage unavailable */ } },
  };

  function safeUrl(raw) {
    try {
      const u = new URL(raw);
      return u.protocol === 'https:' ? u.href : null;
    } catch { return null; }
  }

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = String(text);
    return n;
  }

  function ago(iso) {
    if (!iso) return '';
    const ms = Date.now() - new Date(iso).getTime();
    if (!isFinite(ms)) return '';
    const h = ms / 3600e3;
    if (h < 1) return 'just now';
    if (h < 24) return `${Math.floor(h)}h ago`;
    const d = Math.floor(h / 24);
    if (d < 30) return `${d}d ago`;
    return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  }

  function isNew(job) {
    if (!data.generatedAt || !job.firstSeen) return false;
    return new Date(data.generatedAt) - new Date(job.firstSeen) < NEW_WINDOW_MS;
  }

  function readControls() {
    return {
      q: els.q.value.trim().toLowerCase(),
      source: els.controls.querySelector('input[name="source"]:checked')?.value || 'all',
      newOnly: els.newOnly.checked,
      showClosed: els.showClosed.checked,
      sort: els.sort.value,
    };
  }

  function applyPrefs(p) {
    if (p.source) {
      const r = els.controls.querySelector(`input[name="source"][value="${CSS.escape(p.source)}"]`);
      if (r) r.checked = true;
    }
    els.newOnly.checked = !!p.newOnly;
    els.showClosed.checked = !!p.showClosed;
    if (['posted', 'found', 'company'].includes(p.sort)) els.sort.value = p.sort;
  }

  function filtered(c) {
    const terms = c.q.split(/\s+/).filter(Boolean);
    const list = data.jobs.filter((j) => {
      if (!c.showClosed && !j.active) return false;
      if (c.source !== 'all' && j.source !== c.source && !(j.alsoOn || []).some((a) => a.source === c.source)) return false;
      if (c.newOnly && !isNew(j)) return false;
      if (terms.length) {
        const hay = `${j.title} ${j.company} ${j.location} ${(j.tags || []).join(' ')}`.toLowerCase();
        if (!terms.every((t) => hay.includes(t))) return false;
      }
      return true;
    });
    const by = {
      posted: (a, b) => (b.postedAt || b.firstSeen || '').localeCompare(a.postedAt || a.firstSeen || ''),
      found: (a, b) => (b.firstSeen || '').localeCompare(a.firstSeen || ''),
      company: (a, b) => (a.company || '').localeCompare(b.company || '') || a.title.localeCompare(b.title),
    };
    return list.sort(by[c.sort] || by.posted);
  }

  function renderJob(j) {
    const url = safeUrl(j.url);
    const li = el('li', `job${j.active ? '' : ' closed'}`);

    const title = el(url ? 'a' : 'span', 'title', j.title);
    if (url) {
      title.href = url;
      title.target = '_blank';
      title.rel = 'noopener noreferrer';
    }
    li.append(title);

    const meta = el('div', 'meta');
    for (const part of [j.company, j.location, j.salary]) if (part) meta.append(el('span', '', part));
    li.append(meta);

    if (j.tags && j.tags.length) {
      const tags = el('div', 'tags');
      for (const t of j.tags.slice(0, 5)) tags.append(el('span', 'tag', t));
      li.append(tags);
    }

    const side = el('div', 'side');
    const badges = el('div', 'badges');
    if (isNew(j)) badges.append(el('span', 'badge new', 'New'));
    if (!j.active) badges.append(el('span', 'badge closed', 'No longer listed'));
    badges.append(el('span', `badge ${j.source === 'linkedin' ? 'linkedin' : 'indeed'}`, SOURCE[j.source] || j.source));
    side.append(badges);
    side.append(el('span', 'when', `Posted ${j.postedAt ? ago(j.postedAt) : j.postedText || 'date unknown'}`));
    if (!isNew(j) && j.firstSeen) side.append(el('span', 'when', `${j.active ? 'Found' : 'Last seen'} ${ago(j.active ? j.firstSeen : j.lastSeen)}`));

    for (const a of j.alsoOn || []) {
      const au = safeUrl(a.url);
      if (!au) continue;
      const also = el('span', 'also', 'Also on ');
      const link = el('a', '', siteLabel(au));
      link.href = au;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      also.append(link);
      side.append(also);
    }
    li.append(side);
    return li;
  }

  function render() {
    const c = readControls();
    store.set({ source: c.source, newOnly: c.newOnly, showClosed: c.showClosed, sort: c.sort });
    const list = filtered(c);

    els.list.replaceChildren(...list.map(renderJob));
    els.list.hidden = list.length === 0;
    els.count.textContent = data.jobs.length ? `Showing ${list.length} of ${data.jobs.filter((j) => c.showClosed || j.active).length}` : '';

    els.empty.hidden = list.length !== 0;
    if (!list.length) {
      els.empty.textContent = data.jobs.length
        ? 'No jobs match these filters.'
        : 'No jobs yet. They appear after the first scheduled run, or run the workflow from the GitHub Actions tab.';
    }
  }

  function renderHeader() {
    const active = data.jobs.filter((j) => j.active).length;
    const fresh = data.jobs.filter((j) => j.active && isNew(j)).length;
    els.stats.replaceChildren();
    const b1 = el('b', '', active);
    const b2 = el('b', 'new', fresh);
    els.stats.append(b1, ' open, ', b2, ' new', data.generatedAt ? `. Updated ${ago(data.generatedAt)}.` : '');

    const failed = (data.sources || []).filter((s) => !s.ok).map((s) => SOURCE[s.source] || s.source);
    if (failed.length) {
      els.notice.textContent = `The last update couldn't reach ${failed.join(' and ')}, so results from there may be out of date.`;
      els.notice.hidden = false;
    }
  }

  async function load() {
    try {
      const res = await fetch('data/jobs.json', { cache: 'no-store' });
      if (res.status === 404) throw new Error('missing');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      data = {
        generatedAt: typeof json.generatedAt === 'string' ? json.generatedAt : null,
        sources: Array.isArray(json.sources) ? json.sources : [],
        jobs: Array.isArray(json.jobs) ? json.jobs.filter((j) => j && typeof j.title === 'string') : [],
      };
    } catch (e) {
      if (e.message !== 'missing') {
        els.notice.textContent = 'Could not load the job list. Try refreshing.';
        els.notice.hidden = false;
      }
    }
    renderHeader();
    render();
  }

  applyPrefs(store.get());
  els.controls.addEventListener('submit', (e) => e.preventDefault());
  els.controls.addEventListener('input', render);
  els.controls.addEventListener('change', render);
  load();
})();
