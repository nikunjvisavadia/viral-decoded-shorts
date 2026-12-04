import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';

process.env.TRENDSHORTS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'trendshorts-retry-'));
delete process.env.RETRY_URL;
delete process.env.ACTIONS_RUN_URL;
const {DEFAULTS, merge} = await import('../src/config.mjs');
const {canAttempt, runSlot} = await import('../src/pipeline.mjs');
const {readClaim, slotInstants, slotTimes} = await import('../src/slots.mjs');
const {retryInstructions, slotFailedEmail} = await import('../src/notify.mjs');
const {githubCrons, githubWorkflow} = await import('../src/schedule.mjs');

const config = DEFAULTS;

/** The next real slot, and a "now" one hour before it, so the retry timing checks pass. */
function upcomingSlot(offsetSlots = 0) {
  const slots = slotInstants(slotTimes(config), config.audience.timezone, new Date()).filter((s) => s.getTime() > Date.now() + 15 * 60_000);
  const slot = slots[offsetSlots];
  return {slot, now: new Date(slot.getTime() - 60 * 60_000)};
}

function harness(outcomes) {
  const calls = [];
  const emails = [];
  const sleeps = [];
  const attemptImpl = async (cfg, slot, {episodeId, onEpisode}) => {
    calls.push({episodeId});
    const next = outcomes.shift();
    if (typeof next === 'function') return next({onEpisode});
    if (next instanceof Error) throw next;
    return next;
  };
  return {
    calls,
    emails,
    sleeps,
    options: {
      log: () => {},
      attemptImpl,
      notify: async (mail) => emails.push(mail),
      sleepImpl: async (ms) => sleeps.push(ms),
    },
  };
}

const published = {status: 'published', result: {videoId: 'abc', url: 'https://youtube.com/shorts/abc'}, scheduled: true};

test('a slot that works first time is published with no email', async () => {
  const {slot, now} = upcomingSlot(0);
  const h = harness([published]);
  const result = await runSlot(config, {now, ...h.options});
  assert.equal(result.videoId, 'abc');
  assert.equal(readClaim(slot).status, 'published');
  assert.equal(h.emails.length, 0);
  // A second trigger for the same slot does nothing.
  const again = harness([published]);
  assert.equal(await runSlot(config, {now, ...again.options}), null);
  assert.equal(again.calls.length, 0);
});

test('failures are retried, and the video from an earlier attempt is reused', async () => {
  const {slot, now} = upcomingSlot(1);
  const h = harness([
    ({onEpisode}) => {
      onEpisode('ep-1');
      throw new Error('upload: connection reset');
    },
    new Error('No free AI could answer:\n- busy'),
    published,
  ]);
  const result = await runSlot(config, {now, ...h.options});
  assert.equal(result.url, 'https://youtube.com/shorts/abc');
  assert.equal(h.calls.length, 3);
  assert.equal(h.calls[1].episodeId, 'ep-1');
  assert.deepEqual(h.sleeps, [90_000, 240_000]); // busy AI waits longer
  assert.equal(readClaim(slot).status, 'published');
  assert.equal(readClaim(slot).notes.filter((n) => n.includes('failed')).length, 2);
});

test('after 4 failed attempts the slot is skipped and one email explains why', async () => {
  const {slot, now} = upcomingSlot(2);
  const h = harness([new Error('one'), new Error('two'), new Error('three'), new Error('four'), published]);
  await assert.rejects(() => runSlot(config, {now, ...h.options}), (error) => error.skipped === true);
  assert.equal(h.calls.length, 4);
  assert.equal(readClaim(slot).status, 'skipped');
  assert.equal(h.emails.length, 1);
  assert.match(h.emails[0].subject, /skipped after 4 tries/);
  assert.match(h.emails[0].text, /1\. one\n {2}2\. two\n {2}3\. three\n {2}4\. four/);
  assert.match(h.emails[0].text, /will run as normal/);
  // Skipped is final: the next trigger leaves it alone.
  assert.equal(await runSlot(config, {now, ...harness([published]).options}), null);
});

