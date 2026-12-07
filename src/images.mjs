// AI pictures for the scenes, drawn from the scenes' "picture" descriptions with
// FLUX.1 [schnell], whose outputs may be used commercially (Apache-2.0).
//
// Two free sources, tried in this order for every picture:
//   1. Hugging Face: the official FLUX.1 [schnell] Space (ZeroGPU). Works with no
//      account, but only a few pictures a day per internet address; a free
//      Hugging Face token (HF_TOKEN, "Read" access is enough) allows many more.
//   2. Cloudflare Workers AI (CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_API_TOKEN): free
//      daily allowance of 10,000 "neurons", about 58 per picture, shared with the
//      owner's other project, so at most visuals.maxCloudflare pictures per Short.

import fs from 'node:fs';
import path from 'node:path';

export const DEFAULT_VISUALS = {
  source: 'ai',
  space: 'https://black-forest-labs-flux-1-schnell.hf.space', // "" turns Hugging Face off
  width: 768, // Hugging Face picture size: upright, like the Short
  height: 1344,
  model: '@cf/black-forest-labs/flux-1-schnell', // Cloudflare's copy (square pictures)
  steps: 4,
  maxImages: 10, // one picture per scene (scripts have at most 10)
  maxCloudflare: 4, // Cloudflare pictures per Short; 0 turns Cloudflare off
  timeBudgetSeconds: 480, // stop drawing after this long and reuse pictures for the rest
  style:
    'cinematic digital illustration, dramatic lighting, rich vivid colour, highly detailed, ' +
    'main subject centred in the frame, plain unmarked surfaces, no signage, no text, no letters, no numbers, no logos, no watermark',
};

export function cloudflareConfigured() {
  return Boolean(process.env.CLOUDFLARE_ACCOUNT_ID && process.env.CLOUDFLARE_API_TOKEN);
}

/** Whether any picture source can be used with these settings. */
export function aiImagesConfigured(visuals = DEFAULT_VISUALS) {
  const v = {...DEFAULT_VISUALS, ...visuals};
  return Boolean(v.space) || (cloudflareConfigured() && v.maxCloudflare > 0);
}

