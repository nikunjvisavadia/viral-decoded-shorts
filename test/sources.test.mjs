import assert from 'node:assert/strict';
import {test} from 'node:test';
import {DEFAULTS} from '../src/config.mjs';
import {cleanReaderText, evidenceIsThin, formatEvidence, parseBingNews, realUrl} from '../src/evidence.mjs';
import {decodeEntities, splitPublisher, stripTags, tagText} from '../src/rss.mjs';
import {candidateProblem, evidenceProblem, hardTerms, scriptProblems, softTerms} from '../src/safety.mjs';
import {
  alreadyCovered,
  crossReference,
  describeCandidates,
  gatherSignals,
  overlap,
  parseGoogleNews,
  parseGoogleTrends,
  parseTraffic,
  parseWikipediaTop,
} from '../src/signals.mjs';

const NOW = Date.parse('2026-12-03T23:00:00Z');

const TRENDS = `<?xml version="1.0"?><rss><channel><title>Daily Search Trends</title>
<item><title>ipl 2027 auction list</title><ht:approx_traffic>10000+</ht:approx_traffic><pubDate>Thu, 3 Dec 2026 14:10:00 -0800</pubDate>
<ht:news_item><ht:news_item_title>Mulder &amp; Bracewell among 41 new additions</ht:news_item_title><ht:news_item_url>https://www.cricbuzz.com/a</ht:news_item_url><ht:news_item_source>Cricbuzz</ht:news_item_source></ht:news_item>
</item>
<item><title>शुक्र</title><ht:approx_traffic>200+</ht:approx_traffic><pubDate>Thu, 3 Dec 2026 14:40:00 -0800</pubDate></item>
</channel></rss>`;

const NEWS = `<rss><channel><title>Top stories</title>
<item><title>Ramayana Box Office Collection Day 28 - NDTV</title><pubDate>Thu, 03 Dec 2026 03:00:00 GMT</pubDate></item>
<item><title><![CDATA[Iron Man game trailer revealed - Variety]]></title><pubDate>Thu, 03 Dec 2026 16:00:00 GMT</pubDate></item>
</channel></rss>`;

const BING = `<rss><channel><title>Bing</title>
<item><title>Starfighter trailer sets record</title><link>https://www.bing.com/news/apiclick.aspx?ref=FexRss&amp;aid=&amp;tid=1&amp;url=https%3a%2f%2fwww.hollywoodreporter.com%2fmovies%2fstar-wars&amp;c=1</link>
<description>The teaser became the &lt;b&gt;most viewed&lt;/b&gt; Lucasfilm trailer.</description><pubDate>Tue, 01 Dec 2026 07:36:00 GMT</pubDate><News:Source>The Hollywood Reporter</News:Source></item>
<item><title>No link item</title><link>not a url</link></item>
</channel></rss>`;

test('RSS helpers decode entities, CDATA and nested tags', () => {
  assert.equal(decodeEntities('A &amp; B &#39;x&#39; &#x2014; &apos;y&apos;'), "A & B 'x' — 'y'");
  assert.equal(stripTags('&lt;b&gt;bold&lt;/b&gt; text'), 'bold text');
  assert.equal(tagText('<title><![CDATA[Hi & bye]]></title>', 'title'), 'Hi & bye');
  assert.deepEqual(splitPublisher('Ramayana Day 28 - NDTV'), {title: 'Ramayana Day 28', publisher: 'NDTV'});
  assert.deepEqual(splitPublisher('No publisher here'), {title: 'No publisher here', publisher: ''});
});

test('parseTraffic', () => {
  assert.equal(parseTraffic('10000+'), 10000);
  assert.equal(parseTraffic('2K+'), 2000);
  assert.equal(parseTraffic('1M+'), 1000000);
  assert.equal(parseTraffic(''), 0);
});

