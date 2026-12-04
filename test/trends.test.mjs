import assert from 'node:assert/strict';
import {test} from 'node:test';
import {DEFAULTS} from '../src/config.mjs';
import {categoryIdFor, fetchTrendSignals, normalizeVideo, parseIsoDuration, rankCandidates} from '../src/trends.mjs';

const NOW = Date.parse('2026-11-30T12:00:00Z');
const hoursAgo = (h) => new Date(NOW - h * 3_600_000).toISOString();

const item = (id, {views, hours, seconds = 40, channel = id, category = '28'}) => ({
  id,
  snippet: {title: `Video ${id}`, channelTitle: channel, channelId: channel, categoryId: category, publishedAt: hoursAgo(hours)},
  contentDetails: {duration: `PT${seconds}S`},
  statistics: {viewCount: String(views), likeCount: '10', commentCount: '2'},
});

test('parseIsoDuration', () => {
  assert.equal(parseIsoDuration('PT45S'), 45);
  assert.equal(parseIsoDuration('PT1M5S'), 65);
  assert.equal(parseIsoDuration('PT1H2M3S'), 3723);
  assert.equal(parseIsoDuration('P1DT1S'), 86401);
  assert.equal(parseIsoDuration('P0D'), 0);
  assert.equal(parseIsoDuration(undefined), 0);
});

test('normalizeVideo reads both video and search result shapes', () => {
  assert.equal(normalizeVideo(item('a', {views: 5, hours: 1})).category, 'Science & Technology');
  assert.equal(normalizeVideo({id: {videoId: 'xyz'}, snippet: {}}).id, 'xyz');
});

test('rankCandidates orders by views per hour, not total views', () => {
  const videos = [
    item('old-big', {views: 1_000_000, hours: 1000}),
    item('new-fast', {views: 200_000, hours: 10}),
  ].map(normalizeVideo);
  const ranked = rankCandidates(videos, {now: NOW});
  assert.deepEqual(ranked.map((v) => v.id), ['new-fast', 'old-big']);
  assert.equal(ranked[0].viewsPerHour, 20_000);
});

test('rankCandidates drops long videos, duplicates and channel floods', () => {
  const videos = [
    item('long', {views: 9_000_000, hours: 1, seconds: 900}),
    item('a1', {views: 500, hours: 1, channel: 'A'}),
    item('a2', {views: 400, hours: 1, channel: 'A'}),
    item('a3', {views: 300, hours: 1, channel: 'A'}),
    item('a1', {views: 500, hours: 1, channel: 'A'}),
    item('b1', {views: 100, hours: 1, channel: 'B'}),
  ].map(normalizeVideo);
  const ranked = rankCandidates(videos, {now: NOW, maxSeconds: 180, perChannel: 2});
  assert.deepEqual(ranked.map((v) => v.id), ['a1', 'a2', 'b1']);
});

test('categoryIdFor maps names back to YouTube ids', () => {
  assert.equal(categoryIdFor('Science & Technology'), '28');
  assert.equal(categoryIdFor('Not a category'), '24');
});

test('fetchTrendSignals sends the key in a header and survives a failed search', async () => {
  process.env.YT_API_KEY = 'test-key';
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({url: new URL(url), options});
    const u = new URL(url);
    const json = (body, ok = true, status = 200) => ({ok, status, statusText: 'x', json: async () => body});
    if (u.pathname.endsWith('/search')) {
      if (u.searchParams.get('q') === 'viral') return json({error: {message: 'quota'}}, false, 403);
      return json({items: [{id: {videoId: 's1'}}, {id: {videoId: 's2'}}]});
    }
    if (u.searchParams.get('chart') === 'mostPopular') return json({items: [item('p1', {views: 900, hours: 3, seconds: 600})]});
    return json({items: [item('s1', {views: 5000, hours: 5}), item('s2', {views: 100, hours: 5})]});
  };
  const logs = [];
  const signals = await fetchTrendSignals(DEFAULTS, {fetchImpl, now: NOW, log: (m) => logs.push(m)});
  delete process.env.YT_API_KEY;

  assert.deepEqual(signals.shorts.map((v) => v.id), ['s1', 's2']); // p1 is 10 minutes long
  assert.deepEqual(signals.popular.map((v) => v.id), ['p1']);
  assert.ok(logs.some((m) => m.includes('viral')));
  for (const call of calls) {
    assert.equal(call.options.headers['X-goog-api-key'], 'test-key');
    assert.ok(!call.url.search.includes('test-key'));
  }
  const search = calls.find((c) => c.url.pathname.endsWith('/search')).url.searchParams;
  assert.equal(search.get('videoDuration'), 'short');
  assert.equal(search.get('regionCode'), 'IN');
  assert.equal(search.get('publishedAfter'), hoursAgo(DEFAULTS.research.lookbackHours));
});

test('fetchTrendSignals explains a missing key', async () => {
  delete process.env.YT_API_KEY;
  await assert.rejects(() => fetchTrendSignals(DEFAULTS, {fetchImpl: async () => ({})}), /YT_API_KEY/);
});
