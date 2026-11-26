import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { hasPermission } from '@qa-platform/shared-types';
import { deriveSessionCsrfToken, verifyWorkerToken } from '../src/common/guards';
import { CryptoService } from '../src/common/db.module';
import { hashPassword, verifyPassword } from '../src/modules/auth/auth.module';

test('enforces workspace RBAC permissions matrix', () => {
  assert.equal(hasPermission('viewer', 'execution:read'), true);
  assert.equal(hasPermission('viewer', 'execution:run'), false);
  assert.equal(hasPermission('member', 'test_case:approve'), true);
  assert.equal(hasPermission('member', 'ai_config:write'), false);
  assert.equal(hasPermission('admin', 'ai_config:write'), true);
  assert.equal(hasPermission('admin', 'workspace:delete'), false);
  assert.equal(hasPermission('owner', 'workspace:delete'), true);
});

test('verifies worker token in constant time', () => {
  assert.equal(verifyWorkerToken('secret-token-1', 'secret-token-1'), true);
  assert.equal(verifyWorkerToken('secret-token-1', 'secret-token-2'), false);
  assert.equal(verifyWorkerToken(undefined, 'secret-token-1'), false);
});

test('hashes and verifies local passwords with scrypt', () => {
  const hash = hashPassword('correct-horse-battery-staple');
  assert.equal(verifyPassword('correct-horse-battery-staple', hash), true);
  assert.equal(verifyPassword('wrong-password', hash), false);
});

test('derives deterministic per-session CSRF token', () => {
  process.env.SESSION_SECRET = 'test-session-secret';
  const a = deriveSessionCsrfToken('sess-1');
  const b = deriveSessionCsrfToken('sess-1');
  const c = deriveSessionCsrfToken('sess-2');
  assert.equal(a, b);
  assert.notEqual(a, c);
});

test('CryptoService encrypts, masks, and decrypts secrets', () => {
  process.env.MASTER_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
  const svc = new CryptoService();
  const enc = svc.encrypt('sk-live-secret-987654');
  assert.equal(enc.masked, 'sk-l****7654');
  assert.equal(svc.decrypt(enc.ciphertext), 'sk-live-secret-987654');
});
