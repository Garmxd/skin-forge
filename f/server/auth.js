/**
 * Пользователи и сессии с сохранением на диск
 */

const { v4: uuidv4 } = require('uuid');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, 'data');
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
  saveMap(USERS_FILE, users);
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

function createSession(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, {
    userId,
    createdAt: Date.now(),
    expiresAt: Date.now() + 30 * 24 * 60 * 60 * 1000
  });
  persist();
  return token;
}

function getUserBySession(token) {
  if (!token) return null;
  const session = sessions.get(token);
  if (!session) return null;
  if (session.expiresAt < Date.now()) {
    sessions.delete(token);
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
  if (sessions.has(token)) {
    sessions.delete(token);
    persist();
  }
}

function getUserSafe(user) {
  if (!user) return null;
  return {
    id: user.id,
    username: user.username,
    minecraftUuid: user.minecraftUuid,
    apiKey: user.apiKey,
    hasTokens: Boolean(user.tokens && user.tokens.mcAccessToken)
  };
}

module.exports = {
  createUserFromMinecraft,
  createSession,
  getUserBySession,
  getUserByApiKey,
  updateUserTokens,
  revokeSession,
  getUserSafe,
  users,
  sessions,
  persist
};
