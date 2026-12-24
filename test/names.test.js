import test from 'node:test';
import assert from 'node:assert/strict';
import { REGISTRIES } from '../checker.js';
import { TLDS, countNames, generateNames, normalize, parseQuery } from '../public/names.js';
import { matchingWords, maybePremium } from '../words.js';

const all = f => [...generateNames(normalize(f))];
const parsed = (text, expected) => {
  const f = parseQuery(text);
  assert.ok(f, `not understood: ${text}`);
  for (const [k, v] of Object.entries(expected)) assert.deepEqual(f[k], v, `${text} → ${k}`);
};

test('every 3-letter name appears exactly once, in either order', () => {
  for (const order of ['random', 'az']) {
    const names = all({ min: 3, max: 3, order });
    assert.equal(names.length, 26 ** 3);
    assert.equal(new Set(names).size, 26 ** 3);
  }
  assert.deepEqual(all({ min: 3, order: 'az' }).slice(0, 2), ['aaa', 'aab']);
});

test('filters hold, matching a brute-force list', () => {
  const every = all({ min: 4, max: 4 });
  const cases = [
    [{ starts: 'a' }, n => n.startsWith('a')],
    [{ contains: 'aa' }, n => n.includes('aa')],
    [{ starts: 'ab', ends: 'bc' }, n => n.startsWith('ab') && n.endsWith('bc')],
    [{ starts: 'abc', ends: 'bcd' }, n => n === 'abcd'],
    [{ exclude: 'xyz', starts: 'q' }, n => n[0] === 'q' && !/[xyz]/.test(n)],
    [{ pronounceable: true }, n => /^([aeiou][^aeiou]){2}$|^([^aeiou][aeiou]){2}$/.test(n)],
  ];
  for (const [f, rule] of cases) assert.deepEqual(all({ min: 4, max: 4, ...f }).sort(), every.filter(rule).sort());
});

test('impossible and huge searches are handled', () => {
  assert.equal(countNames(normalize({ min: 3, max: 3, starts: 'long' })), 0n);
  assert.deepEqual(all({ min: 3, max: 3, starts: '-a' }), []);
  assert.equal(generateNames(normalize({ min: 20, max: 20, chars: 'both' })).next().value.length, 20);
});

test('sentences', () => {
  parsed('Find me a domain with three letters', { min: 3, max: 3, contains: '', chars: 'letters' });
  parsed('Find me a domain what begins with a And have four letters', { starts: 'a', min: 4, max: 4, contains: '' });
  parsed('find me three domains with 5 letters', { limit: 3, min: 5, max: 5 });
  parsed('4 letters, starts with a, .com', { starts: 'a', min: 4, tlds: ['com'] });
  parsed('starts with the letter b and ends with x, 5 letters', { starts: 'b', ends: 'x', min: 5 });
  parsed('ending in .io with 3 letters', { ends: '', tlds: ['io'], min: 3 });
  parsed('between 3 and 5 letters dot de', { min: 3, max: 5, tlds: ['de'] });
  parsed('4 digits .de', { chars: 'digits', min: 4, max: 4 });
  parsed('4 letters or numbers', { chars: 'both', min: 4, max: 4 });
  parsed('4 letters without x and z', { exclude: 'xz', min: 4 });
  parsed('7 letters containing shop .co.uk', { contains: 'shop', min: 7, tlds: ['co.uk'] });
  parsed('6 letters with the word fox', { contains: 'fox', min: 6 });
  parsed('5 letters, pronounceable, .com', { pronounceable: true, min: 5 });
  parsed('starts with get, 6 letters .app', { starts: 'get', min: 6, tlds: ['app'] });
  parsed('fox.com', { starts: 'fox', min: 3, max: 3, tlds: ['com'] });
  assert.equal(parseQuery('hello there friend'), null);
});

test('sentences about real words', () => {
  parsed('five letter words .com', { words: 'en', min: 5, max: 5, contains: '', tlds: ['com'] });
  parsed('5 letters with a real word', { words: 'en', min: 5, contains: '', starts: '' });
  parsed('find me five letter domains with a real context word', { words: 'en', min: 5, max: 5, contains: '' });
  parsed('ten real German words with 6 letters .de', { words: 'de', limit: 10, min: 6, tlds: ['de'] });
  parsed('5 letters, real words, starts with b', { words: 'en', starts: 'b', min: 5 });
  parsed('real english or german words, 7 letters', { words: 'both', min: 7 });
  parsed('6 letters with the word fox', { words: 'any', contains: 'fox' });
  parsed('6 letters containing the word "real"', { words: 'any', contains: 'real' });
  parsed('4 letters', { words: 'any' });
});

test('real words obey the filters, common ones first', () => {
  const words = f => matchingWords(normalize(f));
  const five = words({ min: 5, max: 5, words: 'en' });
  assert.ok(five.length > 2000 && five.every(w => /^[a-z]{5}$/.test(w)));
  assert.ok(five.indexOf('house') < five.indexOf('abaci') || !five.includes('abaci'));
  const f = words({ min: 4, max: 6, starts: 'b', ends: 'e', exclude: 'r', words: 'both' });
  assert.ok(f.length > 20 && f.every(w => /^b.*e$/.test(w) && !w.includes('r')) && new Set(f).size === f.length);
  assert.ok(words({ min: 7, max: 7, words: 'de' }).includes('strasse'));
});

test('no limit', () => {
  parsed('find all 5 letter words .com', { all: true, words: 'en', min: 5 });
  parsed('ten domains with 5 letters', { all: false, limit: 10 });
  assert.equal(normalize({ limit: 99999 }).limit, 10_000);
  assert.equal(normalize({}).all, false);
});

test('likely premium names are marked', () => {
  assert.ok(maybePremium('horse', 'co') && maybePremium('drive', 'app') && maybePremium('kjq', 'io'));
  assert.ok(!maybePremium('xqzkv', 'io') && !maybePremium('horse', 'com') && !maybePremium('horse', 'de'));
});

test('every ending has a registry', () => assert.deepEqual([...TLDS].sort(), Object.keys(REGISTRIES).sort()));
