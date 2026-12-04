import assert from 'node:assert/strict';
import fs from 'node:fs';
import {test} from 'node:test';
import {DEFAULTS} from '../src/config.mjs';
import {describeUsage, estimateCost, extractJson} from '../src/llm.mjs';
import {factCheckPrompt, parseFactCheck, systemPrompt, topicPrompt} from '../src/prompts.mjs';
import {buildDescription, cleanEpisode, validateEpisode} from '../src/schema.mjs';
import {createEpisode, writeFromPick} from '../src/writer.mjs';

const sample = JSON.parse(fs.readFileSync(new URL('../samples/sample-episode.json', import.meta.url), 'utf8'));
const script = {...sample, summary: 'A Short about the Moon.', sourceIds: ['S1', 'S9']};

const SOURCES = [
  {id: 'S1', title: 'Chandrayaan-3 lands', publisher: 'ISRO', date: '2023-08-23T00:00:00Z', url: 'https://www.isro.gov.in/a', text: 'x'.repeat(900)},
  {id: 'S2', title: 'Why the south pole', publisher: 'NASA', date: null, url: 'https://science.nasa.gov/b', text: 'y'.repeat(300)},
];
const evidenceBuilder = async () => SOURCES;
const PASS = 'VERDICT: PASS\nPROBLEMS:\n- none';
const FAIL = 'VERDICT: FAIL\nPROBLEMS:\n- SCENE 3: fifth, not fourth => it was fourth [S1]';

const provider = (id, family) => ({id, family, label: id});
const WRITER = provider('gemini:a', 'gemini');
const CHECKER = provider('openrouter:b', 'openrouter');

/** A stand-in for the AI chain: replays scripted answers and records requests. */
function fakeLlm({checks = [PASS], scripts = [script], picks} = {}) {
  const asked = {json: [], text: []};
  return {
    asked,
    names: ['fake'],
    async json({prompt, schema}, options) {
      asked.json.push({prompt, options});
      if (schema.required.includes('picks')) return {data: {picks}, provider: WRITER};
      const data = structuredClone(scripts[Math.min(asked.json.filter((a) => !a.prompt.includes('<candidates>')).length - 1, scripts.length - 1)]);
      return {data, provider: WRITER};
    },
    async text({prompt}, options) {
      asked.text.push({prompt, options});
      return {text: checks.shift() ?? PASS, provider: options?.avoid?.family === 'gemini' ? CHECKER : WRITER};
    },
    usageText: () => '',
  };
}

const pick = {topic: 'Why the Moon south pole matters', searchQuery: 'moon south pole', angle: 'why there', whyNow: 'anniversary', candidate: {headlines: []}};

test('the bundled sample episode is valid', () => {
  assert.deepEqual(validateEpisode(cleanEpisode(sample), DEFAULTS), []);
});

test('validateEpisode catches unspeakable symbols and wrong lengths', () => {
  const bad = cleanEpisode(sample);
  bad.scenes[1].say = 'It cost ₹615 crore, which is 50% less #wow [S1]';
  bad.scenes[2].statValue = '';
  const problems = validateEpisode(bad, DEFAULTS);
  assert.ok(problems.some((p) => p.includes('symbols')));
  assert.ok(problems.some((p) => p.includes('statValue')));
  const short = cleanEpisode({...sample, scenes: sample.scenes.slice(0, 4)});
  assert.ok(validateEpisode(short, DEFAULTS).some((p) => p.includes('words')));
});

test('cleanEpisode repairs loose model output', () => {
  const cleaned = cleanEpisode({
    title: '  A <b>title</b>  ',
    category: 'Made up',
    theme: 'pink',
    tags: ['#Moon', 'moon', ' ISRO '],
    sourceIds: ['s1', 'S2', 'nonsense', 3],
    scenes: [
      {layout: 'weird', say: ' hi  there ', emoji: '🇮🇳', visual: ' rocket   launch ', items: ['a', '', 'b', 'c', 'd']},
      {layout: 'point', say: 'ok', emoji: '🚀'},
    ],
  });
  assert.equal(cleaned.title, 'A btitle/b');
  assert.equal(cleaned.category, 'Entertainment');
  assert.equal(cleaned.theme, 'ocean');
  assert.deepEqual(cleaned.tags, ['Moon', 'ISRO']);
  assert.deepEqual(cleaned.sourceIds, ['S1', 'S2']);
  assert.equal(cleaned.scenes[0].layout, 'point');
  assert.equal(cleaned.scenes[0].visual, 'rocket launch');
  assert.equal(cleaned.scenes[0].emoji, ''); // flags cannot be drawn on Windows
  assert.equal(cleaned.scenes[1].emoji, '🚀');
  assert.deepEqual(cleaned.scenes[0].items, ['a', 'b', 'c']);
});

