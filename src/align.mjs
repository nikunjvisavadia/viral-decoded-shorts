// Finds where each scene starts inside one recording of the whole narration.
// Whisper (a free speech-recognition model that runs on this computer) says when
// each word is heard; those words are matched to the script's words, so each
// scene can be cut just before its first word.

import {findQuietest} from './wav.mjs';

const WHISPER_MODEL = 'onnx-community/whisper-base.en_timestamped';
let whisper = null;

/** Linear resampling, e.g. 24 kHz speech to the 16 kHz Whisper needs. */
export function resample(samples, from, to) {
  if (from === to) return samples;
  const ratio = from / to;
  const out = new Float32Array(Math.floor(samples.length / ratio));
  for (let i = 0; i < out.length; i++) {
    const x = i * ratio;
    const a = Math.floor(x);
    const b = Math.min(a + 1, samples.length - 1);
    out[i] = samples[a] + (samples[b] - samples[a]) * (x - a);
  }
  return out;
}

/**
 * Splits audio longer than Whisper's 30-second window into pieces, each cut at
 * the quietest moment between 15 and 26 seconds into the piece. Returns
 * [{start, end}] in seconds.
 */
export function pieces(samples, sampleRate, {min = 15, max = 26} = {}) {
  const total = samples.length / sampleRate;
  const out = [];
  let start = 0;
  while (total - start > max + 2) {
    const cut = findQuietest(samples, sampleRate, start + min, start + max);
    out.push({start, end: cut});
    start = cut;
  }
  out.push({start, end: total});
  return out;
}

/** Words heard in the audio: [{text, start, end}] in seconds. */
export async function transcribeWords(samples, sampleRate, {log = () => {}, model = WHISPER_MODEL} = {}) {
  if (!whisper) {
    whisper = (async () => {
      const {pipeline} = await import('@huggingface/transformers');
      log(`  loading speech recognition ${model} (downloads about 80 MB the first time)...`);
      return pipeline('automatic-speech-recognition', model, {dtype: 'q8', device: 'cpu'});
    })();
  }
  const asr = await whisper;
  // Whisper's own handling of audio over 30 s can lose words or their times, so
  // each piece is transcribed on its own.
  const words = [];
  for (const piece of pieces(samples, sampleRate)) {
    const part = samples.subarray(Math.floor(piece.start * sampleRate), Math.floor(piece.end * sampleRate));
    const out = await asr(resample(part, sampleRate, 16000), {return_timestamps: 'word'});
    for (const c of out.chunks ?? []) {
      const text = String(c.text).trim();
      const start = Number(c.timestamp?.[0]);
      const end = Number(c.timestamp?.[1]);
      if (text && Number.isFinite(start)) words.push({text, start: piece.start + start, end: piece.start + (Number.isFinite(end) ? end : start)});
    }
  }
  return words;
}

export const normalizeWord = (word) => String(word).toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

export function wordsOf(text) {
  return String(text).split(/\s+/).map(normalizeWord).filter(Boolean);
}

function editDistance(a, b) {
  const row = Array.from({length: b.length + 1}, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let previous = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const kept = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, previous + (a[i - 1] === b[j - 1] ? 0 : 1));
      previous = kept;
    }
  }
  return row[b.length];
}

/** 1 for the same word, down to 0; names a recogniser misspells ("Shraddak" for "Shraddha") still score well. */
export function wordSimilarity(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  return 1 - editDistance(a, b) / Math.max(a.length, b.length);
}

/**
 * Lines up the script's words with the heard words (like a diff). Returns, for
 * each script word, the index of the heard word it matches, or -1.
 */
