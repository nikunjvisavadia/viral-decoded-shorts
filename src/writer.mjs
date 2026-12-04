// Topic choice -> fact pack -> script -> independent fact-check -> (rewrite).
// Works with any AI in the chain: all facts come from the free fact pack.

import {buildEvidence, evidenceIsThin, formatEvidence} from './evidence.mjs';
import {factCheckPrompt, parseFactCheck, rewritePrompt, scriptPrompt, systemPrompt, topicPrompt} from './prompts.mjs';
import {evidenceProblem, scriptProblems} from './safety.mjs';
import {buildDescription, cleanEpisode, episodeSchema, topicSchema, validateEpisode, wordTotal} from './schema.mjs';
import {describeCandidates} from './signals.mjs';

/** Asks the AI for the three best stories among the trend candidates. */
export async function pickTopics({config, llm, candidates, recentTopics = [], todaysTopics = [], slotLabel = 'the next slot', log = () => {}}) {
  const prompt = topicPrompt(config, {candidates: describeCandidates(candidates), recentTopics, todaysTopics, slotLabel});
  const {data, provider} = await llm.json({system: systemPrompt(config), prompt, schema: topicSchema});
  const byId = new Map(candidates.map((c) => [c.id, c]));
  const picks = (Array.isArray(data?.picks) ? data.picks : [])
    .map((p) => ({...p, candidateId: String(p.candidateId ?? '').trim().toUpperCase()}))
    .map((p) => ({...p, candidate: byId.get(p.candidateId)}))
    .filter((p) => p.candidate && p.topic && p.searchQuery);
  log(`  topics picked by ${provider.label}: ${picks.map((p) => p.topic).join(' | ') || 'none usable'}`);
  return picks.slice(0, 3);
}

function finalize(raw, pick, sources) {
  const episode = cleanEpisode(raw);
  episode.topic ||= pick.topic;
  episode.sourceIds = episode.sourceIds.filter((id) => sources.some((s) => s.id === id));
  episode.description = buildDescription(episode, sources);
  return episode;
}

/**
 * Writes and checks one Short for a picked story. Returns
 * {ok, episode, problem}: ok means it passed every check and may be published unattended.
 */
/** Search wordings to try for a story, most specific first. */
export function searchQueries(pick) {
  const raw = [pick.searchQuery, pick.topic, pick.candidate?.title?.replace(/[‘’'"“”:|]/g, ' ').slice(0, 90)];
  const seen = new Set();
  return raw
    .map((q) => String(q ?? '').replace(/\s+/g, ' ').trim())
    .filter((q) => q && !seen.has(q.toLowerCase()) && seen.add(q.toLowerCase()));
}

export async function writeFromPick({config, llm, pick, log = () => {}, evidenceBuilder = buildEvidence}) {
  // A search can come back empty for one wording and fine for another.
  let sources = [];
  for (const query of searchQueries(pick)) {
    sources = await evidenceBuilder(query, config, {extra: pick.candidate?.headlines ?? [], log});
    if (!evidenceIsThin(sources)) break;
    log(`  too little news for "${query}"`);
  }
  if (evidenceIsThin(sources)) return {ok: false, problem: 'not enough news coverage to fact-check it'};
  const sensitive = evidenceProblem(sources);
  if (sensitive) return {ok: false, problem: sensitive};

  const evidence = formatEvidence(sources);
  const system = systemPrompt(config);
  let written = await llm.json({system, prompt: scriptPrompt(config, {pick, evidence}), schema: episodeSchema});
  let writer = written.provider;
  let episode = finalize(written.data, pick, sources);
  log(`  script by ${writer.label}: ${wordTotal(episode)} words`);

  let check = {pass: false, verdict: null, problems: [], report: ''};
  for (let round = 0; round <= config.script.maxRewrites; round++) {
    const shape = validateEpisode(episode, config);
    if (shape.length) {
      check = {pass: false, verdict: 'FAIL', problems: shape.map((p) => `SCRIPT: ${p}`), report: ''};
      log(`  ${shape.length} script problem(s): ${shape[0]}`);
    } else {
      // Checked by a different model from the one that wrote it, when one is available.
      const result = await llm.text({system, prompt: factCheckPrompt(config, {episode, evidence})}, {avoid: writer});
      check = {...parseFactCheck(result.text), report: result.text, checker: result.provider.label};
      log(`  fact-check by ${result.provider.label}: ${check.pass ? 'PASS' : `${check.problems.length || 'unreadable'} problem(s)`}`);
      if (check.pass) break;
    }
    if (round === config.script.maxRewrites) break;
    const problems = check.problems.length ? check.problems : ['The fact-check could not be read; re-verify every claim against the sources.'];
    log('  rewriting to fix them...');
    written = await llm.json({system, prompt: rewritePrompt(config, {episode, evidence, problems}), schema: episodeSchema});
    writer = written.provider;
    episode = finalize(written.data, pick, sources);
  }

  const flagged = scriptProblems(episode);
  const ok = check.pass && flagged.length === 0 && validateEpisode(episode, config).length === 0;
  const problem = ok ? '' : flagged.length ? `the script mentions ${flagged.join(', ')}` : 'it did not pass the fact-check';
  return {
    ok,
    problem,
    episode: {
      ...episode,
      angle: pick.angle ?? '',
      whyNow: pick.whyNow ?? '',
      writtenBy: writer.label,
      research: {
        query: pick.searchQuery,
        trend: pick.candidate ? {title: pick.candidate.title, kind: pick.candidate.kind, detail: pick.candidate.detail} : null,
        sources: sources.map(({id, title, publisher, date, url}) => ({id, title, publisher, date, url})),
      },
      factCheck: check,
    },
  };
}

/**
 * Tries up to `attempts` picked stories until one passes. Returns
 * {episode} on success, or {episode: null, held, tried} when none passed.
 */
export async function createEpisode({config, llm, candidates = [], topic = '', recentTopics = [], todaysTopics = [], slotLabel, attempts = 3, deadline = Infinity, log = () => {}, evidenceBuilder}) {
  const picks = topic
    ? [{candidateId: 'manual', topic, searchQuery: topic, category: '', angle: '', whyNow: '', candidate: null}]
    : await pickTopics({config, llm, candidates, recentTopics, todaysTopics, slotLabel, log});
  const tried = [];
  let held = null;
  for (const [index, pick] of picks.slice(0, attempts).entries()) {
    if (index > 0 && Date.now() > deadline) {
      log('  no time left before the slot to try another story');
      break;
    }
    log(`Topic: ${pick.topic}`);
    try {
      const result = await writeFromPick({config, llm, pick, log, ...(evidenceBuilder ? {evidenceBuilder} : {})});
      if (result.ok) return {episode: result.episode, tried};
      log(`  not used: ${result.problem}`);
      tried.push({topic: pick.topic, problem: result.problem});
      if (result.episode && !held) held = result.episode;
    } catch (error) {
      // The AI being busy says nothing about the story: it may be tried again later.
      const transient = /No free AI could answer|resting after hitting/.test(error.message);
      log(`  not used: ${error.message.split('\n')[0]}`);
      tried.push({topic: pick.topic, problem: error.message.split('\n')[0], transient});
      if (transient) break;
    }
  }
  return {episode: null, held, tried};
}
