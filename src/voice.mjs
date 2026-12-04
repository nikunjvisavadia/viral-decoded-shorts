// Narration. Each scene is spoken separately so we know exactly how long it
// lasts, which is what lets captions and visuals stay in sync with the voice.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {concatSamples, decodeWav, encodeWav, fadeEdges, silence, speechBounds, trimSilence} from './wav.mjs';
import {buildTimeline} from './timeline.mjs';

const LEAD_SECONDS = 0.3;
const TAIL_SECONDS = 0.7;
const MAX_SPEED = 1.25;

let kokoro = null;

/** Kokoro: a free, open (Apache-2.0) neural voice that runs on this computer. */
async function kokoroLine(text, voice, speed, log) {
  if (!kokoro) {
    kokoro = (async () => {
      const {KokoroTTS} = await import('kokoro-js');
      log(`  loading voice model ${voice.model} (downloads about 90 MB the first time)...`);
      return KokoroTTS.from_pretrained(voice.model, {dtype: voice.dtype, device: 'cpu'});
    })();
  }
  const tts = await kokoro;
  const audio = await tts.generate(text, {voice: voice.voice, speed});
  return {samples: Float32Array.from(audio.audio), sampleRate: audio.sampling_rate};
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
  return engine === 'sapi' ? sapiLine(text, speed) : kokoroLine(text, voice, speed, log);
}

async function speakAll(engine, episode, voice, speed, log) {
  const lines = [];
  for (const [i, scene] of episode.scenes.entries()) {
    const spoken = await speakLine(engine, scene.say, voice, speed, log);
    const samples = fadeEdges(trimSilence(spoken.samples, spoken.sampleRate), spoken.sampleRate);
    const bounds = speechBounds(samples, spoken.sampleRate);
    lines.push({
      text: scene.say,
      samples,
      sampleRate: spoken.sampleRate,
      duration: samples.length / spoken.sampleRate,
      speechStart: bounds.start,
      speechEnd: bounds.end,
    });
    log(`  scene ${i + 1}/${episode.scenes.length}: ${lines[i].duration.toFixed(1)}s`);
  }
  return lines;
}

/**
 * Writes <dir>/assets/audio.wav and <dir>/timeline.json.
 * If the narration runs past script.maxSeconds it is spoken again slightly faster.
 */
export async function synthesizeEpisode(episode, config, dir, log = () => {}) {
  const voice = config.voice;
  const gap = voice.lineGapSeconds;
  const options = {gap, lead: LEAD_SECONDS, tail: TAIL_SECONDS};
  let engine = voice.engine === 'sapi' ? 'sapi' : 'kokoro';
  let speed = voice.speed;

  let lines;
  try {
    lines = await speakAll(engine, episode, voice, speed, log);
  } catch (error) {
    if (engine !== 'kokoro' || process.platform !== 'win32') throw error;
    log(`  Kokoro voice failed (${error.message}); falling back to the Windows voice.`);
    engine = 'sapi';
    lines = await speakAll(engine, episode, voice, speed, log);
  }

  let timeline = buildTimeline(lines, options);
  const limit = config.script.maxSeconds;
  if (timeline.totalSeconds > limit && speed < MAX_SPEED) {
    speed = Math.min(MAX_SPEED, speed * (timeline.totalSeconds / limit) * 1.02);
    log(`  ${timeline.totalSeconds.toFixed(1)}s is over the ${limit}s limit; speaking again at ${speed.toFixed(2)}x`);
    lines = await speakAll(engine, episode, voice, speed, log);
    timeline = buildTimeline(lines, options);
  }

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

  return {audioPath, timeline, engine, speed, overLimit: timeline.totalSeconds > limit};
}
