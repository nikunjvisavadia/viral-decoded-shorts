// Narration. Each scene gets its own piece of audio, so we know exactly how long
// it lasts, which is what lets captions and visuals stay in sync with the voice.
//
// Engines:
//   gemini  Google's speech models through the free Gemini API (GEMINI_API_KEY),
//           told to speak with an Indian English accent. If Google's free limit is
//           used up, the whole Short is spoken by the Kokoro voice instead.
//   kokoro  Kokoro, a free open (Apache-2.0) voice that runs on this computer.
//   sapi    Windows' built-in voice.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {concatSamples, decodeWav, encodeWav, fadeEdges, silence, speechBounds, timeStretch, trimSilence} from './wav.mjs';
import {buildTimeline} from './timeline.mjs';
import {ProviderError, postJson} from './llm.mjs';

const LEAD_SECONDS = 0.3;
const TAIL_SECONDS = 0.7;
const MAX_SPEED = 1.25;

export const DEFAULT_GEMINI_VOICE = {
  voice: 'Kore',
  languageCode: 'en-IN',
  models: ['gemini-3.8-flash-tts', 'gemini-3.8-flash-lite-tts', 'gemini-3.1-flash-tts-preview', 'gemini-2.5-flash-preview-tts'],
  style:
    'Read this like a young Indian presenter on a trending-news YouTube Short: ' +
    'energetic and upbeat, clear Indian English accent, brisk pace.',
};

let kokoro = null;

/** Kokoro: a free, open (Apache-2.0) neural voice that runs on this computer. */
async function kokoroLine(text, voice, speed, log) {
  if (!kokoro) {
    kokoro = (async () => {
      const {KokoroTTS} = await import('kokoro-js');
      log(`  loading voice model ${voice.model} (downloads about 90 MB the first time)...`);
      const tts = await KokoroTTS.from_pretrained(voice.model, {dtype: voice.dtype, device: 'cpu'});
      // Kokoro's Hindi voices (hf_*, hm_*) are not in kokoro-js's English list; they
      // read English well with British-style English pronunciation, which is closer
      // to Indian English than the American one.
      const validate = tts._validate_voice.bind(tts);
      tts._validate_voice = (name) => (/^h[fm]_/.test(name) ? 'b' : validate(name));
      return tts;
    })();
  }
  const tts = await kokoro;
  const audio = await tts.generate(text, {voice: voice.voice, speed});
  return {samples: Float32Array.from(audio.audio), sampleRate: audio.sampling_rate};
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Speech audio from a Gemini reply: a WAV file, or raw 16-bit PCM ("audio/L16;rate=24000"). */
export function geminiAudio(json) {
  const part = json?.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data);
  if (!part) return null;
  const bytes = Buffer.from(part.inlineData.data, 'base64');
  if (bytes.toString('ascii', 0, 4) === 'RIFF') return decodeWav(bytes);
  const sampleRate = Number(/rate=(\d+)/.exec(part.inlineData.mimeType ?? '')?.[1] ?? 24000);
  const samples = new Float32Array(Math.floor(bytes.length / 2));
  for (let i = 0; i < samples.length; i++) samples[i] = bytes.readInt16LE(i * 2) / 32768;
  return {samples, sampleRate};
}

/** Silent stretches (at least minSeconds long) in speech: [{start, end}] in seconds. */
export function findPauses(samples, sampleRate, {minSeconds = 0.12, threshold = 0.01} = {}) {
  const step = Math.max(1, Math.round(sampleRate * 0.01)); // 10 ms
  const pauses = [];
  let from = -1;
  const windows = Math.floor(samples.length / step);
  for (let w = 0; w <= windows; w++) {
    let quiet = false;
    if (w < windows) {
      let sum = 0;
      for (let i = w * step; i < (w + 1) * step; i++) sum += samples[i] * samples[i];
      quiet = Math.sqrt(sum / step) < threshold;
    }
    if (quiet && from < 0) from = w;
    if (!quiet && from >= 0) {
      if ((w - from) * step >= minSeconds * sampleRate) pauses.push({start: (from * step) / sampleRate, end: (w * step) / sampleRate});
      from = -1;
    }
  }
  return pauses;
}

