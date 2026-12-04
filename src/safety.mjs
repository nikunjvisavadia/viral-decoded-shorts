// A deterministic safety net under the AI's own judgement. The unattended
// pipeline has no human review, so obviously sensitive stories are filtered
// out before the AI sees them, and a finished script that still mentions them
// is held back instead of being published.

// Tragedy, violence, sexual content, illness: never covered.
const HARD = [
  'dies', 'died', 'dead', 'death', 'deaths', 'killed', 'kills', 'murder', 'murdered', 'suicide', 'rape', 'raped',
  'molested', 'molestation', 'sexual', 'assault', 'assaulted', 'accident', 'crash', 'crashed', 'collapse', 'collapsed',
  // ("shooting" is left out: in film news it nearly always means filming.)
  'stampede', 'blast', 'explosion', 'bomb', 'terror', 'terrorist', 'attack', 'attacked', 'shootout', 'gunman', 'shot dead',
  'war', 'riot', 'riots', 'violence', 'funeral', 'obituary', 'passes away', 'passed away', 'condolences', 'tragedy',
  // Deaths of public figures are often reported without the word "died".
  'mourn', 'mourns', 'mourned', 'mourning', 'remembering', 'tribute', 'tributes', 'demise', 'last rites',
  'laid to rest', 'passing of', 'rest in peace', 'final farewell', 'life and legacy',
  'tragic', 'victim', 'victims', 'kidnap', 'kidnapped', 'abducted', 'missing child', 'cancer', 'disease', 'virus',
  'outbreak', 'bird flu', 'pandemic', 'epidemic', 'covid', 'dengue', 'hospitalised', 'hospitalized', 'porn', 'nude',
  'leaked video', 'mms',
];

// Politics, religion, crime, astrology, money advice: avoided as topics.
const SOFT = [
  'election', 'elections', 'bypoll', 'exit poll', 'voting', 'bjp', 'congress', 'aap', 'tmc', 'dmk', 'aiadmk', 'shiv sena',
  'minister', 'chief minister', 'modi', 'rahul gandhi', 'parliament', 'lok sabha', 'rajya sabha', 'assembly',
  'amendment', 'constitution', 'delimitation', 'legislature', 'legislatures', 'senate', 'protest', 'protests', 'religion', 'religious', 'communal', 'caste', 'hindu',
  'muslim', 'temple', 'mosque', 'court', 'verdict', 'arrest', 'arrested', 'police', 'cbi', 'enforcement directorate',
  'scam', 'fraud', 'astrology', 'horoscope', 'rashi', 'zodiac', 'gochar', 'betting', 'satta', 'lottery', 'crypto',
  'bitcoin', 'stock tips', 'share price target', 'sensex', 'nifty', 'ipo gmp',
  // Astrology in Hindi (Google Trends often lists these).
  'राशि', 'राशियों', 'राशिफल', 'गोचर', 'ज्योतिष', 'कुंडली',
];

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const pattern = (words) => new RegExp(`(?:^|[^\\p{L}\\p{N}])(${words.map(escape).join('|')})(?=$|[^\\p{L}\\p{N}])`, 'giu');
const HARD_RE = pattern(HARD);
const SOFT_RE = pattern(SOFT);

function hits(re, text) {
  re.lastIndex = 0;
  return [...String(text ?? '').matchAll(re)].map((m) => m[1].toLowerCase());
}

export const hardTerms = (text) => hits(HARD_RE, text);
export const softTerms = (text) => hits(SOFT_RE, text);

/** Why a trend candidate should be skipped, or '' if it looks fine. */
export function candidateProblem(candidate) {
  const title = `${candidate.title} ${candidate.detail ?? ''}`;
  const hard = hardTerms(title);
  if (hard.length) return `sensitive (${hard[0]})`;
  const soft = softTerms(candidate.title);
  if (soft.length) return `avoided subject (${soft[0]})`;
  const headlines = candidate.headlines ?? [];
  if (headlines.filter((h) => hardTerms(h.title).length).length >= 2) return 'sensitive (its news coverage)';
  if (headlines.filter((h) => softTerms(h.title).length).length >= 2) return 'avoided subject (its news coverage)';
  return '';
}

/** True when the news found for a topic is mostly about tragedy or violence. */
export function evidenceProblem(sources) {
  const flagged = sources.filter((s) => hardTerms(`${s.title} ${String(s.text ?? '').slice(0, 400)}`).length);
  if (flagged.length >= 2 && flagged.length >= sources.length * 0.3) {
    return `the news about it is sensitive (${hardTerms(flagged[0].title + ' ' + flagged[0].text)[0] ?? 'tragedy'})`;
  }
  return '';
}

// Words that are everyday vocabulary in film, game and sports scripts ("War
// Machine", "box-office bomb", "had a blast"). Real stories about these are
// already filtered out at the topic and news stages, so they do not block a script.
const FICTION_COMMON = new Set(['war', 'attack', 'attacked', 'bomb', 'blast', 'crash', 'crashed']);

/** Terms in a finished script that mean it must not be published unattended. */
export function scriptProblems(episode) {
  const text = [episode.title, ...episode.scenes.flatMap((s) => [s.say, s.show, s.statLabel, ...(s.items ?? [])])].join(' ');
  return [...new Set(hardTerms(text))].filter((term) => !FICTION_COMMON.has(term));
}
