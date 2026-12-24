// Real words as candidate names, most common first. See README for where the lists come from.
import { readFileSync } from 'node:fs';

const lists = new Map();
function load(language) {
  if (!lists.has(language)) {
    lists.set(language, readFileSync(new URL(`data/words-${language}.txt`, import.meta.url), 'utf8').trim().split('\n'));
  }
  return lists.get(language);
}

// Takes turns between the languages so that both stay sorted by how common the words are.
function both() {
  const [a, b] = [load('en'), load('de')], out = new Set();
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (a[i]) out.add(a[i]);
    if (b[i]) out.add(b[i]);
  }
  return [...out];
}

export function matchingWords(f) {
  const alternates = w => !/[aeiou]{2}|[^aeiou]{2}/.test(w);
  const words = (f.words === 'both' ? both() : load(f.words)).filter(w =>
    w.length >= f.min && w.length <= f.max
    && w.startsWith(f.starts) && w.endsWith(f.ends) && w.includes(f.contains)
    && ![...f.exclude].some(c => w.includes(c))
    && (!f.pronounceable || alternates(w)));
  return f.order === 'az' ? words.sort() : words;
}

// These registries sell attractive names at higher prices or hold them back, and their public lookups
// answer "not found" for them all the same. It can't be detected, only suspected.
const SELLS_PREMIUM = new Set(['io', 'ai', 'app', 'dev', 'co', 'me', 'sh', 'xyz', 'info', 'tech', 'online', 'shop']);
let allWords = null;
export function maybePremium(name, tld) {
  if (!SELLS_PREMIUM.has(tld)) return false;
  allWords ??= new Set([...load('en'), ...load('de')]);
  return name.length <= 3 || allWords.has(name);
}