/** How long a line should take to say, relative to others: letters and digits, plus a little per sentence break. */
const spokenWeight = (text) => String(text).replace(/[^\p{L}\p{N}]/gu, '').length + 6 * (String(text).match(/[.!?;:,]/g)?.length ?? 0) + 4;

/**
 * Cuts one recording of the whole narration into one piece per scene. The cut
 * points are pauses, chosen (by dynamic programming) to be long and close to
 * where each scene should end given how much text it has. Returns the cut times
 * in seconds, or null if there are not enough pauses.
 */
export function sceneCuts(samples, sampleRate, texts) {
  const total = samples.length / sampleRate;
  const pauses = findPauses(samples, sampleRate).filter((p) => p.start > 0.3 && p.end < total - 0.3);
  const n = texts.length - 1; // cuts needed
  if (n <= 0) return [];
  if (pauses.length < n) return null;
  const weights = texts.map(spokenWeight);
  const sum = weights.reduce((a, b) => a + b, 0);
  let acc = 0;
  const expected = weights.slice(0, -1).map((w) => (acc += w) / sum);
  const sigma = Math.max(1.5, total * 0.05);
  const cost = (k, p) => {
    const at = (p.start + p.end) / 2;
    return ((at - expected[k] * total) / sigma) ** 2 - 4 * Math.min(p.end - p.start, 0.8);
  };
  // best[k][j]: lowest cost with cut k at pause j (cuts in order).
  const best = Array.from({length: n}, () => new Float64Array(pauses.length).fill(Infinity));
  const from = Array.from({length: n}, () => new Int32Array(pauses.length).fill(-1));
  for (let j = 0; j < pauses.length; j++) best[0][j] = cost(0, pauses[j]);
  for (let k = 1; k < n; k++) {
    let runningMin = Infinity;
    let runningArg = -1;
    for (let j = 0; j < pauses.length; j++) {
      if (j > 0 && best[k - 1][j - 1] < runningMin) {
        runningMin = best[k - 1][j - 1];
        runningArg = j - 1;
      }
      if (runningArg >= 0) {
        best[k][j] = runningMin + cost(k, pauses[j]);
        from[k][j] = runningArg;
      }
    }
  }
  let j = -1;
  let lowest = Infinity;
  best[n - 1].forEach((value, index) => {
    if (value < lowest) {
      lowest = value;
      j = index;
    }
  });
  if (j < 0 || !Number.isFinite(lowest)) return null;
  const chosen = [];
  for (let k = n - 1; k >= 0; k--) {
    chosen.unshift(pauses[j]);
    j = from[k][j];
  }
  return chosen.map((p) => (p.start + p.end) / 2);
}

/** Rough check that a recording is this text read aloud (not cut off, not rambling on). */
export function plausibleLength(text, seconds) {
  const expected = String(text).split(/\s+/).filter(Boolean).length / 2.3; // words per second when speaking briskly
  return seconds >= expected * 0.5 && seconds <= expected * 1.8 + 1.5;
}

/**
 * What is sent to Google: direction notes, then the script with one paragraph
 * per scene. (Notes given in front of a short line were sometimes read aloud;
 * in this layout they are not.)
 */
export function narrationPrompt(texts, notes) {
  return `### DIRECTOR'S NOTES\n${notes}\n\n### TRANSCRIPT\n${texts.join('\n\n')}`;
}

/** Cuts one recording into pieces at the given times (seconds). */
export function splitAt(samples, sampleRate, cuts) {
  const bounds = [0, ...cuts.map((t) => Math.round(t * sampleRate)), samples.length];
  return bounds.slice(0, -1).map((from, i) => samples.slice(from, bounds[i + 1]));
}

const badOutput = (message) => new ProviderError(message, {kind: 'bad-output'});

