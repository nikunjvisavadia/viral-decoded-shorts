import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';

// Slot claims are files under the data folder: use a throwaway one.
process.env.TRENDSHORTS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'trendshorts-test-'));
const {DEFAULTS, merge} = await import('../src/config.mjs');
const {claimSlot, dueSlot, listClaims, publishTime, readClaim, slotInstants, updateClaim} = await import('../src/slots.mjs');
const {runTimes, taskXml} = await import('../src/schedule.mjs');

const SLOTS = ['09:00', '13:00', '18:00', '21:00'];
const IST = 'Asia/Kolkata';
const at = (iso) => new Date(iso);

test('slotInstants covers yesterday to tomorrow in the channel time zone', () => {
  const list = slotInstants(SLOTS, IST, at('2026-12-03T06:00:00Z'));
  assert.equal(list.length, 12);
  assert.equal(list[4].toISOString(), '2026-12-03T03:30:00.000Z'); // 09:00 IST on the 3rd
  assert.equal(list[7].toISOString(), '2026-12-03T15:30:00.000Z'); // 21:00 IST
});

test('dueSlot: a run an hour before a slot picks that slot', () => {
  // 17:00 IST -> the 18:00 slot
  assert.equal(dueSlot(SLOTS, IST, at('2026-12-03T11:30:00Z')).toISOString(), '2026-12-03T12:30:00.000Z');
  // 20:05 IST -> the 21:00 slot
  assert.equal(dueSlot(SLOTS, IST, at('2026-12-03T14:35:00Z')).toISOString(), '2026-12-03T15:30:00.000Z');
  // 08:00 IST the next morning -> 09:00 slot of that day
  assert.equal(dueSlot(SLOTS, IST, at('2026-12-04T02:30:00Z')).toISOString(), '2026-12-04T03:30:00.000Z');
});

test('dueSlot: nothing is due far from any slot, and a woken PC may still catch a slot just missed', () => {
  assert.equal(dueSlot(SLOTS, IST, at('2026-12-03T04:30:00Z')), null); // 10:00 IST: 13:00 is 3h away
  // 18:10 IST: the 18:00 slot is 10 minutes past but within the 20-minute grace.
  assert.equal(dueSlot(SLOTS, IST, at('2026-12-03T12:40:00Z')).toISOString(), '2026-12-03T12:30:00.000Z');
  // 18:30 IST: too late for 18:00, and 21:00 is still too far.
  assert.equal(dueSlot(SLOTS, IST, at('2026-12-03T13:00:00Z')), null);
});

test('publishTime schedules ahead, or publishes now when the slot is too close', () => {
  const slot = at('2026-12-03T12:30:00Z');
  assert.equal(publishTime(slot, at('2026-12-03T12:00:00Z')), slot);
  assert.equal(publishTime(slot, at('2026-12-03T12:27:00Z')), null);
});

test('claims: one run per slot, retry after failure or a stale run, never after success', () => {
  const slot = at('2026-12-03T12:30:00Z');
  const t0 = at('2026-12-03T11:30:00Z');
  assert.equal(claimSlot(slot, {now: t0}).ok, true);
  const second = claimSlot(slot, {now: at('2026-12-03T11:40:00Z')});
  assert.equal(second.ok, false);
  assert.match(second.reason, /another run/);

  updateClaim(slot, {status: 'failed', error: 'network'}, 'network down');
  const retry = claimSlot(slot, {now: at('2026-12-03T11:50:00Z')});
  assert.equal(retry.ok, true);
  assert.equal(retry.claim.attempts, 2);
  assert.equal(readClaim(slot).notes.length, 1);

  updateClaim(slot, {status: 'published', url: 'https://youtube.com/shorts/x'});
  assert.match(claimSlot(slot, {now: at('2026-12-03T12:00:00Z')}).reason, /already published/);

  // A run that died without updating its claim is taken over once stale.
  const other = at('2026-12-03T15:30:00Z');
  claimSlot(other, {now: at('2026-12-03T14:30:00Z')});
  assert.equal(claimSlot(other, {now: at('2026-12-03T14:40:00Z')}).ok, false);
  assert.equal(claimSlot(other, {now: at('2026-12-03T16:00:00Z'), staleMinutes: 80}).ok, true);

  assert.equal(listClaims(2, at('2026-12-03T16:00:00Z')).length, 2);
});

test('scheduled task: one daily trigger per slot, an hour early, written in UTC', () => {
  const config = merge(DEFAULTS, {publish: {slots: SLOTS}});
  const runs = runTimes(config, at('2026-12-03T06:00:00Z'));
  assert.deepEqual(runs.map((r) => r.slot), SLOTS);
  assert.deepEqual(
    runs.map((r) => r.run.toISOString().slice(11, 16)),
    ['02:30', '06:30', '11:30', '14:30'], // 08:00, 12:00, 17:00, 20:00 IST
  );
  const xml = taskXml(config, {node: 'C:\\Program Files\\nodejs\\node.exe', now: at('2026-12-03T06:00:00Z')});
  assert.equal((xml.match(/<CalendarTrigger>/g) ?? []).length, 4);
  assert.match(xml, /<StartBoundary>2026-12-02T02:30:00Z<\/StartBoundary>/);
  assert.match(xml, /<WakeToRun>true<\/WakeToRun>/);
  assert.match(xml, /<DisallowStartIfOnBatteries>false<\/DisallowStartIfOnBatteries>/);
  assert.match(xml, /<Command>conhost\.exe<\/Command>/);
  assert.match(xml, /--headless "C:\\Program Files\\nodejs\\node\.exe" ".*shorts\.mjs" slot/);
  assert.throws(() => runTimes(merge(DEFAULTS, {publish: {slots: []}})), /No posting slots/);
});
