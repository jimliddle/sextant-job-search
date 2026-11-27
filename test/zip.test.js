import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { makeZip, crc32 } from '../app/js/zip.js';

test('crc32 known value', () => assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926));

test('zip opens with standard tools and keeps dotfiles', () => {
  const zip = makeZip([
    { path: 'kit/.github/workflows/a.yml', data: 'name: a\n' },
    { path: 'kit/config/search.json', data: '{"ok":true}\n' },
    { path: 'kit/bin.dat', data: new Uint8Array([0, 1, 2, 255]) },
  ]);
  const dir = mkdtempSync(join(tmpdir(), 'zip-'));
  const file = join(dir, 't.zip');
  writeFileSync(file, zip);
  const out = execFileSync('python3', ['-I', '-c', `
import zipfile,sys
z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None
print(z.read('kit/config/search.json').decode().strip()); print(sorted(z.namelist()))`, file]).toString();
  assert.match(out, /\{"ok":true\}/);
  assert.match(out, /kit\/\.github\/workflows\/a\.yml/);
});

test('zip rejects path traversal', () => {
  assert.throws(() => makeZip([{ path: '../evil', data: 'x' }]));
  assert.throws(() => makeZip([{ path: '/abs', data: 'x' }]));
});
