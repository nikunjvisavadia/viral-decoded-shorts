// Reads what is trending through the official YouTube Data API (no scraping).
// Docs: https://developers.google.com/youtube/v3/docs

const API = 'https://www.googleapis.com/youtube/v3';

export const CATEGORIES = {
  1: 'Film & Animation',
  2: 'Autos & Vehicles',
  10: 'Music',
  15: 'Pets & Animals',
  17: 'Sports',
  19: 'Travel & Events',
  20: 'Gaming',
  22: 'People & Blogs',
  23: 'Comedy',
  24: 'Entertainment',
  25: 'News & Politics',
  26: 'Howto & Style',
  27: 'Education',
  28: 'Science & Technology',
  29: 'Nonprofits & Activism',
};

export function categoryIdFor(name, fallback = '24') {
  const wanted = String(name ?? '').toLowerCase();
  const match = Object.entries(CATEGORIES).find(([, label]) => label.toLowerCase() === wanted);
  return match ? match[0] : fallback;
}

/** "PT1M5S" -> 65 */
export function parseIsoDuration(value) {
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(value ?? '');
  if (!m) return 0;
  return (Number(m[1]) || 0) * 86400 + (Number(m[2]) || 0) * 3600 + (Number(m[3]) || 0) * 60 + (Number(m[4]) || 0);
}

export function normalizeVideo(item) {
  const snippet = item.snippet ?? {};
  const stats = item.statistics ?? {};
  return {
    id: typeof item.id === 'string' ? item.id : item.id?.videoId,
    title: snippet.title ?? '',
    channel: snippet.channelTitle ?? '',
    channelId: snippet.channelId ?? '',
    category: CATEGORIES[snippet.categoryId] ?? 'Other',
    publishedAt: snippet.publishedAt ?? null,
    seconds: parseIsoDuration(item.contentDetails?.duration),
    views: Number(stats.viewCount ?? 0),
    likes: Number(stats.likeCount ?? 0),
    comments: Number(stats.commentCount ?? 0),
  };
}

/**
 * Ranks videos by how fast they are collecting views (views per hour since upload),
 * which is what "trending" means in practice. Caps videos per channel so one
 * creator cannot dominate the list.
 */
export function rankCandidates(videos, {now = Date.now(), limit = 25, perChannel = 2, maxSeconds = Infinity} = {}) {
  const seen = new Set();
  const perChannelCount = new Map();
  return videos
    .filter((video) => {
      if (!video.id || seen.has(video.id)) return false;
      seen.add(video.id);
      return video.seconds > 0 && video.seconds <= maxSeconds && video.publishedAt;
    })
    .map((video) => {
      const hoursOld = Math.max(1, (now - Date.parse(video.publishedAt)) / 3_600_000);
      return {...video, hoursOld: Math.round(hoursOld), viewsPerHour: Math.round(video.views / hoursOld)};
    })
    .sort((a, b) => b.viewsPerHour - a.viewsPerHour)
    .filter((video) => {
      const key = video.channelId || video.channel;
      const count = perChannelCount.get(key) ?? 0;
      perChannelCount.set(key, count + 1);
      return count < perChannel;
    })
    .slice(0, limit);
}

async function call(pathname, params, key, fetchImpl) {
  const url = new URL(`${API}/${pathname}`);
  for (const [name, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') url.searchParams.set(name, String(value));
  }
  // The key travels in a header, not the URL, so it never lands in logs.
  const response = await fetchImpl(url, {headers: {'X-goog-api-key': key, Accept: 'application/json'}});
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(`YouTube API "${pathname}" failed (${response.status}): ${body?.error?.message ?? response.statusText}`);
  }
  return body;
}

async function videosByIds(ids, key, fetchImpl) {
  const out = [];
  for (let i = 0; i < ids.length; i += 50) {
    const body = await call(
      'videos',
      {part: 'snippet,contentDetails,statistics', id: ids.slice(i, i + 50).join(','), maxResults: 50},
      key,
      fetchImpl,
    );
    out.push(...(body.items ?? []).map(normalizeVideo));
  }
  return out;
}

/**
 * Returns {shorts, popular}: fast-rising short videos from the last few days, and
 * the region's overall most-popular chart. Costs 1 call from the "videos.list"
 * pool per 50 videos and 1 search call per query (default search allowance: 100 a day).
 */
export async function fetchTrendSignals(config, {fetchImpl = fetch, now = Date.now(), log = () => {}} = {}) {
  const key = process.env.YT_API_KEY;
  if (!key) throw new Error('YT_API_KEY is not set (see .env.example).');
  const {region, language} = config.audience;
  const {lookbackHours, maxShortSeconds, searchQueries, candidates} = config.research;

  const chart = await call(
    'videos',
    {part: 'snippet,contentDetails,statistics', chart: 'mostPopular', regionCode: region, maxResults: 50},
    key,
    fetchImpl,
  );
  const popular = (chart.items ?? []).map(normalizeVideo);

  const publishedAfter = new Date(now - lookbackHours * 3_600_000).toISOString();
  const ids = new Set();
  for (const query of searchQueries) {
    try {
      const found = await call(
        'search',
        {
          part: 'snippet',
          type: 'video',
          videoDuration: 'short',
          order: 'viewCount',
          publishedAfter,
          regionCode: region,
          relevanceLanguage: language,
          maxResults: 50,
          q: query,
        },
        key,
        fetchImpl,
      );
      for (const item of found.items ?? []) if (item.id?.videoId) ids.add(item.id.videoId);
    } catch (error) {
      log(`  search "${query}" skipped: ${error.message}`);
    }
  }
  const recent = ids.size ? await videosByIds([...ids], key, fetchImpl) : [];

  return {
    fetchedAt: new Date(now).toISOString(),
    region,
    shorts: rankCandidates([...recent, ...popular], {now, limit: candidates, maxSeconds: maxShortSeconds}),
    popular: rankCandidates(popular, {now, limit: 15}),
  };
}

/** Compact, prompt-friendly view of the signals. */
export function summarizeSignals(signals) {
  const row = (video) => ({
    title: video.title,
    channel: video.channel,
    category: video.category,
    seconds: video.seconds,
    views: video.views,
    hoursOld: video.hoursOld,
    viewsPerHour: video.viewsPerHour,
  });
  return {risingShorts: signals.shorts.map(row), mostPopularChart: signals.popular.map(row)};
}