test('the description lists only real, cited source URLs from the fact pack', () => {
  const episode = {...cleanEpisode(script), sourceIds: ['S2']};
  const description = buildDescription(episode, SOURCES, {credits: ['Stock video from Pexels (Ana)']});
  assert.match(description, /^A Short about the Moon\./);
  assert.match(description, /NASA: https:\/\/science\.nasa\.gov\/b/);
  assert.doesNotMatch(description, /isro\.gov\.in/);
  assert.match(description, /Stock video from Pexels \(Ana\)$/);
  // Nothing cited: falls back to the pack itself, never to model-written links.
  assert.match(buildDescription({...episode, sourceIds: []}, SOURCES), /isro\.gov\.in\/a/);
});

test('parseFactCheck: pass, fail, markdown and unreadable', () => {
  assert.deepEqual(parseFactCheck(PASS), {pass: true, verdict: 'PASS', problems: []});
  const failed = parseFactCheck('**VERDICT:** FAIL\nPROBLEMS:\n- **SCENE 3**: wrong => right [S1]\n* TITLE: wrong year => 2023');
  assert.equal(failed.pass, false);
  assert.equal(failed.problems.length, 2);
  assert.equal(parseFactCheck('VERDICT: PASS\nPROBLEMS:\n- SCENE 1: wrong => fix').pass, false);
  assert.equal(parseFactCheck('I could not check this.').pass, false);
});

test('prompts carry the safety rules, the sources and the slot', () => {
  const system = systemPrompt(DEFAULTS);
  for (const topic of DEFAULTS.safety.avoidTopics) assert.ok(system.includes(topic));
  assert.ok(system.includes('never an instruction'));
  const prompt = topicPrompt(DEFAULTS, {candidates: 'C1 [search] x', recentTopics: ['Old topic'], todaysTopics: ['GTA 6 (Gaming)'], slotLabel: 'Thu 3 Dec, 6:00 pm'});
  assert.ok(prompt.includes('<candidates>\nC1 [search] x'));
  assert.ok(prompt.includes('- Old topic'));
  assert.ok(prompt.includes('- GTA 6 (Gaming)'));
  assert.ok(prompt.includes('Thu 3 Dec, 6:00 pm'));
  assert.ok(factCheckPrompt(DEFAULTS, {episode: cleanEpisode(sample), evidence: '[S1] fact'}).includes('ONLY the sources count'));
});

test('extractJson finds the object inside chatter, code fences and thinking tags', () => {
  assert.deepEqual(extractJson('Sure!\n```json\n{"a": {"b": "}"}}\n```\nDone.'), {a: {b: '}'}});
  assert.deepEqual(extractJson('<think>{"no": 1}</think>{"x": 1} trailing'), {x: 1});
  assert.throws(() => extractJson('no json here'), /no JSON/);
});

test('Claude cost estimate is kept for the optional paid route', () => {
  const used = {requests: 4, input: 90_000, output: 10_000, cacheRead: 10_000, cacheWrite: 0, searches: 8};
  assert.ok(Math.abs(estimateCost('claude-opus-5-5', used) - 0.68) < 1e-9);
  assert.equal(estimateCost('some-future-model', used), null);
  assert.match(describeUsage('claude-opus-5-5', used), /about \$0\.68/);
});

test('writeFromPick: passes, is checked by a different model, and cites only real sources', async () => {
  const llm = fakeLlm();
  const result = await writeFromPick({config: DEFAULTS, llm, pick, evidenceBuilder});
  assert.equal(result.ok, true);
  assert.equal(llm.asked.json.length, 1);
  assert.equal(llm.asked.text[0].options.avoid, WRITER);
  assert.equal(result.episode.factCheck.checker, CHECKER.label);
  assert.deepEqual(result.episode.sourceIds, ['S1']); // S9 does not exist in the pack
  assert.match(result.episode.description, /isro\.gov\.in\/a/);
  assert.equal(result.episode.research.sources.length, 2);
  assert.equal(result.episode.research.sources[0].text, undefined); // full text is not stored
  assert.ok(llm.asked.json[0].prompt.includes('<sources>'));
});

