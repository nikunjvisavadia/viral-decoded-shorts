import assert from 'node:assert/strict';
import {test} from 'node:test';
import {DEFAULTS, merge} from '../src/config.mjs';
import {buildMetadata, localDay, nextFreeSlot, nextPublishTime, scheduleTimes} from '../src/youtube.mjs';

const episode = {
  title: "Why India landed at the Moon's south pole",
  description: 'About the landing.',
  tags: ['isro', 'moon'],
  category: 'Science & Technology',
};

test('nextPublishTime picks today when the time is still ahead (India is UTC+5:30)', () => {
  const now = new Date('2026-11-30T06:00:00Z'); // 11:30 in India
  assert.equal(nextPublishTime('19:00', 'Asia/Kolkata', now).toISOString(), '2026-11-30T13:30:00.000Z');
});

test('nextPublishTime rolls to tomorrow when the time has passed or is too close', () => {
  const evening = new Date('2026-11-30T14:00:00Z'); // 19:30 in India
  assert.equal(nextPublishTime('19:00', 'Asia/Kolkata', evening).toISOString(), '2026-12-01T13:30:00.000Z');
  const tooClose = new Date('2026-11-30T13:20:00Z'); // 10 minutes before
  assert.equal(nextPublishTime('19:00', 'Asia/Kolkata', tooClose).toISOString(), '2026-12-01T13:30:00.000Z');
});

test('nextPublishTime handles daylight-saving zones and bad input', () => {
  const summer = new Date('2026-07-01T10:00:00Z');
  assert.equal(nextPublishTime('18:00', 'America/New_York', summer).toISOString(), '2026-07-01T22:00:00.000Z');
  const winter = new Date('2026-12-01T10:00:00Z');
  assert.equal(nextPublishTime('18:00', 'America/New_York', winter).toISOString(), '2026-12-01T23:00:00.000Z');
  assert.equal(nextPublishTime('', 'Asia/Kolkata'), null);
  assert.equal(nextPublishTime('25:00', 'Asia/Kolkata'), null);
});

test('scheduleTimes accepts one time, a comma list or an array, and drops bad entries', () => {
  assert.deepEqual(scheduleTimes('19:00'), ['19:00']);
  assert.deepEqual(scheduleTimes('19:00, 13:00, 19:00'), ['13:00', '19:00']);
  assert.deepEqual(scheduleTimes(['21:30', 'lunch', '9:05']), ['9:05', '21:30']);
  assert.deepEqual(scheduleTimes(''), []);
  assert.deepEqual(scheduleTimes(undefined), []);
});

test('nextFreeSlot spreads a batch over consecutive days', () => {
  const now = new Date('2026-12-01T00:19:00Z'); // 05:49 on 1 December in India
  const taken = [];
  const slots = [];
  for (let i = 0; i < 3; i++) {
    const slot = nextFreeSlot(['19:00'], 'Asia/Kolkata', taken, now);
    slots.push(slot.toISOString());
    taken.push(slot.toISOString());
  }
  assert.deepEqual(slots, ['2026-12-01T13:30:00.000Z', '2026-12-02T13:30:00.000Z', '2026-12-03T13:30:00.000Z']);
});

test('nextFreeSlot fills several slots a day in order and crosses month ends', () => {
  const now = new Date('2026-12-30T12:00:00Z'); // 17:30 on 30 December in India
  const taken = [];
  const slots = [];
  for (let i = 0; i < 4; i++) {
    const slot = nextFreeSlot(['13:00', '19:00'], 'Asia/Kolkata', taken, now);
    slots.push(slot.toISOString());
    taken.push(slot.toISOString());
  }
  assert.deepEqual(slots, ['2026-12-30T13:30:00.000Z', '2026-12-31T07:30:00.000Z', '2026-12-31T13:30:00.000Z', '2027-01-01T07:30:00.000Z']);
  assert.equal(nextFreeSlot([], 'Asia/Kolkata', [], now), null);
});

