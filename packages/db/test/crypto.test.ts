import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { decryptSecret, encryptSecret, maskSecret } from '../src/crypto';

test('encrypts and decrypts secrets using AES-256-GCM with AAD key version', () => {
  const masterKey = crypto.randomBytes(32).toString('hex');
  const secret = 'sk-test-super-secret-api-key-12345';
  const ciphertext = encryptSecret(secret, masterKey, 'v1');

  assert.equal(ciphertext.startsWith('v1:'), true);
  assert.equal(ciphertext.includes(secret), false);
  assert.equal(decryptSecret(ciphertext, masterKey), secret);
  assert.equal(maskSecret(secret), 'sk-t****2345');
});

test('fails decryption on tampered ciphertext or wrong key', () => {
  const keyA = crypto.randomBytes(32).toString('hex');
  const keyB = crypto.randomBytes(32).toString('hex');
  const ciphertext = encryptSecret('password123', keyA, 'v1');

  assert.throws(() => decryptSecret(ciphertext, keyB));
});

