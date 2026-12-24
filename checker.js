// Decides whether a domain is taken, free, reserved (unregistered but not for sale) or unknown.
//  1. DNS: if the registry's nameservers know the name, it is taken. Fast, and settles most names.
//  2. Registry over RDAP and, where offered, WHOIS too. "Not found" in RDAP alone is not enough:
//     reserved names and names sold by application are "not found" there as well.
// Anything that is not a clear answer is "unknown", never "free".
import net from 'node:net';
import { existsInDns } from './dns.js';

// Identity Digital's RDAP has a small daily quota, so its endings use WHOIS where there is one.
const ID = 'https://rdap.identitydigital.services/rdap';
const GOOGLE = 'https://pubapi.registry.google/rdap';
const RADIX = 'https://rdap.radix.host/rdap';

// `known` is a registered domain, used to prove the lookup works before trusting a "not found".
export const REGISTRIES = {
  com: { rdap: 'https://rdap.verisign.com/com/v1', whois: 'whois.verisign-grs.com', prefix: 'domain ', free: /^No match for/m, gap: 50 },
  net: { rdap: 'https://rdap.verisign.com/net/v1', whois: 'whois.verisign-grs.com', prefix: 'domain ', free: /^No match for/m, gap: 50 },
  org: { rdap: 'https://rdap.publicinterestregistry.org/rdap', whois: 'whois.publicinterestregistry.org', free: /^Domain not found/m },
  io: { known: 'github.io', whois: 'whois.nic.io', free: /^Domain not found/m, gap: 200, lane: 'identity-digital' },
  ai: { whois: 'whois.nic.ai', free: /^Domain not found/m, gap: 200, lane: 'identity-digital' },
  me: { whois: 'whois.nic.me', free: /^Domain not found/m, gap: 200, lane: 'identity-digital' },
  sh: { whois: 'whois.nic.sh', free: /^Domain not found/m, gap: 200, lane: 'identity-digital' },
  info: { rdap: ID, gap: 1000 },
  app: { rdap: GOOGLE, known: 'cash.app' },
  dev: { rdap: GOOGLE, known: 'web.dev' },
  co: { rdap: 'https://rdap.registry.co/co', whois: 'whois.registry.co', free: /DOMAIN NOT FOUND/ },
  xyz: { rdap: 'https://rdap.centralnic.com/xyz', known: 'abc.xyz', whois: 'whois.nic.xyz', free: /DOMAIN NOT FOUND/ },
  tech: { rdap: RADIX, whois: 'whois.nic.tech', free: /is available for registration/ },
  online: { rdap: RADIX, whois: 'whois.nic.online', free: /is available for registration/ },
  shop: { rdap: 'https://rdap.gmoregistry.net/rdap' },
  de: { rdap: 'https://rdap.denic.de', gap: 400 },
  ch: { rdap: 'https://rdap.nic.ch', gap: 400 },
  fr: { rdap: 'https://rdap.nic.fr' },
  nl: { rdap: 'https://rdap.sidn.nl', gap: 400 },
  uk: { rdap: 'https://rdap.nominet.uk/uk' },
  'co.uk': { rdap: 'https://rdap.nominet.uk/uk' },
  at: { whois: 'whois.nic.at', free: /^% nothing found/m, taken: /^domain:/m, gap: 1500 },
  eu: { whois: 'whois.eu', free: /^Status:\s*AVAILABLE/m, taken: /^(Registrant|Registrar|Name servers):/m, gap: 1500 },
};

// ---------- pacing: one lane per registry server, shared by every scan ----------
// Requests leave a lane one by one. The gap shrinks while the server is happy and doubles when it
// objects. A cancelled search gives its places back, so it never delays the next one.
export class Lane {
  constructor(gap = 150, min = 100) { Object.assign(this, { gap, min, next: 0, pausedUntil: 0, queue: [], timer: null }); }

  turn(signal) {
    signal?.throwIfAborted();
    return new Promise((resolve, reject) => {
      const waiter = { go: () => { signal?.removeEventListener('abort', cancel); resolve(); } };
      const cancel = () => { this.queue.splice(this.queue.indexOf(waiter), 1); reject(signal.reason); };
      signal?.addEventListener('abort', cancel, { once: true });
      this.queue.push(waiter);
      this.#run();
    });
  }

  #run() {
    if (this.closed) { for (const w of this.queue.splice(0)) w.go(); return; }
    if (this.timer || !this.queue.length) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      if (Date.now() >= this.pausedUntil && this.queue.length) {
        this.next = Date.now() + this.gap;
        this.queue.shift().go();
      }
      this.#run();
    }, Math.max(0, Math.max(this.next, this.pausedUntil) - Date.now()));
  }

  // Told to stay away for longer than a search should wait, such as a used-up daily quota.
  get closed() { return this.pausedUntil - Date.now() > 60_000; }

  ok() { this.gap = Math.max(this.min, this.gap * 0.95); }

  slowDown(retryAfter, attempt) {
    const asked = Number(retryAfter) * 1000;
    if (this.pausedUntil < Date.now()) {
      this.min = Math.min(3000, this.gap * 1.5); // This speed was too much: don't return to it.
      this.gap = Math.min(3000, this.gap * 2);
    }
    this.pausedUntil = Math.max(this.pausedUntil, Date.now() + (asked > 0 ? asked : 4000 * 2 ** attempt));
  }
}

