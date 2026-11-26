import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isHostAllowed,
  isRestrictedIpAddress,
  redactHeaders,
  redactSecretsFromText,
  redactUrl,
  validateTargetUrlSyntax,
} from '../src/index';

test('blocks loopback, private, link-local, metadata, and IPv4-mapped IPv6 addresses', () => {
  assert.equal(isRestrictedIpAddress('127.0.0.1'), true);
  assert.equal(isRestrictedIpAddress('10.20.0.5'), true);
  assert.equal(isRestrictedIpAddress('172.16.0.1'), true);
  assert.equal(isRestrictedIpAddress('192.168.1.10'), true);
  assert.equal(isRestrictedIpAddress('169.254.169.254'), true);
  assert.equal(isRestrictedIpAddress('::1'), true);
  assert.equal(isRestrictedIpAddress('::ffff:127.0.0.1'), true);
  assert.equal(isRestrictedIpAddress('::ffff:7f00:1'), true);
  assert.equal(isRestrictedIpAddress('fe80::1'), true);
  assert.equal(isRestrictedIpAddress('93.184.216.34'), false);
});

test('validates target URL syntax and rejects embedded credentials or localhost', () => {
  assert.equal(validateTargetUrlSyntax('https://staging.example.test/app').valid, true);
  assert.equal(validateTargetUrlSyntax('http://localhost:3000').valid, false);
  assert.equal(validateTargetUrlSyntax('https://user:pass@staging.example.test').valid, false);
  assert.equal(validateTargetUrlSyntax('file:///etc/passwd').valid, false);
});

test('enforces host allowlist strictly', () => {
  const allowlist = ['staging.example.test', '*.api.example.test'];
  assert.equal(isHostAllowed('staging.example.test', allowlist), true);
  assert.equal(isHostAllowed('v1.api.example.test', allowlist), true);
  assert.equal(isHostAllowed('evil-staging.example.test', allowlist), false);
  assert.equal(isHostAllowed('api.example.test', allowlist), false);
});

test('redacts sensitive headers, query params, and secrets', () => {
  const headers = redactHeaders({
    Authorization: 'Bearer secret-jwt',
    'Content-Type': 'application/json',
    Cookie: 'session=abc',
  });
  assert.equal(headers.Authorization, '[REDACTED]');
  assert.equal(headers.Cookie, '[REDACTED]');
  assert.equal(headers['Content-Type'], 'application/json');

  assert.equal(
    redactUrl('https://staging.example.test/callback?token=supersecret&tab=1'),
    'https://staging.example.test/callback?token=%5BREDACTED%5D&tab=1',
  );

  assert.equal(
    redactSecretsFromText('failed with Bearer abc.def.ghi and pass1234', ['pass1234']),
    'failed with Bearer [REDACTED] and [REDACTED]',
  );
});

