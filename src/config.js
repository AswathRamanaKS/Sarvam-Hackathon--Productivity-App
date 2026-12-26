import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function loadConfig(env = process.env) {
  return {
    port: Number(env.PORT) || 4100,
    dbPath: env.DB_PATH || path.join(root, 'data', 'half-done.db'),
    publicDir: path.join(root, 'public'),
    sarvamKey: (env.SARVAM_API_KEY || '').trim(),
    sarvamUrl: (env.SARVAM_BASE_URL || 'https://api.sarvam.ai').replace(/\/$/, ''),
    tavilyKey: (env.TAVILY_API_KEY || '').trim(),
    ttsSpeaker: env.TTS_SPEAKER || 'ishita_enhi_companion',
    ttsLanguage: env.TTS_LANGUAGE || 'en-IN',
    awUrl: (env.ACTIVITYWATCH_URL || 'http://localhost:5600').replace(/\/$/, ''),
    awKey: (env.ACTIVITYWATCH_API_KEY || '').trim(),
  };
}
