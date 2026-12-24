import test from 'node:test';
import assert from 'node:assert/strict';
import { Lane, REGISTRIES, readWhois } from '../checker.js';
import { encodeQuestion } from '../dns.js';

test('WHOIS wording: only a plain "not found" is free', () => {
  const { io, com, tech } = REGISTRIES;
  assert.equal(readWhois('Domain not found.\r\n', io), 'free');
  assert.equal(readWhois('This domain is currently available for application via the Identity Digital Dropzone service.', io), 'reserved');
  assert.equal(readWhois('No match for domain "QZXKV.COM".\r\n', com), 'free');
  assert.equal(readWhois('   Domain Name: GOOGLE.COM\r\n   Registrar: X', com), 'taken');
  assert.equal(readWhois('>>> Domain gnso.tech is available for registration', tech), 'free');
  assert.equal(readWhois('Domain Name: iesg.tech\n>>> This name is not available for registration:', tech), 'reserved');
  assert.equal(readWhois('Quota exceeded', com), null);
});

test('a cancelled search does not delay the next one', async () => {
  const lane = new Lane(50, 50), stop = new AbortController();
  const old = Array.from({ length: 100 }, () => lane.turn(stop.signal).catch(() => 'cancelled'));
  await old[0];
  stop.abort();
  const started = Date.now();
  await lane.turn();
  assert.ok(Date.now() - started < 200);
  assert.equal((await Promise.all(old)).filter(x => x === 'cancelled').length, 99);
});

test('a lane slows down when told to and does not return to the refused speed', () => {
  const lane = new Lane(100, 50);
  lane.slowDown(1, 0);
  assert.equal(lane.gap, 200);
  for (let i = 0; i < 100; i++) lane.ok();
  assert.equal(lane.gap, 150);
});

test('DNS question encoding', () => {
  assert.deepEqual([...encodeQuestion('ab.co.uk')], [2, 97, 98, 2, 99, 111, 2, 117, 107, 0, 0, 2, 0, 1]);
});

test('a used-up quota is respected at once instead of waited on', async () => {
  const lane = new Lane(10, 10);
  lane.slowDown(78_000, 0);
  assert.ok(lane.closed);
  const started = Date.now();
  await lane.turn();
  assert.ok(Date.now() - started < 50);
});
