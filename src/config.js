import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Hosted mode is for a public link. It is on when Railway's own variables are present, or with HOSTED=1.
export const isHosted = (env) => (env.HOSTED ? env.HOSTED === '1' : !!(env.RAILWAY_ENVIRONMENT_ID || env.RAILWAY_PUBLIC_DOMAIN));

const limit = (v, fallback) => (/^\d+$/.test(v ?? '') ? Number(v) : fallback);

// Keys are often pasted with quotes, spaces or a line break around them.
const secret = (v) => (v || '').trim().replace(/^["'“”‘’]+|["'“”‘’]+$/g, '').trim();

export function loadConfig(env = process.env) {
  const hosted = isHosted(env);
  return {
    hosted,
    volume: env.RAILWAY_VOLUME_MOUNT_PATH || '',
    // Paid calls a day across all visitors, in hosted mode only.
    sarvamDaily: limit(env.SARVAM_DAILY_LIMIT, 150),
    tavilyDaily: limit(env.TAVILY_DAILY_LIMIT, 60),
    port: Number(env.PORT) || 4100,
    dbPath: env.DB_PATH || path.join((hosted && env.RAILWAY_VOLUME_MOUNT_PATH) || path.join(root, 'data'), 'half-done.db'),
    publicDir: path.join(root, 'public'),
    sarvamKey: secret(env.SARVAM_API_KEY),
    sarvamUrl: (env.SARVAM_BASE_URL || 'https://api.sarvam.ai').replace(/\/$/, ''),
    tavilyKey: secret(env.TAVILY_API_KEY),
    ttsSpeaker: env.TTS_SPEAKER || 'ishita_enhi_companion',
    ttsLanguage: env.TTS_LANGUAGE || 'en-IN',
    awUrl: (env.ACTIVITYWATCH_URL || 'http://localhost:5600').replace(/\/$/, ''),
    awKey: (env.ACTIVITYWATCH_API_KEY || '').trim(),
  };
}