const lanes = new Map();
function lane(host, r) {
  // An explicit gap is a known strict registry: keep to it.
  if (!lanes.has(host)) lanes.set(host, r.gap ? new Lane(r.gap, r.gap) : new Lane());
  return lanes.get(host);
}
const rdapLane = r => lane(new URL(r.rdap).host, r);
const whoisLane = r => lane(r.lane ?? r.whois, r); // `lane` groups names of one and the same server.
// Milliseconds until the registry wants to hear from us again; 0 when it is ready.
export const pausedFor = tld => {
  const r = REGISTRIES[tld];
  const until = [r.rdap && rdapLane(r), r.whois && whoisLane(r)].map(l => l ? l.pausedUntil : 0);
  return Math.max(0, Math.max(...until) - Date.now());
};

// ---------- lookups ----------
function whois(server, domain, signal) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ port: 43, host: server, signal }, () => socket.write(domain + '\r\n'));
    let text = '';
    socket.setTimeout(10_000, () => socket.destroy(new Error('timeout')));
    socket.setEncoding('utf8').on('data', d => { text += d; }).on('end', () => resolve(text)).on('error', reject);
  });
}

// Wording registries use for names that are unregistered but not open to everyone.
const BLOCKED = /\bis (?:a |currently )?(?:reserved|blocked|premium|not available)|dropzone|not available for registration|reserved (?:name|by)|cannot be registered/i;

export function readWhois(text, r) {
  if (BLOCKED.test(text)) return 'reserved';
  if (r.free.test(text)) return 'free';
  if ((r.taken ?? /^\s*(?:domain name|registrar):/im).test(text)) return 'taken';
  return null;
}

async function askWhois(domain, r, signal) {
  const l = whoisLane(r);
  for (let attempt = 0; attempt < 3; attempt++) {
    await l.turn(signal);
    if (l.closed) return 'unknown';
    try {
      const status = readWhois(await whois(r.whois, (r.prefix ?? '') + domain, signal), r);
      if (status) { l.ok(); return status; }
      l.slowDown(0, attempt); // Usually a quota message.
    } catch {
      signal?.throwIfAborted();
    }
  }
  return 'unknown';
}

async function askRdap(domain, r, signal) {
  const l = rdapLane(r);
  for (let attempt = 0; attempt < 3; attempt++) {
    await l.turn(signal);
    if (l.closed) return 'unknown';
    try {
      const res = await fetch(`${r.rdap}/domain/${domain}`, {
        headers: { accept: 'application/rdap+json' },
        signal: AbortSignal.any([AbortSignal.timeout(10_000), ...(signal ? [signal] : [])]),
      });
      const body = await res.text();
      if (res.status === 200 || res.status === 404) l.ok();
      if (res.status === 200) return 'taken';
      if (res.status === 404) return BLOCKED.test(body) ? 'reserved' : 'free';
      if (res.status === 429 || res.status >= 500 || res.status === 403) l.slowDown(res.headers.get('retry-after'), attempt);
      else return 'unknown';
    } catch {
      signal?.throwIfAborted();
    }
  }
  return 'unknown';
}

// Names ICANN's registry agreements withhold: unregistered, yet nobody can buy them.
const ICANN_RESERVED = new Set(('afrinic apnic arin aso ccnso example gnso gtld-servers iab iana iana-servers icann iesg ietf '
  + 'internic irtf istf lacnic latnic nic nro pti rfc-editor ripe ripe-ncc root-servers test tld whois www').split(' '));

// Single domains that both lookups call unregistered but that could not be bought.
// imso.com: the only 4-letter .com left in a full scan on 2026-12-24 (IMSO is an intergovernmental body).
const NOT_FOR_SALE = new Set(['imso.com']);

async function askRegistry(domain, tld, signal) {
  const r = REGISTRIES[tld];
  // Ask both at once; both must agree before a name is called free.
  const [rdap, whoisSays] = await Promise.all([
    r.rdap ? askRdap(domain, r, signal) : 'free',
    r.whois ? askWhois(domain, r, signal) : 'free',
  ]);
  if (rdap !== 'free') return rdap;
  if (NOT_FOR_SALE.has(domain) || ICANN_RESERVED.has(domain.slice(0, -tld.length - 1))) return 'reserved';
  return whoisSays;
}

// ---------- public ----------
// Remembers names that can't be had, so repeating or refining a search skips them.
// "free" is never remembered: dropped names can be registered again within seconds.
const cache = new Map();
const CACHE_MS = 24 * 60 * 60 * 1000;
function remember(domain, status) {
  if (cache.size >= 1_000_000) cache.delete(cache.keys().next().value);
  cache.set(domain, { status, at: Date.now() });
}

export function remembered(domain) {
  const hit = cache.get(domain);
  return hit && Date.now() - hit.at < CACHE_MS ? hit.status : null;
}

// Fast first pass. Returns true when the name is certainly taken.
export async function isTakenInDns(domain, tld, wanted) {
  const taken = await existsInDns(domain, tld, wanted) === true;
  if (taken) remember(domain, 'taken');
  return taken;
}

// Slow, authoritative second pass for everything the first pass did not settle.
export async function confirm(domain, tld, signal) {
  const status = await askRegistry(domain, tld, signal);
  if (status === 'taken' || status === 'reserved') remember(domain, status);
  return status;
}

const VERIFIED_MS = 60 * 60 * 1000;
const verified = new Map();
export async function registryWorks(tld, signal) {
  if (Date.now() - (verified.get(tld) ?? -Infinity) < VERIFIED_MS) return true;
  const r = REGISTRIES[tld];
  if (await askRegistry(r.known ?? `google.${tld}`, tld, signal) !== 'taken') return false;
  verified.set(tld, Date.now());
  return true;
}
