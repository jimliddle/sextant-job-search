// Builds and sends the "new jobs" email through Resend.
const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const SOURCE_LABEL = { indeed: 'Indeed', linkedin: 'LinkedIn', apollo: 'Apollo.io' };

function jobMeta(j) {
  return [j.company, j.location, j.salary, j.postedText || (j.postedAt ? j.postedAt.slice(0, 10) : '')].filter(Boolean);
}

export function buildEmail({ newJobs, totalActive, appUrl, failedSources, warnings = [], cfg, now }) {
  const max = cfg.email.maxJobsInEmail || 40;
  const shown = newJobs.slice(0, max);
  const extra = newJobs.length - shown.length;
  const date = now.toISOString().slice(0, 10);
  const subject = `${cfg.email.subjectPrefix || 'Sextant'}: ${newJobs.length} new job${newJobs.length === 1 ? '' : 's'} (${date})`;
  const safeSite = typeof appUrl === 'string' && /^https:\/\/[^\s"'<>]+$/.test(appUrl) ? appUrl : null;

  const warn = failedSources.length
    ? `<p style="background:#fff4e5;border-left:4px solid #f59e0b;padding:10px 12px;margin:0 0 16px;font-size:14px">
         Couldn't reach: ${esc(failedSources.map((s) => SOURCE_LABEL[s] || s).join(', '))}. Results from that source may be missing. Check the GitHub Actions log.
       </p>`
    : '';
  const notes = warnings
    .map((w) => `<p style="background:#fff4e5;border-left:4px solid #f59e0b;padding:10px 12px;margin:0 0 16px;font-size:14px">${esc(w)}</p>`)
    .join('');

  const rows = shown
    .map(
      (j) => `<tr><td style="padding:12px 0;border-bottom:1px solid #e5e7eb">
        <a href="${esc(j.url)}" style="font-size:16px;font-weight:600;color:#142236;text-decoration:none">${esc(j.title)}</a>
        <span style="font-size:11px;color:#6b7280;border:1px solid #d1d5db;border-radius:4px;padding:1px 5px;margin-left:6px">${esc(SOURCE_LABEL[j.source] || j.source)}</span>
        <div style="font-size:14px;color:#374151;margin-top:4px">${jobMeta(j).map(esc).join(' · ')}</div>
      </td></tr>`
    )
    .join('');

  const html = `<!doctype html><html><body style="margin:0;padding:24px;background:#edf1f4;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#111827">
  <div style="max-width:640px;margin:0 auto;background:#fff;border-radius:8px;padding:24px">
    <h1 style="font-size:20px;margin:0 0 4px">${newJobs.length} new job${newJobs.length === 1 ? '' : 's'}</h1>
    <p style="margin:0 0 16px;color:#6b7280;font-size:14px">${totalActive} matching jobs found today, ${esc(date)}</p>
    ${warn}${notes}
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0">${rows || '<tr><td style="color:#6b7280">Nothing new this time.</td></tr>'}</table>
    ${extra > 0 ? `<p style="font-size:14px;color:#374151">…and ${extra} more.</p>` : ''}
    ${safeSite ? `<p style="margin-top:20px"><a href="${esc(safeSite)}" style="background:#142236;color:#fff;padding:10px 16px;border-radius:6px;text-decoration:none;font-size:14px">Open Sextant</a></p>` : ''}
  </div></body></html>`;

  const text = [
    `${newJobs.length} new jobs (${date}), ${totalActive} matching jobs found today.`,
    failedSources.length ? `Warning: couldn't reach ${failedSources.join(', ')}.` : '',
    ...warnings.map((w) => `Note: ${w}`),
    '',
    ...shown.map((j) => `- ${j.title} [${SOURCE_LABEL[j.source] || j.source}]\n  ${jobMeta(j).join(' · ')}\n  ${j.url}`),
    extra > 0 ? `...and ${extra} more.` : '',
    safeSite ? `\nSearch again or refine your plan in Sextant: ${safeSite}` : '',
  ].join('\n');

  return { subject, html, text };
}

export async function sendWithResend({ subject, html, text }, { apiKey, from, to }) {
  if (!apiKey) throw new Error('RESEND_API_KEY secret is not set');
  const recipients = String(to || '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s));
  if (!recipients.length) throw new Error('EMAIL_TO secret is missing or not a valid address');
  if (!from) throw new Error('EMAIL_FROM secret is not set');

  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from, to: recipients, subject, html, text }),
  });
  if (!res.ok) throw new Error(`Resend ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return res.json();
}
