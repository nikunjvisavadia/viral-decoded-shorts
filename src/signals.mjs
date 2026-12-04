// Free trend signals, merged into one ranked list of candidate topics.
//   Google Trends   - what people in the country are searching for right now
//   Google News     - top stories, plus the entertainment/tech/sports/science sections
//   Wikipedia       - most-read articles from the country (with day-on-day spikes)
//   YouTube         - fast-rising short videos (needs the free YT_API_KEY)
// Only YouTube needs a key; the others are public feeds.

import {fetchJson, fetchText, mapLimit} from './http.mjs';
import {parseDate, rssItems, splitPublisher, stripTags, tagText, blocks} from './rss.mjs';
import {candidateProblem} from './safety.mjs';
import {fetchTrendSignals} from './trends.mjs';

const hoursSince = (iso, now) => (iso ? Math.max(0, (now - Date.parse(iso)) / 3_600_000) : null);

/** Newer stories score higher: +1 when brand new, fading to 0 after ~a day. */
const freshness = (hours) => (hours === null ? 0 : Math.max(0, 1 - hours / 24));

const log10 = (n) => Math.log10(Math.max(1, n));

export function parseTraffic(value) {
  const match = /([\d,.]+)\s*([KkMm]?)\+?/.exec(String(value ?? ''));
  if (!match) return 0;
  const base = Number(match[1].replace(/,/g, ''));
  const unit = match[2].toLowerCase();
  return Math.round(base * (unit === 'k' ? 1e3 : unit === 'm' ? 1e6 : 1));
}

export function parseGoogleTrends(xml, now = Date.now()) {
  return rssItems(xml).map((item) => {
    const traffic = parseTraffic(tagText(item, 'ht:approx_traffic'));
    const startedAt = parseDate(tagText(item, 'pubDate'));
    const headlines = blocks(item, 'ht:news_item').map((news) => ({
      title: stripTags(tagText(news, 'ht:news_item_title')),
      source: tagText(news, 'ht:news_item_source'),
      url: tagText(news, 'ht:news_item_url'),
    }));
    const hours = hoursSince(startedAt, now);
    return {
      kind: 'search',
      title: tagText(item, 'title'),
      detail: `${traffic.toLocaleString('en-IN')}+ Google searches${hours === null ? '' : `, started ${hours.toFixed(0)}h ago`}`,
      startedAt,
      score: 1 + log10(traffic) * 0.8 + freshness(hours) * 1.5,
      headlines: headlines.filter((h) => h.title),
    };
  });
}

export function parseGoogleNews(xml, section, now = Date.now()) {
  return rssItems(xml).map((item, index) => {
    const {title, publisher} = splitPublisher(stripTags(tagText(item, 'title')));
    const publishedAt = parseDate(tagText(item, 'pubDate'));
    const hours = hoursSince(publishedAt, now);
    return {
      kind: `news:${section.toLowerCase()}`,
      title,
      detail: `${section.toLowerCase()} news, ${publisher || 'unknown source'}${hours === null ? '' : `, ${hours.toFixed(0)}h ago`}`,
      startedAt: publishedAt,
      // Feeds are ranked by Google: earlier items matter more.
      score: 1.6 + Math.max(0, 1 - index / 15) + freshness(hours),
      headlines: [{title, source: publisher, url: ''}],
    };
  });
}

/** Wikipedia's most-read list from one country, with day-on-day movement. */
export function parseWikipediaTop(today, previous) {
  const pick = (json) =>
    (json?.items?.[0]?.articles ?? []).filter(
      (a) => a.project === 'en.wikipedia' && !a.article.includes(':') && a.article !== 'Main_Page' && !a.article.startsWith('.'),
    );
  const before = new Map(pick(previous).map((a) => [a.article, a.views_ceil ?? a.views ?? 0]));
  return pick(today)
    .slice(0, 25)
    .map((a) => {
      const views = a.views_ceil ?? a.views ?? 0;
      const prev = before.get(a.article);
      const spike = prev ? views / prev : null;
      const label = prev === undefined ? 'new in the top list today' : `${spike >= 1 ? '+' : ''}${Math.round((spike - 1) * 100)}% on the day`;
      return {
        kind: 'wikipedia',
        title: a.article.replace(/_/g, ' '),
        detail: `${views.toLocaleString('en-IN')} Wikipedia reads from India, ${label}`,
        startedAt: null,
        score: 0.6 + log10(views) * 0.45 + (prev === undefined ? 1 : spike >= 2 ? 0.8 : 0),
        headlines: [],
      };
    });
}

