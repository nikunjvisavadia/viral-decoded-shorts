import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';

process.env.TRENDSHORTS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'trendshorts-img-'));
delete process.env.HF_TOKEN;
const {DEFAULTS, merge} = await import('../src/config.mjs');
const {addAiImages, buildPrompt, cloudflareImage, drawOrder, groupScenes, imageType, lastEvent, spaceImage, DEFAULT_VISUALS} = await import('../src/images.mjs');
const {backgroundRuns} = await import('../video/runs.js');
const {buildMetadata} = await import('../src/youtube.mjs');

const SPACE = DEFAULT_VISUALS.space;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 '), Buffer.alloc(4)]);
const ok = (buffer) => ({ok: true, status: 200, text: async () => JSON.stringify({success: true, result: {image: buffer.toString('base64')}, errors: []})});
const fail = (status, message) => ({ok: false, status, text: async () => JSON.stringify({success: false, errors: [{message}]})});
const textResponse = (text, status = 200) => ({ok: status < 400, status, text: async () => text});
const fileResponse = (buffer) => ({ok: true, status: 200, arrayBuffer: async () => buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.length)});
const complete = (url) => `event: heartbeat\ndata: null\n\nevent: complete\ndata: [{"path": "/tmp/gradio/x/image.webp", "url": "${url}", "size": null}, 42]\n\n`;
const refused = 'event: error\ndata: null\n\n';

function withCloudflare(fn) {
  process.env.CLOUDFLARE_ACCOUNT_ID = 'acc';
  process.env.CLOUDFLARE_API_TOKEN = 'tok';
  return fn().finally(() => {
    delete process.env.CLOUDFLARE_ACCOUNT_ID;
    delete process.env.CLOUDFLARE_API_TOKEN;
  });
}

/** A fake internet: the Hugging Face Space answers with `spaceResult(n)` for its nth picture; Cloudflare with `cloudflare(n)`. */
function fakeNet({spaceResult = () => 'ok', cloudflare = () => ok(PNG)} = {}) {
  const calls = {space: [], cloudflare: [], downloads: [], all: []};
  const fetchImpl = async (url, init = {}) => {
    calls.all.push({url, init});
    if (url === `${SPACE}/gradio_api/call/infer`) {
      calls.space.push(JSON.parse(init.body).data[0]);
      return textResponse(JSON.stringify({event_id: `e${calls.space.length}`}));
    }
    if (url.startsWith(`${SPACE}/gradio_api/call/infer/`)) {
      const n = Number(url.split('/e').at(-1));
      return textResponse(spaceResult(n) === 'ok' ? complete(`${SPACE}/gradio_api/file=/tmp/gradio/x/image.webp`) : refused);
    }
    if (url.startsWith(`${SPACE}/gradio_api/file=`)) {
      calls.downloads.push(url);
      return fileResponse(WEBP);
    }
    if (url.startsWith('https://api.cloudflare.com/')) {
      calls.cloudflare.push(JSON.parse(init.body).prompt);
      return cloudflare(calls.cloudflare.length);
    }
    throw new Error(`unexpected request to ${url}`);
  };
  return {fetchImpl, calls};
}

const episode = {
  scenes: Array.from({length: 9}, (_, i) => ({say: `line ${i + 1}`, show: `show ${i + 1}`, picture: `a scene about thing ${i + 1}`})),
};
const firstWords = (prompts) => prompts.map((p) => p.split('.')[0]);

test('image type is read from the file bytes', () => {
  assert.equal(imageType(PNG), 'png');
  assert.equal(imageType(JPG), 'jpg');
  assert.equal(imageType(WEBP), 'webp');
  assert.equal(imageType(Buffer.from('{"error":1}')), null);
});

test('the prompt is the scene description plus the channel style', () => {
  assert.equal(buildPrompt('  A chess board under   spotlights. ', 'cinematic, no text'), 'A chess board under spotlights. cinematic, no text');
});