/**
 * The whole narration from Google in ONE request (the free tier allows only
 * about 10 a day per model), cut into scenes where each scene's first word is
 * heard. Tries each model in turn; a model whose daily quota is spent is skipped
 * for the rest of the run. Returns one {samples, sampleRate} per scene.
 */
async function geminiScenes(texts, voice, log, state) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new ProviderError('GEMINI_API_KEY is not set', {kind: 'auth'});
  const sleepImpl = state.sleepImpl ?? sleep;
  const transcribe = state.transcribeImpl ?? (async (...args) => (await import('./align.mjs')).transcribeWords(...args));
  const g = {...DEFAULT_GEMINI_VOICE, ...(voice.gemini ?? {})};
  const body = {
    contents: [{parts: [{text: narrationPrompt(texts, g.style)}]}],
    generationConfig: {
      responseModalities: ['AUDIO'],
      speechConfig: {languageCode: g.languageCode, voiceConfig: {prebuiltVoiceConfig: {voiceName: g.voice}}},
    },
  };
  const {cutsFromWords, wordsOf} = await import('./align.mjs');
  const scriptWords = texts.flatMap(wordsOf).length;

  let lastError = null;
  for (const model of g.models) {
    if (state.spent.has(model)) continue;
    let bad = 0;
    for (let attempt = 1; attempt <= 4; attempt++) {
      try {
        const json = await postJson(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
          {'x-goog-api-key': key},
          body,
          `Google voice ${model}`,
          180_000,
        );
        state.used.set(model, (state.used.get(model) ?? 0) + 1);
        const audio = geminiAudio(json);
        if (!audio) throw badOutput(`Google voice ${model} returned no audio`);
        const seconds = audio.samples.length / audio.sampleRate;
        if (!plausibleLength(texts.join(' '), seconds)) throw badOutput(`Google voice ${model} returned ${seconds.toFixed(0)}s of audio, the wrong length`);

        let cuts;
        let note;
        let samples = audio.samples;
        try {
          const heard = await transcribe(audio.samples, audio.sampleRate, {log});
          const found = cutsFromWords(texts, heard, audio.samples, audio.sampleRate);
          if (!found || found.matched < 0.75) throw badOutput(`could not find where each scene starts in Google's recording`);
          // The voice sometimes reads its instructions aloud. Before or after the
          // script they are cut off; inside it, or far too many, the take is redone.
          const {lead, tail, inside} = found.extra;
          if (inside >= 4) throw badOutput(`Google voice ${model} said ${inside} words that are not in the script, in the middle of it`);
          if (heard.length - lead - tail > scriptWords * 1.2 + 6) throw badOutput(`Google voice ${model} said more than the script`);
          if (lead) log(`  cut ${lead} words read before the script: "${found.leadText.slice(0, 160)}"`);
          if (tail) log(`  cut ${tail} words read after the script: "${found.tailText.slice(0, 160)}"`);
          samples = samples.slice(Math.round(found.start * audio.sampleRate), Math.round(found.end * audio.sampleRate));
          cuts = found.cuts.map((t) => t - found.start);
          note = `${Math.round(found.matched * 100)}% of words recognised`;
        } catch (error) {
          if (error instanceof ProviderError) throw error;
          // Speech recognition itself failed (e.g. no download): fall back to the pauses.
          log(`  speech recognition failed (${error.message}); cutting at the pauses instead`);
          cuts = sceneCuts(audio.samples, audio.sampleRate, texts);
          if (!cuts) throw badOutput(`could not find where each scene starts in Google's recording`);
          note = 'cut at the pauses';
        }
        log(`  Google voice ${model} (${g.voice}): ${(samples.length / audio.sampleRate).toFixed(1)}s, ${note}`);
        return splitAt(samples, audio.sampleRate, cuts).map((piece) => ({samples: piece, sampleRate: audio.sampleRate}));
      } catch (error) {
        lastError = error;
        const daily = error.daily || /per.?day|daily|PerDay/i.test(error.message);
        if (error.kind === 'auth' || error.kind === 'bad-request' || (error.kind === 'quota' && daily)) {
          state.spent.add(model);
          log(`  ${model}: ${error.kind === 'quota' ? 'free daily limit reached' : error.message}; trying the next one`);
          break;
        }
        if (error.kind === 'bad-output') {
          log(`  ${error.message}; ${++bad < 2 ? 'asking again' : 'trying the next one'}`);
          if (bad >= 2) break;
          continue;
        }
        if (attempt === 4) break;
        // Per-minute limit or a busy model: wait and try the same model again.
        const wait = error.kind === 'quota' ? Math.min(Math.max(error.retryAfterMs || 20_000, 5_000), 65_000) : 8_000 * attempt;
        log(`  ${error.message}; waiting ${Math.round(wait / 1000)}s`);
        await sleepImpl(wait);
      }
    }
  }
  throw lastError ?? new ProviderError('no Google voice model is available', {kind: 'unavailable'});
}

