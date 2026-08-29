/**
 * MineSkin V2-compatible queue
 * Простая последовательная очередь + короткий cooldown + таймаут job
 */

const { randomUUID } = require('crypto');
const uuidv4 = () => randomUUID();
const { validateMinecraftSkin, generateWithOwnAccount, backupCurrentSkin, restoreSkin } = require('./skin');
const { incrementGenerated } = require('./queue');
const { getUserBySession, getUserByApiKey } = require('./auth');

const jobs = new Map();
const pendingIds = [];
let workerRunning = false;

const COOLDOWN_MS = Number(process.env.SKIN_COOLDOWN_MS || 2500); // пауза между сменами (анти-429 Mojang)
const JOB_TIMEOUT_MS = Number(process.env.SKIN_JOB_TIMEOUT_MS || 90000); // 90 сек на job
const MAX_RETRIES = 3;

const lastSkinChangeAt = new Map();

function resolveUser(req) {
  const auth = req.get('Authorization') || '';
  let session =
    req.get('X-Session-Token') ||
    req.get('x-session-token') ||
    req.query.token ||
    null;
  if (!session && auth.startsWith('Bearer ')) session = auth.slice(7);
  if (!session && auth.startsWith('Token ')) session = auth.slice(6);
  if (!session) return null;
  session = String(session).trim();
  return getUserBySession(session) || getUserByApiKey(session) || null;
}

function jobPublic(job) {
  const base = {
    success: true,
    job: {
      id: job.id,
      uuid: job.id,
      status: job.status,
      createdAt: job.createdAt,
      startedAt: job.startedAt || null,
      finishedAt: job.finishedAt || null,
      attempt: job.attempt || 1
    }
  };

  if (job.status === 'completed' && job.result) {
    base.skin = {
      uuid: job.result.profileId || job.id,
      name: job.result.profileName || job.payload.name || null,
      variant: job.result.variant || job.payload.variant || 'classic',
      texture: {
        data: {
          value: job.result.texture.value,
          signature: job.result.texture.signature
        },
        url: job.result.texture.url || null
      }
    };
    base.texture = base.skin.texture;
    base.data = {
      uuid: base.skin.uuid,
      texture: {
        value: job.result.texture.value,
        signature: job.result.texture.signature,
        url: job.result.texture.url
      }
    };
  }

  if (job.status === 'failed') {
    base.success = false;
    base.error = job.error;
    base.errors = [{ message: job.error }];
  }

  return base;
}

function withTimeout(promise, ms, label) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`Timeout ${label} (${ms}ms)`)), ms);
    promise.then(
      (v) => { clearTimeout(t); resolve(v); },
      (e) => { clearTimeout(t); reject(e); }
    );
  });
}

