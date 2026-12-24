'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const WebSocket = require('ws');
const { httpServer, safeDiagFields } = require('../src/index');

test('relatório ignora campos pessoais e dados WebRTC brutos', () => {
  const safe = safeDiagFields({ event: 'ice-error', peer: 'P2', errorCode: 701,
    candidate: 'candidate:1 1 udp 123 192.0.2.1', ip: '192.0.2.1',
    sdp: 'v=0', password: 'secreto', token: 'oculto', reason: '192.0.2.1' });
  assert.deepEqual(safe, { event: 'ice-error', peer: 'P2', errorCode: 701 });
});

async function post(url, body) {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
}
async function connectWs(url, auth) {
  const ws = new WebSocket(url);
  await once(ws, 'open');
  ws.send(JSON.stringify({ type: 'auth', roomId: auth.roomId, token: auth.sessionToken }));
  return ws;
}
function message(ws, type) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => { ws.off('message', fn); reject(new Error('Timeout de ' + type)); }, 2000);
    const fn = data => {
      const obj = JSON.parse(data.toString());
      if (obj.type !== type) return;
      clearTimeout(timeout); ws.off('message', fn); resolve(obj);
    };
    ws.on('message', fn);
  });
}

test('API, autenticação WS, SDP roteado, presença e limite de 10', async () => {
  await new Promise(resolve => httpServer.listen(0, '127.0.0.1', resolve));
  const addr = httpServer.address();
  const base = `http://127.0.0.1:${addr.port}`;
  const wsUrl = `ws://127.0.0.1:${addr.port}/signal`;
  let hostWs, viewerWs;
  try {
    const created = await post(base + '/api/rooms', { displayName: 'Roni' });
    assert.equal(created.status, 201);
    const host = created.body;
    assert.match(host.inviteCode, /^\d{4}$/);
    hostWs = await connectWs(wsUrl, host);
    assert.equal((await message(hostWs, 'welcome')).role, 'host');

    const joined = await post(base + '/api/rooms/join', { inviteCode: host.inviteCode, displayName: 'Caio' });
    assert.equal(joined.status, 200);
    const incoming = message(hostWs, 'participant-joined');
    viewerWs = await connectWs(wsUrl, joined.body);
    assert.equal((await message(viewerWs, 'welcome')).role, 'viewer');
    assert.equal((await incoming).participant.name, 'Caio');

    const offer = message(viewerWs, 'webrtc-offer');
    hostWs.send(JSON.stringify({ type: 'webrtc-offer', streamId: host.participantId,
      to: joined.body.participantId, offerId: 'round-1', sdp: 'v=0\r\n' }));
    assert.equal((await offer).from, host.participantId);

    const live = message(viewerWs, 'stream-status');
    hostWs.send(JSON.stringify({ type: 'stream-status', live: true }));
    assert.equal((await live).live, true);

    // O participante que entrou também pode transmitir para o criador.
    const incomingOffer = message(hostWs, 'webrtc-offer');
    viewerWs.send(JSON.stringify({ type: 'webrtc-offer', streamId: joined.body.participantId,
      to: host.participantId, sdp: 'v=0\r\n' }));
    assert.equal((await incomingOffer).streamId, joined.body.participantId);
    const reply = message(viewerWs, 'webrtc-answer');
    hostWs.send(JSON.stringify({ type: 'webrtc-answer', streamId: joined.body.participantId,
      to: joined.body.participantId, sdp: 'v=0\r\n' }));
    assert.equal((await reply).streamId, joined.body.participantId);
    const remoteIce = message(hostWs, 'webrtc-ice');
    viewerWs.send(JSON.stringify({ type: 'webrtc-ice', streamId: joined.body.participantId,
      to: host.participantId, candidate: { candidate: 'candidate:1 1 udp 123 192.0.2.1 1234 typ host' } }));
    assert.equal((await remoteIce).streamId, joined.body.participantId);
    const viewerLive = message(hostWs, 'stream-status');
    viewerWs.send(JSON.stringify({ type: 'stream-status', live: true }));
    assert.equal((await viewerLive).participantId, joined.body.participantId);

    // O receptor pode solicitar nova oferta apenas ao dono de uma live ativa.
    const retry = message(hostWs, 'webrtc-retry');
    viewerWs.send(JSON.stringify({ type: 'webrtc-retry', streamId: host.participantId,
      to: host.participantId }));
    assert.equal((await retry).from, joined.body.participantId);
    const nextOffer = message(viewerWs, 'webrtc-offer');
    hostWs.send(JSON.stringify({ type: 'webrtc-offer', streamId: host.participantId,
      to: joined.body.participantId, offerId: 'round-2', sdp: 'v=0\r\n' }));
    assert.equal((await nextOffer).offerId, 'round-2');

    const ack = message(viewerWs, 'diagnostic-ack');
    viewerWs.send(JSON.stringify({ type: 'diagnostic-report', version: '0.4.3',
      peers: [{ peer: 'P1', direction: 'in', ice: 'failed', offer: 'round-2',
        ip: '192.0.2.1', sdp: 'nao-logar' }],
      entries: [{ at: '2026-10-25T19:00:00.000Z', event: 'ice-error', peer: 'P1',
        errorCode: 701, sessionToken: 'segredo', candidate: '192.0.2.1' }],
    }));
    assert.equal((await ack).type, 'diagnostic-ack');

    for (let i = 0; i < 8; i++) {
      const result = await post(base + '/api/rooms/join', { inviteCode: host.inviteCode, displayName: `Viewer ${i}` });
      assert.equal(result.status, 200);
    }
    const eleventh = await post(base + '/api/rooms/join', { inviteCode: host.inviteCode, displayName: 'Extra' });
    assert.equal(eleventh.status, 409);
    assert.equal(eleventh.body.error.code, 'ROOM_FULL');
  } finally {
    hostWs?.terminate(); viewerWs?.terminate();
    await new Promise(resolve => httpServer.close(resolve));
  }
});
