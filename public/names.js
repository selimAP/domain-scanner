// Shared by the browser and the server: turns a sentence into filters,
// and filters into candidate names.

export const TLDS = ['com', 'net', 'org', 'io', 'ai', 'app', 'dev', 'co', 'me', 'sh', 'xyz', 'info',
  'tech', 'online', 'shop', 'de', 'at', 'ch', 'eu', 'fr', 'nl', 'uk', 'co.uk'];

export const DEFAULTS = {
  min: 3, max: 3, starts: '', ends: '', contains: '', exclude: '',
  chars: 'letters', words: 'any', pronounceable: false, order: 'random', limit: 25, all: false, tlds: ['com'],
};
export const MAX_LENGTH = 20;

const LETTERS = 'abcdefghijklmnopqrstuvwxyz';
const DIGITS = '0123456789';
const VOWELS = 'aeiou';
const CONSONANTS = [...LETTERS].filter(c => !VOWELS.includes(c)).join('');

const clean = s => String(s ?? '').toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, MAX_LENGTH);
const clamp = (n, lo, hi, fallback) => {
  n = Math.floor(Number(n));
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback;
};

export function normalize(f = {}) {
  const min = clamp(f.min, 1, MAX_LENGTH, DEFAULTS.min);
  const tlds = Array.isArray(f.tlds) ? TLDS.filter(t => f.tlds.includes(t)) : [];
  return {
    min,
    max: Math.max(min, clamp(f.max, 1, MAX_LENGTH, min)),
    starts: clean(f.starts), ends: clean(f.ends), contains: clean(f.contains), exclude: clean(f.exclude),
    chars: ['letters', 'digits', 'both'].includes(f.chars) ? f.chars : 'letters',
    words: ['en', 'de', 'both'].includes(f.words) ? f.words : 'any',
    pronounceable: Boolean(f.pronounceable),
    order: f.order === 'az' ? 'az' : 'random',
    limit: clamp(f.limit, 1, 10_000, DEFAULTS.limit),
    all: Boolean(f.all), // no limit: go on until every name is checked
    tlds: tlds.length ? tlds : [...DEFAULTS.tlds],
  };
}

// ---------- names ----------

// A template is one string per position holding the characters allowed there.
function templatesFor(f, length) {
  const fixed = [];
  const place = (slots, text, at) => {
    if (at < 0 || at + text.length > length) return null;
    const out = [...slots];
    for (let i = 0; i < text.length; i++) {
      if (out[at + i] && out[at + i] !== text[i]) return null;
      out[at + i] = text[i];
    }
    return out;
  };
  let base = place(Array(length).fill(''), f.starts, 0);
  base = base && place(base, f.ends, length - f.ends.length);
  if (!base) return [];
  if (!f.contains) fixed.push(base);
  else for (let at = 0; at + f.contains.length <= length; at++) {
    const slots = place(base, f.contains, at);
    if (slots) fixed.push(slots);
  }

  const without = set => [...set].filter(c => !f.exclude.includes(c)).join('');
  const alphabet = without(f.chars === 'digits' ? DIGITS : f.chars === 'both' ? LETTERS + DIGITS : LETTERS);
  const V = without(VOWELS), C = without(CONSONANTS);
  const templates = [];
  for (const slots of fixed) {
    if (!f.pronounceable) { templates.push(slots.map(s => s || alphabet)); continue; }
    // Alternate consonants and vowels, continuing from whatever letters are fixed.
    const first = slots.findIndex(Boolean);
    const isVowel = c => VOWELS.includes(c);
    const starts = first === -1 ? [true, false] : [isVowel(slots[first]) === (first % 2 === 0)];
    for (const startsWithVowel of starts) {
      let vowel = !startsWithVowel;
      templates.push(slots.map(s => {
        vowel = s ? isVowel(s) : !vowel;
        return s || (vowel ? V : C);
      }));
    }
  }
  const unique = new Map(templates.map(t => [t.join('|'), t]));
  return [...unique.values()].filter(t => t.every(Boolean));
}

function plan(f) {
  const parts = [];
  let total = 0n;
  for (let length = f.min; length <= f.max; length++) {
    for (const slots of templatesFor(f, length)) {
      const size = slots.reduce((n, s) => n * BigInt(s.length), 1n);
      parts.push({ slots, size });
      total += size;
    }
  }
  return { parts, total };
}

// How many names match. Names that match in more than one way are counted once per way.
export const countNames = f => plan(f).total;

const gcd = (a, b) => { while (b) [a, b] = [b, a % b]; return a; };
const isValid = name => /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(name) && name.slice(2, 4) !== '--';

