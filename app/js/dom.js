// DOM helpers. Text always goes in via textContent; links only accept https URLs.

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

/** Absolute https URLs only. Relative and other schemes are refused. */
export function safeUrl(raw) {
  if (typeof raw !== 'string') return null;
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' && !u.username && !u.password ? u.href : null;
  } catch {
    return null;
  }
}

/** h('a', { class: 'x', href, text: 'Hi', onclick: fn }, ...children) */
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = String(v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'href') {
      const u = safeUrl(v);
      if (u) el.href = u;
    } else if (k === 'value' || k === 'checked') el[k] = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : String(c));
  }
  return el;
}

/** External link that opens in a new tab without passing referrer or window access. */
export function extLink(href, text, cls) {
  const a = h('a', { href, class: cls, target: '_blank', rel: 'noopener noreferrer', text });
  return a.href ? a : h('span', { class: cls, text });
}
