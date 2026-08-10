/**
 * Microsoft Device Code (legacy Live + modern) → Xbox → Minecraft
 */

const crypto = require('crypto');

const CLIENT_IDS = [
  process.env.AZURE_CLIENT_ID,
  process.env.MS_CLIENT_ID,
  // Open-source Java launcher client IDs (modern GUID, XboxLive.signin)
  'd772766b-19b4-4f69-b353-989f890c5d3b', // GravitLauncher
  '54473e32-df8f-42e9-a649-9419b0dab9d3', // MCC
  'e16699bb-2aa8-46da-b5e3-45cbcce29091', // ReAuth / NeoAuth
  // Legacy Live (часто проходят Xbox, но Minecraft может ответить Invalid app registration)
  '0000000048183522',
  '00000000402b5328',
  '000000004C12AE6F'
].filter(Boolean);

const LIVE_CONNECT = 'https://login.live.com/oauth20_connect.srf';
const LIVE_TOKEN = 'https://login.live.com/oauth20_token.srf';
const MS_DEVICE = 'https://login.microsoftonline.com/consumers/oauth2/v2.0/devicecode';
const MS_TOKEN = 'https://login.microsoftonline.com/consumers/oauth2/v2.0/token';

const XBL_AUTH = 'https://user.auth.xboxlive.com/user/authenticate';
const XSTS_AUTH = 'https://xsts.auth.xboxlive.com/xsts/authorize';
const MC_LOGIN = 'https://api.minecraftservices.com/authentication/login_with_xbox';
const MC_PROFILE = 'https://api.minecraftservices.com/minecraft/profile';

const pendingDevices = new Map();

async function readJson(res) {
  const text = await res.text();
  if (!text || !text.trim()) {
    return { __empty: true, status: res.status, statusText: res.statusText };
  }
  try {
    return JSON.parse(text);
  } catch (e) {
    return {
      __parseError: true,
      status: res.status,
      raw: text.slice(0, 300)
    };
  }
}

function isGuidClientId(id) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
}

async function requestDeviceCodeLegacy(clientId) {
  const body = new URLSearchParams({
    client_id: clientId,
    scope: 'service::user.auth.xboxlive.com::MBI_SSL',
    response_type: 'device_code'
  });

  const res = await fetch(LIVE_CONNECT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString()
  });
  const data = await readJson(res);

  if (data.__empty || data.__parseError || !data.device_code) {
    throw new Error(
      `Live device code failed (${clientId}): ${data.error || res.status} ${data.error_description || data.raw || ''}`
    );
  }

  return {
    mode: 'legacy',
    clientId,
    deviceCode: data.device_code,
    userCode: data.user_code,
    verificationUri: data.verification_uri || data.verification_url || 'https://www.microsoft.com/link',
    verificationUriComplete: data.verification_uri_complete || null,
    expiresIn: Number(data.expires_in) || 900,
    interval: Number(data.interval) || 5,
    message: data.message
  };
}

async function requestDeviceCodeModern(clientId) {
  const body = new URLSearchParams({
    client_id: clientId,
    scope: 'XboxLive.signin offline_access openid profile'
  });

  const res = await fetch(MS_DEVICE, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString()
  });
  const data = await readJson(res);

  if (data.__empty || data.__parseError || !data.device_code) {
    throw new Error(
      `Modern device code failed (${clientId}): ${data.error || res.status} ${data.error_description || data.raw || ''}`
    );
  }

  return {
    mode: 'modern',
    clientId,
    deviceCode: data.device_code,
    userCode: data.user_code,
    verificationUri: data.verification_uri || 'https://www.microsoft.com/link',
    verificationUriComplete: data.verification_uri_complete || null,
    expiresIn: Number(data.expires_in) || 900,
    interval: Number(data.interval) || 5,
    message: data.message
  };
}