test('the Cloudflare request carries the token in a header and only prompt and steps', async () => {
  await withCloudflare(async () => {
    const calls = [];
    const fetchImpl = async (url, init) => {
      calls.push({url, init});
      return ok(JPG);
    };
    const out = await cloudflareImage('p', DEFAULT_VISUALS, {fetchImpl});
    assert.equal(out.type, 'jpg');
    assert.equal(calls[0].url, 'https://api.cloudflare.com/client/v4/accounts/acc/ai/run/@cf/black-forest-labs/flux-1-schnell');
    assert.equal(calls[0].init.headers.Authorization, 'Bearer tok');
    assert.deepEqual(JSON.parse(calls[0].init.body), {prompt: 'p', steps: 4});
  });
});

test('the result of a Hugging Face call is the last complete or error event', () => {
  assert.deepEqual(lastEvent('event: generating\ndata: {}\n\nevent: complete\ndata: [1]\n\n'), {event: 'complete', data: '[1]'});
  assert.deepEqual(lastEvent('event: error\r\ndata: null\r\n\r\n'), {event: 'error', data: 'null'});
  assert.equal(lastEvent('event: heartbeat\ndata: null\n\n'), null);
});

test('a Hugging Face picture: upright size, 4 steps, downloaded only from the Space; the token is sent when set', async () => {
  const {fetchImpl, calls} = fakeNet();
  const out = await spaceImage('a red apple', DEFAULT_VISUALS, {fetchImpl});
  assert.equal(out.type, 'webp');
  assert.deepEqual(JSON.parse(calls.all[0].init.body).data, ['a red apple', 0, true, 768, 1344, 4]);
  assert.equal(calls.all[0].init.headers.Authorization, undefined);
  assert.equal(calls.downloads.length, 1);

  process.env.HF_TOKEN = 'hf_test';
  try {
    // A result that points at another host is fetched from the Space instead.
    const elsewhere = async (url, init) =>
      url.endsWith('/call/infer/e1') ? textResponse(complete('https://evil.example/steal.webp')) : fetchImpl(url, init);
    calls.all.length = 0;
    calls.space.length = 0;
    await spaceImage('a red apple', DEFAULT_VISUALS, {fetchImpl: elsewhere});
    assert.ok(calls.all.every((c) => c.init.headers?.Authorization === 'Bearer hf_test'));
    assert.equal(calls.downloads.at(-1), `${SPACE}/gradio_api/file=/tmp/gradio/x/image.webp`);
  } finally {
    delete process.env.HF_TOKEN;
  }
});

test('a refused Hugging Face picture throws a readable reason', async () => {
  const {fetchImpl} = fakeNet({spaceResult: () => 'refused'});
  await assert.rejects(spaceImage('x', DEFAULT_VISUALS, {fetchImpl}), /Hugging Face refused the picture/);
});

test('scenes are shared out between the pictures; the opening scene gets its own', () => {
  assert.deepEqual(groupScenes(9, 4), [[0], [1, 2, 3], [4, 5, 6], [7, 8]]);
  assert.deepEqual(groupScenes(7, 4), [[0], [1, 2], [3, 4], [5, 6]]);
  assert.deepEqual(groupScenes(3, 4), [[0], [1], [2]]);
  assert.deepEqual(groupScenes(5, 1), [[0, 1, 2, 3, 4]]);
  assert.deepEqual(groupScenes(9, 10), [[0], [1], [2], [3], [4], [5], [6], [7], [8]]);
});

test('pictures are drawn four spread over the Short first, then the ones in between', () => {
  assert.deepEqual(drawOrder(9), [0, 1, 4, 7, 2, 3, 5, 6, 8]);
  assert.deepEqual(drawOrder(3), [0, 1, 2]);
});

test('every scene gets its own picture from Hugging Face', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trendshorts-ep-'));
  const {fetchImpl, calls} = fakeNet();
  const result = await addAiImages(episode, dir, DEFAULTS, {fetchImpl});
  assert.equal(result.generated, 9);
  assert.equal(calls.cloudflare.length, 0);
  assert.deepEqual(firstWords(calls.space), [1, 2, 5, 8, 3, 4, 6, 7, 9].map((n) => `a scene about thing ${n}`));
  assert.equal(new Set(result.scenes.map((s) => s.bg.file)).size, 9);
  assert.ok(result.scenes.every((s) => s.bg.kind === 'image' && s.bg.ai === true && s.bg.file.endsWith('.webp')));
  assert.deepEqual(result.credits, ['Pictures generated with AI (FLUX.1 [schnell])']);
});

