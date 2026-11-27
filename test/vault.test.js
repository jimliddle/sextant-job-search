import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deriveKey, seal, unseal, randomBytes, checkPassphrase, WrongPassphraseError, KDF_ITERATIONS } from '../app/js/vault.js';

const ITER = 1000; // fast for tests; the app uses KDF_ITERATIONS

test('uses the OWASP iteration count', () => assert.ok(KDF_ITERATIONS >= 600_000));

test('round trip, wrong passphrase, tampering, fresh IVs', async () => {
  const salt = randomBytes(16);
  const kdf = { salt, iterations: ITER };
  const key = await deriveKey('correct horse battery staple', salt, ITER);
  const data = { keys: { apify: 'apify_api_SECRET' }, spec: { searches: [{ keywords: 'Designer' }] } };

  const a = await seal(key, kdf, data);
  const b = await seal(key, kdf, data);
  assert.notDeepEqual(a.iv, b.iv, 'IV must differ per save');
  assert.ok(!new TextDecoder().decode(a.ct).includes('SECRET'), 'ciphertext must not contain plaintext');
  assert.deepEqual(await unseal(key, a), data);

  const wrong = await deriveKey('wrong passphrase!!', salt, ITER);
  await assert.rejects(unseal(wrong, a), WrongPassphraseError);

  const otherSalt = await deriveKey('correct horse battery staple', randomBytes(16), ITER);
  await assert.rejects(unseal(otherSalt, a), WrongPassphraseError, 'salt must matter');

  const tampered = { ...a, ct: a.ct.slice() };
  tampered.ct[0] ^= 1;
  await assert.rejects(unseal(key, tampered), WrongPassphraseError);
});

test('derived key cannot be exported', async () => {
  const key = await deriveKey('another long passphrase', randomBytes(16), ITER);
  assert.equal(key.extractable, false);
  await assert.rejects(crypto.subtle.exportKey('raw', key));
});

test('passphrase check', () => {
  assert.equal(checkPassphrase('short').ok, false);
  assert.equal(checkPassphrase('long enough pass').ok, true);
});
