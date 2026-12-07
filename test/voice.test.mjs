import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';

process.env.TRENDSHORTS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'trendshorts-voice-'));
const {DEFAULTS, merge} = await import('../src/config.mjs');
const {geminiAudio, narrationPrompt, plausibleLength, splitAt, synthesizeEpisode} = await import('../src/voice.mjs');
const {alignWords, cutsFromWords, extraWords, pieces, wordSimilarity} = await import('../src/align.mjs');
const {concatSamples, encodeWav, timeStretch} = await import('../src/wav.mjs');

const RATE = 24000;
const tone = (seconds) => Float32Array.from({length: Math.round(seconds * RATE)}, (_, i) => 0.3 * Math.sin((2 * Math.PI * 220 * i) / RATE));
const quiet = (seconds) => new Float32Array(Math.round(seconds * RATE));
const episode = {scenes: [{say: 'one two three four five'}, {say: 'six seven eight nine ten'}, {say: 'eleven twelve thirteen fourteen fifteen'}]};
const texts = episode.scenes.map((s) => s.say);
const config = (extra = {}) => merge(DEFAULTS, {voice: {engine: 'gemini'}, script: {maxSeconds: 58}, ...extra});
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'trendshorts-ep-'));
const noSleep = async () => {};

/** Heard words spread evenly over `seconds`, as speech recognition would report them. */
const heardEvenly = (words, seconds) => words.map((text, i) => ({text, start: (i * seconds) / words.length, end: ((i + 0.8) * seconds) / words.length}));

test('Google audio is read whether it comes as a WAV file or as raw PCM', () => {
  const wav = encodeWav(tone(1), RATE).toString('base64');
  const a = geminiAudio({candidates: [{content: {parts: [{inlineData: {mimeType: 'audio/wav', data: wav}}]}}]});
  assert.equal(a.sampleRate, RATE);
  assert.equal(a.samples.length, RATE);
  const pcm = Buffer.alloc(RATE * 2); // 1 s of silence at 24 kHz
  const b = geminiAudio({candidates: [{content: {parts: [{inlineData: {mimeType: 'audio/L16;codec=pcm;rate=24000', data: pcm.toString('base64')}}]}}]});
  assert.equal(b.samples.length, RATE);
  assert.equal(geminiAudio({candidates: [{content: {parts: [{text: 'sorry'}]}}]}), null);
});

test('the script goes to Google as a transcript after the direction notes, one paragraph per scene', () => {
  assert.equal(narrationPrompt(['A b.', 'C d.'], 'Indian accent.'), "### DIRECTOR'S NOTES\nIndian accent.\n\n### TRANSCRIPT\nA b.\n\nC d.");
});

test('audio far too short or too long for its text is rejected', () => {
  const text = 'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty twentyone twentytwo twentythree'; // ~10 s
  assert.ok(plausibleLength(text, 9));
  assert.ok(!plausibleLength(text, 3));
  assert.ok(!plausibleLength(text, 25));
});

test('words are matched even when the recogniser misspells names', () => {
  assert.ok(wordSimilarity('shraddha', 'shraddak') >= 0.5);
  assert.deepEqual(alignWords(['shraddha', 'kapoors', 'new', 'film'], ['shraddak', 'hepors', 'new', 'film']), [0, 1, 2, 3]);
  assert.ok(wordSimilarity('film', 'cricket') < 0.5);
  // An extra heard word is skipped; a missing one is -1.
  assert.deepEqual(alignWords(['a', 'big', 'win'], ['a', 'um', 'big', 'win']), [0, 2, 3]);
  assert.deepEqual(alignWords(['a', 'big', 'win'], ['a', 'win']), [0, -1, 1]);
});

test('scenes are cut in the silence before each scene\'s first word', () => {
  // scene 1: 0-2 s, pause, scene 2: 2.5-4.5 s, pause, scene 3: 5-7 s
  const samples = concatSamples([tone(2), quiet(0.5), tone(2), quiet(0.5), tone(2)]);
  const words = texts.flatMap((t) => t.split(' '));
  const at = [0, 0.4, 0.8, 1.2, 1.6, 2.5, 2.9, 3.3, 3.7, 4.1, 5, 5.4, 5.8, 6.2, 6.6];
  const heard = words.map((text, i) => ({text, start: at[i], end: at[i] + 0.35}));
  const {cuts, matched} = cutsFromWords(texts, heard, samples, RATE);
  assert.equal(matched, 1);
  assert.equal(cuts.length, 2);
  assert.ok(cuts[0] > 2 && cuts[0] < 2.5, `cut 1 at ${cuts[0]}`);
  assert.ok(cuts[1] > 4.5 && cuts[1] < 5, `cut 2 at ${cuts[1]}`);
  assert.deepEqual(splitAt(samples, RATE, cuts).map((p) => p.length).reduce((a, b) => a + b), samples.length);
});

