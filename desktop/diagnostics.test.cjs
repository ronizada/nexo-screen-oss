'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { NexoDiagnostics } = require('./src/diagnostics');

test('histórico limitado, pseudônimos e dados sensíveis descartados', () => {
  const log = new NexoDiagnostics(() => new Date('2026-10-25T19:00:00Z'));
  assert.equal(log.peer('id-interno-do-box'), 'P1');
  assert.equal(log.peer('id-interno-do-box'), 'P1');
  assert.equal(log.peer('id-interno-do-will'), 'P2');
  log.add('ice-candidate', { peer: 'P1', candidateType: 'srflx', count: 3,
    ip: '192.0.2.1', sessionToken: 'segredo', sdp: 'v=0', candidate: 'candidate:1 1 udp 123 192.0.2.1' });
  assert.deepEqual(log.entries[0], { at: '2026-10-25T19:00:00.000Z',
    event: 'ice-candidate', peer: 'P1', candidateType: 'srflx', count: 3 });
  log.add('ice-error', { reason: '192.0.2.1', errorCode: 701 });
  assert.deepEqual(log.entries[1], { at: '2026-10-25T19:00:00.000Z', event: 'ice-error', errorCode: 701 });
  for (let i = 0; i < 510; i++) log.add('peer-status', { count: i });
  assert.equal(log.entries.length, 500);
  assert.equal(log.entries.at(-1).count, 509);
  assert.doesNotMatch(JSON.stringify(log.snapshot()), /192\.0\.2|segredo|candidate:1|id-interno/);
  log.clear(); assert.equal(log.entries.length, 0);
});
