import {CATEGORIES} from './trends.mjs';
import {countWords} from './timeline.mjs';

export const LAYOUTS = ['hook', 'point', 'stat', 'list', 'outro'];
export const THEME_NAMES = ['ember', 'ocean', 'neon', 'forest', 'royal'];
export const CATEGORY_NAMES = Object.values(CATEGORIES);

// What the topic picker returns: up to three stories, best first.
export const topicSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['picks'],
  properties: {
    picks: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['candidateId', 'topic', 'searchQuery', 'category', 'angle', 'whyNow'],
        properties: {
          candidateId: {type: 'string'},
          topic: {type: 'string'},
          searchQuery: {type: 'string'},
          category: {type: 'string', enum: CATEGORY_NAMES},
          angle: {type: 'string'},
          whyNow: {type: 'string'},
        },
      },
    },
  },
};

// What the script writer returns. Every field is required so the shape is
// always the same; unused fields are "" or [].
export const episodeSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['topic', 'category', 'title', 'summary', 'tags', 'hashtags', 'theme', 'sourceIds', 'scenes'],
  properties: {
    topic: {type: 'string'},
    category: {type: 'string', enum: CATEGORY_NAMES},
    title: {type: 'string'},
    summary: {type: 'string'},
    tags: {type: 'array', items: {type: 'string'}},
    hashtags: {type: 'array', items: {type: 'string'}},
    theme: {type: 'string', enum: THEME_NAMES},
    sourceIds: {type: 'array', items: {type: 'string'}},
    scenes: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['layout', 'say', 'show', 'emoji', 'visual', 'picture', 'statValue', 'statLabel', 'items'],
        properties: {
          layout: {type: 'string', enum: LAYOUTS},
          say: {type: 'string'},
          show: {type: 'string'},
          emoji: {type: 'string'},
          visual: {type: 'string'},
          picture: {type: 'string'},
          statValue: {type: 'string'},
          statLabel: {type: 'string'},
          items: {type: 'array', items: {type: 'string'}},
        },
      },
    },
  },
};

const text = (value) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '');

// Country flags are built from "regional indicator" letters. Windows has no
// flag pictures, so 🇮🇳 would render as the letters "IN": drop them.
const noFlags = (value) => text(value).replace(/[\u{1F1E6}-\u{1F1FF}]/gu, '');

/**
 * One hashtag without the "#": letters and digits only, several words joined
 * in CamelCase ("box office" -> "BoxOffice"). "" if it is unusable (YouTube
 * needs at least one letter).
 */
export function cleanHashtag(value) {
  const words = String(value ?? '')
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter(Boolean);
  // Capitals only where a word has none ("moon" -> "Moon", but "iPhone" stays).
  const tag = words.map((w) => (w === w.toLowerCase() ? w[0].toUpperCase() + w.slice(1) : w)).join('');
  return tag.length >= 2 && tag.length <= 30 && /\p{L}/u.test(tag) ? tag : '';
}

function cleanHashtags(list, max = 10) {
  const out = [];
  for (const tag of (Array.isArray(list) ? list : []).map(cleanHashtag)) {
    if (tag && !out.some((t) => t.toLowerCase() === tag.toLowerCase())) out.push(tag);
  }
  return out.slice(0, max);
}

// A broad hashtag for each YouTube category.
const CATEGORY_HASHTAGS = {
  'Film & Animation': 'Movies',
  'Autos & Vehicles': 'Cars',
  Music: 'Music',
  'Pets & Animals': 'Animals',
  Sports: 'Sports',
  'Travel & Events': 'Travel',
  Gaming: 'Gaming',
  'People & Blogs': 'Viral',
  Comedy: 'Comedy',
  Entertainment: 'Entertainment',
  'News & Politics': 'News',
  'Howto & Style': 'Lifestyle',
  Education: 'Facts',
  'Science & Technology': 'Tech',
  'Nonprofits & Activism': 'Awareness',
};

/**
 * The hashtags for the description: the story's own first (from the writer,
 * or its short search tags for older scripts), then the category's, then the
 * channel's fixed ones from publish.hashtags (and "Shorts"). At most
 * publish.maxHashtags, never over 15: YouTube ignores every hashtag on a video
 * that has too many.
 */
export function hashtagsFor(episode, publish = {}) {
  const max = Math.min(publish.maxHashtags ?? 15, 15);
  const own = episode.hashtags?.length ? episode.hashtags : (episode.tags ?? []).filter((t) => t.split(/\s+/).length <= 3);
  const fixed = cleanHashtags([CATEGORY_HASHTAGS[episode.category], ...(publish.hashtags ?? []), publish.addShortsHashtag ? 'Shorts' : ''], 15);
  const topic = cleanHashtags(own, 15).filter((t) => !fixed.some((f) => f.toLowerCase() === t.toLowerCase()));
  return [...topic.slice(0, Math.max(0, max - fixed.length)), ...fixed].slice(0, max);
}