test('a scene that cannot be found makes the cut fail', () => {
  const heard = heardEvenly(['one', 'two', 'three', 'four', 'five'], 3); // scenes 2 and 3 never heard
  assert.equal(cutsFromWords(texts, heard, tone(3), RATE), null);
});

test('long recordings are transcribed in pieces under 30 seconds', () => {
  const samples = concatSamples([tone(18), quiet(0.3), tone(18), quiet(0.3), tone(18)]);
  const parts = pieces(samples, RATE);
  assert.ok(parts.length >= 2);
  assert.ok(parts.every((p) => p.end - p.start <= 28));
  assert.equal(parts[0].start, 0);
  assert.ok(Math.abs(parts.at(-1).end - samples.length / RATE) < 1e-9);
});

test('the Google voice records the whole narration once; the result names the voice', async () => {
  let requests = 0;
  const narrateImpl = async (lines) => {
    requests++;
    return lines.map(() => ({samples: tone(2), sampleRate: RATE}));
  };
  const result = await synthesizeEpisode(episode, config(), tmp(), () => {}, {narrateImpl});
  assert.equal(requests, 1);
  assert.equal(result.engine, 'gemini');
  assert.equal(result.name, 'Kore');
  assert.equal(result.timeline.scenes.length, 3);
});

test('if Google fails, the whole Short is spoken by Kokoro (never a mix of voices)', async () => {
  const calls = [];
  const narrateImpl = async () => {
    throw new Error('free daily limit reached');
  };
  const speakImpl = async (engine) => {
    calls.push(engine);
    return {samples: tone(2), sampleRate: RATE};
  };
  const result = await synthesizeEpisode(episode, config(), tmp(), () => {}, {narrateImpl, speakImpl});
  assert.deepEqual(calls, ['kokoro', 'kokoro', 'kokoro']);
  assert.equal(result.engine, 'kokoro');
  assert.equal(result.name, 'hf_alpha');
});

test('a Google narration over the time limit is sped up without asking Google again', async () => {
  let requests = 0;
  const narrateImpl = async (lines) => {
    requests++;
    return lines.map(() => ({samples: tone(4), sampleRate: RATE}));
  };
  // 3 x 4 s of speech + 1.4 s of pauses = 13.4 s, against a 12 s limit.
  const result = await synthesizeEpisode(episode, config({script: {maxSeconds: 12}}), tmp(), () => {}, {narrateImpl});
  assert.equal(requests, 1);
  assert.ok(result.speed > 1.1 && result.speed < 1.2, `speed ${result.speed}`);
  assert.ok(result.timeline.totalSeconds <= 12.05, `total ${result.timeline.totalSeconds}`);
});

/** Runs synthesizeEpisode against a fake Google; `respond(model, n)` returns [status, body]. */
async function withFakeGoogle(respond, transcribeImpl) {
  process.env.GEMINI_API_KEY = 'test-key';
  const original = globalThis.fetch;
  const asked = [];
  globalThis.fetch = async (url) => {
    const model = /models\/([^:]+):/.exec(url)[1];
    asked.push(model);
    const [status, body] = respond(model, asked.filter((m) => m === model).length);
    return {ok: status === 200, status, headers: new Headers(), text: async () => JSON.stringify(body)};
  };
  try {
    const result = await synthesizeEpisode(episode, config(), tmp(), () => {}, {sleepImpl: noSleep, transcribeImpl});
    return {result, asked};
  } finally {
    globalThis.fetch = original;
    delete process.env.GEMINI_API_KEY;
  }
}

const recording = encodeWav(concatSamples([tone(2), quiet(0.5), tone(2), quiet(0.5), tone(2)]), RATE).toString('base64');
const audioReply = [200, {candidates: [{content: {parts: [{inlineData: {mimeType: 'audio/wav', data: recording}}]}}]}];
const scriptHeard = async () => heardEvenly(texts.flatMap((t) => t.split(' ')), 7);

test('Google models: a spent daily quota moves to the next model; a per-minute limit is waited out', async () => {
  // Google's real message is long; the part saying it is a daily limit comes after what gets logged.
  const perDay = [429, {error: {code: 429, status: 'RESOURCE_EXHAUSTED', message: 'You exceeded your current quota. ' + 'x'.repeat(320) + ' GenerateRequestsPerDayPerProjectPerModel-FreeTier'}}];
  const perMinute = [429, {error: {code: 429, status: 'RESOURCE_EXHAUSTED', message: 'Quota exceeded: requests per minute (PerMinute)'}}];
  const {result, asked} = await withFakeGoogle(
    (model, n) => (model === 'gemini-3.8-flash-tts' ? perDay : n === 1 ? perMinute : audioReply),
    scriptHeard,
  );
  assert.equal(result.engine, 'gemini');
  assert.deepEqual(asked, ['gemini-3.8-flash-tts', 'gemini-3.8-flash-lite-tts', 'gemini-3.8-flash-lite-tts']);
});