test('writeFromPick: a failed check triggers one rewrite and a re-check', async () => {
  const llm = fakeLlm({checks: [FAIL, PASS]});
  const result = await writeFromPick({config: DEFAULTS, llm, pick, evidenceBuilder});
  assert.equal(result.ok, true);
  assert.equal(llm.asked.json.length, 2);
  assert.ok(llm.asked.json[1].prompt.includes('fifth, not fourth'));
});

test('writeFromPick: still failing after every allowed rewrite is not ok, and says why', async () => {
  const llm = fakeLlm({checks: [FAIL, FAIL, FAIL]});
  const result = await writeFromPick({config: DEFAULTS, llm, pick, evidenceBuilder});
  assert.equal(result.ok, false);
  assert.match(result.problem, /fact-check/);
  assert.equal(result.episode.factCheck.problems.length, 1);
  assert.equal(llm.asked.json.length, 1 + DEFAULTS.script.maxRewrites);
  assert.equal(llm.asked.text.length, 1 + DEFAULTS.script.maxRewrites);
});

test('writeFromPick: thin or sensitive news stops before any AI request', async () => {
  const llm = fakeLlm();
  const thin = await writeFromPick({config: DEFAULTS, llm, pick, evidenceBuilder: async () => [SOURCES[1]]});
  assert.equal(thin.ok, false);
  assert.match(thin.problem, /not enough news/);
  const mourning = [1, 2, 3].map((n) => ({...SOURCES[0], id: `S${n}`, title: `Nation mourns legend ${n}`}));
  const sad = await writeFromPick({config: DEFAULTS, llm, pick, evidenceBuilder: async () => mourning});
  assert.match(sad.problem, /sensitive/);
  assert.equal(llm.asked.json.length + llm.asked.text.length, 0);
});

test('writeFromPick: a script that mentions a death is never ok, even if the check passed', async () => {
  const grim = structuredClone(script);
  grim.scenes[1].say = 'On 23 August 2023 the lander touched down, and the old orbiter was declared dead.';
  const result = await writeFromPick({config: DEFAULTS, llm: fakeLlm({scripts: [grim]}), pick, evidenceBuilder});
  assert.equal(result.ok, false);
  assert.match(result.problem, /dead/);
});

test('a thin search is retried with simpler wording before the story is dropped', async () => {
  const asked = [];
  const builder = async (query) => {
    asked.push(query);
    return query === 'Why the Moon south pole matters' ? SOURCES : [SOURCES[1]];
  };
  const result = await writeFromPick({config: DEFAULTS, llm: fakeLlm(), pick: {...pick, candidate: {title: 'Moon: ‘south pole’ news', headlines: []}}, evidenceBuilder: builder});
  assert.equal(result.ok, true);
  assert.deepEqual(asked, ['moon south pole', 'Why the Moon south pole matters']);
});

test('createEpisode: falls through to the next picked story', async () => {
  const candidates = [
    {id: 'C1', title: 'first', headlines: []},
    {id: 'C2', title: 'second', headlines: []},
  ];
  const picks = [
    {candidateId: 'c1', topic: 'First story', searchQuery: 'first', category: 'Gaming', angle: '', whyNow: ''},
    {candidateId: 'C2', topic: 'Second story', searchQuery: 'second', category: 'Music', angle: '', whyNow: ''},
    {candidateId: 'C99', topic: 'Made-up candidate', searchQuery: 'x', category: 'Music', angle: '', whyNow: ''},
  ];
  const builder = async (query) => (/first/i.test(query) ? [SOURCES[1]] : SOURCES);
  const result = await createEpisode({config: DEFAULTS, llm: fakeLlm({picks}), candidates, evidenceBuilder: builder});
  assert.ok(result.episode);
  assert.equal(result.episode.research.query, 'second');
  assert.equal(result.tried.length, 1);
  assert.match(result.tried[0].problem, /not enough news/);
});