/** Windows' built-in voice. Robotic, but needs no download. */
function sapiLine(text, speed) {
  if (process.platform !== 'win32') throw new Error('The "sapi" voice engine only exists on Windows.');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trendshorts-'));
  const textFile = path.join(dir, 'line.txt');
  const outFile = path.join(dir, 'line.wav');
  fs.writeFileSync(textFile, text, 'utf8');
  // Fixed script; the text and paths travel in environment variables, so nothing needs quoting.
  const script =
    'Add-Type -AssemblyName System.Speech; ' +
    '$s = New-Object System.Speech.Synthesis.SpeechSynthesizer; ' +
    '$s.Rate = [int]$env:TS_RATE; $s.SetOutputToWaveFile($env:TS_OUT); ' +
    '$s.Speak([IO.File]::ReadAllText($env:TS_TEXT)); $s.Dispose()';
  const rate = Math.max(-10, Math.min(10, Math.round((speed - 1) * 10)));
  return new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      env: {...process.env, TS_TEXT: textFile, TS_OUT: outFile, TS_RATE: String(rate)},
      stdio: ['ignore', 'ignore', 'pipe'],
      windowsHide: true,
    });
    let err = '';
    child.stderr.on('data', (chunk) => (err += chunk));
    child.on('error', reject);
    child.on('close', (code) => {
      try {
        if (code !== 0) throw new Error(`Windows speech failed: ${err.trim()}`);
        resolve(decodeWav(fs.readFileSync(outFile)));
      } catch (error) {
        reject(error);
      } finally {
        fs.rmSync(dir, {recursive: true, force: true});
      }
    });
  });
}

async function speakLine(engine, text, voice, speed, log) {
  if (engine === 'sapi') return sapiLine(text, speed);
  return kokoroLine(text, voice, speed, log);
}

function toLine(text, samples, sampleRate) {
  const bounds = speechBounds(samples, sampleRate);
  return {text, samples, sampleRate, duration: samples.length / sampleRate, speechStart: bounds.start, speechEnd: bounds.end};
}

async function speakAll(engine, episode, voice, speed, log, state) {
  // Google speaks the whole narration at once; the other engines one scene at a time.
  const texts = episode.scenes.map((scene) => scene.say);
  const recorded = engine === 'gemini' ? await (state.narrateImpl ?? geminiScenes)(texts, voice, log, state) : null;
  const lines = [];
  for (const [i, scene] of episode.scenes.entries()) {
    const spoken = recorded ? recorded[i] : await (state.speakImpl ?? speakLine)(engine, scene.say, voice, speed, log, state);
    const samples = fadeEdges(trimSilence(spoken.samples, spoken.sampleRate), spoken.sampleRate);
    lines.push(toLine(scene.say, samples, spoken.sampleRate));
    log(`  scene ${i + 1}/${episode.scenes.length}: ${lines[i].duration.toFixed(1)}s`);
  }
  return lines;
}

/** The same lines, sped up by `factor` without changing the pitch. */
function stretchLines(lines, factor) {
  return lines.map((line) => toLine(line.text, fadeEdges(timeStretch(line.samples, line.sampleRate, factor), line.sampleRate), line.sampleRate));
}

