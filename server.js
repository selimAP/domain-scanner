import http from 'node:http';
import { networkInterfaces } from 'node:os';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { confirm, pausedFor, isTakenInDns, registryWorks, remembered } from './checker.js';
import { MAX_WINDOW } from './dns.js';
import { countNames, generateNames, normalize } from './public/names.js';
import { matchingWords, maybePremium } from './words.js';

const PORT = Number(process.env.PORT) || 4173;
// Only this computer by default. HOST=0.0.0.0 (npm run share) opens it to the local network.
const HOST = process.env.HOST || '127.0.0.1';
const CONFIRMERS = 8;  // registry lookups at once, per ending
const BACKLOG = 40;    // names waiting for one before the DNS pass takes a break
const FILES = {
  '/': ['index.html', 'text/html'],
  '/style.css': ['style.css', 'text/css'],
  '/app.js': ['app.js', 'text/javascript'],
  '/names.js': ['names.js', 'text/javascript'],
};

// Streams one JSON object per line: start, free, progress, warning, done.
async function scan(filters, skip, res) {
  const stop = new AbortController();
  res.on('close', () => stop.abort());
  const send = event => { if (!res.writableEnded && !res.destroyed) res.write(JSON.stringify(event) + '\n'); };

  const count = { checked: 0, taken: 0, reserved: 0, unknown: 0, free: 0 };
  const words = filters.words === 'any' ? null : matchingWords(filters);
  const total = (words ? words.length : Number(countNames(filters))) * filters.tlds.length;
  let current = '', reason = 'complete';
  const progress = () => send({ type: 'progress', ...count, current, waiting: filters.tlds.filter(t => pausedFor(t) > 0 && pausedFor(t) < 60_000) });
  send({ type: 'start', total });
  const timer = setInterval(progress, 250);

  const report = (domain, status) => {
    if (stop.signal.aborted) return;
    current = domain;
    count.checked++;
    count[status]++;
    if (status !== 'free') return;
    const dot = domain.indexOf('.');
    send({ type: 'free', domain, premium: maybePremium(domain.slice(0, dot), domain.slice(dot + 1)) });
    if (!filters.all && count.free >= filters.limit) { reason = 'limit'; stop.abort(); }
  };

  // Per ending: many quick DNS lookups feed a short queue, a few registry lookups empty it.
  const stopped = new Promise(r => stop.signal.addEventListener('abort', r));
  const work = Promise.all(filters.tlds.map(async tld => {
    const names = words ? words.values() : generateNames(filters);
    const candidates = [];
    let scanning = true, skipTld = false, wake = [], hits = 0;
    const change = () => { const w = wake; wake = []; for (const go of w) go(); };
    const changed = () => new Promise(r => wake.push(r));
    const active = () => !stop.signal.aborted && !skipTld;
    stop.signal.addEventListener('abort', change);

    const giveUp = () => {
      if (!active()) return;
      skipTld = true;
      const hours = Math.ceil(pausedFor(tld) / 3_600_000);
      const why = pausedFor(tld) > 60_000
        ? `The .${tld} registry says its request limit is used up. Try again in about ${hours} hour${hours === 1 ? '' : 's'}.`
        : `The .${tld} registry isn’t answering right now, so .${tld} was skipped.`;
      send({ type: 'warning', message: why });
      change();
    };
    const works = registryWorks(tld, stop.signal).catch(() => false).then(ok => {
      if (!ok) giveUp();
      return ok;
    });

    const quickPass = Array.from({ length: MAX_WINDOW }, async () => {
      while (active()) {
        if (candidates.length >= BACKLOG) { await changed(); continue; }
        const { value: name, done } = names.next();
        if (done) return;
        const domain = `${name}.${tld}`;
        const known = skip.has(domain) ? 'skipped' : remembered(domain);
        if (known) {
          if (known === 'skipped') count.checked++; else report(domain, known);
          if (++hits % 2000 === 0) await new Promise(setImmediate); // Let other work through.
        } else if (await isTakenInDns(domain, tld, active)) report(domain, 'taken');
        else { candidates.push(domain); change(); }
      }
    });
    const confirmPass = Array.from({ length: CONFIRMERS }, async () => {
      if (!await works) return;
      while (active()) {
        const domain = candidates.shift();
        if (!domain) { if (!scanning) return; await changed(); continue; }
        if (candidates.length < BACKLOG) change();
        try { report(domain, await confirm(domain, tld, stop.signal)); } catch { return; }
        if (pausedFor(tld) > 60_000) giveUp();
      }
    });
    await Promise.all(quickPass);
    scanning = false;
    change();
    await Promise.all(confirmPass);
  }));
  await Promise.race([work, stopped]); // Don't wait for lookups nobody needs any more.
  clearInterval(timer);
  progress();
  send({ type: 'done', reason });
  res.end();
}

async function readBody(req) {
  let text = '';
  for await (const chunk of req.setEncoding('utf8')) {
    text += chunk;
    if (text.length > 2_000_000) throw new Error('too large');
  }
  return text;
}

export const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname === '/api/scan') {
      // Requiring a JSON POST keeps other websites open in the browser from starting scans.
      if (req.method !== 'POST' || req.headers['content-type'] !== 'application/json') return res.writeHead(405).end();
      let filters, skip;
      try {
        const body = JSON.parse(await readBody(req));
        filters = normalize(body.filters);
        skip = new Set(body.skip ?? []);
      } catch { return res.writeHead(400).end('Bad request'); }
      res.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' });
      return await scan(filters, skip, res);
    }
    const file = FILES[url.pathname];
    if (!file) return res.writeHead(404).end('Not found');
    const body = await readFile(new URL(`public/${file[0]}`, import.meta.url));
    res.writeHead(200, { 'content-type': `${file[1]}; charset=utf-8`, 'cache-control': 'no-cache' }).end(body);
  } catch (error) {
    console.error(error);
    if (!res.headersSent) res.writeHead(500);
    res.end();
  }
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  server.listen(PORT, HOST, () => {
    console.log(`On this computer: http://localhost:${PORT}`);
    if (HOST !== '0.0.0.0') return;
    for (const a of Object.values(networkInterfaces()).flat()) {
      if (a.family === 'IPv4' && !a.internal) console.log(`On your phone or laptop (same Wi-Fi): http://${a.address}:${PORT}`);
    }
  });
}
