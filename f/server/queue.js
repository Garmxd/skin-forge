/**
 * Очередь генерации (результат пока симулируется).
 * Реальная смена скина — следующий этап после OAuth.
 */

const { v4: uuidv4 } = require('uuid');

const jobs = new Map();
const queue = [];
let processing = false;

const stats = {
  generatedToday: 0,
  lastReset: new Date().toDateString()
};

function resetDailyStatsIfNeeded() {
  const today = new Date().toDateString();
  if (stats.lastReset !== today) {
    stats.generatedToday = 0;
    stats.lastReset = today;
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

function getStats() {
  resetDailyStatsIfNeeded();
  return {
    accountsAvailable: 0,
    queueLength: getQueueLength(),
    generatedToday: stats.generatedToday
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

module.exports = { addJob, getJob, getStats, getQueueLength };
