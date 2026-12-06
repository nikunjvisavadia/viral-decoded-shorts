// AI pictures for the scenes, drawn from the scenes' "picture" descriptions.
// Uses Cloudflare Workers AI (free daily allowance: 10,000 "neurons", resetting
// at 00:00 UTC) with FLUX.1 [schnell], whose outputs may be used commercially
// (Apache-2.0). Needs CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN (a token
// with "Workers AI - Read" and "Workers AI - Edit").

import fs from 'node:fs';
import path from 'node:path';

export const DEFAULT_VISUALS = {
  source: 'ai',
  model: '@cf/black-forest-labs/flux-1-schnell',
  steps: 4,
  maxImages: 4, // pictures per Short; the free allowance covers about 16 a day
  style:
    'cinematic digital illustration, dramatic lighting, rich vivid colour, highly detailed, ' +
    'main subject centred in the frame, plain unmarked surfaces, no signage, no text, no letters, no numbers, no logos, no watermark',
};

export function aiImagesConfigured() {
  return Boolean(process.env.CLOUDFLARE_ACCOUNT_ID && process.env.CLOUDFLARE_API_TOKEN);
}

/** "png" or "jpg" from the first bytes, or null if it is not an image. */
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

/** Generates one image; returns {buffer, type}. Throws with a readable reason on failure. */
export async function generateImage(prompt, visuals = DEFAULT_VISUALS, {fetchImpl = fetch} = {}) {
  const account = process.env.CLOUDFLARE_ACCOUNT_ID;
  const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(account)}/ai/run/${visuals.model}`;
  let response;
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers: {Authorization: `Bearer ${process.env.CLOUDFLARE_API_TOKEN}`, 'Content-Type': 'application/json'},
      body: JSON.stringify({prompt, steps: visuals.steps ?? 4}),
      signal: AbortSignal.timeout(90_000),
    });
  } catch (error) {
    throw new Error(`could not reach Cloudflare (${error.message})`);
  }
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
 * Draws visuals.maxImages pictures for a Short (the free allowance covers about
 * 16 a day), each from the "picture" description of the first scene it covers,
 * and records it on every scene it covers as bg = {file, kind: "image"}. A
 * picture that fails is replaced by its neighbour. Returns {scenes, credits, generated}.
 */
export async function addAiImages(episode, dir, config, {log = () => {}, fetchImpl = fetch} = {}) {
  const visuals = {...DEFAULT_VISUALS, ...(config.visuals ?? {})};
  if (visuals.source !== 'ai' || !aiImagesConfigured()) return {scenes: episode.scenes, credits: [], generated: 0};
  const assets = path.join(dir, 'assets');
  fs.mkdirSync(assets, {recursive: true});

  const groups = groupScenes(episode.scenes.length, visuals.maxImages);
  const files = new Array(groups.length).fill(null);
  let made = 0;
  let failures = 0;
  for (const [g, members] of groups.entries()) {
    const scene = episode.scenes[members[0]];
    try {
      const {buffer, type} = await generateImage(buildPrompt(scene.picture || scene.show || scene.say, visuals.style), visuals, {fetchImpl});
      files[g] = `ai-${++made}.${type}`;
      fs.writeFileSync(path.join(assets, files[g]), buffer);
    } catch (error) {
      failures++;
      log(`  picture for scene ${members[0] + 1} skipped: ${error.message}`);
      // A spent daily allowance or a bad token will not fix itself within this run.
      if (/HTTP (401|403|429)|limit|quota|exceeded|allocation/i.test(error.message) || failures >= 3) break;
    }
  }
  // Missing pictures: use the one before, or (at the start) the next one made.
  for (let g = 1; g < files.length; g++) files[g] ??= files[g - 1];
  for (let g = files.length - 2; g >= 0; g--) files[g] ??= files[g + 1];

  const groupOf = new Map(groups.flatMap((members, g) => members.map((i) => [i, g])));
  const scenes = episode.scenes.map((scene, i) => {
    const file = files[groupOf.get(i)];
    return {...scene, bg: file ? {file, kind: 'image', ai: true} : null};
  });
  log(`  AI pictures: ${made} made${failures ? `, ${failures} failed` : ''}`);
  return {scenes, credits: made ? ['Pictures generated with AI (FLUX.1 [schnell])'] : [], generated: made};
}
