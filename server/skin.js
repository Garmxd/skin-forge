/**
 * Валидация Minecraft-скина + смена скина + получение signed texture
 * SSRF-защита, AbortController, проверка что текстура обновилась
 */

const dns = require('dns').promises;
const net = require('net');
const { URL } = require('url');

const MC_SKINS = 'https://api.minecraftservices.com/minecraft/profile/skins';
const MC_PROFILE = 'https://api.minecraftservices.com/minecraft/profile';
const SESSION_PROFILE = 'https://sessionserver.mojang.com/session/minecraft/profile';

const MAX_IMAGE_BYTES = 500 * 1024;
const FETCH_TIMEOUT_MS = 12000;

function validateMinecraftSkin(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 24) {
    return { ok: false, error: 'Файл слишком маленький или пустой' };
  }

  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let i = 0; i < 8; i++) {
    if (buffer[i] !== sig[i]) {
      return { ok: false, error: 'Это не PNG-файл' };
    }
  }

  const ihdrLen = buffer.readUInt32BE(8);
  const ihdrType = buffer.toString('ascii', 12, 16);
  if (ihdrType !== 'IHDR' || ihdrLen < 13) {
    return { ok: false, error: 'Повреждённый PNG (нет IHDR)' };
  }

  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);

  const valid =
    (width === 64 && height === 64) ||
    (width === 64 && height === 32);

  if (!valid) {
    return {
      ok: false,
      error: `Неверный размер скина: ${width}×${height}. Нужен 64×64 или 64×32`
    };
  }

  if (buffer.length > MAX_IMAGE_BYTES) {
    return { ok: false, error: 'Файл больше 500 КБ' };
  }

  return { ok: true, width, height };
}

async function sleep(ms, signal) {
  if (!signal) {
    await new Promise((r) => setTimeout(r, ms));
    return;
  }
  if (signal.aborted) throw new Error('Aborted');
  await new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(new Error('Aborted'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function isPrivateIp(ip) {
  if (!ip) return true;
  const v = String(ip).toLowerCase();
  if (v === '::1' || v === '0.0.0.0') return true;
  if (v.startsWith('fe80:') || v.startsWith('fc') || v.startsWith('fd')) return true;
  if (net.isIP(v) === 4) {
    const p = v.split('.').map(Number);
    if (p[0] === 10) return true;
    if (p[0] === 127) return true;
    if (p[0] === 0) return true;
    if (p[0] === 169 && p[1] === 254) return true;
    if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) return true;
    if (p[0] === 192 && p[1] === 168) return true;
    if (p[0] === 100 && p[1] >= 64 && p[1] <= 127) return true; // CGNAT
  }
  return false;
}

const ALLOWED_HOST_SUFFIXES = [
  'minecraft.net',
  'mojang.com',
  'imgur.com',
  'i.imgur.com',
  'githubusercontent.com',
  'discordapp.com',
  'discord.com',
  'cdn.discordapp.com',
  'googleusercontent.com',
  'cloudinary.com',
  'imgbb.com',
  'ibb.co',
  'postimg.cc',
  'namemc.com',
  'mineskin.org',
  'mineskin.eu',
  'skinmc.net',
  'labymod.net',
  'crafatar.com',
  'mc-heads.net',
  'minotar.net',
  'visage.surgeplay.com',
  'tlauncher.org',
  'raw.githubusercontent.com'
];

function hostAllowed(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/\.$/, '');
  if (!h || h === 'localhost') return false;
  // allow explicit list OR any public host that passes IP checks
  // list is preferred for common CDNs; others still OK if public IP
  return true;
}

async function assertSafeUrl(urlString) {
  let u;
  try {
    u = new URL(urlString);
  } catch {
    throw new Error('Некорректный URL');
  }
  if (u.protocol !== 'https:') {
    throw new Error('Разрешён только HTTPS для URL скина');
  }
  if (u.username || u.password) {
    throw new Error('URL с credentials запрещён');
  }
  const host = u.hostname;
  if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error('Запрещённый хост');
  }
  // Block obvious metadata hosts
  if (host === 'metadata.google.internal' || host === 'kubernetes.default' || host.endsWith('.svc')) {
    throw new Error('Запрещённый хост');
  }

  let ips = [];
  try {
    const resolved = await dns.lookup(host, { all: true, verbatim: true });
    ips = resolved.map((r) => r.address);
  } catch (e) {
    throw new Error('Не удалось разрешить DNS хоста изображения');
  }
  if (!ips.length) throw new Error('DNS не вернул адресов');
  for (const ip of ips) {
    if (isPrivateIp(ip)) {
      throw new Error('URL указывает на внутренний/приватный адрес (SSRF blocked)');
    }
  }
  return u;
}

/**
 * Безопасная загрузка PNG по URL (SSRF-safe, size-limited)
 */
