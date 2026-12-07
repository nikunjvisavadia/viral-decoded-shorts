// YouTube sign-in (OAuth 2.0 for desktop apps, with PKCE) and video upload.
// Docs: https://developers.google.com/youtube/v3/guides/uploading_a_video

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {DATA_DIR} from './config.mjs';
import {writeJson} from './store.mjs';
import {hashtagsFor} from './schema.mjs';
import {categoryIdFor} from './trends.mjs';

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const UPLOAD_URL = 'https://www.googleapis.com/upload/youtube/v3/videos';
// The narrowest scope that can upload. It cannot read, edit or delete existing videos.
const SCOPE = 'https://www.googleapis.com/auth/youtube.upload';
const TOKEN_FILE = path.join(DATA_DIR, 'youtube-token.json');

function client() {
  const id = process.env.YT_CLIENT_ID;
  const secret = process.env.YT_CLIENT_SECRET;
  if (!id || !secret) throw new Error('YT_CLIENT_ID and YT_CLIENT_SECRET are not set (see .env.example).');
  return {id, secret};
}

// In the cloud there is no saved token file: the refresh token comes from the
// YT_REFRESH_TOKEN secret, and access tokens are only kept in memory.
let memoryToken = null;

export function hasLogin() {
  return fs.existsSync(TOKEN_FILE) || Boolean(process.env.YT_REFRESH_TOKEN);
}

/** The saved refresh token, for copying into a cloud secret. Never printed. */
export function savedRefreshToken() {
  if (!fs.existsSync(TOKEN_FILE)) return null;
  return JSON.parse(fs.readFileSync(TOKEN_FILE, 'utf8')).refresh_token ?? null;
}

export function openInBrowser(url) {
  try {
    if (process.platform === 'win32') {
      spawn('rundll32', ['url.dll,FileProtocolHandler', url], {detached: true, stdio: 'ignore'}).unref();
    } else {
      spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [url], {detached: true, stdio: 'ignore'}).unref();
    }
  } catch {
    // The URL is also printed, so the user can open it by hand.
  }
}

async function tokenRequest(params) {
  const response = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: {'Content-Type': 'application/x-www-form-urlencoded'},
    body: new URLSearchParams(params),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(`Google sign-in failed: ${body.error_description ?? body.error ?? response.statusText}`);
  }
  return body;
}

/** Opens Google's consent page and stores the resulting token in data/. */
export async function login({log = console.log} = {}) {
  const {id, secret} = client();
  const verifier = crypto.randomBytes(48).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  const state = crypto.randomBytes(16).toString('hex');

  const code = await new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1');
      if (url.pathname !== '/') {
        res.writeHead(404).end();
        return;
      }
      const ok = url.searchParams.get('state') === state && url.searchParams.get('code');
      res.writeHead(ok ? 200 : 400, {'Content-Type': 'text/html; charset=utf-8'});
      res.end(
        ok
          ? '<h2>YouTube is connected.</h2><p>You can close this tab and go back to the terminal.</p>'
          : '<h2>Sign-in was not completed.</h2><p>Go back to the terminal and try again.</p>',
      );
      server.close();
      if (ok) resolve({code: url.searchParams.get('code'), redirect: server.redirect});
      else reject(new Error(`Sign-in was cancelled or failed (${url.searchParams.get('error') ?? 'no code returned'}).`));
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.redirect = `http://127.0.0.1:${server.address().port}`;
      const url = new URL(AUTH_URL);
      url.search = new URLSearchParams({
        client_id: id,
        redirect_uri: server.redirect,
        response_type: 'code',
        scope: SCOPE,
        access_type: 'offline',
        prompt: 'consent',
        state,
        code_challenge: challenge,
        code_challenge_method: 'S256',
      }).toString();
      log('Opening Google sign-in in your browser. If it does not open, paste this address into it:\n');
      log(url.toString() + '\n');
      openInBrowser(url.toString());
    });
    setTimeout(() => {
      server.close();
      reject(new Error('Timed out waiting for the Google sign-in (5 minutes).'));
    }, 300_000).unref();
  });

  const token = await tokenRequest({
    code: code.code,
    client_id: id,
    client_secret: secret,
    redirect_uri: code.redirect,
    grant_type: 'authorization_code',
    code_verifier: verifier,
  });
  if (!token.refresh_token) throw new Error('Google did not return a refresh token. Run "shorts login" again.');
  // Google reports a lifetime only for time-limited sign-ins (e.g. while the app is in "Testing").
  const refreshExpiresAt = token.refresh_token_expires_in ? Date.now() + token.refresh_token_expires_in * 1000 : null;
  writeJson(TOKEN_FILE, {
    refresh_token: token.refresh_token,
    access_token: token.access_token,
    expires_at: Date.now() + (token.expires_in ?? 3600) * 1000,
    refresh_expires_at: refreshExpiresAt,
  });
  log('YouTube is connected. The token is stored in data/youtube-token.json (keep that file private).');
  if (refreshExpiresAt) {
    log(`Note: Google says this sign-in expires on ${new Date(refreshExpiresAt).toUTCString()}. ` + 'Publish the app (see README) so it stops expiring.');
  }
}