test('extra heard words are counted before, after and inside the script, allowing for misheard script words', () => {
  const count = (script, heard) => extraWords(alignWords(script, heard), heard.length);
  assert.deepEqual(count(['a', 'big', 'win'], ['read', 'this', 'a', 'big', 'win', 'thanks']), {lead: 2, tail: 1, inside: 0});
  // "one" was misheard as "xx": it belongs to the script, so only two words are extra.
  assert.deepEqual(count(['one', 'two', 'three'], ['notes', 'here', 'xx', 'two', 'three']), {lead: 2, tail: 0, inside: 0});
  assert.deepEqual(count(['a', 'b', 'c'], ['a', 'w', 'x', 'y', 'z', 'b', 'c']), {lead: 0, tail: 0, inside: 4});
  assert.deepEqual(count(['a', 'b', 'c'], ['a', 'b', 'c']), {lead: 0, tail: 0, inside: 0});
});

const NOTES = 'read this like a young indian presenter on a trending news short energetic and upbeat'.split(' ');

test('words read before the script (the notes read aloud) are cut off in the pause before its first word', () => {
  // notes: 0-2 s, pause, scene 1: 2.5-4.5 s, pause, scene 2: 5-7 s, pause, scene 3: 7.5-9.5 s
  const samples = concatSamples([tone(2), quiet(0.5), tone(2), quiet(0.5), tone(2), quiet(0.5), tone(2)]);
  const notes = NOTES.map((text, i) => ({text, start: i * 0.14, end: i * 0.14 + 0.12}));
  const words = texts.flatMap((t) => t.split(' '));
  const heard = [...notes, ...words.map((text, i) => ({text, start: 2.5 + Math.floor(i / 5) * 2.5 + (i % 5) * 0.4, end: 2.5 + Math.floor(i / 5) * 2.5 + (i % 5) * 0.4 + 0.35}))];
  const found = cutsFromWords(texts, heard, samples, RATE);
  assert.equal(found.extra.lead, NOTES.length);
  assert.equal(found.leadText, NOTES.join(' '));
  assert.ok(found.start > 2 && found.start < 2.5, `start ${found.start}`);
  assert.equal(found.end, samples.length / RATE);
  assert.ok(found.cuts[0] > 4.5 && found.cuts[0] < 5 && found.cuts[1] > 7 && found.cuts[1] < 7.5);
});

test('a recording that starts with the notes read aloud is used without them, with no second request', async () => {
  const leaked = encodeWav(concatSamples([tone(2), quiet(0.5), tone(2), quiet(0.5), tone(2), quiet(0.5), tone(2)]), RATE).toString('base64');
  const reply = [200, {candidates: [{content: {parts: [{inlineData: {mimeType: 'audio/wav', data: leaked}}]}}]}];
  const transcribeImpl = async () => [
    ...NOTES.map((text, i) => ({text, start: i * 0.14, end: i * 0.14 + 0.12})),
    ...heardEvenly(texts.flatMap((t) => t.split(' ')), 7).map((w) => ({...w, start: w.start + 2.5, end: w.end + 2.5})),
  ];
  const {result, asked} = await withFakeGoogle(() => reply, transcribeImpl);
  assert.deepEqual(asked, ['gemini-3.8-flash-tts']);
  assert.equal(result.engine, 'gemini');
  // 9.5 s recorded; the 2 s of notes and their pause are gone.
  assert.ok(result.timeline.totalSeconds < 8.5, `total ${result.timeline.totalSeconds}`);
});

test('a recording with extra words inside the script is asked for again', async () => {
  let transcriptions = 0;
  const transcribeImpl = async () => {
    transcriptions++;
    const words = texts.flatMap((t) => t.split(' '));
    return heardEvenly(transcriptions === 1 ? [...words.slice(0, 5), ...NOTES, ...words.slice(5)] : words, 7);
  };
  const {result, asked} = await withFakeGoogle(() => audioReply, transcribeImpl);
  assert.equal(result.engine, 'gemini');
  assert.deepEqual(asked, ['gemini-3.8-flash-tts', 'gemini-3.8-flash-tts']);
});

test('if speech recognition is unavailable, scenes are cut at the pauses instead', async () => {
  const {result} = await withFakeGoogle(() => audioReply, async () => {
    throw new Error('model download failed');
  });
  assert.equal(result.engine, 'gemini');
  assert.equal(result.timeline.scenes.length, 3);
});

test('speeding speech up keeps its pitch', () => {
  const out = timeStretch(tone(2), RATE, 1.2);
  assert.ok(Math.abs(out.length / RATE - 2 / 1.2) < 0.01);
  let crossings = 0;
  for (let i = 1; i < out.length - 500; i++) if (out[i - 1] < 0 && out[i] >= 0) crossings++;
  const hz = crossings / ((out.length - 500) / RATE);
  assert.ok(Math.abs(hz - 220) < 3, `pitch ${hz} Hz`);
});
