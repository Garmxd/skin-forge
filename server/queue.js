/**
 * Очередь генерации (результат пока симулируется).
 * Реальная смена скина — следующий этап после OAuth.
 */

const { randomUUID } = require('crypto');
const uuidv4 = () => randomUUID();

const jobs = new Map();
const queue = [];
let processing = false;

const fs = require('fs');
const path = require('path');
const DATA_DIR = path.join(__dirname, 'data');
const STATS_FILE = path.join(DATA_DIR, 'stats.json');
function loadStats() {
  try {
    if (fs.existsSync(STATS_FILE)) return JSON.parse(fs.readFileSync(STATS_FILE, 'utf8'));
  } catch (_) {}
  return { generatedToday: 0, total: 0, lastReset: new Date().toDateString() };
}
function saveStats() {
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(STATS_FILE, JSON.stringify(stats, null, 2));
  } catch (_) {}
}
const stats = loadStats();

function resetDailyStatsIfNeeded() {
  const today = new Date().toDateString();
  if (stats.lastReset !== today) {
    stats.generatedToday = 0;
    stats.lastReset = today;
    saveStats();
  }
}

function addJob(payload) {
  const jobId = uuidv4();
  const job = {
    id: jobId,
    status: 'queued',
    createdAt: Date.now(),
    startedAt: null,
    finishedAt: null,
    payload,
    result: null,
    error: null
  };
  jobs.set(jobId, job);
  queue.push(jobId);
  processNext();
  return jobId;
}

function getJob(jobId) {
  return jobs.get(jobId) || null;
}

function getQueueLength() {
  return queue.length + (processing ? 1 : 0);
}

function incrementGenerated() {
  resetDailyStatsIfNeeded();
  stats.generatedToday++;
  stats.total = (stats.total || 0) + 1;
  saveStats();
}

function getStats() {
  resetDailyStatsIfNeeded();
  return {
    accountsAvailable: 0,
    queueLength: getQueueLength(),
    generatedToday: stats.generatedToday,
    total: stats.total || 0
  };
}

async function processNext() {
  if (processing || queue.length === 0) return;
  processing = true;

  const jobId = queue.shift();
  const job = jobs.get(jobId);
  if (!job) {
    processing = false;
    processNext();
    return;
  }

  job.status = 'processing';
  job.startedAt = Date.now();

  try {
    await new Promise(r => setTimeout(r, 800 + Math.random() * 1200));

    const fakeProfile = {
      timestamp: Date.now(),
      profileId: '00000000000000000000000000000000',
      profileName: 'SkinForge',
      textures: {
        SKIN: {
          url: job.payload.url || 'https://textures.minecraft.net/texture/example',
          metadata: { model: job.payload.variant === 'slim' ? 'slim' : 'classic' }
        }
      }
    };

    job.result = {
      success: true,
      texture: {
        value: Buffer.from(JSON.stringify(fakeProfile)).toString('base64'),
        signature: 'SIMULATED — real skin change not enabled yet',
        url: job.payload.url || null
      },
      variant: job.payload.variant || 'classic',
      name: job.payload.name || null,
      simulated: true
    };
    job.status = 'completed';
    job.finishedAt = Date.now();
    stats.generatedToday++;
  } catch (err) {
    job.status = 'failed';
    job.error = err.message || 'Unknown error';
    job.finishedAt = Date.now();
  }

  processing = false;
  setTimeout(() => processNext(), 400);
}

setInterval(() => {
  const hourAgo = Date.now() - 60 * 60 * 1000;
  for (const [id, job] of jobs) {
    if (job.finishedAt && job.finishedAt < hourAgo) jobs.delete(id);
  }
}, 60 * 60 * 1000);

module.exports = { addJob, getJob, getStats, getQueueLength, incrementGenerated };