async function accessToken() {
  if (!hasLogin()) throw new Error('YouTube is not connected yet. Run "shorts login" first.');
  if (!fs.existsSync(TOKEN_FILE)) {
    if (memoryToken && memoryToken.expires_at - 60_000 > Date.now()) return memoryToken.access_token;
    const {id, secret} = client();
    const fresh = await tokenRequest({
      client_id: id,
      client_secret: secret,
      refresh_token: process.env.YT_REFRESH_TOKEN,
      grant_type: 'refresh_token',
    }).catch((error) => {
      throw new Error(`${error.message}. The YT_REFRESH_TOKEN secret no longer works: sign in again on the PC and update the secret.`);
    });
    memoryToken = {access_token: fresh.access_token, expires_at: Date.now() + (fresh.expires_in ?? 3600) * 1000};
    return memoryToken.access_token;
  }
  const saved = JSON.parse(fs.readFileSync(TOKEN_FILE, 'utf8'));
  if (saved.access_token && saved.expires_at - 60_000 > Date.now()) return saved.access_token;
  const {id, secret} = client();
  let fresh;
  try {
    fresh = await tokenRequest({
      client_id: id,
      client_secret: secret,
      refresh_token: saved.refresh_token,
      grant_type: 'refresh_token',
    });
  } catch (error) {
    throw new Error(
      `${error.message}. The saved sign-in has probably expired (Google expires it after 7 days while the ` +
        'OAuth app is in "Testing"). Run "shorts login" again.',
    );
  }
  writeJson(TOKEN_FILE, {
    ...saved,
    access_token: fresh.access_token,
    expires_at: Date.now() + (fresh.expires_in ?? 3600) * 1000,
  });
  return fresh.access_token;
}

export function zoneParts(date, timeZone) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(date);
  const get = (type) => Number(parts.find((part) => part.type === type).value);
  return {year: get('year'), month: get('month'), day: get('day'), hour: get('hour'), minute: get('minute'), second: get('second')};
}

export function zonedToUtc(year, month, day, hour, minute, timeZone) {
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  const offsetAt = (ms) => {
    const p = zoneParts(new Date(ms), timeZone);
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - ms;
  };
  let utc = guess - offsetAt(guess);
  utc = guess - offsetAt(utc); // second pass settles daylight-saving edges
  return new Date(utc);
}

/** Today's date (YYYY-MM-DD) in the channel's time zone. */
export function localDay(timeZone, now = new Date()) {
  const p = zoneParts(now, timeZone);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

/**
 * Posting times per day, from publish.scheduleAt in config.json.
 * Accepts "19:00", "13:00, 19:00" or ["13:00", "19:00"]; returns them sorted.
 */
export function scheduleTimes(scheduleAt) {
  const list = Array.isArray(scheduleAt) ? scheduleAt : String(scheduleAt ?? '').split(',');
  const minutes = (time) => Number(time.split(':')[0]) * 60 + Number(time.split(':')[1]);
  const valid = list.map((item) => String(item).trim()).filter((item) => /^([01]?\d|2[0-3]):[0-5]\d$/.test(item));
  return [...new Set(valid)].sort((a, b) => minutes(a) - minutes(b));
}

/**
 * The earliest posting slot that is at least `leadMinutes` away and that no
 * other video already holds. `taken` is a list of publish times already used.
 */
export function nextFreeSlot(times, timeZone, taken = [], now = new Date(), leadMinutes = 20) {
  if (!times.length) return null;
  const used = new Set(taken.map((time) => new Date(time).getTime()));
  const today = zoneParts(now, timeZone);
  for (let offset = 0; offset < 400; offset++) {
    // Date.UTC rolls a day number past the month end over into the next month.
    const day = new Date(Date.UTC(today.year, today.month - 1, today.day + offset));
    for (const time of times) {
      const [hour, minute] = time.split(':').map(Number);
      const when = zonedToUtc(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), hour, minute, timeZone);
      if (when.getTime() >= now.getTime() + leadMinutes * 60_000 && !used.has(when.getTime())) return when;
    }
  }
  return null;
}

