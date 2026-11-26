import crypto from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;

function parseKey(hexKey: string): Buffer {
  const buf = Buffer.from(hexKey.trim(), 'hex');
  if (buf.length !== 32) {
    throw new Error('MASTER_ENCRYPTION_KEY must be a 64-character hex string (32 bytes).');
  }
  return buf;
}

export function encryptSecret(plaintext: string, masterKeyHex: string, keyVersion = 'v1'): string {
  const key = parseKey(masterKeyHex);
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  cipher.setAAD(Buffer.from(keyVersion, 'utf8'));
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${keyVersion}:${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

export function decryptSecret(ciphertext: string, masterKeyHex: string): string {
  const parts = ciphertext.split(':');
  if (parts.length !== 4) {
    throw new Error('Invalid ciphertext envelope format.');
  }
  const [keyVersion, ivB64, tagB64, dataB64] = parts;
  if (!keyVersion || !ivB64 || !tagB64 || !dataB64) {
    throw new Error('Incomplete ciphertext envelope.');
  }
  const key = parseKey(masterKeyHex);
  const decipher = crypto.createDecipheriv(ALGORITHM, key, Buffer.from(ivB64, 'base64'));
  decipher.setAAD(Buffer.from(keyVersion, 'utf8'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(dataB64, 'base64')),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}

export function maskSecret(secret: string): string {
  if (secret.length <= 8) return '****';
  return `${secret.slice(0, 4)}****${secret.slice(-4)}`;
}

