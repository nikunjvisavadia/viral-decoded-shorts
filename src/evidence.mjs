// The fact pack: free, keyless sources gathered for a chosen topic, numbered
// S1, S2, ... The AI may only use facts from these, the fact-check verifies
// against them, and the video description cites their real URLs (so no link
// in a description is ever made up by the AI).
//   Bing News RSS     - recent articles: headline, summary, date, publisher URL
//   Jina Reader       - the full text of the top articles (r.jina.ai, keyless)
//   Wikipedia         - background facts on the subject

import {fetchJson, fetchText, mapLimit} from './http.mjs';
import {parseDate, rssItems, stripTags, tagText} from './rss.mjs';

const clip = (text, max) => (text.length <= max ? text : `${text.slice(0, max).replace(/\s+\S*$/, '')} ...`);

export function realUrl(link) {
  try {
    const url = new URL(link);
    // Bing wraps publisher links as https://www.bing.com/news/apiclick.aspx?...&url=<real url>
    const inner = url.searchParams.get('url');
    return inner && /^https?:\/\//i.test(inner) ? inner : link;
  } catch {
    return link;
  }
}

export function parseBingNews(xml) {
  return rssItems(xml)
    .map((item) => ({
      title: stripTags(tagText(item, 'title')),
      publisher: stripTags(tagText(item, 'News:Source')),
      date: parseDate(tagText(item, 'pubDate')),
      url: realUrl(tagText(item, 'link')),
      text: stripTags(tagText(item, 'description')),
    }))
    .filter((item) => item.title && /^https?:\/\//i.test(item.url));
}

/** Readable article text from Jina Reader's markdown output. */
export function cleanReaderText(markdown) {
  let text = String(markdown ?? '');
  const body = text.indexOf('Markdown Content:');
  if (body >= 0) text = text.slice(body + 'Markdown Content:'.length);
  return text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ') // images
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1') // links -> their text
    .replace(/^\s*[-*+]\s.{0,60}$/gm, ' ') // short menu-like list lines
    .replace(/^#+\s*/gm, '')
    .replace(/[|*_>`]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const hostOf = (url) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
};

/**
 * Builds the fact pack for a topic. `extra` can carry headlines already known
 * from the trend data (e.g. Google Trends news items with publisher URLs).
 */
export async function buildEvidence(query, config, {extra = [], log = () => {}, fetchImpl = fetch, now = Date.now()} = {}) {
  const {region, language} = config.audience;
  const max = config.evidence ?? {};
  const maxArticles = max.articles ?? 6;
  const fullText = max.fullTextArticles ?? 3;
  const perSource = max.charsPerSource ?? 2500;

  const news = await fetchText(
    `https://www.bing.com/news/search?q=${encodeURIComponent(query)}&format=rss&setlang=${language}-${region}&cc=${region}`,
    {fetchImpl},
  );
  let articles = news.ok ? parseBingNews(news.text) : [];
  if (!news.ok) log(`  news search failed (${news.status || news.error})`);

  // Trend-feed headlines with real publisher links fill gaps.
  for (const h of extra) {
    if (h.url && /^https?:\/\//i.test(h.url) && !articles.some((a) => a.url === h.url)) {
      articles.push({title: h.title, publisher: h.source ?? '', date: null, url: h.url, text: ''});
    }
  }

  // Newest first within the last 10 days; one article per publisher.
  const maxAgeMs = 10 * 86_400_000;
  const seenHosts = new Set();
  articles = articles
    .filter((a) => !a.date || now - Date.parse(a.date) < maxAgeMs)
    .sort((a, b) => (Date.parse(b.date ?? 0) || 0) - (Date.parse(a.date ?? 0) || 0))
    .filter((a) => {
      const host = hostOf(a.url);
      if (!host || seenHosts.has(host)) return false;
      seenHosts.add(host);
      return true;
    })
    .slice(0, maxArticles);

  // Full text for the top few articles (keyless reader; failures keep the summary).
  await mapLimit(articles.slice(0, fullText), 3, async (article) => {
    const page = await fetchText(`https://r.jina.ai/${article.url}`, {
      fetchImpl,
      timeoutMs: 30000,
      retries: 1,
      headers: {Accept: 'text/plain'},
    });
    const text = page.ok ? cleanReaderText(page.text) : '';
    if (text.length > article.text.length + 200) article.text = text;
  });

  // Background from Wikipedia: the best-matching article's opening section.
  let wiki = null;
  const search = await fetchJson(
    `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&format=json&srlimit=1`,
    {fetchImpl, retries: 1},
  );
  const page = search.json?.query?.search?.[0]?.title;
  if (page) {
    const extract = await fetchJson(
      `https://en.wikipedia.org/w/api.php?action=query&prop=extracts&explaintext=1&exintro=1&redirects=1&format=json&titles=${encodeURIComponent(page)}`,
      {fetchImpl, retries: 1},
    );
    const text = Object.values(extract.json?.query?.pages ?? {})[0]?.extract ?? '';
    if (text.length > 200) {
      wiki = {
        title: `${page} (Wikipedia)`,
        publisher: 'Wikipedia',
        date: null,
        url: `https://en.wikipedia.org/wiki/${encodeURIComponent(page.replace(/ /g, '_'))}`,
        text: text.replace(/\s+/g, ' ').trim(),
      };
    }
  }

  const sources = [...articles, ...(wiki ? [wiki] : [])]
    .filter((s) => s.text || s.title)
    .map((s, i) => ({id: `S${i + 1}`, ...s, text: clip(s.text || s.title, perSource)}));
  const fullTexts = articles.slice(0, fullText).filter((a) => a.text.length > 600).length;
  log(`  fact pack: ${sources.length} sources (${fullTexts} full articles${wiki ? ', plus Wikipedia' : ''})`);
  return sources;
}

/** Enough to write a factual Short from? */
export function evidenceIsThin(sources) {
  const news = sources.filter((s) => s.publisher !== 'Wikipedia');
  const substantial = sources.filter((s) => s.text.length >= 600);
  return news.length < 2 || substantial.length < 1;
}

/** The fact pack as prompt text. */
export function formatEvidence(sources) {
  return sources
    .map((s) => {
      const date = s.date ? `, ${s.date.slice(0, 10)}` : '';
      return `[${s.id}] ${s.title} (${s.publisher || hostOf(s.url)}${date})\n${s.text}`;
    })
    .join('\n\n');
}