test('Google Trends items carry traffic, age and real publisher links', () => {
  const [ipl, astro] = parseGoogleTrends(TRENDS, NOW);
  assert.equal(ipl.kind, 'search');
  assert.match(ipl.detail, /10,000\+ Google searches, started 1h ago/);
  assert.deepEqual(ipl.headlines[0], {title: 'Mulder & Bracewell among 41 new additions', source: 'Cricbuzz', url: 'https://www.cricbuzz.com/a'});
  assert.ok(ipl.score > astro.score);
});

test('Google News items lose the publisher suffix and earlier items score higher', () => {
  const [first, second] = parseGoogleNews(NEWS, 'ENTERTAINMENT', NOW);
  assert.equal(first.title, 'Ramayana Box Office Collection Day 28');
  assert.equal(second.title, 'Iron Man game trailer revealed');
  assert.equal(first.kind, 'news:entertainment');
});

test('Wikipedia most-read: English only, no special pages, spikes flagged', () => {
  const today = {items: [{articles: [
    {article: 'Main_Page', project: 'en.wikipedia', views_ceil: 900000},
    {article: 'Special:Search', project: 'en.wikipedia', views_ceil: 50000},
    {article: 'Ramayana_(2026_film)', project: 'en.wikipedia', views_ceil: 36000},
    {article: 'Michael_Caine', project: 'en.wikipedia', views_ceil: 74000},
    {article: 'शुक्र', project: 'hi.wikipedia', views_ceil: 9000},
  ]}]};
  const before = {items: [{articles: [{article: 'Ramayana_(2026_film)', project: 'en.wikipedia', views_ceil: 36500}, {article: 'Michael_Caine', project: 'en.wikipedia', views_ceil: 30000}]}]};
  const rows = parseWikipediaTop(today, before);
  assert.deepEqual(rows.map((r) => r.title), ['Ramayana (2026 film)', 'Michael Caine']);
  assert.match(rows[1].detail, /\+147% on the day/);
  const fresh = parseWikipediaTop(today, {items: [{articles: []}]});
  assert.match(fresh[0].detail, /new in the top list/);
});

test('overlap ignores generic words and matches word stems', () => {
  assert.equal(overlap('GTA 5 LIVE', 'Latest cricket news, live scores').shared, 0);
  assert.equal(overlap('ramayan movie collection', 'Ramayana (2026 film) box office').shared, 1);
  assert.ok(overlap('IPL 2027 auction list', 'Mulder, Bracewell among 41 new additions to IPL 2027 auction list').shared >= 2);
});

test('crossReference boosts stories found in more than one source', () => {
  const items = [
    {kind: 'search', title: 'ipl 2027 auction list', score: 1},
    {kind: 'news:sports', title: 'IPL 2027 auction list announced', score: 1},
    {kind: 'youtube', title: 'Ice World', score: 1},
  ];
  crossReference(items);
  assert.deepEqual(items[0].alsoIn, ['news:sports']);
  assert.ok(items[0].score > items[2].score);
  assert.deepEqual(items[2].alsoIn, []);
});

test('alreadyCovered spots repeats of recent stories', () => {
  assert.equal(alreadyCovered('Star Wars Starfighter trailer breaks record', ['Star Wars Starfighter teaser']), true);
  assert.equal(alreadyCovered('Iron Man game trailer', ['Star Wars Starfighter teaser']), false);
});

