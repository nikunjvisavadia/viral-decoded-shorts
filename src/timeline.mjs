// Turns per-line audio lengths into scene and caption timings.
// Pure functions with no Node imports: the video bundle imports this file too.

export function splitWords(text) {
  return String(text).trim().split(/\s+/).filter(Boolean);
}

export function countWords(text) {
  return splitWords(text).length;
}

/** Rough speaking time when no audio exists yet (preview and length checks). */
export function estimateSeconds(text, wordsPerMinute = 160) {
  return Math.max(0.8, (countWords(text) * 60) / wordsPerMinute);
}

// A word's share of its line. Digits take longer to say than they look, and
// punctuation is followed by a short pause.
function wordWeight(word) {
  const letters = word.replace(/[^\p{L}\p{N}]/gu, '').length;
  const digits = (word.match(/\p{N}/gu) ?? []).length;
  let weight = Math.max(1, letters) + digits * 1.5;
  if (/[.,!?;:]$/.test(word)) weight += 1.5;
  return weight;
}

/** Spreads a line's words across the time its speech occupies. */
export function timeWords(text, start, end) {
  const words = splitWords(text);
  const weights = words.map(wordWeight);
  const total = weights.reduce((a, b) => a + b, 0) || 1;
  const span = Math.max(0, end - start);
  let cursor = start;
  return words.map((word, i) => {
    const length = (span * weights[i]) / total;
    const timed = {text: word, start: cursor, end: cursor + length};
    cursor += length;
    return timed;
  });
}

/** Groups timed words into short on-screen caption chunks. */
export function chunkCaptions(words, {maxWords = 4, maxChars = 20} = {}) {
  const chunks = [];
  let current = [];
  const flush = () => {
    if (!current.length) return;
    chunks.push({start: current[0].start, end: current[current.length - 1].end, words: current});
    current = [];
  };
  for (const word of words) {
    const chars = current.reduce((n, w) => n + w.text.length + 1, 0) + word.text.length;
    if (current.length && (current.length >= maxWords || chars > maxChars)) flush();
    current.push(word);
    if (/[.!?]$/.test(word.text) || (/[,;:]$/.test(word.text) && current.length >= 2)) flush();
  }
  flush();
  return chunks;
}

/**
 * lines: [{text, duration, speechStart?, speechEnd?}] in seconds, one per scene.
 * The audio track must be laid out the same way: lead silence, then each line
 * followed by `gap` silence, then `tail` silence after the last line.
 */
export function buildTimeline(lines, {gap = 0.2, lead = 0.3, tail = 0.7} = {}) {
  const scenes = [];
  const captions = [];
  let cursor = lead;
  lines.forEach((line, index) => {
    const audioStart = cursor;
    const speechStart = audioStart + (line.speechStart ?? 0);
    const speechEnd = audioStart + (line.speechEnd ?? line.duration);
    const words = timeWords(line.text, speechStart, speechEnd);
    captions.push(...chunkCaptions(words));
    scenes.push({index, audioStart, speechStart, speechEnd, words});
    cursor = audioStart + line.duration + gap;
  });
  const totalSeconds = Math.max(1, cursor - gap + tail);

  // Each scene stays on screen until the next one's narration begins.
  scenes.forEach((scene, i) => {
    scene.start = i === 0 ? 0 : scene.audioStart - gap / 2;
    scene.end = i === scenes.length - 1 ? totalSeconds : scenes[i + 1].audioStart - gap / 2;
  });

  // Hold each caption briefly so it does not flicker off between chunks.
  captions.forEach((caption, i) => {
    const next = captions[i + 1];
    caption.end = next ? Math.min(next.start, caption.end + 0.35) : Math.min(totalSeconds, caption.end + 0.35);
  });

  return {totalSeconds, scenes, captions};
}

/** Timeline guessed from word counts, for previews before the voice exists. */
export function estimateTimeline(episode, options) {
  const lines = episode.scenes.map((scene) => ({text: scene.say, duration: estimateSeconds(scene.say)}));
  return buildTimeline(lines, options);
}
