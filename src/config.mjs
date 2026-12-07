import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Tests point this at a temporary folder.
export const DATA_DIR = process.env.TRENDSHORTS_DATA_DIR || path.join(ROOT, 'data');
export const EPISODES_DIR = path.join(DATA_DIR, 'episodes');

// Every setting has a default here; config.json only needs the values you want to change.
export const DEFAULTS = {
  channel: {name: 'Trending Today', tagline: 'What is trending and why, in under a minute'},
  audience: {region: 'IN', language: 'en', locale: 'en-IN', timezone: 'Asia/Kolkata'},
  research: {
    lookbackHours: 72,
    maxShortSeconds: 180,
    searchQueries: ['#shorts', 'trending', 'viral'],
    candidates: 40,
    newsSections: ['ENTERTAINMENT', 'TECHNOLOGY', 'SPORTS', 'SCIENCE'],
  },
  evidence: {articles: 6, fullTextArticles: 3, charsPerSource: 2500},
  script: {minWords: 100, maxWords: 130, maxSeconds: 58, maxRewrites: 2},
  pipeline: {leadMinutes: 60, maxLateMinutes: 20, topicAttempts: 3, maxAttempts: 4},
  stock: {enabled: true, maxClips: 5},
  music: {enabled: true, folder: 'music', volume: 0.07},
  safety: {
    requireApproval: false,
    maxUploadsPerDay: 4,
    avoidTopics: [
      'deaths, accidents, disasters and other tragedies',
      'medical or health advice',
      'financial, investment or betting advice',
      'politics, elections and religion',
      'crime allegations, rumours or gossip about real people',
      'anything involving children',
      'adult or violent content',
    ],
  },
  // engine 'gemini': Google's voice (see DEFAULT_GEMINI_VOICE in src/voice.mjs); 'voice' is the
  // Kokoro voice, used when engine is 'kokoro' or Google's free limit is used up.
  voice: {
    engine: 'gemini',
    voice: 'hf_alpha',
    speed: 1.0,
    model: 'onnx-community/Kokoro-82M-v1.0-ONNX',
    dtype: 'q8',
    lineGapSeconds: 0.2,
  },
  // llm.providers: the AI chain; see DEFAULT_CHAIN in src/llm.mjs (used when this is not set).
  llm: {},
  publish: {
    privacy: 'public',
    slots: ['09:00', '13:00', '18:00', '21:00'],
    addShortsHashtag: true,
    hashtags: [], // the channel's own, added to every Short after the story's
    maxHashtags: 15, // YouTube ignores all hashtags on a video that has too many
    containsSyntheticMedia: false,
  },
};

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function merge(base, extra) {
  const out = {...base};
  for (const [key, value] of Object.entries(extra ?? {})) {
    out[key] = isObject(value) && isObject(base[key]) ? merge(base[key], value) : value;
  }
  return out;
}

/** Reads KEY=VALUE lines from .env. Values already set in the real environment win. */
export function loadEnv(file = path.join(ROOT, '.env')) {
  if (!fs.existsSync(file)) return;
  for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    const quoted = (value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"));
    if (quoted) value = value.slice(1, -1);
    if (value && process.env[key] === undefined) process.env[key] = value;
  }
}

export function loadConfig() {
  loadEnv();
  const file = path.join(ROOT, 'config.json');
  let user = {};
  if (fs.existsSync(file)) {
    try {
      user = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (error) {
      throw new Error(`config.json is not valid JSON: ${error.message}`);
    }
  }
  return merge(DEFAULTS, user);
}