test('gatherSignals survives failing feeds and filters sensitive and repeated stories', async () => {
  const fetchImpl = async (url) => {
    const u = String(url);
    const body = u.includes('trends.google') ? TRENDS : u.includes('news.google') ? NEWS : null;
    if (!body) return {ok: false, status: 503, text: async () => '', headers: new Map()};
    return {ok: true, status: 200, text: async () => body, headers: new Map()};
  };
  delete process.env.YT_API_KEY;
  const logs = [];
  const result = await gatherSignals(DEFAULTS, {fetchImpl, now: NOW, recentTopics: ['Iron Man game trailer'], log: (m) => logs.push(m)});
  const titles = result.candidates.map((c) => c.title);
  assert.ok(titles.includes('ipl 2027 auction list'));
  assert.ok(!titles.includes('Iron Man game trailer revealed'));
  assert.ok(result.rejected.some((r) => r.problem === 'covered recently'));
  assert.ok(result.sources.some((s) => s.includes('failed')));
  assert.match(result.candidates[0].id, /^C1$/);
  assert.match(describeCandidates(result.candidates), /^C1 \[/);
});

test('evidence: Bing links are unwrapped to the publisher, bad links dropped', () => {
  const items = parseBingNews(BING);
  assert.equal(items.length, 1);
  assert.equal(items[0].url, 'https://www.hollywoodreporter.com/movies/star-wars');
  assert.equal(items[0].publisher, 'The Hollywood Reporter');
  assert.equal(items[0].text, 'The teaser became the most viewed Lucasfilm trailer.');
  assert.equal(realUrl('https://example.com/x'), 'https://example.com/x');
});

test('evidence: reader text loses images, links and menus', () => {
  const md = 'Title: X\nURL Source: y\nMarkdown Content:\n![logo](a.png)\n# Heading\n- Home\nThe [trailer](https://t) got **126 million** views.';
  assert.equal(cleanReaderText(md), 'Heading The trailer got 126 million views.');
});

test('evidence: thin packs are detected and the prompt format is numbered', () => {
  const full = {id: 'S1', title: 'A', publisher: 'P', date: '2026-12-01T00:00:00Z', url: 'https://p.com/a', text: 'x'.repeat(700)};
  const short = {id: 'S2', title: 'B', publisher: 'Q', date: null, url: 'https://q.com/b', text: 'short'};
  assert.equal(evidenceIsThin([full]), true);
  assert.equal(evidenceIsThin([full, short]), false);
  assert.equal(evidenceIsThin([{...full, text: 'tiny'}, short]), true);
  assert.match(formatEvidence([full, short]), /^\[S1\] A \(P, 2026-12-01\)\nx+\n\n\[S2\] B \(Q\)\nshort$/);
});

test('safety: tragedy, politics and astrology are caught; ordinary stories are not', () => {
  assert.deepEqual(hardTerms('Warren Buffett mourned as far more than an investor'), ['mourned']);
  assert.deepEqual(hardTerms('Star Wars Starfighter teaser; Deadpool returns'), []);
  assert.deepEqual(softTerms('Constitution (132nd Amendment) Bill, 2026'), ['constitution', 'amendment']);
  assert.match(candidateProblem({title: 'Death World', headlines: []}), /sensitive/);
  assert.match(candidateProblem({title: 'शुक्र', headlines: [{title: 'शुक्र गोचर: 3 राशियों के लिए'}, {title: 'मिथुन-तुला समेत 3 राशियों की चमक'}]}), /avoided/);
  assert.equal(candidateProblem({title: 'Abhishek Sharma', headlines: [{title: 'Abhishek Sharma breaks 5 world records'}]}), '');
  const mourning = [1, 2, 3].map((n) => ({title: `Buffett mourned ${n}`, text: ''}));
  assert.match(evidenceProblem([...mourning, {title: 'Berkshire shares', text: ''}]), /sensitive/);
  assert.equal(evidenceProblem([{title: 'Trailer record', text: 'views'}]), '');
  assert.deepEqual(scriptProblems({title: 'Fine', scenes: [{say: 'He was killed off in season two.', show: '', statLabel: '', items: []}]}), ['killed']);
  // Film and game vocabulary does not block a finished script.
  assert.deepEqual(scriptProblems({title: 'Iron Man game', scenes: [{say: 'War Machine returns, and the film was no box office bomb.', show: '', statLabel: '', items: []}]}), []);
  assert.deepEqual(hardTerms('Shooting for Ramayana Part 2 begins in Mumbai'), []);
});