test('when Hugging Face runs out, Cloudflare draws up to 4 and the rest reuse their neighbours', async () => {
  await withCloudflare(async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trendshorts-ep-'));
    const logs = [];
    const {fetchImpl, calls} = fakeNet({spaceResult: (n) => (n <= 3 ? 'ok' : 'refused')});
    const result = await addAiImages(episode, dir, DEFAULTS, {fetchImpl, log: (line) => logs.push(line)});
    // Scenes 1, 2, 5 from Hugging Face; it refuses 8 and 3 (two in a row: spent);
    // Cloudflare draws 8, 3, 4 and 6, its limit for one Short.
    assert.equal(calls.space.length, 5);
    assert.deepEqual(firstWords(calls.cloudflare), [8, 3, 4, 6].map((n) => `a scene about thing ${n}`));
    assert.equal(result.generated, 7);
    const files = result.scenes.map((s) => s.bg.file);
    assert.deepEqual(files, ['ai-1.webp', 'ai-2.webp', 'ai-5.png', 'ai-6.png', 'ai-3.webp', 'ai-7.png', 'ai-7.png', 'ai-4.png', 'ai-4.png']);
    assert.equal(fs.readdirSync(path.join(dir, 'assets')).filter((f) => f.startsWith('ai-')).length, 7);
    assert.ok(logs.some((line) => /7 of 9 made \(3 from Hugging Face, 4 from Cloudflare\)/.test(line)));
    assert.ok(logs.some((line) => /HF_TOKEN/.test(line)));
  });
});

test('a spent Cloudflare allowance stops further requests in that run', async () => {
  await withCloudflare(async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trendshorts-ep-'));
    const config = merge(DEFAULTS, {visuals: {space: ''}});
    const {fetchImpl, calls} = fakeNet({cloudflare: (n) => (n === 1 ? ok(PNG) : fail(429, 'AiError: you have used up your daily free allocation of 10,000 neurons'))});
    const result = await addAiImages(episode, dir, config, {fetchImpl});
    assert.equal(calls.cloudflare.length, 2);
    assert.equal(result.generated, 1);
    assert.ok(result.scenes.every((s) => s.bg?.file === 'ai-1.png')); // the one picture carries the whole Short
  });
});

test('drawing stops when the time budget is used up', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trendshorts-ep-'));
  let clock = 0;
  const {fetchImpl, calls} = fakeNet();
  const slow = async (url, init) => {
    clock += 100_000; // each request takes 100 s
    return fetchImpl(url, init);
  };
  const result = await addAiImages(episode, dir, DEFAULTS, {fetchImpl: slow, now: () => clock});
  // 3 requests (300 s) per picture against a 480 s budget: two pictures.
  assert.equal(calls.space.length, 2);
  assert.equal(result.generated, 2);
  assert.ok(result.scenes.every((s) => s.bg?.file));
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

test('with no picture source, or with visuals.source other than "ai", nothing is generated', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trendshorts-ep-'));
  const {fetchImpl, calls} = fakeNet();
  assert.equal((await addAiImages(episode, dir, merge(DEFAULTS, {visuals: {space: ''}}), {fetchImpl})).generated, 0);
  await withCloudflare(async () => {
    assert.equal((await addAiImages(episode, dir, merge(DEFAULTS, {visuals: {source: 'stock'}}), {fetchImpl})).generated, 0);
  });
  assert.equal(calls.all.length, 0);
});

test('YouTube is told the Short contains AI-made content when AI pictures are used', () => {
  const base = {title: 't', description: 'd', tags: [], category: 'Gaming'};
  assert.equal(buildMetadata({...base, aiImages: true}, DEFAULTS).status.containsSyntheticMedia, true);
  assert.equal(buildMetadata(base, DEFAULTS).status.containsSyntheticMedia, false);
});