/** Tidies model output (or a hand-written script) into the exact shape the pipeline expects. */
export function cleanEpisode(raw) {
  const scenes = (Array.isArray(raw?.scenes) ? raw.scenes : []).map((scene) => ({
    layout: LAYOUTS.includes(scene?.layout) ? scene.layout : 'point',
    say: text(scene?.say),
    show: text(scene?.show),
    emoji: noFlags(scene?.emoji),
    visual: text(scene?.visual).slice(0, 60),
    picture: text(scene?.picture).slice(0, 400),
    statValue: text(scene?.statValue),
    statLabel: text(scene?.statLabel),
    items: (Array.isArray(scene?.items) ? scene.items : []).map(text).filter(Boolean).slice(0, 3),
  }));

  // YouTube allows 500 characters of tags in total.
  const tags = [];
  let tagChars = 0;
  for (const tag of (Array.isArray(raw?.tags) ? raw.tags : []).map((t) => text(t).replace(/^#/, ''))) {
    if (!tag || tags.some((t) => t.toLowerCase() === tag.toLowerCase())) continue;
    if (tagChars + tag.length + 1 > 450) break;
    tags.push(tag);
    tagChars += tag.length + 1;
  }

  return {
    topic: text(raw?.topic),
    category: CATEGORY_NAMES.includes(raw?.category) ? raw.category : 'Entertainment',
    title: text(raw?.title).replace(/[<>]/g, ''),
    summary: String(raw?.summary ?? '').replace(/[<>]/g, '').trim(),
    description: String(raw?.description ?? '').replace(/[<>]/g, '').trim(),
    tags,
    hashtags: cleanHashtags(raw?.hashtags),
    theme: THEME_NAMES.includes(raw?.theme) ? raw.theme : 'ocean',
    sourceIds: (Array.isArray(raw?.sourceIds) ? raw.sourceIds : []).map((id) => text(id).toUpperCase()).filter((id) => /^S\d+$/.test(id)),
    scenes,
  };
}

/** Returns a list of problems; empty means the episode can be voiced and rendered. */
export function validateEpisode(episode, config) {
  const problems = [];
  const {minWords, maxWords} = config.script;
  if (!episode.title) problems.push('The title is empty.');
  if (episode.title.length > 100) problems.push(`The title is ${episode.title.length} characters; YouTube allows 100.`);
  if ((episode.description ?? '').length > 4900) problems.push('The description is longer than YouTube allows.');
  if (episode.scenes.length < 4 || episode.scenes.length > 10) {
    problems.push(`The script has ${episode.scenes.length} scenes; it needs between 4 and 10.`);
  }
  episode.scenes.forEach((scene, i) => {
    if (!scene.say) problems.push(`Scene ${i + 1} has no narration.`);
    if (/[#@₹$%&<>*_~^|\\[\]]|https?:/.test(scene.say)) {
      problems.push(`Scene ${i + 1} narration contains symbols a voice cannot read: "${scene.say}"`);
    }
    if (scene.layout === 'stat' && !scene.statValue) problems.push(`Scene ${i + 1} is a "stat" scene without statValue.`);
    if (scene.layout === 'list' && scene.items.length < 2) problems.push(`Scene ${i + 1} is a "list" scene with fewer than 2 items.`);
  });
  const words = episode.scenes.reduce((n, scene) => n + countWords(scene.say), 0);
  // A little slack either side: the audio length check is the real limit.
  if (words < minWords * 0.8) problems.push(`The narration is ${words} words; aim for ${minWords}-${maxWords}.`);
  if (words > maxWords * 1.15) problems.push(`The narration is ${words} words; aim for ${minWords}-${maxWords}.`);
  return problems;
}

export function wordTotal(episode) {
  return episode.scenes.reduce((n, scene) => n + countWords(scene.say), 0);
}

const hostOf = (url) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
};

/**
 * The YouTube description: the AI's summary, then the sources it cited, with
 * their real URLs taken from the fact pack (never written by the AI).
 */
export function buildDescription(episode, sources, {credits = []} = {}) {
  const cited = episode.sourceIds.map((id) => sources.find((s) => s.id === id)).filter(Boolean);
  const list = (cited.length ? cited : sources).slice(0, 5);
  const lines = [episode.summary || episode.title];
  if (list.length) {
    lines.push('', 'Sources:');
    for (const s of list) lines.push(`${s.publisher || hostOf(s.url)}: ${s.url}`);
  }
  if (credits.length) lines.push('', ...credits);
  return lines.join('\n').replace(/[<>]/g, '').slice(0, 4800);
}
