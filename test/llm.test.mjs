import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';

process.env.TRENDSHORTS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'trendshorts-llm-'));
const {DEFAULTS, merge} = await import('../src/config.mjs');
const {availableEntries, cooldownUntil, createLlm, nextMidnight} = await import('../src/llm.mjs');
const {addStockFootage, pickFile, pickPhotoUrl} = await import('../src/media.mjs');

const KEYS = ['GEMINI_API_KEY', 'OPENROUTER_API_KEY', 'GROQ_API_KEY', 'CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_API_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'];
function withKeys(keys) {
  for (const key of KEYS) delete process.env[key];
  Object.assign(process.env, keys);
}

const reply = (status, body, headers = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  text: async () => JSON.stringify(body),
  headers: {get: (name) => headers[name.toLowerCase()] ?? null},
});
const gemini = (text) => reply(200, {candidates: [{content: {parts: [{text}]}, finishReason: 'STOP'}], usageMetadata: {promptTokenCount: 10, candidatesTokenCount: 5}});
const openai = (text) => reply(200, {choices: [{message: {content: text}, finish_reason: 'stop'}], usage: {prompt_tokens: 7, completion_tokens: 3}});

const CHAIN = merge(DEFAULTS, {
  llm: {
    providers: [
      {name: 'gemini', model: 'gemini-4-hydrogen', thinkingLevel: 'medium'},
      {name: 'gemini', model: 'gemini-3.8-flash'},
      {name: 'openrouter', model: 'free/model:free'},
      {name: 'groq', model: 'openai/gpt-oss-120b'},
    ],
  },
});

test('only providers with keys are used, and none at all is a clear error', async () => {
  withKeys({GEMINI_API_KEY: 'g'});
  assert.deepEqual(availableEntries(CHAIN).map((e) => e.model), ['gemini-4-hydrogen', 'gemini-3.8-flash']);
  withKeys({});
  await assert.rejects(() => createLlm(CHAIN), /GEMINI_API_KEY/);
});

test('a daily quota error moves on to the next model and rests the exhausted one', async (t) => {
  withKeys({GEMINI_API_KEY: 'g', OPENROUTER_API_KEY: 'o'});
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push({url: String(url), body: JSON.parse(init.body), headers: init.headers});
    if (String(url).includes('gemini-4-hydrogen')) {
      return reply(429, {error: {code: 429, status: 'RESOURCE_EXHAUSTED', message: 'Quota exceeded for metric: generate_content_free_tier_requests, limit: per day'}});
    }
    return gemini('hello');
  });
  const llm = await createLlm(CHAIN);
  const out = await llm.text({system: 's', prompt: 'p'});
  assert.equal(out.text, 'hello');
  assert.equal(out.provider.id, 'gemini:gemini-3.8-flash');
  assert.equal(calls[0].headers['x-goog-api-key'], 'g');
  assert.ok(!calls[0].url.includes('key=')); // the key never goes in the URL
  assert.equal(calls[0].body.generationConfig.thinkingConfig.thinkingLevel, 'medium');

  // The exhausted model is skipped on the next request, without calling it.
  calls.length = 0;
  await llm.text({system: 's', prompt: 'p'});
  assert.ok(calls.every((c) => !c.url.includes('gemini-4-hydrogen')));
  assert.match(llm.usageText(), /all free tiers, \$0/);
});

test('fact-checks prefer a different service from the writer', async (t) => {
  withKeys({GEMINI_API_KEY: 'g', OPENROUTER_API_KEY: 'o'});
  fs.rmSync(path.join(process.env.TRENDSHORTS_DATA_DIR, 'ai-cooldowns.json'), {force: true});
  t.mock.method(globalThis, 'fetch', async (url) => (String(url).includes('openrouter') ? openai('checked') : gemini('written')));
  const llm = await createLlm(CHAIN);
  const written = await llm.text({system: 's', prompt: 'write'});
  assert.equal(written.provider.family, 'google');
  const checked = await llm.text({system: 's', prompt: 'check'}, {avoid: written.provider});
  assert.equal(checked.provider.family, 'openrouter');
  assert.equal(checked.text, 'checked');
});

test('with one service only, the checker is at least a different model', async (t) => {
  withKeys({GEMINI_API_KEY: 'g'});
  fs.rmSync(path.join(process.env.TRENDSHORTS_DATA_DIR, 'ai-cooldowns.json'), {force: true});
  t.mock.method(globalThis, 'fetch', async () => gemini('ok'));
  const llm = await createLlm(CHAIN);
  const first = await llm.text({system: 's', prompt: 'p'});
  const second = await llm.text({system: 's', prompt: 'p'}, {avoid: first.provider});
  assert.notEqual(second.provider.id, first.provider.id);
});

