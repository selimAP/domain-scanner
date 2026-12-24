import { DEFAULTS, TLDS, countNames, describe, normalize, parseQuery } from '/names.js';

const $ = id => document.getElementById(id);
const FIELDS = ['min', 'max', 'starts', 'contains', 'ends', 'exclude', 'words', 'chars', 'order', 'limit'];
const EXAMPLES = ['5 letter words .io', '4 letters .io', '4 letters, starts with a, .com', '5 letters, pronounceable, .com', '4 digits .de', 'starts with get, 6 letters .app'];
const number = n => Number(n).toLocaleString('en');
let running = null, found = [];

$('tlds').innerHTML = TLDS.map(t => `<label><input type="checkbox" value="${t}"><span>.${t}</span></label>`).join('');
$('examples').innerHTML = EXAMPLES.map(e => `<button type="button">${e}</button>`).join('');

function writeFilters(f) {
  for (const id of FIELDS) $(id).value = f[id];
  $('chars').disabled = f.words !== 'any';
  $('pronounceable').checked = f.pronounceable;
  $('all').checked = $('limit').disabled = f.all;
  for (const box of $('tlds').querySelectorAll('input')) box.checked = f.tlds.includes(box.value);
}
function readFilters() {
  const f = { pronounceable: $('pronounceable').checked, all: $('all').checked };
  for (const id of FIELDS) f[id] = $(id).value;
  f.tlds = [...$('tlds').querySelectorAll('input:checked')].map(b => b.value);
  return normalize(f);
}

const MAX_ROWS = 2000; // Longer lists make phones slow.
function addResult({ domain, premium }) {
  found.push(domain);
  $('count').firstChild.textContent = number(found.length);
  $('copy').hidden = false;
  $('capped').hidden = found.length <= MAX_ROWS;
  if (found.length > MAX_ROWS) return;
  const dot = domain.indexOf('.');
  const li = document.createElement('li');
  li.innerHTML = '<div class="name"><b></b><span></span><small hidden>May be premium or reserved</small></div><div class="row-actions"><button type="button">Copy</button><a target="_blank" rel="noopener noreferrer">Check price</a></div>';
  li.querySelector('b').textContent = domain.slice(0, dot);
  li.querySelector('span').textContent = domain.slice(dot);
  li.querySelector('small').hidden = !premium;
  li.querySelector('a').href = 'https://www.namecheap.com/domains/registration/results/?domain=' + encodeURIComponent(domain);
  li.querySelector('button').onclick = e => copy(domain, e.target);
  $('results').append(li);
}

async function writeClipboard(text) {
  if (navigator.clipboard) return navigator.clipboard.writeText(text);
  // Browsers only offer the clipboard API on https or localhost, not on a Wi-Fi address.
  const area = document.createElement('textarea');
  area.value = text;
  area.readOnly = true;
  area.style.cssText = 'position:fixed;top:0;opacity:0;font-size:16px';
  document.body.append(area);
  area.select();
  area.setSelectionRange(0, text.length);
  const ok = document.execCommand('copy');
  area.remove();
  if (!ok) throw new Error('copy failed');
}

async function copy(text, button) {
  const label = button.dataset.label ??= button.textContent;
  try { await writeClipboard(text); button.textContent = 'Copied'; } catch { button.textContent = 'Copy failed'; }
  setTimeout(() => { button.textContent = label; }, 1400);
}