// Yields every matching name exactly once, without holding the full list in memory.
export function* generateNames(f, random = Math.random) {
  const { parts, total } = plan(f);
  if (total === 0n) return;
  let step = 1n, index = 0n;
  if (f.order === 'random' && total > 2n) {
    // Stepping by a number coprime to the total visits every index once, spread out.
    const share = BigInt(Math.floor((0.3 + random() * 0.4) * 1e9));
    step = total * share / 1000000000n || 1n;
    while (gcd(step, total) !== 1n) step++;
    index = total * BigInt(Math.floor(random() * 1e9)) / 1000000000n;
  }
  const seen = parts.length > 1 ? new Set() : null;
  for (let n = 0n; n < total; n++, index = (index + step) % total) {
    let rest = index, p = 0;
    while (rest >= parts[p].size) rest -= parts[p++].size;
    let name = '';
    const { slots } = parts[p];
    for (let i = slots.length - 1; i >= 0; i--) {
      const base = BigInt(slots[i].length);
      name = slots[i][Number(rest % base)] + name;
      rest /= base;
    }
    if (!isValid(name) || seen?.has(name)) continue;
    seen?.add(name);
    yield name;
  }
}

// ---------- sentence ----------

const WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
const NUM = `(\\d+|${WORDS.slice(1).join('|')})`;
const toNumber = s => /^\d/.test(s) ? Number(s) : WORDS.indexOf(s);
const UNIT = '[\\s-]*(letters?|characters?|chars?|digits?|numbers?)\\b';
const FILLER = '(?:an?\\s+(?=(?:letter|word)\\b))?(?:the\\s+)?(?:(?:letters?|words?|numbers?|digits?)\\s+)?["\'“‘]?';