/** "png", "jpg" or "webp" from the first bytes, or null if it is not an image. */
export function imageType(buffer) {
  if (buffer.length > 8 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) return 'png';
  if (buffer.length > 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'jpg';
  if (buffer.length > 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  return null;
}

/** The full prompt sent to the model: the scene's description plus the channel's fixed style. */
export function buildPrompt(picture, style) {
  const subject = String(picture ?? '').replace(/\s+/g, ' ').trim().replace(/[.\s]+$/, '');
  return `${subject}. ${style}`.slice(0, 2000);
}

async function request(fetchImpl, url, init, what) {
  try {
    return await fetchImpl(url, init);
  } catch (error) {
    throw new Error(`could not reach ${what} (${error.message})`);
  }
}

/** One picture from Cloudflare Workers AI; returns {buffer, type}. Throws with a readable reason. */
export async function cloudflareImage(prompt, visuals = DEFAULT_VISUALS, {fetchImpl = fetch} = {}) {
  const account = process.env.CLOUDFLARE_ACCOUNT_ID;
  const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(account)}/ai/run/${visuals.model}`;
  const response = await request(
    fetchImpl,
    url,
    {
      method: 'POST',
      headers: {Authorization: `Bearer ${process.env.CLOUDFLARE_API_TOKEN}`, 'Content-Type': 'application/json'},
      body: JSON.stringify({prompt, steps: visuals.steps ?? 4}),
      signal: AbortSignal.timeout(90_000),
    },
    'Cloudflare',
  );
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // handled below
  }
  if (!response.ok || json?.success === false) {
    const reason = json?.errors?.[0]?.message ?? text.slice(0, 160);
    throw new Error(`Cloudflare image generation failed (HTTP ${response.status}): ${reason}`);
  }
  const base64 = json?.result?.image ?? json?.image;
  if (!base64) throw new Error('Cloudflare returned no image');
  const buffer = Buffer.from(base64, 'base64');
  const type = imageType(buffer);
  if (!type) throw new Error('Cloudflare returned something that is not an image');
  return {buffer, type};
}

/** The last "event:"/"data:" pair of a server-sent-events body that finished the call. */
export function lastEvent(body) {
  let found = null;
  for (const block of String(body).split(/\r?\n\r?\n/)) {
    const event = block.match(/^event:\s*(.+)$/m)?.[1]?.trim();
    const data = block.match(/^data:\s*(.*)$/m)?.[1] ?? '';
    if (event === 'complete' || event === 'error') found = {event, data};
  }
  return found;
}

/**
 * One picture from the FLUX.1 [schnell] Space on Hugging Face, through its
 * public Gradio API: start the call, read the result stream, then download
 * the picture. Returns {buffer, type}. Throws with a readable reason.
 */
export async function spaceImage(prompt, visuals = DEFAULT_VISUALS, {fetchImpl = fetch} = {}) {
  const base = String(visuals.space).replace(/\/+$/, '');
  const auth = process.env.HF_TOKEN ? {Authorization: `Bearer ${process.env.HF_TOKEN}`} : {};
  const what = 'Hugging Face';

  const start = await request(
    fetchImpl,
    `${base}/gradio_api/call/infer`,
    {
      method: 'POST',
      headers: {...auth, 'Content-Type': 'application/json'},
      // prompt, seed, randomize seed, width, height, steps
      body: JSON.stringify({data: [prompt, 0, true, visuals.width, visuals.height, visuals.steps ?? 4]}),
      signal: AbortSignal.timeout(60_000),
    },
    what,
  );
  const startText = await start.text();
  if (!start.ok) throw new Error(`Hugging Face picture request failed (HTTP ${start.status}): ${startText.slice(0, 160)}`);
  let eventId;
  try {
    eventId = JSON.parse(startText).event_id;
  } catch {
    // handled below
  }
  if (!eventId) throw new Error(`Hugging Face gave no job id: ${startText.slice(0, 160)}`);

  const stream = await request(fetchImpl, `${base}/gradio_api/call/infer/${encodeURIComponent(eventId)}`, {headers: auth, signal: AbortSignal.timeout(180_000)}, what);
  const body = await stream.text();
  const result = stream.ok ? lastEvent(body) : null;
  if (!result) throw new Error(`Hugging Face gave no result (HTTP ${stream.status}): ${body.slice(0, 160)}`);
  if (result.event === 'error') {
    let reason = result.data;
    try {
      const parsed = JSON.parse(result.data);
      reason = typeof parsed === 'string' ? parsed : parsed?.error ?? parsed?.message ?? '';
    } catch {
      // keep the raw text
    }
    // This API does not say why; it is nearly always that the free daily runs
    // are used up (the Space's web page says "ZeroGPU quota exceeded").
    throw new Error(`Hugging Face refused the picture (${reason || 'no reason given; usually the free daily runs are used up'})`);
  }

  let file;
  try {
    file = JSON.parse(result.data)?.[0];
  } catch {
    // handled below
  }
  // Only download from the Space itself, so the token never goes anywhere else.
  let url = typeof file?.url === 'string' ? file.url : '';
  if (!url.startsWith(`${base}/`)) url = file?.path ? `${base}/gradio_api/file=${file.path}` : '';
  if (!url) throw new Error('Hugging Face returned no picture');
  const download = await request(fetchImpl, url, {headers: auth, signal: AbortSignal.timeout(60_000)}, what);
  if (!download.ok) throw new Error(`could not download the Hugging Face picture (HTTP ${download.status})`);
  const buffer = Buffer.from(await download.arrayBuffer());
  const type = imageType(buffer);
  if (!type) throw new Error('Hugging Face returned something that is not an image');
  return {buffer, type};
}

/**
 * Splits scenes into `count` runs of neighbouring scenes, one picture each. The
 * opening scene gets a picture of its own (a quick change early keeps viewers),
 * and the rest share out evenly. Returns arrays of scene indexes.
 */
export function groupScenes(sceneCount, count) {
  const n = Math.max(1, Math.min(count, sceneCount));
  if (n === sceneCount) return Array.from({length: n}, (_, i) => [i]);
  if (n === 1) return [Array.from({length: sceneCount}, (_, i) => i)];
  const groups = [[0]];
  const rest = sceneCount - 1;
  const parts = n - 1;
  let next = 1;
  for (let g = 0; g < parts; g++) {
    const size = Math.floor(rest / parts) + (g < rest % parts ? 1 : 0);
    groups.push(Array.from({length: size}, (_, k) => next + k));
    next += size;
  }
  return groups;
}

/**
 * The order to draw `count` pictures in: first four spread over the whole Short,
 * then the ones in between. If the free limits run out part-way, the pictures
 * already made still cover the Short evenly.
 */
export function drawOrder(count) {
  const first = groupScenes(count, 4).map((group) => group[0]);
  return [...first, ...Array.from({length: count}, (_, i) => i).filter((i) => !first.includes(i))];
}

const SPENT = /HTTP (401|403|429)|limit|quota|exceeded|allocation/i;

/**
 * Draws up to visuals.maxImages pictures for a Short (one per scene by
 * default), each from the "picture" description of the first scene it covers,
 * and records it on every scene it covers as bg = {file, kind: "image"}.
 * Scenes whose picture could not be made reuse the one before (or after).
 * Returns {scenes, credits, generated}.
 */
export async function addAiImages(episode, dir, config, {log = () => {}, fetchImpl = fetch, now = Date.now} = {}) {
  const visuals = {...DEFAULT_VISUALS, ...(config.visuals ?? {})};
  const none = {scenes: episode.scenes, credits: [], generated: 0};
  if (visuals.source !== 'ai') return none;
  const sources = [];
  if (visuals.space) sources.push({name: 'Hugging Face', draw: spaceImage, max: Infinity});
  if (cloudflareConfigured() && visuals.maxCloudflare > 0) sources.push({name: 'Cloudflare', draw: cloudflareImage, max: visuals.maxCloudflare});
  if (!sources.length) return none;
  for (const s of sources) Object.assign(s, {made: 0, failuresInARow: 0, spent: false});

  const assets = path.join(dir, 'assets');
  fs.mkdirSync(assets, {recursive: true});
  const groups = groupScenes(episode.scenes.length, visuals.maxImages);
  const files = new Array(groups.length).fill(null);
  const deadline = now() + visuals.timeBudgetSeconds * 1000;
  let made = 0;

  for (const g of drawOrder(groups.length)) {
    if (now() > deadline) {
      log('  out of time for pictures; the rest reuse the ones made');
      break;
    }
    const scene = episode.scenes[groups[g][0]];
    const prompt = buildPrompt(scene.picture || scene.show || scene.say, visuals.style);
    for (const source of sources) {
      if (source.spent || source.made >= source.max) continue;
      try {
        const {buffer, type} = await source.draw(prompt, visuals, {fetchImpl});
        files[g] = `ai-${++made}.${type}`;
        fs.writeFileSync(path.join(assets, files[g]), buffer);
        source.made++;
        source.failuresInARow = 0;
        break;
      } catch (error) {
        source.failuresInARow++;
        log(`  picture for scene ${groups[g][0] + 1}: ${error.message}`);
        // A spent daily limit or a bad key will not fix itself within this run.
        // Hugging Face does not always say why it refused, so two refusals in a
        // row count as a spent limit.
        if (SPENT.test(error.message) || source.failuresInARow >= 2) source.spent = true;
      }
    }
    if (sources.every((s) => s.spent || s.made >= s.max)) break;
  }

  // Missing pictures: use the one before, or (at the start) the next one made.
  for (let g = 1; g < files.length; g++) files[g] ??= files[g - 1];
  for (let g = files.length - 2; g >= 0; g--) files[g] ??= files[g + 1];

  const groupOf = new Map(groups.flatMap((members, g) => members.map((i) => [i, g])));
  const scenes = episode.scenes.map((scene, i) => {
    const file = files[groupOf.get(i)];
    return {...scene, bg: file ? {file, kind: 'image', ai: true} : null};
  });
  const bySource = sources.filter((s) => s.made).map((s) => `${s.made} from ${s.name}`);
  log(`  AI pictures: ${made} of ${groups.length} made${bySource.length ? ` (${bySource.join(', ')})` : ''}`);
  if (made < groups.length && visuals.space && !process.env.HF_TOKEN) {
    log('  tip: a free Hugging Face token (HF_TOKEN) allows many more pictures a day');
  }
  return {scenes, credits: made ? ['Pictures generated with AI (FLUX.1 [schnell])'] : [], generated: made};
}