async function search(filters, more = false) {
  running?.abort();
  const mine = running = new AbortController();
  writeFilters(filters);
  try { localStorage.setItem('filters', JSON.stringify(filters)); } catch { /* private mode */ }
  const before = more ? found.length : 0;
  if (!more) {
    found = [];
    $('results').replaceChildren();
    $('count').firstChild.textContent = '0';
  }
  $('more').hidden = true;
  $('capped').hidden = found.length <= MAX_ROWS;
  $('bar').firstChild.style.width = '0';
  $('detail').textContent = '';
  $('copy').hidden = !found.length;

  if (filters.words === 'any' && countNames(filters) === 0n) {
    running = null;
    $('stop').hidden = true;
    $('status').textContent = 'No name can match these filters. Try a longer length or fewer rules.';
    return;
  }
  const title = describe(filters);
  $('status').textContent = `Searching: ${title}`;
  $('stop').hidden = false;

  const started = Date.now();
  const what = { any: 'combinations', en: 'English words', de: 'German words', both: 'English and German words' }[filters.words]
    + (filters.tlds.length > 1 ? ` × ${filters.tlds.length} endings` : '');
  let total = 0, last = null, end = null;
  const warnings = [];
  const show = e => {
    if (e.type === 'start') total = e.total;
    if (e.type === 'free') addResult(e);
    if (e.type === 'warning') warnings.push(e.message);
    if (e.type === 'done') end = e.reason;
    if (e.type === 'progress') { last = e; $('bar').firstChild.style.width = Math.min(100, e.checked / total * 100) + '%'; }
    const parts = last ? [`${number(last.checked)} of ${number(total)} ${what} checked`, `${number(last.taken)} taken`] : [];
    if (last?.reserved) parts.push(`${number(last.reserved)} reserved, not for sale`);
    if (last?.unknown) parts.push(`${number(last.unknown)} without a clear answer`);
    const seconds = (Date.now() - started) / 1000;
    if (last && !end && seconds > 2) {
      const rate = last.checked / seconds, left = (total - last.checked) / rate;
      parts.push(`${number(Math.round(rate))} per second`);
      if (left < 3600) parts.push(left < 60 ? 'under a minute left' : `at most ${Math.ceil(left / 60)} min left`);
    }
    if (last?.waiting.length && !end) parts.push(`waiting, the .${last.waiting.join(', .')} registry asked to slow down`);
    $('detail').textContent = [parts.filter(Boolean).join(' · '), ...warnings].filter(Boolean).join(' ');
  };

  try {
    const res = await fetch('/api/scan', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ filters, skip: more ? found : [] }),
      signal: mine.signal,
    });
    if (!res.ok) throw new Error(res.status);
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value;
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const line of lines) if (line && running === mine) show(JSON.parse(line));
    }
    if (running !== mine) return;
    if (!end) throw new Error('connection closed');
    $('status').textContent = end === 'limit' ? `Stopped after ${number(found.length - before)} ${more ? 'more ' : ''}free names, there are probably more: ${title}`
      : found.length ? `Finished, that’s all of them: ${title}`
      : total === 0 ? `No dictionary word matches: ${title}. Try another length or fewer rules.`
      : last?.checked ? `Nothing free found: ${title}. ${filters.words === 'any' ? 'Try one more letter or another ending.' : 'Good words go first, so try longer words or another ending.'}`
      : `Couldn’t check: ${title}`;
    if (end === 'limit') {
      $('more').textContent = `Find ${number(filters.limit)} more`;
      $('more').onclick = () => search(filters, true);
      $('more').hidden = false;
    }
  } catch {
    if (running !== mine) return;
    $('status').textContent = mine.signal.aborted ? `Stopped: ${title}` : 'Lost the connection to the scanner. Is the server still running?';
  }
  running = null;
  $('stop').hidden = true;
}

$('ask').onsubmit = e => {
  e.preventDefault();
  const text = $('query').value.trim();
  if (!text) return search(readFilters());
  const filters = parseQuery(text, readFilters());
  if (filters) search(normalize(filters));
  else $('status').textContent = 'I didn’t understand that. Try “4 letters, starts with a, .com”, or use the filters.';
};
$('filters').onsubmit = e => { e.preventDefault(); $('query').value = ''; search(readFilters()); };
$('examples').onclick = e => {
  if (e.target.tagName !== 'BUTTON') return;
  $('query').value = e.target.textContent;
  $('ask').requestSubmit();
};
$('stop').onclick = () => running?.abort();
$('copy').onclick = e => copy(found.join('\n'), e.target);

// Dictionary words have letters only, so the character choice doesn't apply to them.
const syncWords = () => { $('chars').disabled = $('words').value !== 'any'; };
$('words').onchange = syncWords;
$('all').onchange = () => { $('limit').disabled = $('all').checked; };

let saved = null;
try { saved = JSON.parse(localStorage.getItem('filters')); } catch { /* none */ }
writeFilters(normalize(saved ?? DEFAULTS));