function clampCooldownMs(requested) {
  const min = COOLDOWN_MS; // env default, e.g. 2500
  const max = Number(process.env.SKIN_COOLDOWN_MAX_MS || 180000); // 3 min
  let n = Number(requested);
  if (!Number.isFinite(n) || n <= 0) return min;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

async function waitCooldown(userId, requestedMs) {
  const need = clampCooldownMs(requestedMs);
  const last = lastSkinChangeAt.get(userId) || 0;
  const wait = need - (Date.now() - last);
  if (wait > 0) {
    console.log(`[queue] cooldown ${Math.ceil(wait / 1000)}s (need ${need}ms)`);
    await new Promise((r) => setTimeout(r, wait));
  }
}

async function processJob(job) {
  const user = job._user;
  // сразу processing — BDEngine не думает что job «мертвый»
  job.status = 'processing';
  job.startedAt = Date.now();
  job.attempt = 0;

  try {
    if (!user?.tokens?.mcAccessToken) {
      throw new Error('Нужна авторизация SkinForge (X-Session-Token)');
    }
    if (user.tokens.mcExpiresAt && Date.now() > user.tokens.mcExpiresAt - 60000) {
      throw new Error('Minecraft-токен истёк. Войдите снова на SkinForge.');
    }

    await waitCooldown(user.id, job.payload && job.payload.cooldownMs);

    let lastErr;
    for (let tryN = 1; tryN <= MAX_RETRIES; tryN++) {
      job.attempt = tryN;
      try {
        console.log(`[queue] job ${job.id.slice(0, 8)} attempt ${tryN}`);
        const result = await withTimeout(
          generateWithOwnAccount({
            mcAccessToken: user.tokens.mcAccessToken,
            uuid: user.minecraftUuid,
            buffer: job.payload.buffer || null,
            url: job.payload.url || null,
            variant: job.payload.variant || 'classic',
            skipValidate: true
          }),
          JOB_TIMEOUT_MS,
          'generate'
        );

        if (!result?.texture?.value || !result?.texture?.signature) {
          throw new Error('Пустой texture/signature');
        }

        lastSkinChangeAt.set(user.id, Date.now());
        job.result = {
          ...result,
          profileName: user.username,
          profileId: user.minecraftUuid
        };
        job.status = 'completed';
        job.finishedAt = Date.now();
        try { incrementGenerated(); } catch (_) {}
        console.log(`[queue] job ${job.id.slice(0, 8)} OK ${job.finishedAt - job.startedAt}ms`);
        return;
      } catch (e) {
        lastErr = e;
        console.warn(`[queue] job ${job.id.slice(0, 8)} fail try ${tryN}:`, e.message);
        if (tryN < MAX_RETRIES) {
          const is429 = /429/.test(String(lastErr && lastErr.message));
          await new Promise((r) => setTimeout(r, is429 ? 8000 : 1500));
        }
      }
    }
    throw lastErr || new Error('Generation failed');
  } catch (e) {
    job.status = 'failed';
    job.error = e.message || String(e);
    job.finishedAt = Date.now();
    console.error(`[queue] job ${job.id.slice(0, 8)} FAILED:`, job.error);
  }
}

async function workerLoop() {
  if (workerRunning) return;
  workerRunning = true;
  try {
    while (pendingIds.length > 0) {
      const id = pendingIds.shift();
      const job = jobs.get(id);
      if (!job || job.status !== 'waiting') continue;
      await processJob(job);
    }
  } finally {
    workerRunning = false;
    if (pendingIds.length > 0) setImmediate(() => workerLoop());
  }
}

function enqueue(job) {
  jobs.set(job.id, job);
  pendingIds.push(job.id);
  setImmediate(() => workerLoop());
}

function registerMineSkinCompat(app, upload) {
  app.post('/v2/queue', upload.single('file'), async (req, res) => {
    try {
      const user = resolveUser(req);
      if (!user) {
        return res.status(401).json({
          success: false,
          errors: [{ message: 'X-Session-Token required' }]
        });
      }

      const variant = (req.body.variant || req.body.model || 'classic').toLowerCase();
      const name = req.body.name || null;
      let buffer = null;
      let url = null;

      if (req.file) {
        const v = validateMinecraftSkin(req.file.buffer);
        if (!v.ok) {
          return res.status(400).json({ success: false, errors: [{ message: v.error }] });
        }
        buffer = req.file.buffer;
      } else if (req.body.url) {
        url = req.body.url;
      } else if (req.body.data && String(req.body.data).startsWith('data:image')) {
        buffer = Buffer.from(String(req.body.data).split(',')[1], 'base64');
        const v = validateMinecraftSkin(buffer);
        if (!v.ok) {
          return res.status(400).json({ success: false, errors: [{ message: v.error }] });
        }
      } else {
        return res.status(400).json({
          success: false,
          errors: [{ message: 'Provide file, url, or data URL' }]
        });
      }

      const id = uuidv4().replace(/-/g, '');
      const job = {
        id,
        status: 'waiting',
        createdAt: Date.now(),
        startedAt: null,
        finishedAt: null,
        payload: {
          buffer,
          url,
          variant,
          name,
          cooldownMs: clampCooldownMs(
            req.get('X-Skin-Cooldown-Ms') || req.body.cooldownMs || req.body.delayMs
          )
        },
        result: null,
        error: null,
        attempt: 0,
        _user: user
      };

      // Обрабатываем сразу в этом запросе (serverless: иначе GET уйдёт на другой инстанс без job)
      jobs.set(job.id, job);
      await processJob(job);
      res.status(job.status === 'completed' ? 200 : 202).json(jobPublic(job));
    } catch (err) {
      console.error('v2/queue error', err);
      res.status(500).json({ success: false, errors: [{ message: err.message }] });
    }
  });

  app.get('/v2/queue/:id', (req, res) => {
    const job = jobs.get(req.params.id);
    if (!job) {
      return res.status(404).json({ success: false, job: { id: req.params.id, status: 'failed' }, errors: [{ message: 'Job not found (serverless instance mismatch or expired)' }] });
    }
    res.json(jobPublic(job));
  });

  app.get('/v2/queue/:id/status', (req, res) => {
    const job = jobs.get(req.params.id);
    if (!job) {
      return res.status(404).json({ success: false, job: { id: req.params.id, status: 'failed' }, errors: [{ message: 'Job not found (serverless instance mismatch or expired)' }] });
    }
    res.json(jobPublic(job));
  });

  app.post('/v1/skin/backup', async (req, res) => {
    try {
      const user = resolveUser(req);
      if (!user?.tokens?.mcAccessToken) {
        return res.status(401).json({ success: false, error: 'Unauthorized' });
      }
      const backup = await backupCurrentSkin(user);
      res.json({ success: true, backup });
    } catch (e) {
      res.status(500).json({ success: false, error: e.message });
    }
  });

  app.post('/v1/skin/restore', upload.single('file'), async (req, res) => {
    try {
      const user = resolveUser(req);
      if (!user?.tokens?.mcAccessToken) {
        return res.status(401).json({ success: false, error: 'Unauthorized' });
      }
      const variant = (req.body.variant || 'classic').toLowerCase();
      let result;
      if (req.file) {
        const v = validateMinecraftSkin(req.file.buffer);
        if (!v.ok) return res.status(400).json({ success: false, error: v.error });
        result = await restoreSkin(user, { buffer: req.file.buffer, variant });
      } else if (req.body.url) {
        result = await restoreSkin(user, { url: req.body.url, variant });
      } else {
        result = await restoreSkin(user, { fromBackup: true, variant });
      }
      lastSkinChangeAt.set(user.id, Date.now());
      res.json({ success: true, ...result });
    } catch (e) {
      res.status(500).json({ success: false, error: e.message });
    }
  });

  app.get('/v1/skin/backup', (req, res) => {
    const user = resolveUser(req);
    if (!user) return res.status(401).json({ success: false, error: 'Unauthorized' });
    const b = user.skinBackup || null;
    res.json({
      success: true,
      hasBackup: Boolean(b),
      backup: b ? { savedAt: b.savedAt, url: b.url || null, variant: b.variant || 'classic' } : null
    });
  });
}

module.exports = { registerMineSkinCompat, COOLDOWN_MS };
