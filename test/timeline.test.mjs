import assert from 'node:assert/strict';
import {test} from 'node:test';
import {buildTimeline, chunkCaptions, estimateTimeline, timeWords} from '../src/timeline.mjs';

const lines = [
  {text: 'India landed where no country had landed before.', duration: 3.0, speechStart: 0.04, speechEnd: 2.9},
  {text: 'On 23 August 2023, it touched down.', duration: 2.5, speechStart: 0.04, speechEnd: 2.4},
  {text: 'Follow for more.', duration: 1.2},
];

test('scenes are contiguous and cover the whole video', () => {
  const timeline = buildTimeline(lines, {gap: 0.2, lead: 0.3, tail: 0.7});
  assert.equal(timeline.scenes[0].start, 0);
  for (let i = 1; i < timeline.scenes.length; i++) {
    assert.equal(timeline.scenes[i].start, timeline.scenes[i - 1].end);
  }
  assert.equal(timeline.scenes.at(-1).end, timeline.totalSeconds);
  // lead + durations + gaps between lines + tail
  assert.ok(Math.abs(timeline.totalSeconds - (0.3 + 3.0 + 0.2 + 2.5 + 0.2 + 1.2 + 0.7)) < 1e-9);
});

test('audio offsets match the layout the voice step writes', () => {
  const timeline = buildTimeline(lines, {gap: 0.2, lead: 0.3, tail: 0.7});
  assert.ok(Math.abs(timeline.scenes[0].audioStart - 0.3) < 1e-9);
  assert.ok(Math.abs(timeline.scenes[1].audioStart - 3.5) < 1e-9);
  assert.ok(Math.abs(timeline.scenes[2].audioStart - 6.2) < 1e-9);
});

test('words stay inside the spoken part of their line, in order', () => {
  const timeline = buildTimeline(lines);
  for (const scene of timeline.scenes) {
    assert.ok(scene.words[0].start >= scene.speechStart - 1e-9);
    assert.ok(scene.words.at(-1).end <= scene.speechEnd + 1e-9);
    for (let i = 1; i < scene.words.length; i++) assert.ok(scene.words[i].start >= scene.words[i - 1].start);
  }
});

test('captions never overlap and each holds every word once', () => {
  const timeline = buildTimeline(lines);
  for (let i = 1; i < timeline.captions.length; i++) {
    assert.ok(timeline.captions[i].start >= timeline.captions[i - 1].end - 1e-9);
  }
  const captionWords = timeline.captions.flatMap((c) => c.words.map((w) => w.text));
  assert.deepEqual(captionWords, lines.flatMap((l) => l.text.split(/\s+/)));
});

test('caption chunks respect the size limits and break at sentence ends', () => {
  const words = timeWords('One two three four five six. Seven eight', 0, 8);
  const chunks = chunkCaptions(words, {maxWords: 4, maxChars: 20});
  for (const chunk of chunks) assert.ok(chunk.words.length <= 4);
  assert.equal(chunks.find((c) => c.words.some((w) => w.text === 'six.')).words.at(-1).text, 'six.');
});

test('numbers get more time than their character count suggests', () => {
  const [a, year] = timeWords('aaaa 2023', 0, 10);
  assert.ok(year.end - year.start > a.end - a.start);
});

test('estimateTimeline works from an episode with no audio', () => {
  const timeline = estimateTimeline({scenes: [{say: 'Hello there world.'}, {say: 'Bye.'}]});
  assert.equal(timeline.scenes.length, 2);
  assert.ok(timeline.totalSeconds > 1);
});
