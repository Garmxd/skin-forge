/**
 * Пользователи и сессии с сохранением на диск
 */

const { randomUUID } = require('crypto');
const uuidv4 = () => randomUUID();
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const { DATA_DIR, IS_EPHEMERAL } = require('./data-dir');
const { sealTokens, openTokens } = require('./crypto-tokens');
const USERS_FILE = path.join(DATA_DIR, 'users.json');
const SESSIONS_FILE = path.join(DATA_DIR, 'sessions.json');

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

function loadMap(file) {
  try {
    if (!fs.existsSync(file)) return new Map();
    const arr = JSON.parse(fs.readFileSync(file, 'utf8'));
    return new Map(arr);
  } catch {
    return new Map();
  }
}

function saveMap(file, map) {
  try {
    fs.writeFileSync(file, JSON.stringify([...map.entries()]), 'utf8');
  } catch (e) {
    console.error('save failed', file, e.message);
  }
}

const users = loadMap(USERS_FILE);
const sessions = loadMap(SESSIONS_FILE);

// decrypt tokens in memory after load
for (const [id, u] of users) {
  if (u && u.tokens) u.tokens = openTokens(u.tokens);
}

(() => {
  const now = Date.now();
  let changed = false;
  for (const [k, s] of sessions) {
    if (!s || s.expiresAt < now) {
      sessions.delete(k);
      changed = true;
    }
  }
  if (changed) saveMap(SESSIONS_FILE, sessions);
})();

function persist() {
  // encrypt tokens only in the disk snapshot; keep memory decrypted
  const sealedUsers = new Map();
  for (const [id, u] of users) {
    if (!u) continue;
    sealedUsers.set(id, {
      ...u,
      tokens: u.tokens ? sealTokens(u.tokens) : null
    });
  }
  saveMap(USERS_FILE, sealedUsers);
  saveMap(SESSIONS_FILE, sessions);
}

function createUserFromMinecraft({ uuid, username, tokens }) {
  for (const u of users.values()) {
    if (u.minecraftUuid === uuid) {
      u.username = username;
      if (tokens) u.tokens = tokens;
      u.lastLoginAt = Date.now();
      persist();
      return u;
    }
  }

  const id = uuidv4();
  const user = {
    id,
    microsoftId: uuid,
    minecraftUuid: uuid,
    username,
    tokens: tokens || null,
    apiKey: 'sf_' + crypto.randomBytes(24).toString('hex'),
    createdAt: Date.now(),
    lastLoginAt: Date.now()
  };
  users.set(id, user);
  persist();
  return user;
}

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function createSession(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  // храним только hash — при утечке sessions.json сырой token бесполезен
  sessions.set(hashToken(token), {
    userId,
    createdAt: Date.now(),
    expiresAt: Date.now() + 30 * 24 * 60 * 60 * 1000
  });
  persist();
  return token;
}

function getUserBySession(token) {
  if (!token) return null;
  const raw = String(token).trim();
  const key = hashToken(raw);
  let session = sessions.get(key);
  // совместимость со старыми plaintext-сессиями
  if (!session && sessions.has(raw)) {
    session = sessions.get(raw);
  }
  if (!session) return null;
  if (session.expiresAt < Date.now()) {
    sessions.delete(key);
    sessions.delete(raw);
    persist();
    return null;
  }
  return users.get(session.userId) || null;
}

function getUserByApiKey(apiKey) {
  if (!apiKey) return null;
  for (const user of users.values()) {
    if (user.apiKey === apiKey) return user;
  }
  return null;
}

function updateUserTokens(userId, tokens) {
  const u = users.get(userId);
  if (!u) return;
  u.tokens = { ...(u.tokens || {}), ...tokens };
  persist();
}

function revokeSession(token) {
  if (!token) return;
  const raw = String(token).trim();
  sessions.delete(hashToken(raw));
  sessions.delete(raw);
  persist();
}

function getUserSafe(user) {
  if (!user) return null;
  const key = user.apiKey || '';
  return {
    id: user.id,
    username: user.username,
    minecraftUuid: user.minecraftUuid,
    // не отдаём полный apiKey в /me по умолчанию — только маска
    apiKeyMasked: key ? (key.slice(0, 6) + '•'.repeat(8) + key.slice(-4)) : null,
    hasApiKey: Boolean(key),
    hasTokens: Boolean(user.tokens && user.tokens.mcAccessToken)
  };
}

/** Полный apiKey только по явному запросу авторизованного владельца */
function getUserApiKey(user) {
  return user?.apiKey || null;
}

module.exports = {
  createUserFromMinecraft,
  createSession,
  getUserBySession,
  getUserByApiKey,
  updateUserTokens,
  revokeSession,
  getUserSafe,
  getUserApiKey,
  hashToken,
  users,
  sessions,
  persist,
  DATA_DIR,
  IS_EPHEMERAL
};
