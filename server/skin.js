/**
 * Валидация Minecraft-скина + смена скина + получение signed texture
 */

const MC_SKINS = 'https://api.minecraftservices.com/minecraft/profile/skins';
const MC_PROFILE = 'https://api.minecraftservices.com/minecraft/profile';
const SESSION_PROFILE = 'https://sessionserver.mojang.com/session/minecraft/profile';

/**
 * Проверка, что буфер — валидный PNG скинов Minecraft
 * Допустимо: 64x64 (новый) или 64x32 (legacy)
 */
function validateMinecraftSkin(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 24) {
    return { ok: false, error: 'Файл слишком маленький или пустой' };
  }

  // PNG signature
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let i = 0; i < 8; i++) {
    if (buffer[i] !== sig[i]) {
      return { ok: false, error: 'Это не PNG-файл' };
    }
  }

  // IHDR должен быть первым чанком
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

  // Ограничение размера файла (разумное)
  if (buffer.length > 500 * 1024) {
    return { ok: false, error: 'Файл больше 500 КБ' };
  }

  return { ok: true, width, height };
}

/**
 * Сменить скин на аккаунте (multipart upload)
 */
async function sleep(ms) {
  await new Promise((r) => setTimeout(r, ms));
}

async function changeSkinUpload(mcAccessToken, pngBuffer, variant) {
  const maxAttempts = 5;
  let lastErr;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const form = new FormData();
    const blob = new Blob([pngBuffer], { type: 'image/png' });
    form.append('file', blob, 'skin.png');
    form.append('variant', variant === 'slim' ? 'slim' : 'classic');

    const res = await fetch(MC_SKINS, {
      method: 'POST',
      headers: { Authorization: `Bearer ${mcAccessToken}` },
      body: form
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

    // Mojang rate limit — ждём и пробуем снова
    if (res.status === 429 || res.status === 503) {
      const wait = Math.min(30000, 3000 * attempt);
      console.warn(`[skin] HTTP ${res.status}, retry ${attempt}/${maxAttempts} in ${wait}ms`);
      await sleep(wait);
      continue;
    }
    throw lastErr;
  }
  throw lastErr;
}

/**
 * Сменить скин по URL
 */
async function changeSkinUrl(mcAccessToken, url, variant) {
  const maxAttempts = 5;
  let lastErr;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const res = await fetch(MC_SKINS, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${mcAccessToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        url,
        variant: variant === 'slim' ? 'slim' : 'classic'
      })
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
    lastErr = new Error(`Смена скина по URL не удалась (${res.status}): ${msg}`);

    if (res.status === 429 || res.status === 503) {
      const wait = Math.min(30000, 3000 * attempt);
      console.warn(`[skin] URL HTTP ${res.status}, retry ${attempt}/${maxAttempts} in ${wait}ms`);
      await sleep(wait);
      continue;
    }
    throw lastErr;
  }
  throw lastErr;
}

/**
 * Получить signed texture value + signature
 */
async function getSignedTextures(uuid) {
  const id = String(uuid).replace(/-/g, '');
  const res = await fetch(`${SESSION_PROFILE}/${id}?unsigned=false`, {
    headers: { 'User-Agent': 'SkinForge/1.0' }
  });

  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Session profile failed (${res.status}): ${text.slice(0, 150)}`);
  }

  const data = JSON.parse(text);
  const prop = (data.properties || []).find(p => p.name === 'textures');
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

/**
 * Полный цикл: валидация → смена → signed texture
 */
async function generateWithOwnAccount({ mcAccessToken, uuid, buffer, url, variant, skipValidate }) {
  const model = variant === 'slim' ? 'slim' : 'classic';

  if (buffer) {
    if (!skipValidate) {
      const v = validateMinecraftSkin(buffer);
      if (!v.ok) throw new Error(v.error);
    }
    await changeSkinUpload(mcAccessToken, buffer, model);
  } else if (url) {
    // Скачаем и проверим
    const imgRes = await fetch(url, { headers: { 'User-Agent': 'SkinForge/1.0' } });
    if (!imgRes.ok) throw new Error(`Не удалось скачать изображение: HTTP ${imgRes.status}`);
    const arr = Buffer.from(await imgRes.arrayBuffer());
    const v = validateMinecraftSkin(arr);
    if (!v.ok) throw new Error(v.error);
    await changeSkinUrl(mcAccessToken, url, model);
  } else {
    throw new Error('Нужен файл или URL');
  }

  // Агрессивный poll signed texture (часто готово за 100–600мс)
  let lastErr;
  for (let i = 0; i < 15; i++) {
    if (i > 0) await new Promise(r => setTimeout(r, 100));
    try {
      const textures = await getSignedTextures(uuid);
      if (!textures.signature) throw new Error('Нет signature');
      return {
        success: true,
        texture: {
          value: textures.value,
          signature: textures.signature,
          url: textures.url
        },
        variant: model,
        simulated: false
      };
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error('Не удалось получить signed texture');
}


/**
 * Сохранить текущий скин аккаунта (URL + variant из profile)
 */
async function backupCurrentSkin(user) {
  const res = await fetch(MC_PROFILE, {
    headers: { Authorization: `Bearer ${user.tokens.mcAccessToken}` }
  });
  const data = await res.json();
  if (!res.ok) throw new Error(`Profile for backup failed: ${res.status}`);

  const skin = (data.skins || []).find(s => s.state === 'ACTIVE') || (data.skins || [])[0];
  if (!skin || !skin.url) {
    throw new Error('Не удалось получить текущий скин для backup');
  }

  const variant = (skin.variant || 'CLASSIC').toLowerCase() === 'slim' ? 'slim' : 'classic';
  const backup = {
    savedAt: Date.now(),
    url: skin.url,
    variant,
    id: skin.id || null
  };

  // скачиваем PNG чтобы restore не зависел от доступности URL
  try {
    const img = await fetch(skin.url, { headers: { 'User-Agent': 'SkinForge/1.0' } });
    if (img.ok) {
      const buf = Buffer.from(await img.arrayBuffer());
      if (buf.length > 100 && buf.length < 512000) {
        backup.bufferBase64 = buf.toString('base64');
      }
    }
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

/**
 * Восстановить скин: из backup пользователя, или buffer/url
 */
async function restoreSkin(user, { buffer, url, fromBackup, variant } = {}) {
  const model = variant === 'slim' ? 'slim' : 'classic';
  let useUrl = url || null;
  let useBuffer = buffer || null;
  let useVariant = model;

  if (fromBackup) {
    if (!user.skinBackup?.url && !user.skinBackup?.bufferBase64) {
      throw new Error('Нет сохранённого backup скина. Сначала /v1/skin/backup');
    }
    useUrl = user.skinBackup.url || null;
    useVariant = user.skinBackup.variant || model;
    if (user.skinBackup.bufferBase64) {
      useBuffer = Buffer.from(user.skinBackup.bufferBase64, 'base64');
      useUrl = null;
    }
  }

  if (useBuffer) {
    await changeSkinUpload(user.tokens.mcAccessToken, useBuffer, useVariant);
  } else if (useUrl) {
    await changeSkinUrl(user.tokens.mcAccessToken, useUrl, useVariant);
  } else {
    throw new Error('Нечего восстанавливать');
  }

  return { restored: true, url: useUrl || null, variant: useVariant };
}


module.exports = {
  backupCurrentSkin,
  restoreSkin,
  validateMinecraftSkin,
  changeSkinUpload,
  changeSkinUrl,
  getSignedTextures,
  generateWithOwnAccount
};