/**
 * Writes <dir>/assets/audio.wav and <dir>/timeline.json.
 * If the narration runs past script.maxSeconds it is made slightly faster:
 * Kokoro speaks it again faster; Google's audio is sped up without changing the pitch.
 * `speakImpl`, `narrateImpl`, `transcribeImpl` and `sleepImpl` are for tests.
 */
export async function synthesizeEpisode(episode, config, dir, log = () => {}, {speakImpl, narrateImpl, transcribeImpl, sleepImpl} = {}) {
  const voice = config.voice;
  const gap = voice.lineGapSeconds;
  const options = {gap, lead: LEAD_SECONDS, tail: TAIL_SECONDS};
  let engine = ['gemini', 'sapi'].includes(voice.engine) ? voice.engine : 'kokoro';
  let speed = voice.speed ?? 1;
  const state = {spent: new Set(), used: new Map(), speakImpl, narrateImpl, transcribeImpl, sleepImpl};

  let lines;
  if (engine === 'gemini') {
    try {
      lines = await speakAll('gemini', episode, voice, speed, log, state);
      if (speed !== 1) lines = stretchLines(lines, speed);
    } catch (error) {
      // One voice for the whole Short: start again with Kokoro rather than mix voices.
      log(`  Google voice unavailable (${error.message}); using the Kokoro voice "${voice.voice}" for this Short.`);
      engine = 'kokoro';
    }
  }
  if (!lines) {
    try {
      lines = await speakAll(engine, episode, voice, speed, log, state);
    } catch (error) {
      if (engine !== 'kokoro' || process.platform !== 'win32') throw error;
      log(`  Kokoro voice failed (${error.message}); falling back to the Windows voice.`);
      engine = 'sapi';
      lines = await speakAll(engine, episode, voice, speed, log, state);
    }
  }

  let timeline = buildTimeline(lines, options);
  const limit = config.script.maxSeconds;
  if (timeline.totalSeconds > limit && speed < MAX_SPEED) {
    if (engine === 'gemini') {
      // Only the speech gets faster; the pauses around it stay the same length.
      const speech = lines.reduce((sum, line) => sum + line.duration, 0);
      const factor = Math.min(MAX_SPEED / speed, (speech / Math.max(1, speech - (timeline.totalSeconds - limit))) * 1.01);
      speed *= factor;
      log(`  ${timeline.totalSeconds.toFixed(1)}s is over the ${limit}s limit; speeding the voice up to ${speed.toFixed(2)}x`);
      lines = stretchLines(lines, factor);
    } else {
      speed = Math.min(MAX_SPEED, speed * (timeline.totalSeconds / limit) * 1.02);
      log(`  ${timeline.totalSeconds.toFixed(1)}s is over the ${limit}s limit; speaking again at ${speed.toFixed(2)}x`);
      lines = await speakAll(engine, episode, voice, speed, log, state);
    }
    timeline = buildTimeline(lines, options);
  }
  if (state.used.size) log(`  voice: Google ${[...state.used].map(([model, n]) => `${model} x${n}`).join(', ')} (free tier, $0)`);

  const rate = lines[0].sampleRate;
  const parts = [silence(LEAD_SECONDS, rate)];
  lines.forEach((line, i) => {
    parts.push(line.samples);
    parts.push(silence(i === lines.length - 1 ? TAIL_SECONDS : gap, rate));
  });

  const assets = path.join(dir, 'assets');
  fs.mkdirSync(assets, {recursive: true});
  const audioPath = path.join(assets, 'audio.wav');
  fs.writeFileSync(audioPath, encodeWav(concatSamples(parts), rate));
  fs.writeFileSync(path.join(dir, 'timeline.json'), JSON.stringify(timeline, null, 1));

  const name = engine === 'gemini' ? {...DEFAULT_GEMINI_VOICE, ...(voice.gemini ?? {})}.voice : engine === 'kokoro' ? voice.voice : 'Windows';
  return {audioPath, timeline, engine, name, speed, overLimit: timeline.totalSeconds > limit};
}