export function youtubeCandidates(signals) {
  const clean = (title) => title.replace(/#[\p{L}\p{N}_]+/gu, '').replace(/\s+/g, ' ').trim();
  const rows = [
    ...signals.shorts.slice(0, 12).map((v) => ({...v, chart: 'rising short'})),
    ...signals.popular.slice(0, 10).map((v) => ({...v, chart: 'most-popular chart'})),
  ];
  return rows
    .filter((v) => clean(v.title))
    .map((v) => ({
      kind: 'youtube',
      title: clean(v.title),
      detail: `YouTube ${v.chart}, ${v.category}, ${v.viewsPerHour.toLocaleString('en-IN')} views/hour`,
      startedAt: v.publishedAt,
      score: 0.4 + log10(v.viewsPerHour) * 0.45,
      headlines: [],
    }));
}

// Common words plus generic media words ("live", "trailer", "score") that would
// otherwise make unrelated stories look like the same story.
const STOP = new Set(
  (
    'the a an and or of to in on for with from at by is are was were be this that it its as after over new how why what who ' +
    'will can about into than more most just out up vs his her their our your you all one two not has have had get gets ' +
    'live latest news world official trailer teaser video videos song songs full episode review reviews update updates ' +
    'today day days week score scores schedule stats collection box office first season game match highlights watch ' +
    'explained shorts short viral trending reveal release released set sets know need here there big top best'
  ).split(' '),
);

export const tokens = (text) =>
  new Set(
    String(text)
      .toLowerCase()
      .normalize('NFKC')
      .replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 3 && !STOP.has(w) && !/^\d+$/.test(w)),
  );

// "ramayan" and "ramayana" are the same word for matching purposes.
const sameWord = (a, b) => a === b || (Math.min(a.length, b.length) >= 5 && (a.startsWith(b) || b.startsWith(a)));

export function overlap(a, b) {
  const A = [...tokens(a)];
  const B = [...tokens(b)];
  let shared = 0;
  for (const word of A) if (B.some((other) => sameWord(word, other))) shared++;
  return {shared, ratio: shared / Math.max(1, Math.min(A.length, B.length))};
}

/** Same story in several sources is a much stronger signal: boost those. */
export function crossReference(candidates) {
  for (const c of candidates) c.alsoIn = new Set();
  for (let i = 0; i < candidates.length; i++) {
    for (let j = i + 1; j < candidates.length; j++) {
      const a = candidates[i];
      const b = candidates[j];
      if (a.kind === b.kind) continue;
      const {shared, ratio} = overlap(a.title, b.title);
      if (shared >= 2 || (shared === 1 && ratio === 1 && tokens(a.title).size === 1 && tokens(b.title).size === 1)) {
        a.alsoIn.add(b.kind);
        b.alsoIn.add(a.kind);
      }
    }
  }
  for (const c of candidates) {
    c.score += Math.min(2, c.alsoIn.size * 0.9);
    c.alsoIn = [...c.alsoIn];
  }
  return candidates;
}

/** True when a candidate is the same story as something covered recently. */
export function alreadyCovered(title, recentTopics) {
  return recentTopics.some((topic) => {
    const {shared, ratio} = overlap(title, topic);
    return shared >= 2 && ratio >= 0.5;
  });
}

