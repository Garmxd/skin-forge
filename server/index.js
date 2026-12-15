/**
 * SkinForge — Device Code Auth + Own-account skin generation
 */

require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');
const multer = require('multer');

const { addJob, getJob, getStats, incrementGenerated } = require('./queue');
const {
  createUserFromMinecraft,
  createSession,
  getUserBySession,
  getUserByApiKey,
  getUserSafe,
  getUserApiKey,
  revokeSession
} = require('./auth');
const {
  startDeviceCode,
  pollDeviceCode,
  completeWithMsToken,
  getClientId
} = require('./microsoft-auth');
const { validateMinecraftSkin, generateWithOwnAccount } = require('./skin');
const { registerMineSkinCompat } = require('./mineskin-compat');

const app = express();
const PORT = process.env.PORT || 3000;

// --- Security headers ---
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-XSS-Protection', '0');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (process.env.NODE_ENV === 'production') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  next();
});

// --- Simple in-memory rate limit (IP) ---
const rateBuckets = new Map();
function rateLimit(windowMs, max) {
  return (req, res, next) => {
    const ip = req.ip || req.connection?.remoteAddress || 'unknown';
    const key = ip + ':' + (req.route?.path || req.path);
    const now = Date.now();
    let b = rateBuckets.get(key);
    if (!b || now - b.start > windowMs) {
      b = { start: now, count: 0 };
      rateBuckets.set(key, b);
    }
    b.count += 1;
    if (b.count > max) {
      return res.status(429).json({ success: false, error: 'Too many requests, slow down' });
    }
    next();
  };
}
// cleanup buckets occasionally
setInterval(() => {
  const now = Date.now();
  for (const [k, b] of rateBuckets) {
    if (now - b.start > 15 * 60 * 1000) rateBuckets.delete(k);
  }
}, 60000).unref?.();

app.use(cors({
  origin: true,
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS', 'PATCH', 'HEAD']
}));
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));
app.use(express.static(path.join(__dirname, '../public'), {
  dotfiles: 'deny',
  index: ['index.html']
}));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 512 * 1024 },
  fileFilter: (req, file, cb) => {
    if (file.mimetype === 'image/png') cb(null, true);
    else cb(new Error('Only PNG allowed'));
  }
});

function requireUserAgent(req, res, next) {
  const ua = req.get('User-Agent') || req.get('SkinForge-User-Agent');
  if (!ua || ua.length < 3) {
    return res.status(400).json({ success: false, error: 'User-Agent header is required' });
  }
  next();
}

function getAuthUser(req) {
  const sessionToken =
    req.get('X-Session-Token') ||
    (req.headers.cookie || '')
      .split(';')
      .map(c => c.trim())
      .find(c => c.startsWith('sf_session='))
      ?.split('=')[1];

  if (sessionToken) {
    const user = getUserBySession(sessionToken);
    if (user) return { user, via: 'session', token: sessionToken };
  }

  const auth = req.get('Authorization') || '';
  if (auth.startsWith('Bearer ')) {
    const key = auth.slice(7);
    // session token or api key
    const bySession = getUserBySession(key);
    if (bySession) return { user: bySession, via: 'session', token: key };
    const byKey = getUserByApiKey(key);
    if (byKey) return { user: byKey, via: 'apikey' };
  }
  return null;
}

function requireAuth(req, res, next) {
  const auth = getAuthUser(req);
  if (!auth) return res.status(401).json({ success: false, error: 'Войдите через Microsoft' });
  req.user = auth.user;
  req.sessionToken = auth.token;
  next();
}

// ========== DEVICE CODE AUTH ==========