test('json: a rejected request format falls back to a simpler one on the same model', async (t) => {
  withKeys({GEMINI_API_KEY: 'g'});
  fs.rmSync(path.join(process.env.TRENDSHORTS_DATA_DIR, 'ai-cooldowns.json'), {force: true});
  const bodies = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const body = JSON.parse(init.body);
    bodies.push(body);
    if (body.generationConfig?.thinkingConfig) return reply(400, {error: {code: 400, status: 'INVALID_ARGUMENT', message: 'thinking_level is not supported'}});
    return gemini('```json\n{"picks": []}\n```');
  });
  const llm = await createLlm(CHAIN);
  const out = await llm.json({system: 's', prompt: 'p', schema: {type: 'object'}});
  assert.deepEqual(out.data, {picks: []});
  assert.equal(out.provider.id, 'gemini:gemini-4-hydrogen');
  assert.equal(bodies.length, 2);
  assert.equal(bodies[1].generationConfig.responseMimeType, 'application/json');
});

test('OpenAI-style services: strict schema first, then JSON mode', async (t) => {
  withKeys({OPENROUTER_API_KEY: 'o'});
  fs.rmSync(path.join(process.env.TRENDSHORTS_DATA_DIR, 'ai-cooldowns.json'), {force: true});
  const bodies = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    bodies.push({url: String(url), body: JSON.parse(init.body), auth: init.headers.Authorization});
    if (bodies.length === 1) return reply(400, {error: {message: 'response_format json_schema is not supported'}});
    return openai('<think>hmm</think>{"a": 1}');
  });
  const llm = await createLlm(CHAIN);
  const out = await llm.json({system: 's', prompt: 'p', schema: {type: 'object'}});
  assert.deepEqual(out.data, {a: 1});
  assert.equal(bodies[0].url, 'https://openrouter.ai/api/v1/chat/completions');
  assert.equal(bodies[0].auth, 'Bearer o');
  assert.equal(bodies[0].body.response_format.type, 'json_schema');
  assert.equal(bodies[1].body.response_format.type, 'json_object');
});

test('when every free AI fails, the error lists each one', async (t) => {
  withKeys({GEMINI_API_KEY: 'g'});
  fs.rmSync(path.join(process.env.TRENDSHORTS_DATA_DIR, 'ai-cooldowns.json'), {force: true});
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls++;
    return reply(503, {error: {message: 'This model is currently experiencing high demand.'}});
  });
  const waits = [];
  const config = merge(CHAIN, {llm: {patienceMinutes: 0}});
  const llm = await createLlm(config, {sleepImpl: async (ms) => waits.push(ms)});
  await assert.rejects(() => llm.text({system: 's', prompt: 'p'}), /No free AI could answer:\n- Gemini gemini-4-hydrogen.*\n- Gemini gemini-3\.8-flash/s);
  assert.equal(calls, 6); // each busy model is tried three times...
  assert.deepEqual(waits, [10_000, 25_000, 10_000, 25_000]); // ...with short waits in between
});

test('a briefly busy model is retried instead of skipped', async (t) => {
  withKeys({GEMINI_API_KEY: 'g'});
  fs.rmSync(path.join(process.env.TRENDSHORTS_DATA_DIR, 'ai-cooldowns.json'), {force: true});
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => (++calls === 1 ? reply(503, {error: {message: 'high demand'}}) : gemini('fine')));
  const waits = [];
  const llm = await createLlm(CHAIN, {sleepImpl: async (ms) => waits.push(ms)});
  const out = await llm.text({system: 's', prompt: 'p'});
  assert.equal(out.provider.id, 'gemini:gemini-4-hydrogen');
  assert.deepEqual(waits, [10_000]);
});

test('no waiting past the deadline', async (t) => {
  withKeys({GEMINI_API_KEY: 'g'});
  fs.rmSync(path.join(process.env.TRENDSHORTS_DATA_DIR, 'ai-cooldowns.json'), {force: true});
  t.mock.method(globalThis, 'fetch', async () => reply(503, {error: {message: 'high demand'}}));
  const waits = [];
  const llm = await createLlm(CHAIN, {deadline: Date.now() + 5_000, sleepImpl: async (ms) => waits.push(ms)});
  await assert.rejects(() => llm.text({system: 's', prompt: 'p'}), /No free AI could answer/);
  assert.deepEqual(waits, []);
});