test('a broken sign-in stops at once and alerts', async () => {
  const {slot, now} = upcomingSlot(3);
  const fatal = Object.assign(new Error('YouTube sign-in failed: invalid_grant'), {fatal: true});
  const h = harness([fatal, published]);
  await assert.rejects(() => runSlot(config, {now, ...h.options}), /skipped after 1 failed attempt/);
  assert.equal(h.calls.length, 1);
  assert.equal(h.emails.length, 1);
  assert.match(h.emails[0].text, /invalid_grant/);
  assert.equal(readClaim(slot).status, 'skipped');
});

test('canAttempt leaves time to build before the late-posting limit', () => {
  const slot = new Date('2026-12-04T12:30:00Z');
  assert.equal(canAttempt(slot, new Date('2026-12-04T12:37:00Z')), true); // 7 min late: 13 left
  assert.equal(canAttempt(slot, new Date('2026-12-04T12:39:00Z')), false); // 9 min late: too tight
});

test('the alert email offers a retry link in the cloud, a command on the PC', () => {
  const mail = slotFailedEmail(config, {slotLabel: 'Fri 4 Dec, 06:00 pm', nextLabel: 'Fri 4 Dec, 09:00 pm', attempts: ['a', 'b']});
  assert.match(mail.subject, /^Trending Today: Fri 4 Dec, 06:00 pm Short skipped after 2 tries$/);
  assert.match(mail.text, /\(Fri 4 Dec, 09:00 pm\) will run as normal/);
  assert.match(mail.text, /node bin\/shorts\.mjs run --now/);
  process.env.RETRY_URL = 'https://github.com/me/repo/actions/workflows/shorts.yml';
  assert.match(retryInstructions(), /choose "now".*\nhttps:\/\/github\.com\/me\/repo\/actions\/workflows\/shorts\.yml$/s);
  delete process.env.RETRY_URL;
});

test('GitHub workflow: two UTC triggers per slot, secrets passed in, state saved', () => {
  // Slots 09:00, 13:00, 18:00, 21:00 IST -> runs at 08:00, 12:00, 17:00, 20:00 IST (02:30, 06:30, 11:30, 14:30 UTC).
  assert.deepEqual(githubCrons(config), [
    '27 2 * * *', '47 2 * * *',
    '27 6 * * *', '47 6 * * *',
    '27 11 * * *', '47 11 * * *',
    '27 14 * * *', '47 14 * * *',
  ]);
  const yaml = githubWorkflow(config);
  assert.match(yaml, /- cron: '27 2 \* \* \*'/);
  assert.match(yaml, /GEMINI_API_KEY: \$\{\{ secrets\.GEMINI_API_KEY \}\}/);
  assert.match(yaml, /YT_REFRESH_TOKEN: \$\{\{ secrets\.YT_REFRESH_TOKEN \}\}/);
  assert.match(yaml, /node bin\/shorts\.mjs \$\{\{ github\.event\.inputs\.mode == 'now' && 'run --now' \|\| github\.event\.inputs\.mode == 'review' && 'run --review' \|\| 'slot' \}\}/);
  assert.match(yaml, /options: \[slot, now, review\]/);
  const manual = githubWorkflow(config, {scheduled: false});
  assert.doesNotMatch(manual, /schedule:|cron:/);
  assert.match(manual, /on:\n {2}# Automatic timings are off.*\n {2}workflow_dispatch:/);
  assert.match(yaml, /git push --quiet origin HEAD:state/);
  assert.match(yaml, /'youtube-token\.json'/); // the token never goes into the state branch
  assert.match(yaml, /if: always\(\)/);
  assert.match(yaml, /npm ci --no-fund --no-audit --onnxruntime-node-install-cuda=skip/);
  assert.match(yaml, /if \[ ! -d data\/\.git \]; then .*exit 0; fi/);
  const two = merge(DEFAULTS, {publish: {slots: ['19:00']}});
  assert.deepEqual(githubCrons(two), ['27 12 * * *', '47 12 * * *']);
});
