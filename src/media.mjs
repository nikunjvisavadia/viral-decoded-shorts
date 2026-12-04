// Free extras for the video, both optional:
//   Stock footage  - Pexels videos behind each scene (free key: PEXELS_API_KEY)
//   Music          - a random track from the music/ folder (tracks you downloaded
//                    yourself, e.g. from the YouTube Audio Library)

import fs from 'node:fs';
import path from 'node:path';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {ROOT} from './config.mjs';
import {USER_AGENT, fetchJson} from './http.mjs';

/**
 * The best portrait MP4 rendition of a Pexels video, about 720x1280: plenty for a
 * darkened background, and far lighter to decode than full HD while rendering.
 */
export function pickFile(video, {minHeight = 960, maxHeight = 1280} = {}) {
  const portrait = (video.video_files ?? []).filter(
    (f) => String(f.file_type ?? '').includes('mp4') && f.width && f.height && f.height > f.width,
  );
  const tallestFirst = (a, b) => b.height - a.height;
  const inRange = portrait.filter((f) => f.height >= minHeight && f.height <= maxHeight).sort(tallestFirst)[0];
  const smaller = portrait.filter((f) => f.height < minHeight).sort(tallestFirst)[0];
  // Only bigger renditions on offer: take the lightest of them.
  const lightest = [...portrait].sort((a, b) => a.height - b.height)[0];
  return inRange ?? smaller ?? lightest ?? null;
}

export async function searchClip(query, key, {minSeconds = 4, exclude = new Set(), fetchImpl = fetch} = {}) {
  const url = `https://api.pexels.com/videos/search?query=${encodeURIComponent(query)}&orientation=portrait&size=medium&per_page=15`;
  const result = await fetchJson(url, {headers: {Authorization: key}, fetchImpl, retries: 1});
  if (!result.ok) throw new Error(`Pexels search failed (${result.status || result.error})`);
  for (const video of result.json?.videos ?? []) {
    if (exclude.has(video.id) || (video.duration ?? 0) < minSeconds) continue;
    const file = pickFile(video);
    if (file) return {id: video.id, link: file.link, seconds: video.duration, author: video.user?.name ?? '', page: video.url ?? ''};
  }
  return null;
}

async function download(url, dest, {timeoutMs = 120_000, maxBytes = 80_000_000} = {}) {
  const response = await fetch(url, {headers: {'User-Agent': USER_AGENT}, redirect: 'follow', signal: AbortSignal.timeout(timeoutMs)});
  if (!response.ok || !response.body) throw new Error(`download failed (HTTP ${response.status})`);
  const size = Number(response.headers.get('content-length'));
  if (size > maxBytes) throw new Error(`file too large (${Math.round(size / 1e6)} MB)`);
  await pipeline(Readable.fromWeb(response.body), fs.createWriteStream(dest));
}

/**
 * Downloads background clips for the scenes' "visual" keywords into
 * <dir>/assets and records them on each scene as {file, seconds}.
 * Returns credit lines for the description (empty when footage is off).
 */
export async function addStockFootage(episode, dir, config, {log = () => {}, fetchImpl = fetch} = {}) {
  const key = process.env.PEXELS_API_KEY;
  if (!key || config.stock?.enabled === false) return {scenes: episode.scenes, credits: []};
  const maxClips = config.stock?.maxClips ?? 5;
  const assets = path.join(dir, 'assets');
  fs.mkdirSync(assets, {recursive: true});

  const byQuery = new Map();
  const used = new Set();
  const authors = new Set();
  for (const scene of episode.scenes) {
    const query = (scene.visual || episode.category || '').toLowerCase().trim();
    if (!query || byQuery.has(query) || byQuery.size >= maxClips) continue;
    try {
      const clip = await searchClip(query, key, {exclude: used, fetchImpl});
      if (!clip) {
        byQuery.set(query, null);
        continue;
      }
      const file = `clip-${byQuery.size + 1}.mp4`;
      await download(clip.link, path.join(assets, file));
      used.add(clip.id);
      if (clip.author) authors.add(clip.author);
      byQuery.set(query, {file, seconds: clip.seconds});
    } catch (error) {
      log(`  stock footage for "${query}" skipped: ${error.message}`);
      byQuery.set(query, null);
    }
  }

  // Scenes without their own clip borrow the previous scene's.
  let previous = null;
  const scenes = episode.scenes.map((scene) => {
    const clip = byQuery.get((scene.visual || episode.category || '').toLowerCase().trim()) ?? previous;
    previous = clip ?? previous;
    return {...scene, bg: clip ?? null};
  });
  const count = [...byQuery.values()].filter(Boolean).length;
  log(`  stock footage: ${count} clip(s) from Pexels`);
  return {scenes, credits: count ? [`Stock video from Pexels${authors.size ? ` (${[...authors].join(', ')})` : ''}`] : []};
}

/** Copies a random track from music/ into the episode's assets; returns its file name or null. */
export function pickMusic(dir, config, random = Math.random) {
  if (config.music?.enabled === false) return null;
  const folder = path.resolve(ROOT, config.music?.folder ?? 'music');
  if (!fs.existsSync(folder)) return null;
  const tracks = fs.readdirSync(folder).filter((name) => /\.(mp3|m4a|wav|ogg|aac)$/i.test(name));
  if (!tracks.length) return null;
  const track = tracks[Math.floor(random() * tracks.length)];
  const file = `music${path.extname(track).toLowerCase()}`;
  const assets = path.join(dir, 'assets');
  fs.mkdirSync(assets, {recursive: true});
  fs.copyFileSync(path.join(folder, track), path.join(assets, file));
  return {file, track};
}

/** Frees disk space once a Short is uploaded: the clips are only needed for rendering. */
export function removeRenderAssets(dir) {
  const assets = path.join(dir, 'assets');
  if (!fs.existsSync(assets)) return;
  for (const name of fs.readdirSync(assets)) {
    if (/^clip-\d+\.mp4$|^music\./.test(name)) fs.rmSync(path.join(assets, name), {force: true});
  }
}