async function startDeviceCode() {
  const errors = [];

  for (const clientId of CLIENT_IDS) {
    try {
      const data = isGuidClientId(clientId)
        ? await requestDeviceCodeModern(clientId)
        : await requestDeviceCodeLegacy(clientId);

      const id = crypto.randomBytes(16).toString('hex');
      pendingDevices.set(id, {
        ...data,
        expiresAt: Date.now() + data.expiresIn * 1000
      });

      for (const [k, v] of pendingDevices) {
        if (v.expiresAt < Date.now()) pendingDevices.delete(k);
      }

      console.log('[device-code] started with', clientId, 'mode', data.mode);
      return {
        id,
        userCode: data.userCode,
        verificationUri: data.verificationUri,
        verificationUriComplete: data.verificationUriComplete,
        expiresIn: data.expiresIn,
        interval: data.interval,
        message:
          data.message ||
          `Откройте ${data.verificationUri} и введите код ${data.userCode}`
      };
    } catch (err) {
      errors.push(err.message);
      console.warn('[device-code]', err.message);
    }
  }

  throw new Error('Не удалось получить device code:\n' + errors.join('\n'));
}

async function pollDeviceCode(id) {
  const pending = pendingDevices.get(id);
  if (!pending) return { status: 'expired', error: 'Сессия не найдена или истекла' };
  if (pending.expiresAt < Date.now()) {
    pendingDevices.delete(id);
    return { status: 'expired', error: 'Код истёк' };
  }

  let res, data;

  if (pending.mode === 'legacy') {
    const body = new URLSearchParams({
      client_id: pending.clientId,
      device_code: pending.deviceCode,
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code'
    });
    res = await fetch(LIVE_TOKEN, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString()
    });
    data = await readJson(res);
  } else {
    const body = new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      client_id: pending.clientId,
      device_code: pending.deviceCode
    });
    res = await fetch(MS_TOKEN, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString()
    });
    data = await readJson(res);
  }

  if (data.__empty) {
    // Иногда Live отдаёт пустое тело пока ещё pending
    return { status: 'pending' };
  }

  if (data.__parseError) {
    console.error('[poll] bad JSON', data.raw);
    return { status: 'error', error: 'Некорректный ответ token endpoint: ' + (data.raw || '') };
  }

  if (data.access_token) {
    pendingDevices.delete(id);
    console.log('[poll] got access_token, len=', data.access_token.length);
    return {
      status: 'success',
      accessToken: data.access_token,
      refreshToken: data.refresh_token || null,
      expiresIn: data.expires_in,
      raw: data
    };
  }

  const err = data.error;
  if (err === 'authorization_pending') return { status: 'pending' };
  if (err === 'slow_down') return { status: 'pending', slowDown: true };
  if (err === 'expired_token' || err === 'bad_verification_code') {
    pendingDevices.delete(id);
    return { status: 'expired', error: data.error_description || err };
  }
  if (err === 'authorization_declined') {
    pendingDevices.delete(id);
    return { status: 'declined', error: 'Вход отклонён' };
  }

  // Неизвестный ответ
  console.warn('[poll] unexpected', res.status, data);
  if (!err && res.status === 200) {
    // странный 200 без access_token
    return { status: 'error', error: 'Token endpoint 200 без access_token: ' + JSON.stringify(data).slice(0, 200) };
  }

  return {
    status: res.status === 400 && !err ? 'pending' : 'error',
    error: data.error_description || data.error || `HTTP ${res.status}`
  };
}

