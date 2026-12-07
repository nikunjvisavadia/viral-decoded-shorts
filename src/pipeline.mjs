// The steps of making a Short. Each step saves its result so any of them can be redone.

import fs from 'node:fs';
import path from 'node:path';
import {ROOT} from './config.mjs';
import {createLlm} from './llm.mjs';
import {addAiImages} from './images.mjs';
import {addStockFootage, pickMusic, removeRenderAssets} from './media.mjs';
import {renderEpisode, renderStills} from './render.mjs';
import {buildDescription, cleanEpisode, validateEpisode, wordTotal} from './schema.mjs';
import {gatherSignals} from './signals.mjs';
import {missedSlotsEmail, sendEmail, slotFailedEmail} from './notify.mjs';
import {claimSlot, dueSlot, markMissed, missedSlots, publishTime, slotInstants, slotTimes, updateClaim} from './slots.mjs';
import {addHistory, episodeDir, listEpisodes, loadEpisode, newEpisodeId, readHistory, saveEpisode, setStatus, slugify} from './store.mjs';
import {synthesizeEpisode} from './voice.mjs';
import {createEpisode} from './writer.mjs';
import {checkLogin, hasLogin, localDay, uploadEpisode} from './youtube.mjs';

export function formatTime(date, config) {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: config.audience.timezone,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

/** Topics already published or scheduled for today (channel time zone). */
function todaysTopics(config, now) {
  const today = localDay(config.audience.timezone, now);
  return listEpisodes()
    .filter((e) => !e.demo && (e.youtube?.publishAt ?? e.youtube?.uploadedAt ?? '') && localDay(config.audience.timezone, new Date(e.youtube.publishAt ?? e.youtube.uploadedAt)) === today)
    .map((e) => `${e.topic} (${e.category})`);
}

/** Trends -> topic -> fact pack -> script -> fact-check. Saves the episode as "scripted", or "held" if nothing passed. */
export async function stepWrite(config, {topic = '', slotLabel = 'the next slot', deadline = Infinity, log, now = new Date()}) {
  const llm = await createLlm(config, {log, deadline});
  log(`AI chain: ${llm.names.join(' -> ')}`);
  const recentTopics = readHistory()
    .filter((item) => now.getTime() - Date.parse(item.createdAt) < 4 * 86_400_000)
    .map((item) => item.topic);

  let candidates = [];
  if (!topic) {
    log('Collecting trends...');
    const signals = await gatherSignals(config, {recentTopics, log, now: now.getTime()});
    candidates = signals.candidates;
    if (!candidates.length) throw new Error('No usable trending topics were found right now.');
  }

  let result;
  try {
    result = await createEpisode({
      config,
      llm,
      candidates,
      topic,
      recentTopics,
      todaysTopics: todaysTopics(config, now),
      slotLabel,
      attempts: config.pipeline?.topicAttempts ?? 3,
      deadline,
      log,
    });
  } finally {
    const usage = llm.usageText();
    if (usage) log(usage);
  }

  // Stories that failed on their own merits are not retried for a few days either.
  for (const tried of result.tried.filter((t) => !t.transient)) {
    addHistory({id: `tried-${slugify(tried.topic)}`, topic: tried.topic, category: '', createdAt: now.toISOString(), tried: tried.problem});
  }

  if (result.episode) {
    const episode = saveEpisode({id: newEpisodeId(result.episode.topic, now), createdAt: now.toISOString(), status: 'scripted', ...result.episode});
    addHistory({id: episode.id, topic: episode.topic, category: episode.category, createdAt: episode.createdAt});
    log(`Script saved: ${episode.id} (${wordTotal(episode)} words, written by ${episode.writtenBy}, checked by ${episode.factCheck.checker})`);
    return episode;
  }
  if (result.held) {
    const held = saveEpisode({
      id: newEpisodeId(result.held.topic || 'held', now),
      createdAt: now.toISOString(),
      status: 'held',
      heldReason: result.tried.at(-1)?.problem ?? 'did not pass the checks',
      ...result.held,
    });
    log(`Held for review (not published): ${held.id}`);
  }
  const summary = result.tried.map((t) => `${t.topic}: ${t.problem}`).join('; ') || 'no topics were picked';
  const error = new Error(`No story passed every check (${summary}).`);
  error.held = true;
  throw error;
}

export async function stepVoice(config, id, log) {
  const episode = loadEpisode(id);
  log(`Recording the narration for ${id}...`);
  const result = await synthesizeEpisode(episode, config, episodeDir(id), log);
  if (result.overLimit) {
    log(`  warning: the narration is ${result.timeline.totalSeconds.toFixed(1)}s, over the ${config.script.maxSeconds}s target`);
  }
  return setStatus(id, 'voiced', {
    voice: {engine: result.engine, name: result.name, speed: Number(result.speed.toFixed(2)), seconds: Number(result.timeline.totalSeconds.toFixed(2))},
  });
}

/**
 * Pictures behind each scene (AI pictures from Hugging Face or Cloudflare; stock
 * footage if a Pexels key is set and no AI picture could be made), music, and
 * the final description with credits.
 */
export async function stepMedia(config, id, log) {
  const episode = loadEpisode(id);
  const dir = episodeDir(id);
  let {scenes, credits, generated} = await addAiImages(episode, dir, config, {log});
  if (!generated) ({scenes, credits} = await addStockFootage({...episode, scenes}, dir, config, {log}));
  const aiImages = generated > 0;
  const music = pickMusic(dir, config);
  if (music) log(`  music: ${music.track}`);
  const sources = episode.research?.sources ?? [];
  const description = sources.length
    ? buildDescription(episode, sources, {credits})
    : [episode.description, ...(credits.length ? ['', ...credits] : [])].join('\n');
  return saveEpisode({...episode, scenes, music, credits, description, aiImages});
}

function readTimeline(id) {
  const file = path.join(episodeDir(id), 'timeline.json');
  if (!fs.existsSync(file)) throw new Error(`Episode ${id} has no narration yet. Run "shorts voice ${id}" first.`);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

export async function stepRender(config, id, log) {
  const episode = loadEpisode(id);
  log(`Rendering the video for ${id}...`);
  const result = await renderEpisode({episode, timeline: readTimeline(id), config, dir: episodeDir(id), log});
  log(`  saved ${result.videoPath}`);
  return setStatus(id, 'rendered', {video: {seconds: Number(result.seconds.toFixed(2))}});
}

export async function stepStills(config, id, log) {
  const episode = loadEpisode(id);
  log(`Rendering one still per scene for ${id}...`);
  return renderStills({episode, timeline: readTimeline(id), config, dir: episodeDir(id), log});
}

/** Voice, extras and video for one scripted episode. */
export async function stepBuild(config, id, log) {
  await stepVoice(config, id, log);
  await stepMedia(config, id, log);
  return stepRender(config, id, log);
}

/**
 * Uploads approved episodes. With an explicit `publishAt` (Date, or null for
 * "public now") only `id` is uploaded; otherwise each takes the next free slot.
 */
export async function stepPublish(config, {id = '', publishAt, log}) {
  const queue = listEpisodes()
    .filter((episode) => episode.status === 'approved' && !episode.demo && (!id || episode.id === id))
    .reverse(); // oldest first
  if (!queue.length) {
    log(id ? `Episode ${id} is not approved, so there is nothing to upload.` : 'Nothing is approved and waiting to upload.');
    return [];
  }
  if (!hasLogin()) throw new Error('YouTube is not connected yet. Run "shorts login" first.');

  const scheduled = slotTimes(config).length > 0 && config.publish.privacy === 'public';
  const taken = listEpisodes().map((episode) => episode.youtube?.publishAt).filter(Boolean);
  const today = localDay(config.audience.timezone);
  let uploadedToday = listEpisodes().filter((episode) => episode.youtube?.uploadedOn === today).length;
  const done = [];
  for (const episode of queue) {
    if (!scheduled && uploadedToday >= config.safety.maxUploadsPerDay) {
      log(`Daily limit reached (${config.safety.maxUploadsPerDay} a day). ${episode.id} stays queued for tomorrow.`);
      continue;
    }
    const dir = episodeDir(episode.id);
    const videoPath = path.join(dir, 'video.mp4');
    if (!fs.existsSync(videoPath)) {
      log(`${episode.id} has no video file; skipping.`);
      continue;
    }
    log(`Uploading ${episode.id}: "${episode.title}"`);
    const options = publishAt !== undefined ? {log, taken, publishAt} : {log, taken};
    // Uploads are retried twice: a dropped connection should not cost the slot.
    let result;
    for (let attempt = 1; ; attempt++) {
      try {
        result = await uploadEpisode(episode, videoPath, config, options);
        break;
      } catch (error) {
        if (attempt >= 3 || /not connected|sign-in|refused the upload \(4\d\d\)/i.test(error.message)) throw error;
        log(`  upload failed (${error.message.split('\n')[0]}); retrying in 20 seconds`);
        await new Promise((resolve) => setTimeout(resolve, 20_000));
      }
    }
    if (result.publishAt) taken.push(result.publishAt);
    setStatus(episode.id, 'published', {youtube: {...result, uploadedOn: today, uploadedAt: new Date().toISOString()}});
    removeRenderAssets(dir);
    const when = result.publishAt ? `goes public ${formatTime(new Date(result.publishAt), config)}` : result.privacy;
    log(`  done: ${result.url} (${when})${result.channelTitle ? ` on channel "${result.channelTitle}"` : ''}`);
    uploadedToday++;
    done.push(result);
  }
  return done;
}

/**
 * Make one Short now. It goes to the next free slot when approval is off;
 * `now` posts it publicly straight away; `review` stops before uploading.
 */
export async function runDaily(config, {topic = '', review = false, now = false, log}) {
  const scripted = await stepWrite(config, {topic, log});
  const episode = await stepBuild(config, scripted.id, log);
  if ((config.safety.requireApproval && !now) || review) {
    log(`\nReady for review: run "shorts review", or "shorts approve ${episode.id}".`);
    return loadEpisode(episode.id);
  }
  setStatus(episode.id, 'approved', {reviewedAt: new Date().toISOString(), autoApproved: true});
  log(now ? 'Passed every check: posting it now.' : 'Passed every check and approval is off in config.json: publishing automatically.');
  await stepPublish(config, {id: episode.id, log, ...(now ? {publishAt: null} : {})});
  return loadEpisode(episode.id);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** A failure that retrying cannot fix (e.g. a broken sign-in): stop and alert at once. */
function fatal(message) {
  const error = new Error(message);
  error.fatal = true;
  return error;
}

/** Whether a new attempt can still finish in time (posting up to maxLateMinutes after the slot). */
export function canAttempt(slot, at, {maxLateMinutes = 20, buildMinutes = 12} = {}) {
  return at.getTime() < slot.getTime() + (maxLateMinutes - buildMinutes) * 60_000;
}

/**
 * One attempt at a slot: write, build and upload. Reuses a video an earlier
 * attempt already made when only its upload failed.
 */
export async function attemptSlot(config, slot, {label, episodeId, onEpisode = () => {}, log}) {
  const p = config.pipeline ?? {};
  const maxLate = p.maxLateMinutes ?? 20;
  if (!hasLogin()) throw fatal('YouTube is not connected. Run "shorts login" (or set the YT_REFRESH_TOKEN secret).');
  try {
    await checkLogin();
  } catch (error) {
    throw fatal(`YouTube sign-in failed: ${error.message}`);
  }

  let episode = null;
  if (episodeId) {
    try {
      episode = loadEpisode(episodeId);
    } catch {
      episode = null;
    }
  }
  if (episode && ['rendered', 'approved'].includes(episode.status)) {
    log(`  reusing the video already made for this slot: ${episode.id}`);
  } else {
    // Writing has to leave time to voice, render and upload before the slot.
    const deadline = Math.max(slot.getTime() - (p.buildMinutes ?? 15) * 60_000, Date.now() + 10 * 60_000);
    const scripted = await stepWrite(config, {slotLabel: label, deadline, log, now: new Date()});
    onEpisode(scripted.id);
    episode = await stepBuild(config, scripted.id, log);
  }

  if (config.safety.requireApproval) return {status: 'waiting-approval', episode};
  const lateBy = Date.now() - slot.getTime();
  if (lateBy > maxLate * 60_000) return {status: 'too-late', episode, lateMinutes: Math.round(lateBy / 60_000)};
  if (episode.status !== 'approved') setStatus(episode.id, 'approved', {reviewedAt: new Date().toISOString(), autoApproved: true});
  const at = publishTime(slot, new Date());
  const [result] = await stepPublish(config, {id: episode.id, publishAt: at, log});
  if (!result) throw new Error('the upload did not happen');
  return {status: 'published', result, scheduled: Boolean(at)};
}

/**
 * Just-in-time run for the next posting slot (what the scheduler calls, about
 * an hour before each slot). Retries up to pipeline.maxAttempts times while
 * there is time; if every attempt fails, the slot is skipped (the next one runs
 * as normal) and an alert email is sent.
 */
export async function runSlot(config, {log, now = new Date(), sleepImpl = sleep, attemptImpl = attemptSlot, notify = sendEmail} = {}) {
  const times = slotTimes(config);
  if (!times.length) throw new Error('No posting slots are set (publish.slots in config.json).');
  const p = config.pipeline ?? {};
  const maxLate = p.maxLateMinutes ?? 20;

  // Every run first checks for slots that never got a run (a timer that did not fire) and reports them once.
  const missed = missedSlots(times, config.audience.timezone, now, {maxLateMinutes: maxLate});
  if (missed.length) {
    for (const slot of missed) markMissed(slot);
    const labels = missed.map((slot) => formatTime(slot, config));
    log(`Missed slot(s) with no run: ${labels.join(', ')}`);
    await notify(missedSlotsEmail(config, {labels}), {log});
  }

  const slot = dueSlot(times, config.audience.timezone, now, {leadMinutes: p.leadMinutes ?? 60, maxLateMinutes: maxLate});
  if (!slot) {
    log(`No posting slot is due right now (slots: ${times.join(', ')}, ${config.audience.timezone}).`);
    return null;
  }
  const label = formatTime(slot, config);
  const claim = claimSlot(slot, {now});
  if (!claim.ok) {
    log(`Slot ${label}: ${claim.reason}.`);
    return null;
  }
  log(`\n=== Slot ${label} ===`);

  const maxAttempts = p.maxAttempts ?? 4;
  const failures = [];
  let episodeId = claim.claim.episodeId ?? null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (attempt > 1 && !canAttempt(slot, new Date(), {maxLateMinutes: maxLate})) {
      log('  no time left before the slot for another attempt');
      break;
    }
    log(`--- attempt ${attempt} of ${maxAttempts}`);
    try {
      const outcome = await attemptImpl(config, slot, {
        label,
        episodeId,
        log,
        onEpisode: (id) => {
          episodeId = id;
          updateClaim(slot, {episodeId: id}, `script ${id}`);
        },
      });
      if (outcome.status === 'published') {
        updateClaim(slot, {status: 'published', videoId: outcome.result.videoId, url: outcome.result.url, error: null}, outcome.scheduled ? 'scheduled' : 'published straight away (close to the slot)');
        return outcome.result;
      }
      if (outcome.status === 'waiting-approval') {
        updateClaim(slot, {status: 'held'}, 'waiting for approval (safety.requireApproval is on)');
        log(`Waiting for your approval: "shorts approve ${outcome.episode.id}", then "shorts publish".`);
        return null;
      }
      failures.push(`it was ready ${outcome.lateMinutes} minutes after the slot, too late to post (kept for review)`);
      break;
    } catch (error) {
      const reason = error.message.split('\n')[0];
      failures.push(reason);
      updateClaim(slot, {error: reason}, `attempt ${attempt} failed: ${reason}`);
      log(`  attempt ${attempt} failed: ${reason}`);
      if (error.fatal) break;
      if (attempt < maxAttempts) {
        // Busy AI needs a longer pause than a network or render hiccup.
        const wait = /No free AI|busy|resting/i.test(error.message) ? 4 * 60_000 : 90_000;
        if (!canAttempt(slot, new Date(Date.now() + wait), {maxLateMinutes: maxLate})) {
          log('  no time left before the slot for another attempt');
          break;
        }
        log(`  trying again in ${wait / 60_000} minute(s)`);
        await sleepImpl(wait);
      }
    }
  }

  updateClaim(slot, {status: 'skipped', error: failures.at(-1) ?? 'no attempt could run'}, `skipped after ${failures.length} failed attempt(s)`);
  const next = slotInstants(times, config.audience.timezone, new Date()).find((s) => s.getTime() > slot.getTime());
  await notify(slotFailedEmail(config, {slotLabel: label, nextLabel: next ? formatTime(next, config) : '', attempts: failures}), {log});
  const error = new Error(`Slot ${label} skipped after ${failures.length} failed attempt(s): ${failures.at(-1) ?? ''}`);
  error.skipped = true;
  throw error;
}

/** Imports a hand-written script (same shape as samples/sample-episode.json). */
export function addEpisode(config, file, log) {
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(`Could not read ${file}: ${error.message}`);
  }
  const cleaned = cleanEpisode(raw);
  const problems = validateEpisode(cleaned, config);
  if (problems.length) throw new Error(`This script has problems:\n- ${problems.join('\n- ')}`);

  const sources = (Array.isArray(raw.sources) ? raw.sources : [])
    .filter((source) => /^https?:\/\//i.test(source?.url ?? ''))
    .map((source, i) => ({id: `S${i + 1}`, title: String(source.title ?? ''), publisher: String(source.publisher ?? ''), date: null, url: String(source.url)}));
  const check = raw.factCheck
    ? {
        pass: raw.factCheck.pass === true,
        verdict: raw.factCheck.pass === true ? 'PASS' : 'FAIL',
        problems: (Array.isArray(raw.factCheck.problems) ? raw.factCheck.problems : []).map(String),
        report: String(raw.factCheck.report ?? ''),
      }
    : null;

  const episode = saveEpisode({
    id: newEpisodeId(cleaned.topic || cleaned.title),
    createdAt: new Date().toISOString(),
    status: 'scripted',
    source: 'manual',
    ...cleaned,
    ...(raw.whyNow ? {whyNow: String(raw.whyNow)} : {}),
    // Hand-written descriptions already list their sources.
    research: {query: '', sources: cleaned.description ? [] : sources},
    ...(check ? {factCheck: check} : {}),
  });
  addHistory({id: episode.id, topic: episode.topic, category: episode.category, createdAt: episode.createdAt});
  log(`Script imported: ${episode.id} (${wordTotal(episode)} words)`);
  return episode;
}

/** Builds the bundled sample episode end to end. Needs no API keys and is never uploaded. */
export async function makeDemo(config, log) {
  const sample = JSON.parse(fs.readFileSync(path.join(ROOT, 'samples', 'sample-episode.json'), 'utf8'));
  const cleaned = cleanEpisode(sample);
  const problems = validateEpisode(cleaned, config);
  if (problems.length) throw new Error(`The sample episode is invalid:\n- ${problems.join('\n- ')}`);
  const episode = saveEpisode({id: 'demo', createdAt: new Date().toISOString(), status: 'scripted', demo: true, ...cleaned});
  return stepBuild(config, episode.id, log);
}
