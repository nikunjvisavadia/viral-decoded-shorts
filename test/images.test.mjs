import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';

process.env.TRENDSHORTS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'trendshorts-img-'));
const {DEFAULTS, merge} = await import('../src/config.mjs');
const {addAiImages, buildPrompt, generateImage, groupScenes, imageType} = await import('../src/images.mjs');
const {backgroundRuns} = await import('../video/runs.js');
const {buildMetadata} = await import('../src/youtube.mjs');

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
const ok = (buffer) => ({ok: true, status: 200, text: async () => JSON.stringify({success: true, result: {image: buffer.toString('base64')}, errors: []})});
const fail = (status, message) => ({ok: false, status, text: async () => JSON.stringify({success: false, errors: [{message}]})});

function withCloudflare(fn) {
  process.env.CLOUDFLARE_ACCOUNT_ID = 'acc';
  process.env.CLOUDFLARE_API_TOKEN = 'tok';
  return fn().finally(() => {
    delete process.env.CLOUDFLARE_ACCOUNT_ID;
    delete process.env.CLOUDFLARE_API_TOKEN;
  });
}

const episode = {
  scenes: Array.from({length: 9}, (_, i) => ({say: `line ${i + 1}`, show: `show ${i + 1}`, picture: `a scene about thing ${i + 1}`})),
};

test('image type is read from the file bytes', () => {
  assert.equal(imageType(PNG), 'png');
  assert.equal(imageType(JPG), 'jpg');
  assert.equal(imageType(Buffer.from('{"error":1}')), null);
});

test('the prompt is the scene description plus the channel style', () => {
  assert.equal(buildPrompt('  A chess board under   spotlights. ', 'cinematic, no text'), 'A chess board under spotlights. cinematic, no text');
});

test('the request goes to Cloudflare with the token in a header and only prompt and steps', async () => {
  await withCloudflare(async () => {
    const calls = [];
    const fetchImpl = async (url, init) => {
      calls.push({url, init});
      return ok(JPG);
    };
    const out = await generateImage('p', undefined, {fetchImpl});
    assert.equal(out.type, 'jpg');
    assert.equal(calls[0].url, 'https://api.cloudflare.com/client/v4/accounts/acc/ai/run/@cf/black-forest-labs/flux-1-schnell');
    assert.equal(calls[0].init.headers.Authorization, 'Bearer tok');
    assert.deepEqual(JSON.parse(calls[0].init.body), {prompt: 'p', steps: 4});
  });
});

test('scenes are shared out between the pictures; the opening scene gets its own', () => {
  assert.deepEqual(groupScenes(9, 4), [[0], [1, 2, 3], [4, 5, 6], [7, 8]]);
  assert.deepEqual(groupScenes(7, 4), [[0], [1, 2], [3, 4], [5, 6]]);
  assert.deepEqual(groupScenes(3, 4), [[0], [1], [2]]);
  assert.deepEqual(groupScenes(5, 1), [[0, 1, 2, 3, 4]]);
});

test('four pictures for nine scenes, each drawn from the first scene it covers; a failed one is replaced by its neighbour', async () => {
  await withCloudflare(async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trendshorts-ep-'));
    const prompts = [];
    const fetchImpl = async (url, init) => {
      prompts.push(JSON.parse(init.body).prompt);
      return prompts.length === 3 ? fail(500, 'boom') : ok(prompts.length % 2 ? PNG : JPG);
    };
    const result = await addAiImages(episode, dir, DEFAULTS, {fetchImpl});
    assert.equal(prompts.length, 4);
    assert.deepEqual(prompts.map((p) => p.split('.')[0]), ['a scene about thing 1', 'a scene about thing 2', 'a scene about thing 5', 'a scene about thing 8']);
    assert.equal(result.generated, 3);
    const files = result.scenes.map((s) => s.bg?.file);
    // Groups [1] [2-4] [5-7] [8-9]; the picture for scenes 5-7 failed and they borrow 2-4's.
    assert.deepEqual(files, ['ai-1.png', 'ai-2.jpg', 'ai-2.jpg', 'ai-2.jpg', 'ai-2.jpg', 'ai-2.jpg', 'ai-2.jpg', 'ai-3.jpg', 'ai-3.jpg']);
    assert.ok(result.scenes.every((s) => s.bg.kind === 'image' && s.bg.ai === true));
    assert.equal(fs.readdirSync(path.join(dir, 'assets')).filter((f) => f.startsWith('ai-')).length, 3);
    assert.deepEqual(result.credits, ['Pictures generated with AI (FLUX.1 [schnell])']);
  });
});

test('a spent daily allowance stops further requests in that run', async () => {
  await withCloudflare(async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trendshorts-ep-'));
    let calls = 0;
    const fetchImpl = async () =>
      ++calls === 1 ? ok(PNG) : fail(429, 'AiError: you have used up your daily free allocation of 10,000 neurons');
    const result = await addAiImages(episode, dir, DEFAULTS, {fetchImpl});
    assert.equal(calls, 2);
    assert.equal(result.generated, 1);
    assert.ok(result.scenes.every((s) => s.bg?.file === 'ai-1.png')); // the one picture carries the whole Short
  });
});

test('neighbouring scenes with the same picture become one continuous background', () => {
  const scenes = [{bg: {file: 'a'}}, {bg: {file: 'b'}}, {bg: {file: 'b'}}, {bg: null}, {bg: {file: 'b'}}];
  const timings = [0, 1, 2, 3, 4].map((t) => ({start: t, end: t + 1}));
  assert.deepEqual(backgroundRuns(scenes, timings), [
    {bg: {file: 'a'}, start: 0, end: 1},
    {bg: {file: 'b'}, start: 1, end: 3},
    {bg: {file: 'b'}, start: 4, end: 5},
  ]);
});

test('without Cloudflare keys, or with visuals.source other than "ai", nothing is generated', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trendshorts-ep-'));
  assert.equal((await addAiImages(episode, dir, DEFAULTS, {fetchImpl: async () => ok(PNG)})).generated, 0);
  await withCloudflare(async () => {
    const off = merge(DEFAULTS, {visuals: {source: 'stock'}});
    assert.equal((await addAiImages(episode, dir, off, {fetchImpl: async () => ok(PNG)})).generated, 0);
  });
});

test('YouTube is told the Short contains AI-made content when AI pictures are used', () => {
  const base = {title: 't', description: 'd', tags: [], category: 'Gaming'};
  assert.equal(buildMetadata({...base, aiImages: true}, DEFAULTS).status.containsSyntheticMedia, true);
  assert.equal(buildMetadata(base, DEFAULTS).status.containsSyntheticMedia, false);
});