/** The next time the clock reads "HH:MM" in `timeZone`, at least `leadMinutes` from now. */
export function nextPublishTime(hhmm, timeZone, now = new Date(), leadMinutes = 20) {
  return nextFreeSlot(scheduleTimes(hhmm), timeZone, [], now, leadMinutes);
}

/** Refreshes the saved sign-in now, so an expired one is reported before any work is done. */
export async function checkLogin() {
  await accessToken();
  return true;
}

/**
 * `publishAt`: a Date schedules the video for then, null publishes it now;
 * leave it out to use the next free posting slot.
 */
export function buildMetadata(episode, config, now = new Date(), {taken = [], publishAt} = {}) {
  const {privacy, scheduleAt, containsSyntheticMedia} = config.publish;
  let description = episode.description;
  // One line of hashtags at the end, leaving out any the description already has.
  const present = (description.match(/(?<=^|\s)#[\p{L}\p{M}\p{N}_]+/gu) ?? []).map((t) => t.slice(1).toLowerCase());
  const room = Math.min(config.publish.maxHashtags ?? 15, 15) - present.length;
  const hashtags = hashtagsFor(episode, config.publish)
    .filter((t) => !present.includes(t.toLowerCase()))
    .slice(0, Math.max(0, room));
  if (hashtags.length) description += `\n\n${hashtags.map((t) => `#${t}`).join(' ')}`;

  const status = {
    privacyStatus: ['public', 'unlisted', 'private'].includes(privacy) ? privacy : 'private',
    selfDeclaredMadeForKids: false,
    containsSyntheticMedia: Boolean(containsSyntheticMedia || episode.aiImages),
  };
  // A scheduled video is uploaded private and YouTube makes it public at publishAt.
  // Each video takes the next free slot, so a batch spreads out over the coming days.
  const when =
    publishAt !== undefined
      ? publishAt
      : nextFreeSlot(scheduleTimes(config.publish.slots ?? scheduleAt), config.audience.timezone, taken, now);
  if (when && status.privacyStatus === 'public') {
    status.privacyStatus = 'private';
    status.publishAt = when.toISOString();
  }

  return {
    snippet: {
      title: episode.title.slice(0, 100),
      description: description.slice(0, 4950),
      tags: episode.tags,
      categoryId: categoryIdFor(episode.category),
      defaultLanguage: config.audience.language,
      defaultAudioLanguage: config.audience.locale,
    },
    status,
  };
}

/** Uploads the MP4 (resumable upload protocol) and returns {videoId, url, publishAt}. */
export async function uploadEpisode(episode, videoPath, config, {log = () => {}, ...options} = {}) {
  const token = await accessToken();
  const metadata = buildMetadata(episode, config, new Date(), options);
  const size = fs.statSync(videoPath).size;

  const start = await fetch(`${UPLOAD_URL}?uploadType=resumable&part=snippet,status`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Type': 'video/mp4',
      'X-Upload-Content-Length': String(size),
    },
    body: JSON.stringify(metadata),
  });
  if (!start.ok) {
    const body = await start.json().catch(() => ({}));
    throw new Error(`YouTube refused the upload (${start.status}): ${body?.error?.message ?? start.statusText}`);
  }
  const uploadUrl = start.headers.get('location');
  if (!uploadUrl) throw new Error('YouTube did not return an upload address.');

  log(`  uploading ${(size / 1_048_576).toFixed(1)} MB...`);
  const sent = await fetch(uploadUrl, {
    method: 'PUT',
    headers: {'Content-Type': 'video/mp4', 'Content-Length': String(size)},
    body: fs.readFileSync(videoPath),
  });
  const video = await sent.json().catch(() => ({}));
  if (!sent.ok || !video.id) {
    throw new Error(`The upload did not complete (${sent.status}): ${video?.error?.message ?? sent.statusText}`);
  }
  return {
    videoId: video.id,
    url: `https://youtube.com/shorts/${video.id}`,
    privacy: video.status?.privacyStatus ?? metadata.status.privacyStatus,
    publishAt: metadata.status.publishAt ?? null,
    // True when YouTube's reply repeats the schedule back, i.e. it was accepted.
    scheduleConfirmed: Boolean(metadata.status.publishAt && video.status?.publishAt),
    // Which channel the video landed on, straight from YouTube's reply.
    channelId: video.snippet?.channelId ?? null,
    channelTitle: video.snippet?.channelTitle ?? null,
  };
}
