/**
 * MineSkin V2-compatible queue endpoints
 * POST /v2/queue  GET /v2/queue/:id
 */

const { v4: uuidv4 } = require('uuid');
const { validateMinecraftSkin, generateWithOwnAccount } = require('./skin');
const { getUserBySession, getUserByApiKey } = require('./auth');

const jobs = new Map();

function resolveUser(req) {
  const auth = req.get('Authorization') || '';
  const session =
    req.get('X-Session-Token') ||
    (auth.startsWith('Bearer ') ? auth.slice(7) : null);

  if (session) {
    const u = getUserBySession(session) || getUserByApiKey(session);
    if (u) return u;
  }
  return null;
}

function jobPublic(job) {
  const base = {
    success: true,
    job: {
      id: job.id,
      uuid: job.id,
      status: job.status, // waiting | processing | completed | failed
      createdAt: job.createdAt,
      startedAt: job.startedAt || null,
      finishedAt: job.finishedAt || null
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
    // aliases often used by clients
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

async function processJob(job, user) {
  job.status = 'processing';
  job.startedAt = Date.now();
  try {
    if (!user?.tokens?.mcAccessToken) {
      throw new Error('Нужна авторизация SkinForge (X-Session-Token). Войдите на сайте SkinForge.');
    }
    if (user.tokens.mcExpiresAt && Date.now() > user.tokens.mcExpiresAt - 60000) {
      throw new Error('Minecraft-токен истёк. Войдите снова на SkinForge.');
    }

    const result = await generateWithOwnAccount({
      mcAccessToken: user.tokens.mcAccessToken,
      uuid: user.minecraftUuid,
      buffer: job.payload.buffer || null,
      url: job.payload.url || null,
      variant: job.payload.variant || 'classic'
    });

    job.result = {
      ...result,
      profileName: user.username,
      profileId: user.minecraftUuid
    };
    job.status = 'completed';
    job.finishedAt = Date.now();
  } catch (e) {
    job.status = 'failed';
    job.error = e.message || String(e);
    job.finishedAt = Date.now();
  }
}

function registerMineSkinCompat(app, upload) {
  app.post('/v2/queue', upload.single('file'), async (req, res) => {
    try {
      const user = resolveUser(req);
      const variant = (req.body.variant || req.body.model || 'classic').toLowerCase();
      const name = req.body.name || null;

      let buffer = null;
      let url = null;

      if (req.file) {
        const v = validateMinecraftSkin(req.file.buffer);
        if (!v.ok) return res.status(400).json({ success: false, errors: [{ message: v.error }] });
        buffer = req.file.buffer;
      } else if (req.body.url) {
        url = req.body.url;
      } else if (req.body.data && typeof req.body.data === 'string' && req.body.data.startsWith('data:image')) {
        // data URL
        const b64 = req.body.data.split(',')[1];
        buffer = Buffer.from(b64, 'base64');
        const v = validateMinecraftSkin(buffer);
        if (!v.ok) return res.status(400).json({ success: false, errors: [{ message: v.error }] });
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
        payload: { buffer, url, variant, name },
        result: null,
        error: null,
        userId: user?.id || null
      };
      jobs.set(id, job);

      // async process
      setImmediate(() => processJob(job, user));

      res.status(202).json(jobPublic(job));
    } catch (err) {
      console.error('v2/queue error', err);
      res.status(500).json({ success: false, errors: [{ message: err.message }] });
    }
  });

  app.get('/v2/queue/:id', (req, res) => {
    const job = jobs.get(req.params.id);
    if (!job) {
      return res.status(404).json({ success: false, errors: [{ message: 'Job not found' }] });
    }
    res.json(jobPublic(job));
  });

  // alias sometimes used
  app.get('/v2/queue/:id/status', (req, res) => {
    const job = jobs.get(req.params.id);
    if (!job) return res.status(404).json({ success: false, errors: [{ message: 'Job not found' }] });
    res.json(jobPublic(job));
  });
}

module.exports = { registerMineSkinCompat };