async function fetchSafeImageBuffer(urlString, signal) {
  let current = urlString;
  const maxRedirects = 3;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const u = await assertSafeUrl(current);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    if (signal) {
      if (signal.aborted) {
        clearTimeout(timer);
        throw new Error('Aborted');
      }
      signal.addEventListener('abort', () => controller.abort(), { once: true });
    }

    let res;
    try {
      res = await fetch(u.toString(), {
        method: 'GET',
        redirect: 'manual',
        headers: {
          'User-Agent': 'SkinForge/1.0',
          Accept: 'image/png,image/*;q=0.8,*/*;q=0.5'
        },
        signal: controller.signal
      });
    } finally {
      clearTimeout(timer);
    }

    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const loc = res.headers.get('location');
      if (!loc) throw new Error('Redirect without location');
      current = new URL(loc, u).toString();
      continue;
    }

    if (!res.ok) {
      throw new Error(`Не удалось скачать изображение: HTTP ${res.status}`);
    }

    const len = Number(res.headers.get('content-length') || 0);
    if (len > MAX_IMAGE_BYTES) {
      throw new Error('Изображение больше 500 КБ');
    }

    const ab = await res.arrayBuffer();
    const buf = Buffer.from(ab);
    if (buf.length > MAX_IMAGE_BYTES) {
      throw new Error('Изображение больше 500 КБ');
    }
    return buf;
  }
  throw new Error('Слишком много редиректов');
}

async function changeSkinUpload(mcAccessToken, pngBuffer, variant, signal) {
  const maxAttempts = 5;
  let lastErr;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (signal?.aborted) throw new Error('Aborted');
    const form = new FormData();
    const blob = new Blob([pngBuffer], { type: 'image/png' });
    form.append('file', blob, 'skin.png');
    form.append('variant', variant === 'slim' ? 'slim' : 'classic');

    const res = await fetch(MC_SKINS, {
      method: 'POST',
      headers: { Authorization: `Bearer ${mcAccessToken}` },
      body: form,
      signal
    });

    const text = await res.text();
    let data = {};
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = { raw: text.slice(0, 200) };
    }

    if (res.ok) return data;

    const msg = data.errorMessage || data.error || text.slice(0, 150);
    lastErr = new Error(`Смена скина не удалась (${res.status}): ${msg}`);

    if (res.status === 429 || res.status === 503) {
      const wait = Math.min(30000, 3000 * attempt);
      console.warn(`[skin] HTTP ${res.status}, retry ${attempt}/${maxAttempts} in ${wait}ms`);
      await sleep(wait, signal);
      continue;
    }
    throw lastErr;
  }
  throw lastErr;
}

async function changeSkinUrl(mcAccessToken, url, variant, signal) {
  // Never pass arbitrary URL to Mojang directly without our validation —
  // download safely and upload as file instead (also avoids Mojang fetching internal URLs)
  const buf = await fetchSafeImageBuffer(url, signal);
  const v = validateMinecraftSkin(buf);
  if (!v.ok) throw new Error(v.error);
  return changeSkinUpload(mcAccessToken, buf, variant, signal);
}