app.post('/v1/auth/device', rateLimit(60_000, 10), async (req, res) => {
  try {
    const data = await startDeviceCode();
    res.json({
      success: true,
      id: data.id,
      userCode: data.userCode,
      verificationUri: data.verificationUri,
      verificationUriComplete: data.verificationUriComplete,
      expiresIn: data.expiresIn,
      interval: data.interval,
      message: data.message
    });
  } catch (err) {
    console.error('device start error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/v1/auth/device/:id', async (req, res) => {
  try {
    const poll = await pollDeviceCode(req.params.id);

    if (poll.status === 'pending') {
      return res.json({ success: true, status: 'pending', slowDown: poll.slowDown });
    }

    if (poll.status !== 'success') {
      return res.json({
        success: false,
        status: poll.status,
        error: poll.error || poll.status
      });
    }

    const result = await completeWithMsToken(
      poll.accessToken,
      poll.refreshToken,
      poll.expiresIn
    );

    const user = createUserFromMinecraft({
      uuid: result.profile.uuid,
      username: result.profile.username,
      tokens: result.tokens
    });

    const sessionToken = createSession(user.id);

    res.json({
      success: true,
      status: 'success',
      token: sessionToken,
      user: getUserSafe(user)
    });
  } catch (err) {
    console.error('device poll/complete error:', err);
    res.status(500).json({
      success: false,
      status: 'error',
      error: err.message
    });
  }
});

app.get('/v1/auth/me', requireAuth, (req, res) => {
  res.json({ success: true, user: getUserSafe(req.user) });
});

// полный API key только по явному запросу
app.get('/v1/auth/api-key', requireAuth, rateLimit(60_000, 10), (req, res) => {
  const key = getUserApiKey(req.user);
  if (!key) return res.status(404).json({ success: false, error: 'No API key' });
  res.json({ success: true, apiKey: key });
});

app.post('/v1/auth/logout', (req, res) => {
  const auth = getAuthUser(req);
  if (auth?.token) revokeSession(auth.token);
  res.json({ success: true });
});

app.get('/v1/auth/status', (req, res) => {
  res.json({
    success: true,
    mode: 'device_code',
    clientIdPrefix: String(getClientId()).slice(0, 8) + '...'
  });
});

// MineSkin V2-compatible
registerMineSkinCompat(app, upload);

// ========== OWN ACCOUNT GENERATE ==========

/**
 * POST /v1/generate/own
 * Реальная смена скина на аккаунте вошедшего пользователя
 */
app.post('/v1/generate/own', requireAuth, rateLimit(60_000, 30), upload.single('file'), async (req, res) => {
  try {
    const user = req.user;
    if (!user.tokens?.mcAccessToken) {
      return res.status(401).json({
        success: false,
        error: 'Нет Minecraft-токена. Выйдите и войдите снова.'
      });
    }

    // Проверка срока токена
    if (user.tokens.mcExpiresAt && Date.now() > user.tokens.mcExpiresAt - 60000) {
      return res.status(401).json({
        success: false,
        error: 'Токен Minecraft истёк. Войдите снова через Microsoft.'
      });
    }

    const variant = (req.body.variant || 'classic').toLowerCase();
    let buffer = null;
    let url = null;

    if (req.file) {
      const v = validateMinecraftSkin(req.file.buffer);
      if (!v.ok) {
        return res.status(400).json({ success: false, error: v.error });
      }
      buffer = req.file.buffer;
    } else if (req.body.url) {
      url = req.body.url;
    } else {
      return res.status(400).json({ success: false, error: 'Загрузите PNG или укажите URL' });
    }

    const started = Date.now();
    const { backupCurrentSkin, restoreSkin } = require('./skin');
    let restored = false;
    if (process.env.AUTO_RESTORE_SKIN !== '0') {
      try { await backupCurrentSkin(user); } catch (e) {
        console.warn('[generate/own] backup failed', e.message);
      }
    }
    const result = await generateWithOwnAccount({
      mcAccessToken: user.tokens.mcAccessToken,
      uuid: user.minecraftUuid,
      buffer,
      url,
      variant
    });
    if (process.env.AUTO_RESTORE_SKIN !== '0' && user.skinBackup) {
      try {
        await restoreSkin(user, { fromBackup: true });
        restored = true;
      } catch (e) {
        console.warn('[generate/own] restore failed', e.message);
      }
    }

    try { incrementGenerated(); } catch (_) {}
    res.json({
      ...result,
      duration: Date.now() - started,
      accountUsed: user.username,
      restored,
      warning: restored
        ? 'Скин временно менялся и был восстановлен.'
        : 'Скин на вашем Minecraft-аккаунте был изменён.'
    });
  } catch (err) {
    console.error('generate/own error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// Donate disabled
app.post('/v1/account/donate', (req, res) => {
  res.status(501).json({
    success: false,
    error: 'Пул донорских аккаунтов отключён.'
  });
});

// Queue (legacy simulation for unauthenticated)
app.post('/v1/queue', requireUserAgent, upload.single('file'), (req, res) => {
  try {
    // Если авторизован — лучше использовать /v1/generate/own
    const auth = getAuthUser(req);
    if (auth?.user?.tokens?.mcAccessToken) {
      return res.status(400).json({
        success: false,
        error: 'Вы авторизованы. Используйте генерацию на своём аккаунте (кнопка на сайте).',
        useEndpoint: '/v1/generate/own'
      });
    }

    let payload = {
      variant: (req.body.variant || 'unknown').toLowerCase(),
      name: req.body.name || null
    };
    if (req.file) {
      const v = validateMinecraftSkin(req.file.buffer);
      if (!v.ok) return res.status(400).json({ success: false, error: v.error });
      payload.fileBuffer = req.file.buffer;
    } else if (req.body.url) {
      payload.url = req.body.url;
    } else {
      return res.status(400).json({ success: false, error: 'Provide url or file' });
    }
    const jobId = addJob(payload);
    res.status(202).json({ success: true, jobId, status: 'queued', simulated: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/v1/queue/:jobId', requireUserAgent, (req, res) => {
  const job = getJob(req.params.jobId);
  if (!job) return res.status(404).json({ success: false, error: 'Job not found' });
  const response = {
    success: true,
    jobId: job.id,
    status: job.status,
    createdAt: job.createdAt,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt
  };
  if (job.status === 'completed' && job.result) {
    Object.assign(response, job.result);
    response.duration = job.finishedAt - job.startedAt;
  }
  if (job.status === 'failed') response.error = job.error;
  res.json(response);
});

app.get('/v1/status', (req, res) => {
  res.json({ success: true, ...getStats(), version: '0.5.0', auth: 'device-code', ownAccount: true });
});

app.get('/health', (req, res) => res.json({ ok: true }));

app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, '../public/index.html'));
});

// Vercel / serverless: export app. Locally: listen.
if (require.main === module) {
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`
  ============================================
    SkinForge v0.5 — Own-account generation
  --------------------------------------------
    http://localhost:${PORT}
    Sessions: disk-persisted (30 days)
  ============================================
  `);
  });
}

module.exports = app;

