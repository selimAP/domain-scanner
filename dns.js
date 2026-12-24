// Minimal DNS client built for one question asked very often: "does the registry know this name?"
// Many queries share one UDP socket. Like TCP, each ending has a window of queries in flight that
// grows while answers arrive and halves when packets get lost, so it settles at a speed that works.
import dgram from 'node:dgram';
import dns from 'node:dns/promises';

// Some registries drop many of their "no such name" answers on purpose. After two silent tries the
// name goes to the registry lookup, which decides anyway, so waiting longer gains nothing.
const TIMEOUT = 700, TRIES = 2;
const MIN_WINDOW = 32, START_WINDOW = 64;
export const MAX_WINDOW = 384;
const MAX_PER_SECOND = 5000; // For all searches together, to stay polite.

const pending = new Map(); // query id → { question, servers, done }
let socket = null, lastId = 0;

function open() {
  if (socket) return socket;
  const s = socket = dgram.createSocket({ type: 'udp4', recvBufferSize: 4 << 20 });
  s.on('message', (msg, from) => {
    if (msg.length < 12) return;
    const q = pending.get(msg.readUInt16BE(0));
    // Accept only an answer from a server we asked, repeating exactly our question.
    if (!q || !q.servers.includes(from.address) || !msg.subarray(12, 12 + q.question.length).equals(q.question)) return;
    q.done(msg[3] & 15);
  });
  s.on('error', () => { if (socket === s) socket = null; s.close(); });
  s.unref();
  return s;
}

export function encodeQuestion(domain) {
  const parts = domain.split('.').map(label => Buffer.concat([Buffer.from([label.length]), Buffer.from(label, 'ascii')]));
  return Buffer.concat([...parts, Buffer.from([0, 0, 2, 0, 1])]); // root, type NS, class IN
}

function ask(question, servers, server) {
  return new Promise(resolve => {
    do lastId = (lastId + 1) & 0xffff; while (pending.has(lastId));
    const id = lastId;
    const done = code => { clearTimeout(timer); pending.delete(id); resolve(code); };
    const timer = setTimeout(done, TIMEOUT, null);
    pending.set(id, { question, servers, done });
    const header = Buffer.alloc(12);
    header.writeUInt16BE(id, 0);
    header.writeUInt16BE(1, 4); // one question
    open().send([header, question], 53, server, error => { if (error) done(null); });
  });
}

// ---------- shared speed limit ----------
let tokens = 100, refilled = Date.now(), refillTimer = null;
const waitingForToken = [];
function refill() {
  const now = Date.now();
  tokens = Math.min(200, tokens + (now - refilled) / 1000 * MAX_PER_SECOND);
  refilled = now;
  while (tokens >= 1 && waitingForToken.length) { tokens--; waitingForToken.shift()(); }
  if (waitingForToken.length && !refillTimer) refillTimer = setTimeout(() => { refillTimer = null; refill(); }, 5);
}
const token = () => new Promise(r => { waitingForToken.push(r); refill(); });

// ---------- per ending ----------
const zones = new Map();
async function zoneFor(tld) {
  if (!zones.has(tld)) {
    const ready = (async () => {
      const names = (await dns.resolveNs(tld)).slice(0, 4);
      const servers = (await Promise.all(names.map(n => dns.resolve4(n).catch(() => [])))).flat();
      if (!servers.length) throw new Error(`no nameservers for .${tld}`);
      return { servers, next: 0, window: START_WINDOW, active: 0, queue: [], asked: 0, lost: 0, shrunk: 0 };
    })();
    zones.set(tld, ready);
    ready.catch(() => zones.delete(tld));
  }
  return zones.get(tld);
}

// true: registered. false: the registry's DNS has no such name. null: no usable answer.
// `wanted` is checked before sending, so names of a finished search don't hold up the next one.
export async function existsInDns(domain, tld, wanted = () => true) {
  const zone = await zoneFor(tld).catch(() => null);
  if (!zone) return null;
  while (zone.active >= zone.window && wanted()) await new Promise(r => zone.queue.push(r));
  zone.active++;
  try {
    const question = encodeQuestion(domain);
    for (let attempt = 0; attempt < TRIES; attempt++) {
      if (!wanted()) return null;
      await token();
      if (++zone.asked > 5000) { zone.asked /= 2; zone.lost /= 2; }
      const code = await ask(question, zone.servers, zone.servers[zone.next++ % zone.servers.length]);
      if (code === 0 || code === 3) {
        zone.window = Math.min(MAX_WINDOW, zone.window + (zone.shrunk ? 0.1 : 1));
        return code === 0;
      }
      // A stray lost packet is normal; losing over 10% means we are too fast.
      zone.lost++;
      if (zone.lost > 5 && zone.lost > zone.asked * 0.1 && Date.now() - zone.shrunk > TIMEOUT) {
        zone.window = Math.max(MIN_WINDOW, zone.window / 2);
        zone.shrunk = Date.now();
        zone.asked = zone.lost = 0;
      }
    }
    return null;
  } finally {
    zone.active--;
    for (let free = Math.floor(zone.window - zone.active); free > 0 && zone.queue.length; free--) zone.queue.shift()();
  }
}