// Returns filters read from the sentence, or null when nothing was recognised.
export function parseQuery(text, current = DEFAULTS) {
  let q = ` ${String(text).toLowerCase().trim()} `.replace(/\bdot[\s-]+(?=[a-z]{2})/g, '.');
  const f = { ...DEFAULTS, tlds: current.tlds, order: current.order, limit: current.limit, all: Boolean(current.all) };
  let found = false;
  const take = (pattern, use) => {
    const m = q.match(new RegExp(pattern));
    if (!m || use(m) === false) return false;
    q = q.replace(m[0], ' ');
    return found = true;
  };

  const tlds = [];
  q = q.replace(/\bend\w*\s+(?:with|in|on)\s+(?=\.[a-z])/g, '');
  q = q.replace(/\.([a-z]{2,}(?:\.[a-z]{2,})?)(?![a-z])/g, (all, t) => TLDS.includes(t) ? (tlds.push(t), ' ') : all);
  if (tlds.length) { f.tlds = TLDS.filter(t => tlds.includes(t)); found = true; }

  // A bare word such as "fox" or "fox.com" means exactly that name.
  const bare = q.trim();
  if (/^[a-z0-9][a-z0-9-]*$/.test(bare) && bare.length <= MAX_LENGTH && !/^(domains?|pronounceable|readable)$/.test(bare)) {
    return { ...f, starts: bare, min: bare.length, max: bare.length };
  }

  // "five letter words", "real words", "a real context word", "German words"
  const setWords = m => {
    const german = /german|deutsch/.test(m[0]), english = /english/.test(m[0]);
    f.words = german && english ? 'both' : german ? 'de' : 'en';
    // Leave the counts in "five letter words" and "ten real words" readable for the rules below.
    q = q.replace(m[0], /^\s*(?:letters?|characters?)/.test(m[0]) ? ' letters ' : ' words ');
  };
  const kindOfWord = '(?:real|actual|existing|meaningful|dictionary|english|german|deutsche?)';
  take(`(?:\\b(?:with|that|which|what|are|is|has|have|a|an|only)\\s+)*\\b${kindOfWord}(?:[\\s,-]+(?:and|or|world|life|context|${kindOfWord}))*\\s+(?:words?|meanings?|context)\\b`, setWords)
    || take('\\b(?:letters?|characters?)[\\s-]+words?\\b(?!\\s+["\'“‘])', setWords)
    || take('\\b(?:only|just)\\s+words\\b|\\bwords\\s+only\\b', setWords);

  const value = '([a-z0-9][a-z0-9-]*)["\'”’]?';
  take(`\\b(?:begin|start)\\w*\\s+(?:with|in|on)\\s+${FILLER}${value}`, m => { f.starts = clean(m[1]); });
  take(`\\bend\\w*\\s+(?:with|in|on)\\s+${FILLER}${value}`, m => { f.ends = clean(m[1]); });

  const kind = '(numbers?|digits?|letters?)\\b';
  if (take(`\\b(?:without|no)\\s+(?:any\\s+)?(?:numbers?|digits?)\\b`, () => {})) f.chars = 'letters';
  else if (take(`\\bletters?\\s*(?:and|or|\\+|&)\\s*(?:numbers?|digits?)\\b|\\b(?:numbers?|digits?)\\s*(?:and|or|\\+|&)\\s*letters?\\b`, m => {
    // Keep the count in "4 letters or numbers" readable for the length rules below.
    f.chars = 'both'; q = q.replace(m[0], 'characters ' + m[0]);
  })) { /* handled */ }
  else if (take(`\\b(?:only|just)\\s+(?:numbers|digits)\\b|\\b(?:numbers|digits)\\s+only\\b`, () => { f.chars = 'digits'; })) { /* handled */ }
  else take(`\\b(?:with|contain\\w*|includ\\w*)\\s+(?:numbers|digits)\\b`, () => { f.chars = 'both'; });

  const unit = u => { if (/^(digit|number)/.test(u) && f.chars === 'letters') f.chars = 'digits'; };
  const length = (lo, hi) => { f.min = Math.min(lo, hi); f.max = Math.max(lo, hi); };
  take(`(?:between\\s+)?\\b${NUM}\\s*(?:-|–|to|and|or)\\s*${NUM}${UNIT}`, m => { length(toNumber(m[1]), toNumber(m[2])); unit(m[3]); })
    || take(`\\b(?:up to|at most|max(?:imum)?|no more than)\\s+${NUM}${UNIT}`, m => { length(1, toNumber(m[1])); unit(m[2]); })
    || take(`\\b(?:at least|min(?:imum)?)\\s+${NUM}${UNIT}`, m => { length(toNumber(m[1]), toNumber(m[1]) + 2); unit(m[2]); })
    || take(`\\b${NUM}${UNIT}`, m => { length(toNumber(m[1]), toNumber(m[1])); unit(m[2]); });
  const hasLength = f.min !== DEFAULTS.min || f.max !== DEFAULTS.max || new RegExp(`${NUM}${UNIT}`).test(String(text).toLowerCase());

  take(`\\b(?:contain\\w*|includ\\w*|with)\\s+${FILLER}(?!an?\\s|the\\s|and\\s|or\\s)${value}(?:\\s+in\\s+(?:it|the\\s+(?:name|middle)))?`, m => { f.contains = clean(m[1]); });
  take(`\\b(?:without|excluding|no)\\s+(?:the\\s+)?(?:letters?\\s+)?((?:[a-z0-9]\\b(?:\\s*(?:,|and|or)\\s*)*)+)`, m => {
    f.exclude = clean(m[1].replace(/\b(?:and|or)\b/g, ''));
  });
  take('\\b(?:pronounceable|readable|sayable|speakable|brandable)\\b', () => { f.pronounceable = true; });
  take(`\\b${NUM}\\s+(?:\\w+\\s+){0,2}(?:domains|names|results|words)\\b`, m => { f.limit = toNumber(m[1]); f.all = false; })
    || take('\\b(?:all|every)\\b', () => { f.all = true; });

  if (!found) return null;
  if (!hasLength) {
    // No length given: leave room for the requested text plus a couple of letters.
    const needed = Math.max(f.starts.length + f.ends.length, f.contains.length);
    if (needed >= DEFAULTS.min) { f.min = needed; f.max = needed + 2; }
  }
  return normalize(f);
}

export function describe(f) {
  const unit = { letters: 'letters', digits: 'digits', both: 'letters or digits' }[f.chars];
  const parts = [f.min === f.max ? `${f.min} ${f.min === 1 ? unit.replace(/s$/, '') : unit}` : `${f.min} to ${f.max} ${unit}`];
  if (f.starts) parts.push(`starts with “${f.starts}”`);
  if (f.contains) parts.push(`contains “${f.contains}”`);
  if (f.ends) parts.push(`ends with “${f.ends}”`);
  if (f.exclude) parts.push(`without ${[...f.exclude].join(', ')}`);
  if (f.pronounceable) parts.push('pronounceable');
  if (f.words !== 'any') parts.push({ en: 'real English words', de: 'real German words', both: 'real English or German words' }[f.words]);
  return `${parts.join(', ')} in ${f.tlds.map(t => '.' + t).join(', ')}`;
}
