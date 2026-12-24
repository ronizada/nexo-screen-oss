'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { JSDOM, VirtualConsole } = require('jsdom');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

test('Nexo Graphite: salas, temas, preferências e transmissão', async t => {
  const errors = [];
  let copied = null;
  const sentSignals = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', e => errors.push(e.message));
  const dom = new JSDOM(fs.readFileSync(path.join(__dirname, 'src/index-v4.html'), 'utf8'), {
    runScripts: 'outside-only', url: 'https://nexo.local/', virtualConsole,
  });
  t.after(() => { dom.window.__testConnection?.closeAllPeers(); dom.window.close(); });
  const { window } = dom;
  {
      window.HTMLMediaElement.prototype.play = () => Promise.resolve();
      window.HTMLMediaElement.prototype.pause = () => {};
      window.nexo = {
        version: async () => '0.4.4', getCloseToTray: async () => true,
        setCloseToTray: async v => v, onCloseToTrayChanged: () => {},
        getStartWithWindows: async () => false, setStartWithWindows: async v => v,
        windowAction: async () => true, onWindowState: () => {},
        copy: async v => { copied = v; },
        exportDiagnostics: async () => ({ saved: true }),
        sources: async () => [{ id: 'screen:1:0', name: 'Monitor principal', image: 'data:image/png;base64,' }],
        selectSource: async () => true, audioStop: async () => true,
        onAudioPCM: () => {}, onAudioEnded: () => {},
      };
      window.fetch = async url => {
        const p = new URL(url).pathname;
        if (p === '/api/rooms') return { ok: true, json: async () => ({
          roomId: 'room-1', role: 'host', inviteCode: '4821', sessionToken: 'session-1',
        }) };
        if (p === '/api/config') return { ok: true, json: async () => ({ iceServers: [] }) };
        return { ok: true, json: async () => ({ ok: true }) };
      };
      window.WebSocket = class {
        static OPEN = 1;
        constructor() { this.readyState = 0; this.handlers = new Map(); setTimeout(() => {
          this.readyState = 1; this.emit('open', {});
        }, 0); }
        addEventListener(type, fn) { this.handlers.set(type, [...(this.handlers.get(type) || []), fn]); }
        emit(type, event) { for (const fn of this.handlers.get(type) || []) fn(event); }
        send(raw) {
          const sent = JSON.parse(raw);
          if (sent.type !== 'auth') { sentSignals.push(sent); return; }
          setTimeout(() => this.emit('message', { data: JSON.stringify({ type: 'welcome', selfId: 'self', participants: [
            { id: 'self', role: 'host', name: 'Roni', live: false, connected: true },
            { id: 'p2', role: 'member', name: 'Caio', live: true, connected: true },
            { id: 'p3', role: 'member', name: 'Antonio', live: true, connected: true },
          ] }) }), 0);
        }
        close() { this.readyState = 3; this.emit('close', {}); }
      };
      window.RTCPeerConnection = class {
        constructor(config) { this.config = config; this.connectionState = 'new'; this.iceConnectionState = 'new'; this.candidates = []; this.senders = []; }
        close() { this.connectionState = 'closed'; }
        async addIceCandidate(candidate) { this.candidates.push(candidate); }
        addTransceiver(track) {
          this.senders.push({ track, getParameters: () => ({ encodings: [{}] }), setParameters: async () => {} });
        }
        getSenders() { return this.senders; }
        async createOffer() { return { type: 'offer', sdp: 'offer-sdp' }; }
        async setLocalDescription(description) { this.localDescription = description; this.signalingState = 'have-local-offer'; }
        async setRemoteDescription(description) { this.remoteDescription = description; this.signalingState = 'stable'; }
      };
  }
  window.eval(fs.readFileSync(path.join(__dirname, 'src/diagnostics.js'), 'utf8'));
  window.eval(fs.readFileSync(path.join(__dirname, 'src/renderer.js'), 'utf8') +
    '\nwindow.__testState = state; window.__testRenderPlayer = renderPlayer; window.__testAudio = updateAudioControls; ' +
    'window.__testConnection = { combineIceServers, makePeer, createOffer, receiveAnswer, receiveIce, applyIce, closeAllPeers };' +
    'window.__testDiagnostics = { diagnostics, diagnosticReport, diagnosticSummary, refreshPeerStats };');
  const { document, localStorage, Event } = dom.window;
  await delay(100);
  assert.deepEqual(errors, []);
  assert.equal(document.querySelectorAll('.theme-option').length, 6);
  assert.equal(document.querySelectorAll('.swatch').length, 8);
  assert.equal(document.documentElement.dataset.theme, 'graphite');
  assert.equal(document.getElementById('workspace-title').textContent, 'Salas');
  assert.ok(document.querySelector('.desktop-shell'));
  assert.ok(document.querySelector('.app-sidebar'));
  assert.ok(document.querySelector('.home-activity'));
  assert.ok(document.querySelector('.room-rail'));
  assert.ok(document.querySelector('.home-featured'));
  assert.ok(document.querySelector('.room-content > .room-aside'));
  document.getElementById('home-create').click();
  assert.equal(document.getElementById('home-fields').classList.contains('hidden'), false);
  document.getElementById('home-nickname').value = 'Roni';
  document.getElementById('home-fields').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await delay(100);
  assert.equal(document.getElementById('view-room').classList.contains('hidden'), false);
  assert.equal(document.getElementById('room-code').textContent, '4821');
  assert.equal(document.getElementById('active-room-name').textContent, 'Sala rápida');
  assert.equal(document.getElementById('streams-empty').classList.contains('hidden'), true);
  document.getElementById('room-people-toggle').click();
  assert.equal(document.querySelector('.room-shell').classList.contains('people-collapsed'), true);
  document.getElementById('room-people-toggle').click();
  assert.equal(document.querySelector('.room-shell').classList.contains('people-collapsed'), false);
  assert.equal(document.querySelectorAll('#participant-list .participant').length, 3);
  assert.equal(document.querySelectorAll('#stream-list .stream-card').length, 1);
  const appState = window.__testState;
  appState.remoteStreams.set('p2', { id: 'caio-stream' });
  appState.remoteStreams.set('p3', { id: 'antonio-stream' });
  window.__testRenderPlayer();
  assert.equal(appState.audioPlayers.get('p2').muted, false);
  assert.equal(appState.audioPlayers.get('p3').muted, true);
  const volumeButton = document.getElementById('mute-btn');
  assert.ok(volumeButton.querySelector('svg'), 'O ícone de áudio deve ser um SVG vetorial');
  assert.equal(volumeButton.classList.contains('is-muted'), false);
  assert.equal(volumeButton.getAttribute('aria-pressed'), 'false');
  document.getElementById('all-audio-btn').click();
  assert.equal(appState.audioPlayers.get('p3').muted, false);
  document.getElementById('mute-btn').click();
  assert.equal(appState.audioPlayers.get('p2').muted, true);
  assert.equal(volumeButton.classList.contains('is-muted'), true);
  assert.equal(volumeButton.getAttribute('aria-pressed'), 'true');
  document.getElementById('mute-btn').click();
  assert.equal(volumeButton.classList.contains('is-muted'), false);
  appState.muteIncomingWhileSharingScreen = true;
  window.__testAudio();
  assert.equal(appState.audioPlayers.get('p2').muted, true);
  assert.equal(appState.audioPlayers.get('p3').muted, true);
  appState.muteIncomingWhileSharingScreen = false;
  document.getElementById('room-code-pill').click(); await delay(0);
  assert.equal(copied, '4821');
  assert.equal(document.getElementById('modal-invite').classList.contains('hidden'), false);
  document.querySelector('[data-modal-close="modal-invite"]').click();
  assert.equal(document.getElementById('modal-invite').classList.contains('hidden'), true);
  document.getElementById('open-settings').click();
  assert.equal(document.getElementById('settings-overlay').classList.contains('hidden'), false);
  document.querySelector('[data-settings=appearance]').click();
  document.querySelector('[data-theme=ocean]').click();
  assert.equal(document.documentElement.dataset.theme, 'ocean');
  assert.equal(JSON.parse(localStorage.getItem('nexoSettings')).accent, 'teal');
  document.querySelector('.swatch[data-accent=rose]').click();
  assert.equal(JSON.parse(localStorage.getItem('nexoSettings')).accent, 'rose');
  const bitrateTrigger = document.querySelector('#bitrate').closest('.custom-select').querySelector('.custom-select-trigger');
  bitrateTrigger.click();
  assert.equal(bitrateTrigger.getAttribute('aria-expanded'), 'true');
  document.querySelector('#bitrate-options .custom-select-option[data-value="low"]').click();
  await delay(0);
  assert.equal(document.getElementById('bitrate').value, 'low');
  assert.equal(JSON.parse(localStorage.getItem('nexoSettings')).bitrate, 'low');
  document.querySelector('[data-settings=updates]').click();
  assert.ok(document.querySelectorAll('.release-entry').length >= 1);
  assert.ok([...document.querySelectorAll('.release-entry')].some(e => e.textContent.includes('1.0.0')));
  assert.ok(document.getElementById('network-diagnostics'));
  assert.ok(document.getElementById('export-diagnostics'));
  assert.ok(document.getElementById('send-diagnostics'));
  document.getElementById('settings-shade').click();
  document.getElementById('room-settings-action').click();
  assert.equal(document.getElementById('settings-overlay').classList.contains('hidden'), false);
  document.getElementById('settings-shade').click();
  document.getElementById('titlebar-share').click();
  assert.equal(document.getElementById('share-menu').classList.contains('hidden'), false);
  document.getElementById('quick-bitrate').value = 'high';
  document.getElementById('quick-bitrate').dispatchEvent(new Event('change', { bubbles: true }));
  await delay(0);
  assert.equal(JSON.parse(localStorage.getItem('nexoSettings')).bitrate, 'high');
  document.getElementById('change-source-btn').click(); await delay(10);
  assert.equal(document.getElementById('source-modal').classList.contains('hidden'), false);
  assert.equal(document.querySelectorAll('.source-item').length, 1);
  document.getElementById('modal-cancel').click();
  document.getElementById('leave-btn').click();
  assert.equal(document.getElementById('confirm-overlay').classList.contains('hidden'), false);
  assert.match(document.getElementById('confirm-title').textContent, /Encerrar/);
  document.getElementById('confirm-cancel').click();
  await delay(0);
  assert.equal(document.getElementById('confirm-overlay').classList.contains('hidden'), true);
  assert.equal(document.getElementById('view-room').classList.contains('hidden'), false);
  const ice = window.__testConnection.combineIceServers([{ urls: 'stun:stun.l.google.com:19302' }]);
  assert.equal(ice.length, 2, 'STUN do servidor não deve duplicar o fallback');
  assert.equal(ice[1].urls, 'stun:stun.cloudflare.com:3478');
  const receiving = window.__testConnection.makePeer('p2', 'in', 'p2', 'retry-round-1');
  receiving.getStats = async () => new Map([
    ['transport-1', { id: 'transport-1', type: 'transport', selectedCandidatePairId: 'pair-1' }],
    ['pair-1', { id: 'pair-1', type: 'candidate-pair', state: 'succeeded', nominated: true,
      localCandidateId: 'local-1', remoteCandidateId: 'remote-1', currentRoundTripTime: .05 }],
    ['local-1', { id: 'local-1', type: 'local-candidate', candidateType: 'host', protocol: 'udp', address: '192.0.2.1' }],
    ['remote-1', { id: 'remote-1', type: 'remote-candidate', candidateType: 'relay', address: '198.51.100.1' }],
    ['inbound-video', { id: 'inbound-video', type: 'inbound-rtp', kind: 'video', framesPerSecond: 50,
      bytesReceived: 10000, packetsLost: 2 }],
  ]);
  await window.__testDiagnostics.refreshPeerStats();
  const route = appState.peerDiagnostics.get('in:p2');
  assert.equal(route.route.remoteType, 'relay');
  assert.equal(route.metrics.rttMs, 50);
  assert.equal(route.metrics.fps, 50);
  assert.doesNotMatch(JSON.stringify(window.__testDiagnostics.diagnosticReport()), /192\.0\.2|198\.51\.100/);
  await window.__testConnection.receiveIce({ from: 'p2', streamId: 'p2', offerId: 'retry-round-1', candidate: { candidate: 'candidate:test' } });
  receiving.remoteDescription = { type: 'offer' };
  await window.__testConnection.applyIce('in:p2');
  assert.equal(receiving.candidates.length, 1, 'candidato ICE antecipado deve ser aplicado');
  receiving.connectionState = 'failed';
  receiving.iceConnectionState = 'failed';
  receiving.onconnectionstatechange();
  assert.equal(appState.peerRecovery.get('in:p2').attempts, 1);
  await delay(1200);
  assert.equal(sentSignals.some(message => message.type === 'webrtc-retry' && message.to === 'p2'), true,
    'o receptor deve pedir uma nova oferta quando falhar');
  appState.stream = { getTracks: () => [{ kind: 'video' }] };
  await window.__testConnection.createOffer('p3');
  const firstOffer = sentSignals.filter(message => message.type === 'webrtc-offer').at(-1);
  assert.ok(firstOffer.offerId, 'toda nova oferta deve ter identificador da rodada');
  const sending = appState.peers.get('out:p3');
  await window.__testConnection.receiveAnswer({ from: 'p3', streamId: 'self', offerId: 'stale', sdp: 'old' });
  assert.equal(sending.remoteDescription, undefined, 'resposta de rodada antiga não pode sobrescrever a nova');
  await window.__testConnection.receiveAnswer({ from: 'p3', streamId: 'self', offerId: firstOffer.offerId, sdp: 'correct' });
  assert.equal(sending.remoteDescription.sdp, 'correct');
  document.getElementById('copy-diagnostics').click(); await delay(0);
  assert.match(copied, /offer-start/);
  assert.doesNotMatch(copied, /4821|session-1|offer-sdp|correct/);
  assert.equal(window.__testDiagnostics.diagnosticReport().version, '0.4.3');
  document.getElementById('send-diagnostics').click(); await delay(0);
  assert.ok(sentSignals.some(message => message.type === 'diagnostic-report'),
    'envio do relatório precisa de ação explícita do usuário');
  const report = sentSignals.find(message => message.type === 'diagnostic-report');
  assert.ok(report.entries.length > 0);
  assert.doesNotMatch(JSON.stringify(report), /4821|session-1|offer-sdp|correct|192\.0\.2/);
  document.getElementById('clear-diagnostics').click();
  assert.equal(window.__testDiagnostics.diagnostics.entries.length, 0);
  window.__testConnection.closeAllPeers();
  appState.stream = null;
  assert.deepEqual(errors, []);
  dom.window.close();
});
