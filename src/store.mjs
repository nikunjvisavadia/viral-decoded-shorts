import fs from 'node:fs';
import path from 'node:path';
import {DATA_DIR, EPISODES_DIR} from './config.mjs';

// Episode lifecycle. An episode is only uploaded from "approved".
export const STATUSES = ['scripted', 'voiced', 'rendered', 'approved', 'rejected', 'published', 'failed', 'held'];

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), {recursive: true});
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  fs.renameSync(tmp, file);
}

function readJson(file, fallback) {
  if (!fs.existsSync(file)) return fallback;
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

export function slugify(text) {
  return (
    String(text)
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48)
      .replace(/-+$/g, '') || 'episode'
  );
}

export function dateStamp(now = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}`;
}

export function episodeDir(id) {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) throw new Error(`Invalid episode id: ${id}`);
  return path.join(EPISODES_DIR, id);
}

export function newEpisodeId(topic, now = new Date()) {
  const base = `${dateStamp(now)}-${slugify(topic)}`;
  let id = base;
  for (let n = 2; fs.existsSync(path.join(EPISODES_DIR, id)); n++) id = `${base}-${n}`;
  return id;
}

export function saveEpisode(episode) {
  episode.updatedAt = new Date().toISOString();
  writeJson(path.join(episodeDir(episode.id), 'episode.json'), episode);
  return episode;
}

export function loadEpisode(id) {
  const file = path.join(episodeDir(id), 'episode.json');
  if (!fs.existsSync(file)) throw new Error(`No episode with id "${id}". Run "shorts list" to see them.`);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

export function listEpisodes() {
  if (!fs.existsSync(EPISODES_DIR)) return [];
  return fs
    .readdirSync(EPISODES_DIR, {withFileTypes: true})
    .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(EPISODES_DIR, entry.name, 'episode.json')))
    .map((entry) => JSON.parse(fs.readFileSync(path.join(EPISODES_DIR, entry.name, 'episode.json'), 'utf8')))
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

export function setStatus(id, status, extra = {}) {
  if (!STATUSES.includes(status)) throw new Error(`Unknown status: ${status}`);
  const episode = loadEpisode(id);
  Object.assign(episode, extra, {status});
  return saveEpisode(episode);
}

const HISTORY = path.join(DATA_DIR, 'history.json');

/** Topics already covered, newest first. Used to avoid repeating a topic. */
export function readHistory() {
  return readJson(HISTORY, []);
}

export function addHistory(entry) {
  const history = readHistory().filter((item) => item.id !== entry.id);
  history.unshift(entry);
  writeJson(HISTORY, history.slice(0, 400));
}

export {writeJson, readJson};