test('localDay uses the channel time zone, not UTC', () => {
  assert.equal(localDay('Asia/Kolkata', new Date('2026-11-30T20:00:00Z')), '2026-12-01');
  assert.equal(localDay('UTC', new Date('2026-11-30T20:00:00Z')), '2026-11-30');
});

test('buildMetadata: no slots means public right away', () => {
  const meta = buildMetadata(episode, merge(DEFAULTS, {publish: {slots: []}}));
  assert.equal(meta.status.privacyStatus, 'public');
  assert.equal(meta.status.publishAt, undefined);
  assert.equal(meta.status.selfDeclaredMadeForKids, false);
  assert.equal(meta.snippet.categoryId, '28');
  assert.ok(meta.snippet.description.endsWith('#Shorts'));
  assert.equal(meta.snippet.defaultAudioLanguage, 'en-IN');
});

test('buildMetadata: the default four slots fill in order', () => {
  const now = new Date('2026-12-03T04:00:00Z'); // 09:30 IST: next slot is 13:00
  assert.equal(buildMetadata(episode, DEFAULTS, now).status.publishAt, '2026-12-03T07:30:00.000Z');
  const meta = buildMetadata(episode, DEFAULTS, now, {taken: ['2026-12-03T07:30:00.000Z']});
  assert.equal(meta.status.publishAt, '2026-12-03T12:30:00.000Z'); // 18:00
  assert.equal(meta.status.privacyStatus, 'private');
});

test('buildMetadata: an explicit time (or null for now) overrides the slots', () => {
  const at = new Date('2026-12-03T12:30:00Z');
  assert.equal(buildMetadata(episode, DEFAULTS, new Date('2026-12-03T11:30:00Z'), {publishAt: at}).status.publishAt, at.toISOString());
  const now = buildMetadata(episode, DEFAULTS, new Date('2026-12-03T12:27:00Z'), {publishAt: null});
  assert.equal(now.status.privacyStatus, 'public');
  assert.equal(now.status.publishAt, undefined);
});

test('buildMetadata: unlisted stays unlisted and long titles are cut to 100', () => {
  const config = merge(DEFAULTS, {publish: {privacy: 'unlisted', addShortsHashtag: false, containsSyntheticMedia: true}});
  const meta = buildMetadata({...episode, title: 'x'.repeat(140)}, config);
  assert.equal(meta.status.privacyStatus, 'unlisted');
  assert.equal(meta.status.publishAt, undefined);
  assert.equal(meta.status.containsSyntheticMedia, true);
  assert.equal(meta.snippet.title.length, 100);
  assert.equal(meta.snippet.description, 'About the landing.\n\n#Isro #Moon #Tech');
});

test('buildMetadata: one line of up to 15 hashtags, the story first, then the category and the channel', () => {
  const config = merge(DEFAULTS, {publish: {hashtags: ['ViralDecoded', 'Trending', 'TrendingNow', 'India']}});
  const story = {...episode, hashtags: ['Chandrayaan3', 'ISRO', 'moon landing', 'SpaceNews', 'trending', '#Science', 'IndiaInSpace', 'Vikram', 'Pragyan', 'MoonMission', 'SouthPole']};
  const line = buildMetadata(story, config).snippet.description.split('\n').at(-1);
  const tags = line.split(' ');
  assert.equal(tags.length, 15);
  assert.deepEqual(tags.slice(0, 3), ['#Chandrayaan3', '#ISRO', '#MoonLanding']);
  assert.deepEqual(tags.slice(-6), ['#Tech', '#ViralDecoded', '#Trending', '#TrendingNow', '#India', '#Shorts']);
  assert.ok(!tags.includes('#trending')); // no duplicates in another case
});

test('buildMetadata: hashtags already in the description are not repeated and count toward the limit', () => {
  const config = merge(DEFAULTS, {publish: {maxHashtags: 3}});
  const meta = buildMetadata({...episode, description: 'About the #Moon landing.', hashtags: ['Moon', 'ISRO', 'Space']}, config);
  assert.equal(meta.snippet.description, 'About the #Moon landing.\n\n#Tech #Shorts');
});
