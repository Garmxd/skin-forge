/**
 * Stats + legacy queue helpers
 */

const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');
const uuidv4 = () => randomUUID();

function resolveDataDir() {
  const candidates = [
    path.join(__dirname, 'data'),
    path.join(process.cwd(), 'server', 'data'),
    path.join(process.cwd(), 'data'),
    path.join('/tmp', 'skinforge-data')
  ];
  for (const dir of candidates) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      const test = path.join(dir, '.write-test');
      fs.writeFileSync(test, '1');
      fs.unlinkSync(test);
      return dir;
    } catch (_) {}
  }
  return path.join('/tmp', 'skinforge-data');
}

const DATA_DIR = resolveDataDir();
const STATS_FILE = path.join(DATA_DIR, 'stats.json');

function loadStats() {
  // warm instance memory first
  if (globalThis.__sfStats) return globalThis.__sfStats;
  try {
    if (fs.existsSync(STATS_FILE)) {
      const s = JSON.parse(fs.readFileSync(STATS_FILE, 'utf8'));
      globalThis.__sfStats = s;
      return s;
    }
  } catch (_) {}
  const s = { generatedToday: 0, total: 0, lastReset: new Date().toDateString() };
  globalThis.__sfStats = s;
  return s;
}

function saveStats() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(STATS_FILE, JSON.stringify(stats, null, 2));
  } catch (e) {
    console.warn('[stats] save failed', e.message);
  }
  globalThis.__sfStats = stats;
}

let stats = loadStats();

function resetDailyStatsIfNeeded() {
  const today = new Date().toDateString();
  if (stats.lastReset !== today) {
    stats.generatedToday = 0;
    stats.lastReset = today;
    saveStats();
  }
}

function incrementGenerated() {
  stats = loadStats();
  resetDailyStatsIfNeeded();
  stats.generatedToday = (stats.generatedToday || 0) + 1;
  stats.total = (stats.total || 0) + 1;
  saveStats();
  console.log('[stats] +1 today=', stats.generatedToday, 'total=', stats.total);
}

function getStats() {
  stats = loadStats();
  resetDailyStatsIfNeeded();
  return {
    accountsAvailable: 0,
    queueLength: getQueueLength(),
    generatedToday: stats.generatedToday || 0,
    total: stats.total || 0,
    dataDir: DATA_DIR
  };
}

const jobs = new Map();
const queue = [];
let processing = false;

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
    await new Promise(r => setTimeout(r, 100));
    job.status = 'failed';
    job.error = 'Use /v2/queue';
    job.finishedAt = Date.now();
  } catch (err) {
    job.status = 'failed';
    job.error = err.message || 'Unknown error';
    job.finishedAt = Date.now();
  }
  processing = false;
  setTimeout(() => processNext(), 50);
}

module.exports = { addJob, getJob, getStats, getQueueLength, incrementGenerated };
