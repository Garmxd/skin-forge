/**
 * Единая папка данных. На Vercel/serverless локальный диск эфемерный —
 * сессии и статистика могут обнуляться между инстансами и деплоями.
 *
 * DATA_DIR — явный путь (для VPS с постоянным диском).
 */
const fs = require('fs');
const path = require('path');

function tryWritable(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const t = path.join(dir, '.write-test');
    fs.writeFileSync(t, '1');
    fs.unlinkSync(t);
    return true;
  } catch {
    return false;
  }
}

function resolveDataDir() {
  if (process.env.DATA_DIR && tryWritable(process.env.DATA_DIR)) {
    return { dir: process.env.DATA_DIR, ephemeral: false };
  }
  const local = path.join(__dirname, 'data');
  if (tryWritable(local)) {
    // Vercel: __dirname часто read-only → сюда не попадём
    const ephemeral =
      Boolean(process.env.VERCEL) ||
      Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME) ||
      local.startsWith('/tmp');
    return { dir: local, ephemeral };
  }
  const tmp = path.join('/tmp', 'skinforge-data');
  tryWritable(tmp);
  return { dir: tmp, ephemeral: true };
}

const resolved = resolveDataDir();
const DATA_DIR = resolved.dir;
const IS_EPHEMERAL = resolved.ephemeral;

console.log(`[data] dir=${DATA_DIR} ephemeral=${IS_EPHEMERAL}`);

module.exports = { DATA_DIR, IS_EPHEMERAL };