async function authenticateXboxLive(msAccessToken) {
  const variants = [
    msAccessToken.startsWith('d=') || msAccessToken.startsWith('t=')
      ? msAccessToken
      : `d=${msAccessToken}`,
    `t=${msAccessToken.replace(/^[dt]=/, '')}`,
    msAccessToken
  ];

  let lastErr = null;
  for (const rpsTicket of variants) {
    const res = await fetch(XBL_AUTH, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        Properties: {
          AuthMethod: 'RPS',
          SiteName: 'user.auth.xboxlive.com',
          RpsTicket: rpsTicket
        },
        RelyingParty: 'http://auth.xboxlive.com',
        TokenType: 'JWT'
      })
    });

    const data = await readJson(res);
    if (res.ok && data.Token) {
      const userHash = data.DisplayClaims?.xui?.[0]?.uhs;
      if (!userHash) {
        lastErr = 'Xbox Live: нет userHash';
        continue;
      }
      console.log('[xbl] ok with prefix', rpsTicket.slice(0, 2));
      return { token: data.Token, userHash };
    }
    lastErr = `Xbox Live ${res.status}: ${JSON.stringify(data).slice(0, 200)}`;
  }

  throw new Error(lastErr || 'Xbox Live auth failed');
}

async function getXstsToken(xboxToken) {
  const res = await fetch(XSTS_AUTH, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      Properties: {
        SandboxId: 'RETAIL',
        UserTokens: [xboxToken]
      },
      RelyingParty: 'rp://api.minecraftservices.com/',
      TokenType: 'JWT'
    })
  });

  const data = await readJson(res);
  if (!res.ok || !data.Token) {
    const xerr = data.XErr;
    let hint = '';
    if (xerr === 2148916233) hint = ' — создайте Xbox-профиль на xbox.com';
    if (xerr === 2148916238) hint = ' — аккаунт ребёнка / нужна проверка взрослого';
    throw new Error(`XSTS failed: ${xerr || res.status}${hint} ${JSON.stringify(data).slice(0, 150)}`);
  }

  const userHash = data.DisplayClaims?.xui?.[0]?.uhs;
  if (!userHash) throw new Error('XSTS: нет userHash');
  return { token: data.Token, userHash };
}

async function loginWithXbox(userHash, xstsToken) {
  const res = await fetch(MC_LOGIN, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      identityToken: `XBL3.0 x=${userHash};${xstsToken}`
    })
  });

  const data = await readJson(res);
  if (!res.ok || !data.access_token) {
    throw new Error(
      `Minecraft login failed: ${data.errorMessage || data.error || JSON.stringify(data).slice(0, 200)}`
    );
  }
  return { accessToken: data.access_token, expiresIn: data.expires_in };
}

async function getMinecraftProfile(mcAccessToken) {
  const res = await fetch(MC_PROFILE, {
    headers: { Authorization: `Bearer ${mcAccessToken}` }
  });
  const data = await readJson(res);
  if (!res.ok) {
    if (res.status === 404) throw new Error('Нет Minecraft Java Edition на этом аккаунте');
    throw new Error(`Profile failed: ${res.status} ${JSON.stringify(data).slice(0, 200)}`);
  }
  return {
    uuid: data.id,
    username: data.name,
    skins: data.skins || [],
    capes: data.capes || []
  };
}

async function completeWithMsToken(msAccessToken, msRefreshToken, expiresIn) {
  console.log('[complete] starting xbox chain, token len', msAccessToken?.length);
  const xbl = await authenticateXboxLive(msAccessToken);
  const xsts = await getXstsToken(xbl.token);
  const mc = await loginWithXbox(xsts.userHash, xsts.token);
  const profile = await getMinecraftProfile(mc.accessToken);
  console.log('[complete] profile', profile.username, profile.uuid);

  return {
    profile,
    tokens: {
      msAccessToken,
      msRefreshToken: msRefreshToken || null,
      mcAccessToken: mc.accessToken,
      mcExpiresIn: mc.expiresIn,
      mcExpiresAt: Date.now() + (mc.expiresIn || 86400) * 1000
    }
  };
}

function getClientId() {
  return CLIENT_IDS[0] || '0000000048183522';
}

module.exports = {
  getClientId,
  startDeviceCode,
  pollDeviceCode,
  completeWithMsToken
};