test('cool-down lengths: daily quotas wait for the reset, others briefly', () => {
  const now = new Date('2026-12-03T23:00:00Z'); // 15:00 in California
  const g = {id: 'gemini:x'};
  assert.equal(nextMidnight('America/Los_Angeles', now).toISOString(), '2026-12-04T08:05:00.000Z');
  assert.equal(cooldownUntil(g, {kind: 'quota', message: 'limit per day'}, now).toISOString(), '2026-12-04T08:05:00.000Z');
  assert.equal(cooldownUntil({id: 'groq:x'}, {kind: 'quota', message: 'requests per day'}, now).toISOString(), '2026-12-04T00:05:00.000Z');
  assert.equal(cooldownUntil(g, {kind: 'quota', message: 'per minute'}, now).getTime() - now.getTime(), 3 * 60_000);
  assert.equal(cooldownUntil(g, {kind: 'bad-request', message: ''}, now), null);
});

test('Pexels: the tallest portrait MP4 up to 720x1280 is chosen', () => {
  const video = {
    video_files: [
      {file_type: 'video/mp4', width: 2160, height: 3840, link: '4k'},
      {file_type: 'video/mp4', width: 1080, height: 1920, link: 'fhd'},
      {file_type: 'video/mp4', width: 720, height: 1280, link: 'hd'},
      {file_type: 'video/mp4', width: 1920, height: 1080, link: 'landscape'},
    ],
  };
  assert.equal(pickFile(video).link, 'hd');
  assert.equal(pickFile({video_files: video.video_files.slice(0, 2)}).link, 'fhd'); // nothing lighter: best available
  assert.equal(pickFile({video_files: [{file_type: 'video/mp4', width: 1920, height: 1080, link: 'x'}]}), null);
});

test('Pexels photos are cropped to the vertical frame by Pexels itself', () => {
  assert.equal(
    pickPhotoUrl({src: {original: 'https://images.pexels.com/photos/1/pexels-photo-1.jpeg', portrait: 'p'}}),
    'https://images.pexels.com/photos/1/pexels-photo-1.jpeg?auto=compress&cs=tinysrgb&fit=crop&w=1080&h=1920',
  );
  assert.equal(pickPhotoUrl({src: {portrait: 'p'}}), 'p');
  assert.equal(pickPhotoUrl({}), null);
});

test('each scene gets a video, or a photo when no video matches; credits name the creators', async (t) => {
  process.env.PEXELS_API_KEY = 'px';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trendshorts-media-'));
  const json = (body) => ({ok: true, status: 200, text: async () => JSON.stringify(body), headers: {get: () => null}});
  const fetchImpl = async (url) => {
    const u = String(url);
    if (u.includes('/videos/search') && u.includes('query=chess%20board')) {
      return json({videos: [{id: 7, duration: 12, user: {name: 'Ana'}, video_files: [{file_type: 'video/mp4', width: 720, height: 1280, link: 'https://v/7.mp4'}]}]});
    }
    if (u.includes('/videos/search')) return json({videos: []});
    if (u.includes('query=sports')) return json({photos: [{id: 10, photographer: 'Meera', src: {original: 'https://images.pexels.com/photos/10/y.jpeg'}}]});
    return json({photos: [{id: 9, photographer: 'Ravi', src: {original: 'https://images.pexels.com/photos/9/x.jpeg'}}]});
  };
  const downloads = [];
  const episode = {
    category: 'Sports',
    scenes: [{visual: 'chess board'}, {visual: 'trophy'}, {visual: ''}, {visual: 'chess board'}],
  };
  const result = await addStockFootage(episode, dir, DEFAULTS, {fetchImpl, downloadImpl: async (link, dest) => downloads.push([link, path.basename(dest)])});
  assert.deepEqual(result.scenes.map((s) => s.bg?.file), ['clip-1.mp4', 'photo-1.jpg', 'photo-2.jpg', 'clip-1.mp4']);
  assert.deepEqual(result.scenes.map((s) => s.bg?.kind), ['video', 'image', 'image', 'video']);
  assert.equal(downloads.length, 3); // the repeated "chess board" is reused; the empty one falls back to the category
  assert.match(result.credits[0], /^Stock video and photos from Pexels \(Ana, Ravi, Meera\)$/);
  delete process.env.PEXELS_API_KEY;
  // Without a key nothing changes.
  const off = await addStockFootage(episode, dir, DEFAULTS, {fetchImpl});
  assert.deepEqual(off.credits, []);
});
