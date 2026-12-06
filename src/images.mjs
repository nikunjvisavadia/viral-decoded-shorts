// AI pictures for each scene, drawn from the scene's "picture" description.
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
  maxImages: 9,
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
 * Draws a picture for each scene (up to visuals.maxImages; later scenes reuse
 * earlier ones in turn) and records it on the scene as bg = {file, kind: "image"}.
 * A scene whose picture fails borrows the previous scene's. Returns
 * {scenes, credits, generated}.
 */
export async function addAiImages(episode, dir, config, {log = () => {}, fetchImpl = fetch} = {}) {
  const visuals = {...DEFAULT_VISUALS, ...(config.visuals ?? {})};
  if (visuals.source !== 'ai' || !aiImagesConfigured()) return {scenes: episode.scenes, credits: [], generated: 0};
  const assets = path.join(dir, 'assets');
  fs.mkdirSync(assets, {recursive: true});

  const made = [];
  let failures = 0;
  for (const [i, scene] of episode.scenes.entries()) {
    if (made.length >= visuals.maxImages) break;
    const description = scene.picture || scene.show || scene.say;
    try {
      const {buffer, type} = await generateImage(buildPrompt(description, visuals.style), visuals, {fetchImpl});
      const file = `ai-${made.length + 1}.${type}`;
      fs.writeFileSync(path.join(assets, file), buffer);
      made.push({scene: i, file});
    } catch (error) {
      failures++;
      log(`  picture for scene ${i + 1} skipped: ${error.message}`);
      // A spent daily allowance or a bad token will not fix itself within this run.
      if (/HTTP (401|403|429)|limit|quota|exceeded/i.test(error.message) || failures >= 3) break;
    }
  }

  const byScene = new Map(made.map((m) => [m.scene, m.file]));
  let previous = null;
  let cycle = 0;
  const scenes = episode.scenes.map((scene, i) => {
    let file = byScene.get(i);
    if (!file && i >= visuals.maxImages && made.length) file = made[cycle++ % made.length].file; // reuse in turn
    file ??= previous;
    previous = file ?? previous;
    return {...scene, bg: file ? {file, kind: 'image', ai: true} : null};
  });
  log(`  AI pictures: ${made.length} made${failures ? `, ${failures} failed` : ''}`);
  return {scenes, credits: made.length ? ['Pictures generated with AI (FLUX.1 [schnell])'] : [], generated: made.length};
}
