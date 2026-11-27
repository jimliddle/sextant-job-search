#!/usr/bin/env node
// Copies the shared core into the app and the kit, and packages the kit files
// the app serves for "Download kit". Run before deploying: npm run build
import { cp, rm, mkdir, readdir, writeFile, stat } from 'node:fs/promises';
import { join, relative, dirname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CORE = join(ROOT, 'core');
const APP = join(ROOT, 'app');
const KIT = join(ROOT, 'kit');
const SKIP = new Set(['node_modules', 'out', '.DS_Store']);

async function walk(dir) {
  const out = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...(await walk(p)));
    else out.push(p);
  }
  return out;
}

// 1. Shared core → app and kit.
for (const dest of [join(APP, 'js/core'), join(KIT, 'scripts/lib/core')]) {
  await rm(dest, { recursive: true, force: true });
  await cp(CORE, dest, { recursive: true });
}

// 2. Kit → app/kit with a manifest. Dot-names are renamed on the server
//    (Pages artifacts drop dotfiles) and restored in the zip.
const out = join(APP, 'kit');
await rm(out, { recursive: true, force: true });
const files = [];
for (const abs of await walk(KIT)) {
  const path = relative(KIT, abs).split(sep).join('/');
  const src = 'files/' + path.split('/').map((seg) => (seg.startsWith('.') ? '_dot_' + seg.slice(1) : seg)).join('/');
  await mkdir(dirname(join(out, src)), { recursive: true });
  await cp(abs, join(out, src));
  files.push({ path, src, bytes: (await stat(abs)).size });
}
files.sort((a, b) => a.path.localeCompare(b.path));
await writeFile(join(out, 'manifest.json'), JSON.stringify({ name: 'sextant-email-alerts', files }, null, 1) + '\n');
console.log(`Built: core copied, kit packaged (${files.length} files)`);
