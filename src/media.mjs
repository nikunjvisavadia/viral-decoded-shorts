// Free extras for the video, all optional:
//   Stock footage  - a Pexels video behind each scene, or a Pexels photo when no
//                    video matches (free key: PEXELS_API_KEY)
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

/** A Pexels photo cropped to the vertical video frame by Pexels' own image service. */
export function pickPhotoUrl(photo) {
  const original = photo?.src?.original;
  if (original) return `${original}?auto=compress&cs=tinysrgb&fit=crop&w=1080&h=1920`;
  return photo?.src?.portrait ?? photo?.src?.large2x ?? null;
}

async function pexelsJson(paths, key, fetchImpl) {
  // The video search has lived at both of these addresses; try the second on a 404.
  let last;
  for (const url of paths) {
    last = await fetchJson(url, {headers: {Authorization: key}, fetchImpl, retries: 1});
    if (last.ok || last.status !== 404) break;
  }
  if (!last.ok) throw new Error(`Pexels search failed (${last.status || last.error})`);
  return last.json;
}

export async function searchClip(query, key, {minSeconds = 4, exclude = new Set(), fetchImpl = fetch} = {}) {
  const q = `query=${encodeURIComponent(query)}&orientation=portrait&size=medium&per_page=15`;
  const json = await pexelsJson([`https://api.pexels.com/videos/search?${q}`, `https://api.pexels.com/v1/videos/search?${q}`], key, fetchImpl);
  for (const video of json?.videos ?? []) {
    const id = `v${video.id}`;
    if (exclude.has(id) || (video.duration ?? 0) < minSeconds) continue;
    const file = pickFile(video);
    if (file) return {id, kind: 'video', link: file.link, seconds: video.duration, author: video.user?.name ?? ''};
  }
  return null;
}

export async function searchPhoto(query, key, {exclude = new Set(), fetchImpl = fetch} = {}) {
  const json = await pexelsJson(
    [`https://api.pexels.com/v1/search?query=${encodeURIComponent(query)}&orientation=portrait&size=medium&per_page=15`],
    key,
    fetchImpl,
  );
  for (const photo of json?.photos ?? []) {
    const id = `p${photo.id}`;
    const link = pickPhotoUrl(photo);
    if (!exclude.has(id) && link) return {id, kind: 'image', link, author: photo.photographer ?? ''};
  }
  return null;
}

async function download(url, dest, {timeoutMs = 120_000, maxBytes = 80_000_000, fetchImpl = fetch} = {}) {
  const response = await fetchImpl(url, {headers: {'User-Agent': USER_AGENT}, redirect: 'follow', signal: AbortSignal.timeout(timeoutMs)});
  if (!response.ok || !response.body) throw new Error(`download failed (HTTP ${response.status})`);
  const size = Number(response.headers.get('content-length'));
  if (size > maxBytes) throw new Error(`file too large (${Math.round(size / 1e6)} MB)`);
  await pipeline(Readable.fromWeb(response.body), fs.createWriteStream(dest));
}

const queryOf = (scene, episode) => (scene.visual || episode.category || '').toLowerCase().trim();

/**
 * Gives each scene a background: a Pexels video for its "visual" keywords, or a
 * Pexels photo when no video matches. Files go to <dir>/assets and each scene
 * gets bg = {file, kind, seconds}. Returns credit lines for the description
 * (empty when footage is off). `downloadImpl` is for tests.
 */
export async function addStockFootage(episode, dir, config, {log = () => {}, fetchImpl = fetch, downloadImpl = download} = {}) {
  const key = process.env.PEXELS_API_KEY;
  if (!key || config.stock?.enabled === false) return {scenes: episode.scenes, credits: []};
  const maxClips = config.stock?.maxClips ?? 5; // videos are heavy to render; photos are light
  const maxVisuals = config.stock?.maxVisuals ?? 9;
  const assets = path.join(dir, 'assets');
  fs.mkdirSync(assets, {recursive: true});

  const byQuery = new Map();
  const used = new Set();
  const authors = new Set();
  let videos = 0;
  let photos = 0;
  for (const scene of episode.scenes) {
    const query = queryOf(scene, episode);
    if (!query || byQuery.has(query) || byQuery.size >= maxVisuals) continue;
    try {
      let found = videos < maxClips ? await searchClip(query, key, {exclude: used, fetchImpl}) : null;
      if (!found) found = await searchPhoto(query, key, {exclude: used, fetchImpl});
      if (!found) {
        byQuery.set(query, null);
        continue;
      }
      const file = found.kind === 'video' ? `clip-${++videos}.mp4` : `photo-${++photos}.jpg`;
      await downloadImpl(found.link, path.join(assets, file), {fetchImpl});
      used.add(found.id);
      if (found.author) authors.add(found.author);
      byQuery.set(query, {file, kind: found.kind, seconds: found.seconds ?? null});
    } catch (error) {
      log(`  stock footage for "${query}" skipped: ${error.message}`);
      byQuery.set(query, null);
    }
  }

  // Scenes without their own picture borrow the previous scene's.
  let previous = null;
  const scenes = episode.scenes.map((scene) => {
    const bg = byQuery.get(queryOf(scene, episode)) ?? previous;
    previous = bg ?? previous;
    return {...scene, bg: bg ?? null};
  });
  log(`  stock footage from Pexels: ${videos} video(s), ${photos} photo(s)`);
  const what = videos && photos ? 'Stock video and photos' : videos ? 'Stock video' : 'Stock photos';
  return {scenes, credits: videos + photos ? [`${what} from Pexels${authors.size ? ` (${[...authors].join(', ')})` : ''}`] : []};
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

/** Frees disk space once a Short is uploaded: the clips and photos are only needed for rendering. */
export function removeRenderAssets(dir) {
  const assets = path.join(dir, 'assets');
  if (!fs.existsSync(assets)) return;
  for (const name of fs.readdirSync(assets)) {
    if (/^clip-\d+\.mp4$|^photo-\d+\.jpg$|^ai-\d+\.(png|jpg|webp)$|^music\./.test(name)) fs.rmSync(path.join(assets, name), {force: true});
  }
}
