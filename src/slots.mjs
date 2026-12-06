// Posting slots: which slot a run should fill, and a small claim file per slot
// so two runs never make a Short for the same time.

import fs from 'node:fs';
import path from 'node:path';
import {DATA_DIR} from './config.mjs';
import {scheduleTimes, zoneParts, zonedToUtc} from './youtube.mjs';

const SLOTS_DIR = path.join(DATA_DIR, 'slots');

/** The configured posting times, e.g. ["09:00", "13:00", "18:00", "21:00"]. */
export function slotTimes(config) {
  return scheduleTimes(config.publish.slots ?? config.publish.scheduleAt);
}

/** Slot instants from yesterday to tomorrow, oldest first. */
export function slotInstants(times, timeZone, now = new Date()) {
  const today = zoneParts(now, timeZone);
  const out = [];
  for (let offset = -1; offset <= 1; offset++) {
    const day = new Date(Date.UTC(today.year, today.month - 1, today.day + offset));
    for (const time of times) {
      const [hour, minute] = time.split(':').map(Number);
      out.push(zonedToUtc(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), hour, minute, timeZone));
    }
  }
  return out.sort((a, b) => a - b);
}

/**
 * The slot a run starting `now` should fill: the earliest one that is at most
 * `leadMinutes + earlyGraceMinutes` away and not more than `maxLateMinutes` past.
 */
export function dueSlot(times, timeZone, now = new Date(), {leadMinutes = 60, maxLateMinutes = 20, earlyGraceMinutes = 30} = {}) {
  const from = now.getTime() - maxLateMinutes * 60_000;
  const to = now.getTime() + (leadMinutes + earlyGraceMinutes) * 60_000;
  return slotInstants(times, timeZone, now).find((slot) => slot.getTime() >= from && slot.getTime() <= to) ?? null;
}

/** Schedule for the slot if there is still time, otherwise publish right away. */
export function publishTime(slot, now = new Date(), minLeadMinutes = 6) {
  return slot.getTime() - now.getTime() >= minLeadMinutes * 60_000 ? slot : null;
}

const claimFile = (slot) => path.join(SLOTS_DIR, `${slot.toISOString().replace(/[:.]/g, '-')}.json`);

export function readClaim(slot) {
  try {
    return JSON.parse(fs.readFileSync(claimFile(slot), 'utf8'));
  } catch {
    return null;
  }
}

function writeClaim(slot, claim) {
  fs.mkdirSync(SLOTS_DIR, {recursive: true});
  const file = claimFile(slot);
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(claim, null, 2));
  fs.renameSync(`${file}.tmp`, file);
  return claim;
}

const FINAL = ['published', 'held', 'skipped', 'missed'];

/**
 * Slots from the last day that are past their late-posting limit with no run
 * at all (the timer never started one). Only counts slots after the first run
 * ever recorded, so older history is not reported.
 */
export function missedSlots(times, timeZone, now = new Date(), {maxLateMinutes = 20, sinceHours = 26} = {}) {
  const claims = listClaims(3, now);
  if (!claims.length) return [];
  const firstRun = Math.min(...claims.map((c) => Date.parse(c.startedAt ?? c.slot)));
  const recorded = new Set(claims.map((c) => c.slot));
  return slotInstants(times, timeZone, now).filter(
    (slot) =>
      slot.getTime() < now.getTime() - maxLateMinutes * 60_000 &&
      slot.getTime() > now.getTime() - sinceHours * 3_600_000 &&
      slot.getTime() > firstRun &&
      !recorded.has(slot.toISOString()),
  );
}

/** Records a slot that never got a run, so it is reported once and shows in "status". */
export function markMissed(slot) {
  return writeClaim(slot, {
    slot: slot.toISOString(),
    status: 'missed',
    error: 'no run started for this slot (the timer did not fire)',
    updatedAt: new Date().toISOString(),
    notes: [],
  });
}

/** Takes the slot for this run, unless it is finished or another live run has it. */
export function claimSlot(slot, {now = new Date(), staleMinutes = 80} = {}) {
  const existing = readClaim(slot);
  if (existing && FINAL.includes(existing.status)) return {ok: false, reason: `this slot is already ${existing.status}`};
  if (existing?.status === 'running' && now.getTime() - Date.parse(existing.updatedAt) < staleMinutes * 60_000) {
    return {ok: false, reason: 'another run is already working on this slot'};
  }
  const claim = writeClaim(slot, {
    slot: slot.toISOString(),
    status: 'running',
    pid: process.pid,
    attempts: (existing?.attempts ?? 0) + 1,
    startedAt: now.toISOString(),
    updatedAt: now.toISOString(),
    // A video already made by an earlier run for this slot is reused.
    ...(existing?.episodeId ? {episodeId: existing.episodeId} : {}),
    notes: existing?.notes ?? [],
  });
  return {ok: true, claim};
}

export function updateClaim(slot, patch, note = '') {
  const existing = readClaim(slot) ?? {slot: slot.toISOString(), notes: []};
  const notes = note ? [...(existing.notes ?? []), `${new Date().toISOString()} ${note}`] : existing.notes ?? [];
  return writeClaim(slot, {...existing, ...patch, notes, updatedAt: new Date().toISOString()});
}

/** Claims for slots from the last `days` days, oldest first. */
export function listClaims(days = 2, now = new Date()) {
  if (!fs.existsSync(SLOTS_DIR)) return [];
  return fs
    .readdirSync(SLOTS_DIR)
    .filter((name) => name.endsWith('.json'))
    .map((name) => {
      try {
        return JSON.parse(fs.readFileSync(path.join(SLOTS_DIR, name), 'utf8'));
      } catch {
        return null;
      }
    })
    .filter((claim) => claim && now.getTime() - Date.parse(claim.slot) < days * 86_400_000)
    .sort((a, b) => a.slot.localeCompare(b.slot));
}
