/**
 * AES-256-GCM encryption for Microsoft/Minecraft tokens at rest.
 * Set TOKEN_ENCRYPTION_KEY in env (long random string). Required in production.
 */
const crypto = require('crypto');

const PREFIX = 'enc:v1:';

function getKey() {
  const raw = process.env.TOKEN_ENCRYPTION_KEY || process.env.SESSION_SECRET || '';
  if (!raw || raw.length < 16) {
    if (!getKey._warned) {
      console.warn(
        '[security] TOKEN_ENCRYPTION_KEY not set or too short — tokens stored with weak derived key. Set a strong env secret in production.'
      );
      getKey._warned = true;
    }
    // deterministic fallback so local dev still works; NOT safe for production
    return crypto.createHash('sha256').update('skinfoge-insecure-default-key').digest();
  }
  return crypto.createHash('sha256').update(String(raw)).digest();
}

function encryptString(plain) {
  if (plain == null || plain === '') return plain;
  const s = String(plain);
  if (s.startsWith(PREFIX)) return s; // already sealed
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getKey(), iv);
  const enc = Buffer.concat([cipher.update(s, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return (
    PREFIX +
    iv.toString('base64url') +
    ':' +
    tag.toString('base64url') +
    ':' +
    enc.toString('base64url')
  );
}

function decryptString(sealed) {
  if (sealed == null || sealed === '') return sealed;
  const s = String(sealed);
  if (!s.startsWith(PREFIX)) return s; // legacy plaintext
  const parts = s.slice(PREFIX.length).split(':');
  if (parts.length !== 3) throw new Error('Invalid sealed token format');
  const [ivB, tagB, dataB] = parts;
  const iv = Buffer.from(ivB, 'base64url');
  const tag = Buffer.from(tagB, 'base64url');
  const data = Buffer.from(dataB, 'base64url');
  const decipher = crypto.createDecipheriv('aes-256-gcm', getKey(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}

const TOKEN_FIELDS = ['msAccessToken', 'msRefreshToken', 'mcAccessToken', 'xblToken', 'xstsToken'];

function sealTokens(tokens) {
  if (!tokens || typeof tokens !== 'object') return tokens;
  const out = { ...tokens };
  for (const f of TOKEN_FIELDS) {
    if (out[f]) out[f] = encryptString(out[f]);
  }
  return out;
}

function openTokens(tokens) {
  if (!tokens || typeof tokens !== 'object') return tokens;
  const out = { ...tokens };
  for (const f of TOKEN_FIELDS) {
    if (out[f]) {
      try {
        out[f] = decryptString(out[f]);
      } catch (e) {
        console.error('[crypto] decrypt failed for', f, e.message);
        out[f] = null;
      }
    }
  }
  return out;
}

module.exports = {
  encryptString,
  decryptString,
  sealTokens,
  openTokens,
  TOKEN_FIELDS
};