function wikiDay(offsetDays, now) {
  const d = new Date(now - offsetDays * 86_400_000);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}/${p(d.getUTCMonth() + 1)}/${p(d.getUTCDate())}`;
}

/**
 * Collects every source (each one is optional: a failing feed is logged and skipped)
 * and returns {candidates, rejected, sources}.
 */
export async function gatherSignals(config, {recentTopics = [], now = Date.now(), log = () => {}, fetchImpl = fetch} = {}) {
  const {region, language} = config.audience;
  const ceid = `${region}:${language}`;
  const hl = `${language}-${region}`;
  const sections = config.research.newsSections ?? ['ENTERTAINMENT', 'TECHNOLOGY', 'SPORTS', 'SCIENCE'];
  const status = [];
  const all = [];

  const jobs = [
    async () => {
      const r = await fetchText(`https://trends.google.com/trending/rss?geo=${region}`, {fetchImpl});
      if (!r.ok) throw new Error(`HTTP ${r.status || r.error}`);
      return ['Google Trends', parseGoogleTrends(r.text, now)];
    },
    async () => {
      const r = await fetchText(`https://news.google.com/rss?hl=${hl}&gl=${region}&ceid=${ceid}`, {fetchImpl});
      if (!r.ok) throw new Error(`HTTP ${r.status || r.error}`);
      return ['Google News top stories', parseGoogleNews(r.text, 'TOP', now).slice(0, 12)];
    },
    ...sections.map((section) => async () => {
      const url = `https://news.google.com/rss/headlines/section/topic/${section}?hl=${hl}&gl=${region}&ceid=${ceid}`;
      const r = await fetchText(url, {fetchImpl});
      if (!r.ok) throw new Error(`HTTP ${r.status || r.error}`);
      return [`Google News ${section.toLowerCase()}`, parseGoogleNews(r.text, section, now).slice(0, 10)];
    }),
    async () => {
      const base = `https://wikimedia.org/api/rest_v1/metrics/pageviews/top-per-country/${region}/all-access`;
      // Yesterday's list can take a few hours to appear; fall back a day if needed.
      let today = await fetchJson(`${base}/${wikiDay(1, now)}`, {fetchImpl, retries: 0});
      let offset = 1;
      if (!today.ok) {
        today = await fetchJson(`${base}/${wikiDay(2, now)}`, {fetchImpl, retries: 0});
        offset = 2;
      }
      if (!today.ok) throw new Error(`HTTP ${today.status || today.error}`);
      const previous = await fetchJson(`${base}/${wikiDay(offset + 1, now)}`, {fetchImpl, retries: 0});
      return ['Wikipedia most-read', parseWikipediaTop(today.json, previous.json)];
    },
    async () => {
      if (!process.env.YT_API_KEY) return ['YouTube', []];
      const signals = await fetchTrendSignals(config, {fetchImpl, now, log});
      return ['YouTube', youtubeCandidates(signals)];
    },
  ];

  const results = await mapLimit(jobs, 4, async (job) => {
    try {
      return await job();
    } catch (error) {
      return [null, [], error.message];
    }
  });
  results.forEach(([name, items, error], i) => {
    if (error) status.push(`source ${i + 1} failed: ${error}`);
    else {
      status.push(`${name}: ${items.length}`);
      all.push(...items);
    }
  });

  crossReference(all);
  const rejected = [];
  const candidates = [];
  const seen = new Set();
  for (const c of all.sort((a, b) => b.score - a.score)) {
    const key = [...tokens(c.title)].sort().join(' ');
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const vague = c.kind !== 'search' && tokens(c.title).size < 2;
    const problem =
      candidateProblem(c) || (alreadyCovered(c.title, recentTopics) ? 'covered recently' : '') || (vague ? 'too vague to explain' : '');
    if (problem) rejected.push({title: c.title, kind: c.kind, problem});
    else candidates.push(c);
  }
  const limit = config.research.candidates ?? 40;
  const top = candidates.slice(0, limit).map((c, i) => ({...c, id: `C${i + 1}`, score: Number(c.score.toFixed(2))}));
  log(`  trend sources: ${status.join(', ')}`);
  log(`  ${top.length} candidate topics kept, ${rejected.length} filtered out as sensitive or already covered`);
  return {candidates: top, rejected, sources: status, gatheredAt: new Date(now).toISOString()};
}

/** Compact text table of candidates for the topic-picking prompt. */
export function describeCandidates(candidates) {
  return candidates
    .map((c) => {
      const extra = c.alsoIn?.length ? ` | also trending in: ${c.alsoIn.join(', ')}` : '';
      const news = c.headlines?.length ? ` | headlines: ${c.headlines.slice(0, 2).map((h) => h.title).join(' / ')}` : '';
      return `${c.id} [${c.kind}] ${c.title} | ${c.detail}${extra}${news}`;
    })
    .join('\n');
}