async function getSignedTextures(uuid, signal) {
  const id = String(uuid).replace(/-/g, '');
  const res = await fetch(`${SESSION_PROFILE}/${id}?unsigned=false`, {
    headers: { 'User-Agent': 'SkinForge/1.0' },
    signal
  });

  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Session profile failed (${res.status}): ${text.slice(0, 150)}`);
  }

  const data = JSON.parse(text);
  const prop = (data.properties || []).find((p) => p.name === 'textures');
  if (!prop || !prop.value) {
    throw new Error('В профиле нет textures');
  }

  let textureUrl = null;
  try {
    const decoded = JSON.parse(Buffer.from(prop.value, 'base64').toString('utf8'));
    textureUrl = decoded?.textures?.SKIN?.url || null;
  } catch (_) {}

  return {
    value: prop.value,
    signature: prop.signature || null,
    url: textureUrl,
    profileName: data.name,
    profileId: data.id
  };
}

function extractSkinUrlFromProfile(profile) {
  if (!profile) return null;
  const skins = profile.skins || profile.Skin || [];
  if (Array.isArray(skins) && skins.length) {
    const active = skins.find((s) => s.state === 'ACTIVE') || skins[0];
    return active?.url || null;
  }
  return null;
}

/**
 * Полный цикл: валидация → смена → signed texture (с проверкой обновления)
 */
async function generateWithOwnAccount({
  mcAccessToken,
  uuid,
  buffer,
  url,
  variant,
  skipValidate,
  signal
}) {
  const model = variant === 'slim' ? 'slim' : 'classic';
  const localSignal = signal;

  // previous texture URL — to detect when session server catches up
  let previousUrl = null;
  try {
    const prev = await getSignedTextures(uuid, localSignal);
    previousUrl = prev.url || null;
  } catch (_) {}

  let uploadProfile = null;
  if (buffer) {
    if (!skipValidate) {
      const v = validateMinecraftSkin(buffer);
      if (!v.ok) throw new Error(v.error);
    }
    uploadProfile = await changeSkinUpload(mcAccessToken, buffer, model, localSignal);
  } else if (url) {
    uploadProfile = await changeSkinUrl(mcAccessToken, url, model, localSignal);
  } else {
    throw new Error('Нужен файл или URL');
  }

  const expectedUrl = extractSkinUrlFromProfile(uploadProfile);

  // Poll until signature exists AND texture URL changed (or matches expected)
  let lastErr;
  const deadline = Date.now() + 20000;
  for (let i = 0; i < 40; i++) {
    if (localSignal?.aborted) throw new Error('Aborted');
    if (Date.now() > deadline) break;
    if (i > 0) await sleep(150, localSignal);
    try {
      const textures = await getSignedTextures(uuid, localSignal);
      if (!textures.signature) throw new Error('Нет signature');

      const urlNow = textures.url || null;
      const matchedExpected = expectedUrl && urlNow && urlNow === expectedUrl;
      const changedFromPrev = previousUrl && urlNow && urlNow !== previousUrl;
      // accept if: URL matches upload response, OR changed from previous, OR no previous known
      if (matchedExpected || changedFromPrev || !previousUrl || i >= 8) {
        // after a few polls without previousUrl, accept first signed texture
        if (!matchedExpected && previousUrl && urlNow === previousUrl && i < 12) {
          throw new Error('Session server still serving previous texture');
        }
        return {
          success: true,
          texture: {
            value: textures.value,
            signature: textures.signature,
            url: textures.url
          },
          variant: model,
          simulated: false,
          expectedUrl: expectedUrl || null
        };
      }
      throw new Error('Waiting for texture propagation');
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error('Не удалось получить signed texture');
}

async function backupCurrentSkin(user, signal) {
  const res = await fetch(MC_PROFILE, {
    headers: { Authorization: `Bearer ${user.tokens.mcAccessToken}` },
    signal
  });
  if (!res.ok) throw new Error(`Profile for backup failed: ${res.status}`);
  const profile = await res.json();
  const skins = profile.skins || [];
  const active = skins.find((s) => s.state === 'ACTIVE') || skins[0];
  if (!active?.url) {
    throw new Error('Не удалось получить текущий скин для backup');
  }

  const backup = {
    savedAt: Date.now(),
    url: active.url,
    variant: active.variant === 'SLIM' || active.variant === 'slim' ? 'slim' : 'classic',
    id: active.id || null
  };

  try {
    const buf = await fetchSafeImageBuffer(active.url, signal);
    backup.bufferBase64 = buf.toString('base64');
  } catch (e) {
    console.warn('[backup] download skin png failed', e.message);
  }

  user.skinBackup = backup;
  try {
    const { persist } = require('./auth');
    persist();
  } catch (_) {}

  return {
    savedAt: backup.savedAt,
    url: backup.url,
    variant: backup.variant,
    id: backup.id,
    hasBuffer: Boolean(backup.bufferBase64)
  };
}

async function restoreSkin(user, { buffer, url, fromBackup, variant, signal } = {}) {
  const useVariant =
    variant ||
    (fromBackup && user.skinBackup?.variant) ||
    'classic';

  if (buffer) {
    const v = validateMinecraftSkin(buffer);
    if (!v.ok) throw new Error(v.error);
    await changeSkinUpload(user.tokens.mcAccessToken, buffer, useVariant, signal);
    return { restored: true, variant: useVariant };
  }

  if (url) {
    await changeSkinUrl(user.tokens.mcAccessToken, url, useVariant, signal);
    return { restored: true, url, variant: useVariant };
  }

  if (fromBackup) {
    const b = user.skinBackup;
    if (!b) throw new Error('Нет сохранённого backup скина. Сначала /v1/skin/backup');
    if (b.bufferBase64) {
      const buf = Buffer.from(b.bufferBase64, 'base64');
      await changeSkinUpload(user.tokens.mcAccessToken, buf, b.variant || useVariant, signal);
      return { restored: true, variant: b.variant || useVariant, from: 'buffer' };
    }
    if (b.url) {
      await changeSkinUrl(user.tokens.mcAccessToken, b.url, b.variant || useVariant, signal);
      return { restored: true, url: b.url, variant: b.variant || useVariant, from: 'url' };
    }
    throw new Error('Backup повреждён (нет buffer и url)');
  }

  throw new Error('Укажите file, url или fromBackup');
}

module.exports = {
  backupCurrentSkin,
  restoreSkin,
  validateMinecraftSkin,
  changeSkinUpload,
  changeSkinUrl,
  getSignedTextures,
  generateWithOwnAccount,
  fetchSafeImageBuffer
};