export function alignWords(scriptWords, heardWords) {
  const n = scriptWords.length;
  const m = heardWords.length;
  const SKIP = -0.4;
  const score = Array.from({length: n + 1}, () => new Float64Array(m + 1));
  const move = Array.from({length: n + 1}, () => new Uint8Array(m + 1)); // 1 match, 2 skip script, 3 skip heard
  for (let i = 1; i <= n; i++) (score[i][0] = i * SKIP), (move[i][0] = 2);
  for (let j = 1; j <= m; j++) (score[0][j] = j * SKIP), (move[0][j] = 3);
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      const sim = wordSimilarity(scriptWords[i - 1], heardWords[j - 1]);
      const options = [
        [sim >= 0.5 ? score[i - 1][j - 1] + sim : -Infinity, 1],
        [score[i - 1][j] + SKIP, 2],
        [score[i][j - 1] + SKIP, 3],
      ];
      const [value, how] = options.reduce((best, option) => (option[0] > best[0] ? option : best));
      score[i][j] = value;
      move[i][j] = how;
    }
  }
  const match = new Array(n).fill(-1);
  for (let i = n, j = m; i > 0 || j > 0; ) {
    const how = move[i][j];
    if (how === 1) {
      match[i - 1] = j - 1;
      i--;
      j--;
    } else if (how === 2) i--;
    else j--;
  }
  return match;
}

/**
 * Heard words that are not in the script, from an alignment: `lead` words
 * before the script's first word, `tail` words after its last, and `inside`,
 * the longest run of extra words in between. Script words that were not
 * recognised are allowed for: only words beyond them count as extra.
 */
export function extraWords(match, heardCount) {
  const pairs = match.map((j, i) => [i, j]).filter(([, j]) => j >= 0);
  if (!pairs.length) return {lead: 0, tail: 0, inside: 0};
  const [i0, j0] = pairs[0];
  const [i1, j1] = pairs.at(-1);
  let inside = 0;
  for (let k = 1; k < pairs.length; k++) {
    inside = Math.max(inside, pairs[k][1] - pairs[k - 1][1] - (pairs[k][0] - pairs[k - 1][0]));
  }
  return {
    lead: Math.max(0, j0 - i0),
    tail: Math.max(0, heardCount - 1 - j1 - (match.length - 1 - i1)),
    inside,
  };
}

/**
 * Cut times (seconds) between scenes, from heard words. Each cut sits in the
 * quietest moment between the last heard word of one scene and the first of the
 * next. Returns null when a scene could not be located, otherwise
 * {cuts, matched, start, end, extra, leadText, tailText}: matched is the share
 * of script words found; start and end (seconds) leave out words heard before
 * the script's first word or after its last (a voice AI sometimes reads its
 * instructions aloud), cutting in the quietest moment next to them.
 */
export function cutsFromWords(texts, heard, samples, sampleRate) {
  const perScene = texts.map(wordsOf);
  const scriptWords = perScene.flat();
  const match = alignWords(scriptWords, heard.map((w) => normalizeWord(w.text)));
  const matched = match.filter((j) => j >= 0).length / Math.max(1, scriptWords.length);
  const cuts = [];
  let offset = 0;
  for (let s = 0; s < perScene.length - 1; s++) {
    const end = offset + perScene[s].length; // first word of the next scene
    // Last heard word of this scene, first heard word of the next.
    let last = -1;
    for (let i = end - 1; i >= offset && last < 0; i--) last = match[i];
    let first = -1;
    for (let i = end; i < end + perScene[s + 1].length && first < 0; i++) first = match[i];
    if (last < 0 || first < 0 || first <= last) return null;
    const from = heard[last].end ?? heard[last].start;
    const to = heard[first].start;
    const cut = to > from ? findQuietest(samples, sampleRate, from, to) : (from + to) / 2;
    if (cuts.length && cut <= cuts.at(-1)) return null;
    cuts.push(cut);
    offset = end;
  }

  const between = (a, b) => {
    const from = heard[a].end ?? heard[a].start;
    const to = heard[b].start;
    return to > from ? findQuietest(samples, sampleRate, from, to) : (from + to) / 2;
  };
  const extra = extraWords(match, heard.length);
  const start = extra.lead ? between(extra.lead - 1, extra.lead) : 0;
  const end = extra.tail ? between(heard.length - 1 - extra.tail, heard.length - extra.tail) : samples.length / sampleRate;
  if (start >= (cuts[0] ?? end) || end <= (cuts.at(-1) ?? start)) return null;
  const text = (words) => words.map((w) => w.text.trim()).join(' ');
  return {
    cuts,
    matched,
    start,
    end,
    extra,
    leadText: text(heard.slice(0, extra.lead)),
    tailText: text(heard.slice(heard.length - extra.tail)),
  };
}
