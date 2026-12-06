import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';

process.env.TRENDSHORTS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'trendshorts-missed-'));
const {DEFAULTS} = await import('../src/config.mjs');
const {runSlot} = await import('../src/pipeline.mjs');
const {claimSlot, missedSlots, readClaim, updateClaim} = await import('../src/slots.mjs');
const {missedSlotsEmail} = await import('../src/notify.mjs');

const SLOTS = DEFAULTS.publish.slots;
const IST = DEFAULTS.audience.timezone;
const at = (iso) => new Date(iso);

test('slots with no run at all are reported once, and only after automation began', async () => {
  // 6 Dec, 09:00 IST was posted; 13:00 and 18:00 IST never got a run.
  const nine = at('2026-12-06T03:30:00Z');
  claimSlot(nine, {now: at('2026-12-06T02:57:00Z')});
  updateClaim(nine, {status: 'published'});

  const evening = at('2026-12-06T13:30:00Z'); // 19:00 IST, before the 21:00 slot is due
  assert.deepEqual(
    missedSlots(SLOTS, IST, evening).map((s) => s.toISOString()),
    ['2026-12-06T07:30:00.000Z', '2026-12-06T12:30:00.000Z'],
  );

  const emails = [];
  const options = {now: evening, log: () => {}, notify: async (mail) => emails.push(mail)};
  await runSlot(DEFAULTS, options); // no slot due at 19:00 IST, but the check runs anyway
  assert.equal(emails.length, 1);
  assert.match(emails[0].subject, /2 slots were missed/);
  assert.match(emails[0].text, /Sun, 6 Dec, 01:00 pm/);
  assert.match(emails[0].text, /Asia\/Kolkata/);
  assert.equal(readClaim(at('2026-12-06T07:30:00Z')).status, 'missed');

  // The next run does not repeat the alert.
  await runSlot(DEFAULTS, options);
  assert.equal(emails.length, 1);
});

test('nothing is reported from before the first run ever recorded', () => {
  // At 07:30 IST on 6 Dec, the 5 Dec slots are older than the first recorded run (02:57 UTC on 6 Dec).
  assert.deepEqual(missedSlots(SLOTS, IST, at('2026-12-06T02:00:00Z')), []);
});

test('missed-slot email wording', () => {
  const one = missedSlotsEmail(DEFAULTS, {labels: ['Sat, 5 Dec, 01:00 pm']});
  assert.match(one.subject, /a slot was missed \(no run started\)/);
  assert.match(one.text, /^A posting slot for/);
});
