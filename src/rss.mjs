// A tiny RSS reader: enough for Google Trends, Google News and Bing News feeds.

const NAMED = {amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' '};

export function decodeEntities(text) {
  return String(text ?? '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, code) => {
    if (code[0] === '#') {
      const n = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : match;
    }
    return NAMED[code.toLowerCase()] ?? match;
  });
}

/** HTML -> plain text on one line. */
export function stripTags(html) {
  return decodeEntities(String(html ?? '').replace(/<[^>]+>/g, ' '))
    .replace(/<[^>]+>/g, ' ') // tags that were entity-encoded in the feed
    .replace(/\s+/g, ' ')
    .trim();
}

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Text content of the first <name> element in a block, CDATA unwrapped, entities decoded. */
export function tagText(block, name) {
  const match = new RegExp(`<${escapeRegex(name)}(?:\\s[^>]*)?>([\\s\\S]*?)</${escapeRegex(name)}>`).exec(block ?? '');
  if (!match) return '';
  let value = match[1].trim();
  const cdata = /^<!\[CDATA\[([\s\S]*?)\]\]>$/.exec(value);
  if (cdata) return cdata[1].trim();
  return decodeEntities(value).trim();
}

/** Inner XML of every <name> element. */
export function blocks(xml, name) {
  const pattern = new RegExp(`<${escapeRegex(name)}(?:\\s[^>]*)?>([\\s\\S]*?)</${escapeRegex(name)}>`, 'g');
  return [...String(xml ?? '').matchAll(pattern)].map((m) => m[1]);
}

export const rssItems = (xml) => blocks(xml, 'item');

export function parseDate(value) {
  const ms = Date.parse(value ?? '');
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/** Google News titles end in " - Publisher". */
export function splitPublisher(title) {
  const match = /^(.*\S)\s+-\s+([^-]{2,60})$/.exec(title ?? '');
  return match ? {title: match[1], publisher: match[2].trim()} : {title: title ?? '', publisher: ''};
}
