'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { JSDOM, VirtualConsole } = require('jsdom');
const {
  parseVersion,
  compareVersions,
  isAllowedReleaseUrl,
  isAllowedDownloadUrl,
  pickInstallerAsset,
  pickLatestRelease,
  downloadUpdateInstaller,
  cleanupOldUpdateInstallers,
} = require('./src/updates');

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

test('updates.js compara versões semver/beta e valida URLs oficiais do GitHub', () => {
  assert.equal(parseVersion('v0.5.0-beta.9-preview').normalized, '0.5.0-beta.9');
  assert.equal(compareVersions('0.5.0-beta.9', '0.5.0-beta.8'), 1);
  assert.equal(compareVersions('0.5.0-beta.10', '0.5.0-beta.9'), 1);
  assert.equal(compareVersions('0.5.0', '0.5.0-beta.9'), 1);
  assert.equal(compareVersions('0.4.4', '0.5.0-beta.1'), -1);

  assert.equal(isAllowedReleaseUrl('https://github.com/ronizada/nexo-screen-oss/releases/tag/v0.5.0-beta.10'), true);
  assert.equal(isAllowedReleaseUrl('https://github.com/ronizada/nexo-screen-oss/releases'), true);
  assert.equal(isAllowedReleaseUrl('http://github.com/ronizada/nexo-screen-oss/releases'), false);
  assert.equal(isAllowedReleaseUrl('https://evil.example/ronizada/nexo-screen-oss/releases'), false);
  assert.equal(isAllowedReleaseUrl('https://github.com/ronizada/nexo-screen-oss/releases/../other'), false);

  const releases = [
    { tag_name: 'v0.5.0-beta.11-preview', name: 'Draft futuro', draft: true, prerelease: true, html_url: 'https://github.com/ronizada/nexo-screen-oss/releases/tag/v0.5.0-beta.11-preview' },
    { tag_name: 'v0.5.0-beta.10', name: 'Beta 10', draft: false, prerelease: true, html_url: 'https://github.com/ronizada/nexo-screen-oss/releases/tag/v0.5.0-beta.10' },
    { tag_name: 'v0.4.4', name: '0.4.4', draft: false, prerelease: false, html_url: 'https://github.com/ronizada/nexo-screen-oss/releases/tag/v0.4.4' },
  ];
  const betaCheck = pickLatestRelease(releases, '0.5.0-beta.9');
  assert.equal(betaCheck.available, true);
  assert.equal(betaCheck.latestVersion, '0.5.0-beta.10');

  const stableCheck = pickLatestRelease(releases, '0.4.4');
  assert.equal(stableCheck.available, false, 'canal estável não deve sugerir prerelease');
  assert.equal(stableCheck.latestVersion, '0.4.4');
});

test('qualidade de vida na sala: sons, atalhos, estatísticas e aviso de atualização', async t => {
  const errors = [];
  const tones = [];
  let fullscreenCalls = 0;
  let openedUrl = null;
  let wsInstance = null;
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', e => errors.push(e.message));

  const dom = new JSDOM(fs.readFileSync(path.join(__dirname, 'src/index-v4.html'), 'utf8'), {
    runScripts: 'outside-only', url: 'https://nexo.local/', virtualConsole,
  });
  t.after(() => dom.window.close());
  const { window } = dom;
  const { document, Event, KeyboardEvent } = window;

  window.HTMLMediaElement.prototype.play = () => Promise.resolve();
  window.HTMLMediaElement.prototype.pause = () => {};
  window.AudioContext = class {
    constructor() { this.state = 'running'; this.currentTime = 0; this.destination = {}; }
    resume() { return Promise.resolve(); }
    createOscillator() {
      const osc = {
        type: 'sine',
        frequency: { setValueAtTime: freq => tones.push(freq) },
        connect() {},
        start() {},
        stop() {},
      };
      return osc;
    }
    createGain() {
      return {
        gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} },
        connect() {},
      };
    }
  };

  window.nexo = {
    accountSessionGet: async () => null,
    accountSessionSet: async () => true,
    accountSessionClear: async () => true,
    getCloseToTray: async () => true,
    setCloseToTray: async v => v,
    onCloseToTrayChanged: () => {},
    getStartWithWindows: async () => false,
    setStartWithWindows: async v => v,
    onStartWithWindowsChanged: () => {},
    onWindowState: () => {},
    version: async () => '0.5.0-beta.9',
    checkUpdates: async () => ({
      ok: true,
      available: true,
      currentVersion: '0.5.0-beta.9',
      latestVersion: '0.5.0-beta.10',
      title: 'Nexo Screen v0.5.0-beta.10',
      url: 'https://github.com/ronizada/nexo-screen-oss/releases/tag/v0.5.0-beta.10',
      prerelease: true,
    }),
    openExternalRelease: async url => { openedUrl = url; return true; },
    copy: async () => true,
    exportDiagnostics: async () => ({ saved: true }),
    sources: async () => [{ id: 'screen:1:0', name: 'Monitor 1', image: 'data:image/png;base64,' }],
    selectSource: async () => true,
    audioStop: async () => true,
    windowAction: async () => true,
    fullscreen: async () => { fullscreenCalls++; return true; },
    onAudioPCM: () => {},
    onAudioEnded: () => {},
  };

  window.fetch = async url => {
    const route = new URL(url).pathname;
    if (route === '/api/rooms') return {
      ok: true, json: async () => ({ roomId: 'r_qol', role: 'host', inviteCode: '5511', sessionToken: 'tok-qol' }),
    };
    if (route === '/api/config') return { ok: true, json: async () => ({ iceServers: [] }) };
    return { ok: true, json: async () => ({ ok: true }) };
  };

  window.WebSocket = class {
    static OPEN = 1;
    constructor() {
      wsInstance = this;
      this.readyState = 0;
      this.handlers = new Map();
      setTimeout(() => { this.readyState = 1; this.emit('open', {}); }, 0);
    }
    addEventListener(type, fn) { this.handlers.set(type, [...(this.handlers.get(type) || []), fn]); }
    emit(type, event) { for (const fn of this.handlers.get(type) || []) fn(event); }
    send(raw) {
      const sent = JSON.parse(raw);
      if (sent.type === 'auth') {
        setTimeout(() => this.emit('message', {
          data: JSON.stringify({
            type: 'welcome',
            selfId: 'self',
            participants: [
              { id: 'self', role: 'host', name: 'Roni', live: false, connected: true },
              { id: 'p2', role: 'member', name: 'Box', live: true, connected: true },
            ],
          }),
        }), 0);
      }
    }
    close() { this.readyState = 3; }
  };

  window.eval(fs.readFileSync(path.join(__dirname, 'src/diagnostics.js'), 'utf8'));
  window.eval(fs.readFileSync(path.join(__dirname, 'src/renderer.js'), 'utf8') +
    '\nwindow.__testState = state; window.__testRenderPlayer = renderPlayer; window.__testCollectStats = collectLiveStats; window.__testPlaySound = playNotificationSound;');
  await delay(60);

  // 1. Verificador de atualizações no rodapé, Configurações e modal de Novidades
  assert.equal(document.getElementById('app-version').classList.contains('has-update'), true);
  assert.match(document.getElementById('update-status-title').textContent, /0\.5\.0-beta\.10/);
  assert.equal(document.getElementById('open-update-btn').classList.contains('hidden'), false);
  assert.equal(document.getElementById('changelog-update-banner').classList.contains('hidden'), false);
  document.getElementById('open-update-btn').click();
  await delay(10);
  assert.equal(openedUrl, 'https://github.com/ronizada/nexo-screen-oss/releases/tag/v0.5.0-beta.10');

  // Entrar em uma sala rápida
  document.getElementById('home-create').click();
  document.getElementById('home-nickname').value = 'Roni';
  document.getElementById('home-fields').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await delay(60);
  assert.equal(document.getElementById('view-room').classList.contains('hidden'), false);

  // 2. Sons sutis de notificação (entrada + início de transmissão)
  tones.length = 0;
  wsInstance.emit('message', {
    data: JSON.stringify({
      type: 'participant-joined',
      participant: { id: 'p3', role: 'member', name: 'Will', live: false, connected: true },
    }),
  });
  await delay(10);
  assert.equal(tones.length, 2, 'entrada de participante deve tocar chime de duas notas');

  tones.length = 0;
  wsInstance.emit('message', {
    data: JSON.stringify({ type: 'stream-status', participantId: 'p3', live: true }),
  });
  await delay(10);
  const remoteStreamTones = [...tones];
  assert.equal(remoteStreamTones.length, 2, 'início de transmissão remota deve tocar chime de duas notas');

  // Som distinto quando o próprio usuário abre sua tela
  tones.length = 0;
  assert.equal(window.__testPlaySound('self-stream'), true);
  assert.equal(tones.length, 3, 'abrir a própria tela deve tocar acorde distinto de três notas');
  assert.notDeepEqual(tones, remoteStreamTones);

  // Desligar sons de notificação
  const soundToggle = document.getElementById('notification-sounds');
  soundToggle.checked = false;
  soundToggle.dispatchEvent(new Event('change'));
  tones.length = 0;
  wsInstance.emit('message', {
    data: JSON.stringify({
      type: 'participant-joined',
      participant: { id: 'p4', role: 'member', name: 'Matheus', live: false, connected: true },
    }),
  });
  await delay(10);
  assert.equal(tones.length, 0, 'com sons desativados nenhum chime deve tocar');

  // 3. Estatísticas no player (resolução, FPS, RTT e rota)
  const appState = window.__testState;
  appState.remoteStreams.set('p2', { id: 'box-stream' });
  appState.peers.set('in:p2', {
    async getStats() {
      return new Map([
        ['lc1', { id: 'lc1', type: 'local-candidate', candidateType: 'host' }],
        ['rc1', { id: 'rc1', type: 'remote-candidate', candidateType: 'srflx' }],
        ['pair1', { id: 'pair1', type: 'candidate-pair', state: 'succeeded', selected: true, currentRoundTripTime: 0.028, localCandidateId: 'lc1', remoteCandidateId: 'rc1' }],
        ['in1', { id: 'in1', type: 'inbound-rtp', kind: 'video', framesPerSecond: 60, frameWidth: 1920, frameHeight: 1080 }],
      ]);
    },
  });
  window.__testRenderPlayer();
  assert.equal(document.getElementById('screen-stats').classList.contains('hidden'), true);

  // 4. Atalhos de teclado: I, P, M, F
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'i', bubbles: true, cancelable: true }));
  await delay(20);
  assert.equal(document.getElementById('screen-stats').classList.contains('hidden'), false);
  assert.equal(document.getElementById('screen-stats').textContent, '1920×1080 · 60 fps · 28 ms · STUN');

  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', bubbles: true, cancelable: true }));
  assert.equal(document.querySelector('.room-shell').classList.contains('people-collapsed'), true);
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', bubbles: true, cancelable: true }));
  assert.equal(document.querySelector('.room-shell').classList.contains('people-collapsed'), false);

  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'm', bubbles: true, cancelable: true }));
  assert.equal(document.getElementById('mute-btn').classList.contains('is-muted'), true);
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'm', bubbles: true, cancelable: true }));
  assert.equal(document.getElementById('mute-btn').classList.contains('is-muted'), false);

  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', bubbles: true, cancelable: true }));
  await delay(10);
  assert.equal(fullscreenCalls, 1);

  // Atalhos NÃO devem disparar quando um modal (Configurações) está aberto
  document.getElementById('open-settings').click();
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', bubbles: true, cancelable: true }));
  assert.equal(document.querySelector('.room-shell').classList.contains('people-collapsed'), false);
  document.getElementById('close-settings').click();

  assert.deepEqual(errors, []);
});

test('Home: presença ao vivo nos cards, destaque inteligente, status conectado e mini avatar', async t => {
  const errors = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', e => errors.push(e.message));
  const dom = new JSDOM(fs.readFileSync(path.join(__dirname, 'src/index-v4.html'), 'utf8'), {
    runScripts: 'outside-only', url: 'https://nexo.local/', virtualConsole,
  });
  t.after(() => dom.window.close());
  const { window } = dom;
  const { document, localStorage, Event } = window;

  const spA = '11111111-1111-4111-8111-111111111111';
  const spB = '22222222-2222-4222-8222-222222222222';
  let currentSpaces = [
    { id: spA, name: 'Sala Teste', description: 'Testes rápidos', role: 'owner', member_count: 1, online_count: 0, live_count: 0 },
    { id: spB, name: 'Nexo Squad', description: 'sala da galera', role: 'owner', member_count: 6, online_count: 3, live_count: 1 },
  ];

  window.HTMLMediaElement.prototype.play = () => Promise.resolve();
  window.HTMLMediaElement.prototype.pause = () => {};
  window.nexo = {
    accountSessionGet: async () => 's'.repeat(43),
    accountSessionSet: async () => true,
    accountSessionClear: async () => true,
    getCloseToTray: async () => true,
    setCloseToTray: async v => v,
    onCloseToTrayChanged: () => {},
    getStartWithWindows: async () => false,
    setStartWithWindows: async v => v,
    onStartWithWindowsChanged: () => {},
    onWindowState: () => {},
    version: async () => '0.5.0-beta.9',
    copy: async () => true,
    exportDiagnostics: async () => ({ saved: true }),
    sources: async () => [],
    selectSource: async () => true,
    audioStop: async () => true,
    windowAction: async () => true,
    fullscreen: async () => true,
    onAudioPCM: () => {},
    onAudioEnded: () => {},
  };

  window.fetch = async url => {
    const route = new URL(url).pathname;
    if (route === '/api/auth/me') return {
      ok: true,
      json: async () => ({ user: { id: 'u1', username: 'alex', displayName: 'Alex', bio: '', hasAvatar: false } }),
    };
    if (route === '/api/spaces') return { ok: true, json: async () => ({ spaces: currentSpaces }) };
    if (route === `/api/spaces/${spA}/connect`) return {
      ok: true, json: async () => ({ roomId: 'r_sp_a', participantId: 'p1', role: 'host', sessionToken: 'tok-a' }),
    };
    if (route === '/api/config') return { ok: true, json: async () => ({ iceServers: [] }) };
    return { ok: true, json: async () => ({ ok: true }) };
  };

  window.WebSocket = class {
    static OPEN = 1;
    constructor() { this.readyState = 0; this.handlers = new Map(); }
    addEventListener(type, fn) { this.handlers.set(type, [...(this.handlers.get(type) || []), fn]); }
    send() {}
    close() { this.readyState = 3; }
  };

  window.eval(fs.readFileSync(path.join(__dirname, 'src/diagnostics.js'), 'utf8'));
  window.eval(fs.readFileSync(path.join(__dirname, 'src/renderer.js'), 'utf8') +
    '\nwindow.__testRefreshSpaces = refreshSpaces;');
  await delay(60);

  // 1. Status conectado no rodapé fica verde (.is-online)
  assert.equal(document.getElementById('status-text').classList.contains('is-online'), true);

  // 2. Mini avatar na barra superior preserva textContent === '@alex'
  const profileBtn = document.getElementById('account-profile');
  assert.equal(profileBtn.textContent, '@alex');
  assert.equal(profileBtn.querySelector('.account-profile-avatar').dataset.initial, 'A');

  // 3. Cards mostram descrição e presença ao vivo
  const cards = [...document.querySelectorAll('.spaces-card')];
  assert.equal(cards.length, 2);
  assert.equal(cards[1].classList.contains('has-online'), true);
  assert.equal(cards[1].querySelector('.space-presence-pill').textContent, '3 online · Ao vivo');
  assert.equal(cards[1].querySelector('.spaces-card-desc').textContent, 'sala da galera');

  // 4. Destaque lateral prioriza sala ativa (Nexo Squad), mesmo sendo a segunda na lista
  assert.equal(document.getElementById('home-featured').classList.contains('has-online'), true);
  assert.equal(document.getElementById('featured-space-eyebrow').textContent, 'Ao vivo agora');
  assert.equal(document.getElementById('featured-space-name').textContent, 'Nexo Squad');
  assert.match(document.getElementById('featured-space-status').textContent, /3 na sala agora/);

  // 5. Sem ninguém online, usa a última sala visitada salva em nexoLastSpaceId
  localStorage.setItem('nexoLastSpaceId', spA);
  currentSpaces = [
    { id: spB, name: 'Nexo Squad', description: 'sala da galera', role: 'owner', member_count: 6, online_count: 0, live_count: 0 },
    { id: spA, name: 'Sala Teste', description: 'Testes rápidos', role: 'owner', member_count: 1, online_count: 0, live_count: 0 },
  ];
  await window.__testRefreshSpaces({ silent: true });
  assert.equal(document.getElementById('home-featured').classList.contains('has-online'), false);
  assert.equal(document.getElementById('featured-space-eyebrow').textContent, 'Continue de onde parou');
  assert.equal(document.getElementById('featured-space-name').textContent, 'Sala Teste');

  assert.deepEqual(errors, []);
});

test('Gestão de salas permanentes: editar, ver membros, convidar de dentro, sair e excluir', async t => {
  const errors = [];
  const calls = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', e => errors.push(e.message));
  const dom = new JSDOM(fs.readFileSync(path.join(__dirname, 'src/index-v4.html'), 'utf8'), {
    runScripts: 'outside-only', url: 'https://nexo.local/', virtualConsole,
  });
  t.after(() => dom.window.close());
  const { window } = dom;
  const { document, Event } = window;

  const spOwner = '33333333-3333-4333-8333-333333333333';
  const spMember = '44444444-4444-4444-8444-444444444444';
  let spaces = [
    { id: spOwner, name: 'Sala Teste', description: 'Original', role: 'owner', member_count: 2, online_count: 0, live_count: 0 },
    { id: spMember, name: 'Sala do Will', description: 'Jogatina', role: 'member', member_count: 4, online_count: 0, live_count: 0 },
  ];

  window.HTMLMediaElement.prototype.play = () => Promise.resolve();
  window.HTMLMediaElement.prototype.pause = () => {};
  window.nexo = {
    accountSessionGet: async () => 's'.repeat(43),
    accountSessionSet: async () => true,
    accountSessionClear: async () => true,
    getCloseToTray: async () => true,
    setCloseToTray: async v => v,
    onCloseToTrayChanged: () => {},
    getStartWithWindows: async () => false,
    setStartWithWindows: async v => v,
    onStartWithWindowsChanged: () => {},
    onWindowState: () => {},
    version: async () => '0.5.0-beta.9',
    copy: async () => true,
    exportDiagnostics: async () => ({ saved: true }),
    sources: async () => [],
    selectSource: async () => true,
    audioStop: async () => true,
    windowAction: async () => true,
    fullscreen: async () => true,
    onAudioPCM: () => {},
    onAudioEnded: () => {},
  };

  window.fetch = async (url, options = {}) => {
    const method = options.method || 'GET';
    const route = new URL(url).pathname;
    const body = options.body ? JSON.parse(options.body) : null;
    calls.push({ method, route, body });
    if (route === '/api/auth/me') return {
      ok: true,
      json: async () => ({ user: { id: 'u1', username: 'alex', displayName: 'Alex', bio: '', hasAvatar: false } }),
    };
    if (route === '/api/spaces' && method === 'GET') return { ok: true, json: async () => ({ spaces }) };
    if (route === `/api/spaces/${spOwner}` && method === 'GET') return {
      ok: true,
      json: async () => ({
        space: spaces.find(s => s.id === spOwner),
        members: [
          { id: 'u1', username: 'alex', display_name: 'Alex', role: 'owner', bio: 'Transmitindo em 1440p 60 FPS', custom_status: 'No lobby', accent_color: '#8b5cf6', created_at: '2026-06-01T12:00:00Z', status: 'online', online: true },
          { id: 'u2', username: 'box', display_name: 'Box', role: 'member', bio: 'Jogador raiz', custom_status: 'Jogando CS', accent_color: '#2e8b57', created_at: '2026-06-15T12:00:00Z', status: 'live', online: true },
        ],
      }),
    };
    if (route === `/api/spaces/${spOwner}` && method === 'PATCH') {
      const target = spaces.find(s => s.id === spOwner);
      if (target) { target.name = body.name; target.description = body.description; }
      return { ok: true, json: async () => ({ ok: true }) };
    }
    if (route === `/api/spaces/${spOwner}/members/u2` && method === 'DELETE') {
      const target = spaces.find(s => s.id === spOwner);
      if (target) target.member_count = 1;
      return { ok: true, json: async () => ({ ok: true }) };
    }
    if (route === `/api/spaces/${spOwner}` && method === 'DELETE') {
      spaces = spaces.filter(s => s.id !== spOwner);
      return { ok: true, json: async () => ({ ok: true }) };
    }
    if (route === `/api/spaces/${spOwner}/connect` && method === 'POST') return {
      ok: true, json: async () => ({ roomId: 'r_sp_owner', participantId: 'p1', role: 'host', sessionToken: 'tok-o' }),
    };
    if (route === `/api/spaces/${spMember}` && method === 'GET') return {
      ok: true,
      json: async () => ({
        space: spaces.find(s => s.id === spMember),
        members: [{ id: 'u3', username: 'will', display_name: 'Will', role: 'owner' }],
      }),
    };
    if (route === `/api/spaces/${spMember}/leave` && method === 'POST') {
      spaces = spaces.filter(s => s.id !== spMember);
      return { ok: true, json: async () => ({ ok: true }) };
    }
    if (route === '/api/config') return { ok: true, json: async () => ({ iceServers: [] }) };
    return { ok: true, json: async () => ({ ok: true }) };
  };

  window.WebSocket = class {
    static OPEN = 1;
    constructor() { this.readyState = 0; this.handlers = new Map(); }
    addEventListener(type, fn) { this.handlers.set(type, [...(this.handlers.get(type) || []), fn]); }
    send() {}
    close() { this.readyState = 3; }
  };

  window.eval(fs.readFileSync(path.join(__dirname, 'src/diagnostics.js'), 'utf8'));
  window.eval(fs.readFileSync(path.join(__dirname, 'src/renderer.js'), 'utf8'));
  await delay(60);

  // 1. Abrir gerenciamento como membro: edição desabilitada, botão Sair visível e Excluir oculto
  const manageBtns = [...document.querySelectorAll('.spaces-card-manage')];
  assert.equal(manageBtns.length, 2);
  manageBtns[1].click();
  await delay(30);
  assert.equal(document.getElementById('modal-space-manage').classList.contains('hidden'), false);
  assert.equal(document.getElementById('space-manage-name').disabled, true);
  assert.equal(document.getElementById('space-manage-leave').classList.contains('hidden'), false);
  assert.equal(document.getElementById('space-manage-delete').classList.contains('hidden'), true);
  assert.equal(document.querySelectorAll('#space-manage-members .space-member-row').length, 1);

  // Sair da sala como membro (com confirmação)
  document.getElementById('space-manage-leave').click();
  assert.equal(document.getElementById('confirm-overlay').classList.contains('hidden'), false);
  document.getElementById('confirm-yes').click();
  await delay(40);
  assert.ok(calls.some(c => c.method === 'POST' && c.route === `/api/spaces/${spMember}/leave`));
  assert.equal(document.querySelectorAll('.spaces-card').length, 1);

  // 2. Entrar na sala do criador e testar botão Convidar + Gerenciar de dentro da sala
  document.querySelector('.spaces-card .btn.primary').click();
  await delay(40);
  assert.equal(document.getElementById('view-room').classList.contains('hidden'), false);
  assert.equal(document.getElementById('titlebar-space-invite').classList.contains('hidden'), false);
  assert.equal(document.getElementById('titlebar-space-manage').classList.contains('hidden'), false);
  assert.equal(document.getElementById('active-room-description').textContent, 'Original');

  // Convidar de dentro da sala permanente
  document.getElementById('titlebar-space-invite').click();
  assert.equal(document.getElementById('modal-invite').classList.contains('hidden'), false);
  document.querySelector('[data-modal-close="modal-invite"]').click();

  // Editar nome e descrição de dentro da sala e remover membro como criador
  document.getElementById('titlebar-space-manage').click();
  await delay(30);
  assert.equal(document.querySelectorAll('#space-manage-members .space-member-row').length, 2);
  const removeMemberBtns = [...document.querySelectorAll('#space-manage-members .space-member-remove')];
  assert.equal(removeMemberBtns.length, 1, 'somente membros não-criadores devem ter botão remover');
  removeMemberBtns[0].click();
  assert.equal(document.getElementById('confirm-overlay').classList.contains('hidden'), false);
  document.getElementById('confirm-yes').click();
  await delay(40);
  assert.ok(calls.some(c => c.method === 'DELETE' && c.route === `/api/spaces/${spOwner}/members/u2`));
  assert.equal(document.querySelectorAll('#space-manage-members .space-member-row').length, 1);

  document.getElementById('space-manage-name').value = 'Call Principal';
  document.getElementById('space-manage-description').value = 'Noite de filmes';
  document.getElementById('space-manage-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await delay(40);
  assert.ok(calls.some(c => c.method === 'PATCH' && c.route === `/api/spaces/${spOwner}`));
  assert.equal(document.getElementById('active-room-name').textContent, 'Call Principal');
  assert.equal(document.getElementById('active-room-description').textContent, 'Noite de filmes');

  // Excluir sala como criador volta para a Home e remove da lista
  document.getElementById('space-manage-delete').click();
  document.getElementById('confirm-yes').click();
  await delay(50);
  assert.ok(calls.some(c => c.method === 'DELETE' && c.route === `/api/spaces/${spOwner}`));
  assert.equal(document.getElementById('view-home').classList.contains('hidden'), false);
  assert.equal(document.querySelectorAll('.spaces-card').length, 0);

  assert.deepEqual(errors, []);
});

test('Desktop Shell beta.10: painel de detalhes com membros, abas, busca, Ativo agora e rail na sala', async t => {
  const errors = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', e => errors.push(e.message));
  const dom = new JSDOM(fs.readFileSync(path.join(__dirname, 'src/index-v4.html'), 'utf8'), {
    runScripts: 'outside-only', url: 'https://nexo.local/', virtualConsole,
  });
  t.after(() => dom.window.close());
  const { window } = dom;
  const { document, Event } = window;

  const sp1 = '55555555-5555-4555-8555-555555555555';
  const sp2 = '66666666-6666-4666-8666-666666666666';
  const spaces = [
    { id: sp1, name: 'Nexo Squad', description: 'sala da galera', role: 'owner', member_count: 2, online_count: 2, live_count: 1, has_avatar: true },
    { id: sp2, name: 'Sala Teste', description: 'testes', role: 'owner', member_count: 1, online_count: 0, live_count: 0, has_avatar: false },
  ];

  window.URL.createObjectURL = () => 'blob:space-photo-1';
  window.URL.revokeObjectURL = () => {};

  window.HTMLMediaElement.prototype.play = () => Promise.resolve();
  window.HTMLMediaElement.prototype.pause = () => {};
  window.nexo = {
    accountSessionGet: async () => 's'.repeat(43),
    accountSessionSet: async () => true,
    accountSessionClear: async () => true,
    getCloseToTray: async () => true,
    setCloseToTray: async v => v,
    onCloseToTrayChanged: () => {},
    getStartWithWindows: async () => false,
    setStartWithWindows: async v => v,
    onStartWithWindowsChanged: () => {},
    onWindowState: () => {},
    version: async () => '0.5.0-beta.10',
    copy: async () => true,
    exportDiagnostics: async () => ({ saved: true }),
    sources: async () => [],
    selectSource: async () => true,
    audioStop: async () => true,
    windowAction: async () => true,
    fullscreen: async () => true,
    onAudioPCM: () => {},
    onAudioEnded: () => {},
  };

  window.fetch = async url => {
    const route = new URL(url).pathname;
    if (route === '/api/auth/me') return {
      ok: true,
      json: async () => ({ user: { id: 'u1', username: 'alex', displayName: 'Alex', bio: '', hasAvatar: false } }),
    };
    if (route === '/api/spaces') return { ok: true, json: async () => ({ spaces }) };
    if (route === `/api/spaces/${sp1}`) return {
      ok: true,
      json: async () => ({
        space: spaces[0],
        members: [
          { id: 'u1', username: 'alex', display_name: 'Alex', role: 'owner', bio: 'Transmitindo em 1440p 60 FPS', custom_status: 'No lobby', accent_color: '#8b5cf6', created_at: '2026-06-01T12:00:00Z', status: 'online', online: true },
          { id: 'u2', username: 'box', display_name: 'Box', role: 'member', bio: 'Jogador raiz', custom_status: 'Jogando CS', accent_color: '#2e8b57', created_at: '2026-06-15T12:00:00Z', status: 'live', online: true },
        ],
      }),
    };
    if (route === `/api/spaces/${sp2}`) return {
      ok: true,
      json: async () => ({
        space: spaces[1],
        members: [{ id: 'u1', username: 'alex', display_name: 'Alex', role: 'owner' }],
      }),
    };
    if (route === `/api/spaces/${sp1}/avatar`) return {
      ok: true, blob: async () => new window.Blob(['png'], { type: 'image/png' }),
    };
    if (route === `/api/spaces/${sp1}/connect`) return {
      ok: true, json: async () => ({ roomId: 'r_sp_1', participantId: 'p1', role: 'host', sessionToken: 'tok-1' }),
    };
    if (route === `/api/spaces/${sp2}/connect`) return {
      ok: true, json: async () => ({ roomId: 'r_sp_2', participantId: 'p2', role: 'host', sessionToken: 'tok-2' }),
    };
    if (route === '/api/config') return { ok: true, json: async () => ({ iceServers: [] }) };
    return { ok: true, json: async () => ({ ok: true }) };
  };

  window.WebSocket = class {
    static OPEN = 1;
    constructor() { this.readyState = 0; this.handlers = new Map(); }
    addEventListener(type, fn) { this.handlers.set(type, [...(this.handlers.get(type) || []), fn]); }
    send() {}
    close() { this.readyState = 3; }
  };

  window.eval(fs.readFileSync(path.join(__dirname, 'src/diagnostics.js'), 'utf8'));
  window.eval(fs.readFileSync(path.join(__dirname, 'src/renderer.js'), 'utf8'));
  await delay(60);

  // 1. Abre no painel detalhado da sala ativa com membros carregados e presença estilo Discord
  assert.equal(document.getElementById('space-detail-pane').classList.contains('hidden'), false);
  assert.equal(document.getElementById('detail-space-name').textContent, 'Nexo Squad');
  const memberCards = document.querySelectorAll('#detail-members-list .detail-member-card');
  assert.equal(memberCards.length, 2);
  assert.equal(document.getElementById('detail-members-count').textContent, '2 online · 2 membros');
  // Membro transmitindo (live) sobe acima de quem está apenas online
  assert.equal(memberCards[0].classList.contains('is-live'), true);
  assert.ok(memberCards[0].querySelector('.member-presence-dot.is-live'));
  assert.equal(memberCards[0].querySelector('.member-status-text')?.textContent, 'Transmitindo');
  assert.equal(memberCards[1].classList.contains('is-online'), true);
  assert.ok(memberCards[1].querySelector('.member-presence-dot.is-online'));
  assert.equal(memberCards[1].querySelector('.member-status-text')?.textContent, 'Online');
  assert.equal(memberCards[0].querySelector('.member-custom-status')?.textContent, 'Jogando CS');

  // 1b. Clicar em um membro abre o Cartão de Perfil com bio, frase de status e cargo
  memberCards[0].click();
  await delay(20);
  assert.equal(document.getElementById('modal-user-profile').classList.contains('hidden'), false);
  assert.equal(document.getElementById('user-profile-name').textContent, 'Box');
  assert.equal(document.getElementById('user-profile-bio').textContent, 'Jogador raiz');
  assert.equal(document.getElementById('user-profile-status-bubble').textContent, 'Jogando CS');
  assert.equal(document.getElementById('user-profile-status-bubble').classList.contains('hidden'), false);
  document.querySelector('[data-modal-close="modal-user-profile"]').click();
  assert.equal(document.getElementById('modal-user-profile').classList.contains('hidden'), true);

  // 2. Sidebar lista as salas, dock inferior exibe perfil e foto da sala é carregada
  assert.equal(document.querySelectorAll('#sidebar-spaces-list .sidebar-space-item').length, 2);
  assert.equal(document.getElementById('sidebar-user-name').textContent, 'Alex');
  assert.equal(document.getElementById('activity-live-count').textContent, '1');
  assert.equal(document.querySelectorAll('#activity-live-list .activity-card').length, 1);
  assert.ok(document.querySelector('#detail-space-symbol img'), 'foto da sala deve aparecer no painel de detalhes');
  assert.ok(document.querySelector('.sidebar-space-icon img'), 'foto da sala deve aparecer na sidebar');

  // 2b. Abas laterais retráteis (esquerda e direita)
  const shell = document.querySelector('.desktop-shell');
  document.getElementById('toggle-left-sidebar').click();
  assert.equal(shell.classList.contains('sidebar-collapsed'), true);
  assert.equal(window.localStorage.getItem('nexoSidebarCollapsed'), '1');
  document.getElementById('toggle-left-sidebar').click();
  assert.equal(shell.classList.contains('sidebar-collapsed'), false);

  document.getElementById('toggle-right-panel').click();
  assert.equal(shell.classList.contains('activity-collapsed'), true);
  assert.equal(window.localStorage.getItem('nexoActivityCollapsed'), '1');
  document.getElementById('toggle-right-panel').click();
  assert.equal(shell.classList.contains('activity-collapsed'), false);

  // 3. Abas Todas, Online e busca funcionam na área central
  document.getElementById('tab-all-spaces').click();
  assert.equal(document.getElementById('spaces-area').classList.contains('hidden'), false);
  assert.equal(document.querySelectorAll('.spaces-card').length, 2);

  document.getElementById('tab-online-spaces').click();
  assert.equal(document.querySelectorAll('.spaces-card').length, 1);

  document.getElementById('tab-all-spaces').click();
  const search = document.getElementById('spaces-search');
  search.value = 'teste';
  search.dispatchEvent(new Event('input'));
  assert.equal(document.querySelectorAll('.spaces-card').length, 1);
  assert.equal(document.querySelector('.spaces-card strong').textContent, 'Sala Teste');

  // 4. Entrar na sala e alternar de sala pelo rail lateral esquerdo (64px)
  document.querySelectorAll('#sidebar-spaces-list .sidebar-space-item')[0].click();
  await delay(20);
  document.getElementById('detail-space-enter').click();
  await delay(40);
  assert.equal(document.getElementById('view-room').classList.contains('hidden'), false);
  const railBtns = [...document.querySelectorAll('#room-rail-spaces .rail-btn')];
  assert.equal(railBtns.length, 2);
  assert.equal(railBtns[0].classList.contains('is-current'), true);

  // Trocar para Sala Teste em 1 clique pelo rail
  railBtns[1].click();
  await delay(50);
  assert.equal(document.getElementById('active-room-name').textContent, 'Sala Teste');
  assert.equal(document.querySelectorAll('#room-rail-spaces .rail-btn')[1].classList.contains('is-current'), true);

  assert.deepEqual(errors, []);
});

test('Notificações e convite direto por @usuário: enviar, listar, recusar e aceitar', async t => {
  const errors = [];
  const calls = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', e => errors.push(e.message));
  const dom = new JSDOM(fs.readFileSync(path.join(__dirname, 'src/index-v4.html'), 'utf8'), {
    runScripts: 'outside-only', url: 'https://nexo.local/', virtualConsole,
  });
  t.after(() => dom.window.close());
  const { window } = dom;
  const { document, Event } = window;

  const spOwn = '77777777-7777-4777-8777-777777777777';
  const spInvited = '88888888-8888-4888-8888-888888888888';
  const n1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const n2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const spaces = [
    { id: spOwn, name: 'Minha Sala', description: 'Principal', role: 'owner', member_count: 1, online_count: 0, live_count: 0 },
  ];
  let notifications = [
    { id: n1, type: 'space_invite', spaceId: '99999999-9999-4999-8999-999999999999', spaceName: 'Sala Random', spaceDescription: '', inviterUsername: 'box', inviterDisplayName: 'Box', createdAt: new Date().toISOString() },
    { id: n2, type: 'space_invite', spaceId: spInvited, spaceName: 'Squad do Will', spaceDescription: 'Noite de jogos', inviterUsername: 'will', inviterDisplayName: 'Will', createdAt: new Date().toISOString() },
  ];

  window.HTMLMediaElement.prototype.play = () => Promise.resolve();
  window.HTMLMediaElement.prototype.pause = () => {};
  window.nexo = {
    accountSessionGet: async () => 's'.repeat(43),
    accountSessionSet: async () => true,
    accountSessionClear: async () => true,
    getCloseToTray: async () => true,
    setCloseToTray: async v => v,
    onCloseToTrayChanged: () => {},
    getStartWithWindows: async () => false,
    setStartWithWindows: async v => v,
    onStartWithWindowsChanged: () => {},
    onWindowState: () => {},
    version: async () => '0.5.0-beta.12',
    copy: async () => true,
    exportDiagnostics: async () => ({ saved: true }),
    sources: async () => [],
    selectSource: async () => true,
    audioStop: async () => true,
    windowAction: async () => true,
    fullscreen: async () => true,
    onAudioPCM: () => {},
    onAudioEnded: () => {},
  };

  window.fetch = async (url, options = {}) => {
    const method = options.method || 'GET';
    const route = new URL(url).pathname;
    const body = options.body ? JSON.parse(options.body) : null;
    calls.push({ method, route, body });
    if (route === '/api/auth/me') return {
      ok: true,
      json: async () => ({ user: { id: 'u1', username: 'alex', displayName: 'Alex', bio: '', hasAvatar: false } }),
    };
    if (route === '/api/spaces') return { ok: true, json: async () => ({ spaces }) };
    if (route === `/api/spaces/${spOwn}` || route === `/api/spaces/${spInvited}`) {
      const target = spaces.find(s => `/api/spaces/${s.id}` === route) || spaces[0];
      return { ok: true, json: async () => ({ space: target, members: [{ id: 'u1', username: 'alex', display_name: 'Alex', role: target.role }] }) };
    }
    if (route === `/api/spaces/${spOwn}/invite-user` && method === 'POST') return {
      ok: true,
      json: async () => ({ ok: true, alreadyPending: false, invite: { id: 'inv-1', spaceId: spOwn, invitee: { id: 'u2', username: body.username, displayName: 'Will' } } }),
    };
    if (route === '/api/notifications' && method === 'GET') return {
      ok: true, json: async () => ({ notifications }),
    };
    if (route === `/api/notifications/${n1}/respond` && method === 'POST') {
      notifications = notifications.filter(n => n.id !== n1);
      return { ok: true, json: async () => ({ ok: true, action: 'decline' }) };
    }
    if (route === `/api/notifications/${n2}/respond` && method === 'POST') {
      notifications = notifications.filter(n => n.id !== n2);
      spaces.push({ id: spInvited, name: 'Squad do Will', description: 'Noite de jogos', role: 'member', member_count: 2, online_count: 0, live_count: 0 });
      return { ok: true, json: async () => ({ ok: true, action: 'accept', spaceId: spInvited }) };
    }
    return { ok: true, json: async () => ({ ok: true }) };
  };

  window.WebSocket = class {
    static OPEN = 1;
    constructor() { this.readyState = 0; this.handlers = new Map(); }
    addEventListener(type, fn) { this.handlers.set(type, [...(this.handlers.get(type) || []), fn]); }
    send() {}
    close() { this.readyState = 3; }
  };

  window.eval(fs.readFileSync(path.join(__dirname, 'src/diagnostics.js'), 'utf8'));
  window.eval(fs.readFileSync(path.join(__dirname, 'src/renderer.js'), 'utf8'));
  await delay(60);

  // 1. Sininho compacto exibe contador com 2 convites pendentes (sem aba duplicada)
  assert.equal(document.getElementById('notifications-badge').textContent, '2');
  assert.equal(document.getElementById('notifications-badge').classList.contains('hidden'), false);
  assert.equal(document.getElementById('tab-notifications'), null);

  // 2. Enviar convite direto pelo @usuário no modal Convidar
  document.getElementById('detail-space-invite').click();
  assert.equal(document.getElementById('invite-direct-section').classList.contains('hidden'), false);
  document.getElementById('invite-direct-username').value = '@will';
  document.getElementById('invite-direct-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await delay(30);
  assert.ok(calls.some(c => c.method === 'POST' && c.route === `/api/spaces/${spOwn}/invite-user` && c.body?.username === 'will'));
  document.querySelector('[data-modal-close="modal-invite"]').click();

  // 3. Abrir popover compacto clicando no sininho, testar Esc e clique fora, recusar o primeiro e aceitar o segundo
  document.getElementById('nav-notifications').click();
  assert.equal(document.getElementById('notifications-pane').classList.contains('hidden'), false);
  assert.equal(document.getElementById('space-detail-pane').classList.contains('hidden'), false, 'popover não deve esconder o conteúdo principal da Home');
  assert.equal(document.querySelectorAll('#notifications-list .notification-card').length, 2);

  // Recusar primeiro convite
  document.querySelectorAll('#notifications-list .notification-card')[0].querySelector('.btn.secondary').click();
  await delay(40);
  assert.equal(document.querySelectorAll('#notifications-list .notification-card').length, 1);
  assert.equal(document.getElementById('notifications-badge').textContent, '1');

  // Aceitar segundo convite -> adiciona Squad do Will, fecha popover vazio e abre detalhe dela
  document.querySelectorAll('#notifications-list .notification-card')[0].querySelector('.btn.primary').click();
  await delay(60);
  assert.equal(document.getElementById('notifications-badge').classList.contains('hidden'), true);
  assert.equal(document.getElementById('notifications-pane').classList.contains('hidden'), true);
  assert.equal(document.getElementById('detail-space-name').textContent, 'Squad do Will');

  // 4. Criar sala completa: prévia da inicial, chips de @convidados e opção de não entrar imediatamente
  const spCreated = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const prevFetch = window.fetch;
  window.fetch = async (url, options = {}) => {
    const method = options.method || 'GET';
    const route = new URL(url).pathname;
    const body = options.body ? JSON.parse(options.body) : null;
    if (route === '/api/spaces' && method === 'POST') {
      const created = { id: spCreated, name: body.name, description: body.description, role: 'owner', member_count: 1, online_count: 0, live_count: 0 };
      spaces.push(created);
      calls.push({ method, route, body });
      return { ok: true, json: async () => ({ space: created }) };
    }
    if (route === `/api/spaces/${spCreated}/invite-user` && method === 'POST') {
      calls.push({ method, route, body });
      return { ok: true, json: async () => ({ ok: true, invite: { id: 'inv-new', invitee: { username: body.username } } }) };
    }
    if (route === `/api/spaces/${spCreated}` && method === 'GET') {
      return { ok: true, json: async () => ({ space: spaces.find(s => s.id === spCreated), members: [{ id: 'u1', username: 'alex', display_name: 'Alex', role: 'owner' }] }) };
    }
    return prevFetch(url, options);
  };

  document.getElementById('spaces-create-toggle').click();
  assert.equal(document.getElementById('modal-space-create').classList.contains('hidden'), false);
  const nameInput = document.getElementById('spaces-name');
  nameInput.value = 'Noite do CS';
  nameInput.dispatchEvent(new Event('input'));
  assert.equal(document.getElementById('spaces-create-avatar-preview').textContent, 'N');
  document.getElementById('spaces-description').value = 'Mix toda sexta';
  document.getElementById('spaces-create-invite-input').value = '@will, @box';
  document.getElementById('spaces-create-invite-add').click();
  assert.equal(document.querySelectorAll('#spaces-create-invite-chips .invite-chip').length, 2);
  document.getElementById('spaces-create-enter-now').checked = false;
  document.getElementById('spaces-create-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await delay(60);

  assert.ok(calls.some(c => c.method === 'POST' && c.route === '/api/spaces' && c.body?.name === 'Noite do CS'));
  assert.ok(calls.some(c => c.method === 'POST' && c.route === `/api/spaces/${spCreated}/invite-user` && c.body?.username === 'will'));
  assert.ok(calls.some(c => c.method === 'POST' && c.route === `/api/spaces/${spCreated}/invite-user` && c.body?.username === 'box'));
  assert.equal(document.getElementById('view-home').classList.contains('hidden'), false, 'com Entrar ao criar desmarcado deve permanecer na Home');
  assert.equal(document.getElementById('detail-space-name').textContent, 'Noite do CS');

  assert.deepEqual(errors, []);
});

test('Aceleração de hardware: alternar, exibir aviso de reinício e reiniciar aplicativo', async t => {
  const errors = [];
  let hwEnabled = true;
  const hwActive = true;
  let relaunchCalls = 0;
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', e => errors.push(e.message));
  const dom = new JSDOM(fs.readFileSync(path.join(__dirname, 'src/index-v4.html'), 'utf8'), {
    runScripts: 'outside-only', url: 'https://nexo.local/', virtualConsole,
  });
  t.after(() => dom.window.close());
  const { window } = dom;
  const { document, Event } = window;

  window.HTMLMediaElement.prototype.play = () => Promise.resolve();
  window.HTMLMediaElement.prototype.pause = () => {};
  window.nexo = {
    accountSessionGet: async () => null,
    accountSessionSet: async () => true,
    accountSessionClear: async () => true,
    getCloseToTray: async () => true,
    setCloseToTray: async v => v,
    onCloseToTrayChanged: () => {},
    getStartWithWindows: async () => false,
    setStartWithWindows: async v => v,
    onStartWithWindowsChanged: () => {},
    getHardwareAcceleration: async () => ({ enabled: hwEnabled, active: hwActive, restartRequired: hwEnabled !== hwActive }),
    setHardwareAcceleration: async v => {
      hwEnabled = !!v;
      return { enabled: hwEnabled, active: hwActive, restartRequired: hwEnabled !== hwActive };
    },
    onHardwareAccelerationChanged: () => {},
    relaunchApp: async () => { relaunchCalls++; return true; },
    onWindowState: () => {},
    version: async () => '0.5.0-beta.12',
    copy: async () => true,
    exportDiagnostics: async () => ({ saved: true }),
    sources: async () => [],
    selectSource: async () => true,
    audioStop: async () => true,
    windowAction: async () => true,
    fullscreen: async () => true,
    onAudioPCM: () => {},
    onAudioEnded: () => {},
  };

  window.fetch = async () => ({ ok: true, json: async () => ({ iceServers: [] }) });
  window.WebSocket = class {
    static OPEN = 1;
    constructor() { this.readyState = 0; this.handlers = new Map(); }
    addEventListener(type, fn) { this.handlers.set(type, [...(this.handlers.get(type) || []), fn]); }
    send() {}
    close() { this.readyState = 3; }
  };

  window.eval(fs.readFileSync(path.join(__dirname, 'src/diagnostics.js'), 'utf8'));
  window.eval(fs.readFileSync(path.join(__dirname, 'src/renderer.js'), 'utf8'));
  await delay(50);

  const toggle = document.getElementById('hardware-acceleration');
  const banner = document.getElementById('hardware-acceleration-restart');
  const relaunchBtn = document.getElementById('relaunch-app-btn');

  assert.equal(toggle.checked, true);
  assert.equal(banner.classList.contains('hidden'), true);

  // Desativar aceleração -> mostra banner e pergunta se quer reiniciar
  toggle.checked = false;
  toggle.dispatchEvent(new Event('change'));
  await delay(20);
  assert.equal(hwEnabled, false);
  assert.equal(banner.classList.contains('hidden'), false);
  assert.equal(document.getElementById('confirm-overlay').classList.contains('hidden'), false);

  // Cancelar reinício imediato -> não reinicia, mas mantém o botão no banner
  document.getElementById('confirm-cancel').click();
  await delay(20);
  assert.equal(relaunchCalls, 0);
  assert.equal(banner.classList.contains('hidden'), false);

  // Clicar no botão "Reiniciar agora" do banner -> chama relaunchApp()
  relaunchBtn.click();
  await delay(20);
  assert.equal(relaunchCalls, 1);

  // Voltar para o estado original (ativado) -> esconde o banner sem abrir confirmação
  toggle.checked = true;
  toggle.dispatchEvent(new Event('change'));
  await delay(20);
  assert.equal(hwEnabled, true);
  assert.equal(banner.classList.contains('hidden'), true);
  assert.equal(document.getElementById('confirm-overlay').classList.contains('hidden'), true);

  // Contrato do processo principal: disableHardwareAcceleration precisa ser chamado antes de app.whenReady()
  const mainSource = fs.readFileSync(path.join(__dirname, 'src/main.js'), 'utf8');
  const disablePos = mainSource.indexOf('app.disableHardwareAcceleration()');
  const readyPos = mainSource.indexOf('app.whenReady()');
  assert.ok(disablePos > 0 && readyPos > disablePos, 'app.disableHardwareAcceleration() deve rodar antes de app.whenReady()');

  assert.deepEqual(errors, []);
});

test('Auto-update verificado (updates.js): seleciona .exe, baixa com progresso e valida SHA-256', async t => {
  const payload = Buffer.from('NEXO-FAKE-INSTALLER-BINARY-DATA');
  const validSha = crypto.createHash('sha256').update(payload).digest('hex');

  assert.equal(isAllowedDownloadUrl('https://github.com/ronizada/nexo-screen-oss/releases/download/v0.5.0-beta.14/Nexo.Screen.Setup.0.5.0-beta.14.exe'), true);
  assert.equal(isAllowedDownloadUrl('http://localhost:8080/api/updates/download/999002'), true);
  assert.equal(isAllowedDownloadUrl('http://localhost:8080/api/other'), false);
  assert.equal(isAllowedDownloadUrl('https://objects.githubusercontent.com/github-production-release-asset/123'), true);
  assert.equal(isAllowedDownloadUrl('https://evil.example/Nexo.Screen.Setup.0.5.0-beta.14.exe'), false);

  const asset = pickInstallerAsset([
    { name: 'Nexo-Screen-Server.zip', size: 100, browser_download_url: 'https://github.com/ronizada/nexo-screen-oss/releases/download/v0.5.0-beta.14/Nexo-Screen-Server.zip' },
    { name: 'Nexo.Screen.Setup.0.5.0-beta.14.exe', size: payload.length, digest: 'sha256:' + validSha, browser_download_url: 'https://github.com/ronizada/nexo-screen-oss/releases/download/v0.5.0-beta.14/Nexo.Screen.Setup.0.5.0-beta.14.exe' },
  ]);
  assert.equal(asset.name, 'Nexo.Screen.Setup.0.5.0-beta.14.exe');
  assert.equal(asset.sha256, validSha);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexo-upd-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const progressEvents = [];
  const fakeFetch = async () => ({
    ok: true,
    status: 200,
    url: 'https://objects.githubusercontent.com/test-asset',
    headers: new Map([['content-length', String(payload.length)]]),
    arrayBuffer: async () => payload,
  });

  // Falha quando SHA-256 não bate
  await assert.rejects(() => downloadUpdateInstaller({
    url: asset.url,
    name: asset.name,
    expectedSha256: '0'.repeat(64),
    destDir: tmpDir,
    fetchImpl: fakeFetch,
  }), /SHA-256/);
  assert.equal(fs.existsSync(path.join(tmpDir, asset.name)), false);

  // Sucesso com SHA-256 válido + reaproveitamento de cache na segunda chamada
  const res1 = await downloadUpdateInstaller({
    url: asset.url,
    name: asset.name,
    expectedSha256: validSha,
    destDir: tmpDir,
    onProgress: p => progressEvents.push(p.percent),
    fetchImpl: fakeFetch,
  });
  assert.equal(res1.cached, false);
  assert.equal(res1.sha256, validSha);
  assert.ok(progressEvents.includes(100));

  const res2 = await downloadUpdateInstaller({
    url: asset.url,
    name: asset.name,
    expectedSha256: validSha,
    destDir: tmpDir,
    fetchImpl: async () => { throw new Error('não deveria baixar novamente do servidor'); },
  });
  assert.equal(res2.cached, true);

  // Limpeza automática apaga instaladores de versão igual ou anterior e .part, mantendo versões futuras
  fs.writeFileSync(path.join(tmpDir, 'Nexo.Screen.Setup.0.5.0-beta.13.exe'), 'old');
  fs.writeFileSync(path.join(tmpDir, 'Nexo.Screen.Setup.0.5.0-beta.15.exe.part'), 'partial');
  fs.writeFileSync(path.join(tmpDir, 'Nexo.Screen.Setup.0.5.0-beta.15.exe'), 'future');
  const removed = cleanupOldUpdateInstallers(tmpDir, '0.5.0-beta.14');
  assert.ok(removed.includes('Nexo.Screen.Setup.0.5.0-beta.13.exe'));
  assert.ok(removed.includes('Nexo.Screen.Setup.0.5.0-beta.14.exe'));
  assert.ok(removed.includes('Nexo.Screen.Setup.0.5.0-beta.15.exe.part'));
  assert.equal(fs.existsSync(path.join(tmpDir, 'Nexo.Screen.Setup.0.5.0-beta.15.exe')), true);
});

test('Beta.13: auto-update UI, Modo Grade, Reconectar vídeo, Codec/1440p, @autocomplete, notificações Windows e última fonte', async t => {
  const errors = [];
  const wsSent = [];
  const nativeNotifs = [];
  let updateStateCb = null;
  let globalShortcutCb = null;
  let installCalls = 0;
  let downloadCalls = 0;
  let selectedSourceArg = null;
  let wsInstance = null;

  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', e => errors.push(e.message));
  const dom = new JSDOM(fs.readFileSync(path.join(__dirname, 'src/index-v4.html'), 'utf8'), {
    runScripts: 'outside-only', url: 'https://nexo.local/', virtualConsole,
  });
  t.after(() => dom.window.close());
  const { window } = dom;
  const { document, Event, KeyboardEvent } = window;

  const sp1 = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  let liveCount = 0;

  window.HTMLMediaElement.prototype.play = () => Promise.resolve();
  window.HTMLMediaElement.prototype.pause = () => {};
  window.localStorage.setItem('nexoLastSource', JSON.stringify({ id: 'window:42:0', name: 'Counter-Strike 2', kind: 'window' }));
  window.navigator.mediaDevices = {
    getDisplayMedia: async () => ({
      getVideoTracks: () => [{ applyConstraints: async () => {}, getSettings: () => ({ frameRate: 60 }), stop() {}, kind: 'video' }],
      getTracks: () => [{ stop() {} }],
    }),
  };
  window.MediaStream = class {
    constructor(tracks = []) { this._tracks = [...tracks]; }
    getTracks() { return this._tracks; }
    getVideoTracks() { return this._tracks.filter(t => t.kind === 'video'); }
    getAudioTracks() { return this._tracks.filter(t => t.kind === 'audio'); }
    addTrack(t) { this._tracks.push(t); }
  };

  window.nexo = {
    accountSessionGet: async () => 's'.repeat(43),
    accountSessionSet: async () => true,
    accountSessionClear: async () => true,
    getCloseToTray: async () => true,
    setCloseToTray: async v => v,
    onCloseToTrayChanged: () => {},
    getStartWithWindows: async () => false,
    setStartWithWindows: async v => v,
    onStartWithWindowsChanged: () => {},
    getHardwareAcceleration: async () => ({ enabled: true, active: true, restartRequired: false }),
    setHardwareAcceleration: async v => ({ enabled: v, active: true, restartRequired: v !== true }),
    onHardwareAccelerationChanged: () => {},
    getGlobalShortcut: async () => ({ enabled: true, registered: true, accelerator: 'Ctrl+Shift+S' }),
    setGlobalShortcut: async v => ({ enabled: v, registered: v, accelerator: 'Ctrl+Shift+S' }),
    onGlobalToggleShare: cb => { globalShortcutCb = cb; },
    showNotification: async payload => { nativeNotifs.push(payload); return true; },
    onNotificationClicked: () => {},
    onWindowState: () => {},
    version: async () => '0.5.0-beta.13',
    checkUpdates: async () => ({
      ok: true,
      available: true,
      currentVersion: '0.5.0-beta.13',
      latestVersion: '0.5.0-beta.14',
      title: 'Nexo Screen v0.5.0-beta.14',
      url: 'https://github.com/ronizada/nexo-screen-oss/releases/tag/v0.5.0-beta.14',
      installer: {
        name: 'Nexo.Screen.Setup.0.5.0-beta.14.exe',
        size: 120_000_000,
        url: 'https://github.com/ronizada/nexo-screen-oss/releases/download/v0.5.0-beta.14/Nexo.Screen.Setup.0.5.0-beta.14.exe',
        sha256: 'a'.repeat(64),
      },
    }),
    getUpdateState: async () => ({ status: 'idle', autoDownloadUpdates: true, canAutoInstall: true }),
    downloadUpdate: async () => {
      downloadCalls++;
      const downloaded = { status: 'downloaded', version: '0.5.0-beta.14', percent: 100, autoDownloadUpdates: true };
      updateStateCb?.(downloaded);
      return downloaded;
    },
    installUpdate: async () => { installCalls++; return true; },
    setAutoDownloadUpdates: async v => ({ status: 'idle', autoDownloadUpdates: v }),
    onUpdateState: cb => { updateStateCb = cb; },
    openExternalRelease: async () => true,
    copy: async () => true,
    exportDiagnostics: async () => ({ saved: true }),
    sources: async () => [{ id: 'window:42:0', name: 'Counter-Strike 2', image: 'data:image/png;base64,' }],
    selectSource: async arg => { selectedSourceArg = arg; return true; },
    audioStop: async () => true,
    windowAction: async () => true,
    fullscreen: async () => true,
    onAudioPCM: () => {},
    onAudioEnded: () => {},
  };

  window.fetch = async (url, options = {}) => {
    const route = new URL(url).pathname;
    if (route === '/api/auth/me') return {
      ok: true,
      json: async () => ({ user: { id: 'u1', username: 'alex', displayName: 'Alex', bio: '', hasAvatar: false } }),
    };
    if (route === '/api/spaces') return {
      ok: true,
      json: async () => ({
        spaces: [{ id: sp1, name: 'Squad', description: '', role: 'owner', member_count: 2, online_count: liveCount ? 2 : 0, live_count: liveCount }],
      }),
    };
    if (route === `/api/spaces/${sp1}` && (options.method || 'GET') === 'GET') return {
      ok: true,
      json: async () => ({
        space: { id: sp1, name: 'Squad', description: '', role: 'owner', member_count: 2 },
        members: [
          { id: 'u1', username: 'alex', display_name: 'Alex', role: 'owner' },
          { id: 'u2', username: 'willsxn', display_name: 'Will', role: 'member' },
        ],
      }),
    };
    if (route === `/api/spaces/${sp1}/connect`) return {
      ok: true,
      json: async () => ({ roomId: 'r_b13', participantId: 'self', role: 'host', sessionToken: 'tok-b13' }),
    };
    if (route === '/api/notifications') return { ok: true, json: async () => ({ notifications: [] }) };
    if (route === '/api/config') return { ok: true, json: async () => ({ iceServers: [] }) };
    return { ok: true, json: async () => ({ ok: true }) };
  };

  window.WebSocket = class {
    static OPEN = 1;
    constructor() {
      wsInstance = this;
      this.readyState = 0;
      this.handlers = new Map();
      setTimeout(() => { this.readyState = 1; this.emit('open', {}); }, 0);
    }
    addEventListener(type, fn) { this.handlers.set(type, [...(this.handlers.get(type) || []), fn]); }
    emit(type, event) { for (const fn of this.handlers.get(type) || []) fn(event); }
    send(raw) {
      const msg = JSON.parse(raw);
      wsSent.push(msg);
      if (msg.type === 'auth') {
        setTimeout(() => this.emit('message', {
          data: JSON.stringify({
            type: 'welcome',
            selfId: 'self',
            participants: [
              { id: 'self', role: 'host', name: 'Alex', live: false, connected: true },
              { id: 'p2', role: 'member', name: 'Will', live: true, connected: true },
              { id: 'p3', role: 'member', name: 'Box', live: true, connected: true },
            ],
          }),
        }), 0);
      }
    }
    close() { this.readyState = 3; }
  };

  window.eval(fs.readFileSync(path.join(__dirname, 'src/diagnostics.js'), 'utf8'));
  window.eval(fs.readFileSync(path.join(__dirname, 'src/renderer.js'), 'utf8') +
    '\nwindow.__b13 = { state, refreshSpaces, collectLiveStats, renderPlayer, currentBitrate, settings };');
  await delay(80);

  // 1. Ordem das resoluções + 1440p + Ultra + Codec
  const qValues = [...document.getElementById('quality').options].map(o => o.value);
  assert.deepEqual(qValues, ['720-30', '720-60', '1080-30', '1080-60', '1440-30', '1440-60']);
  document.getElementById('quality').value = '1440-60';
  document.getElementById('bitrate').value = 'ultra';
  document.getElementById('video-codec').value = 'H264';
  document.getElementById('quality').dispatchEvent(new Event('change'));
  assert.equal(window.__b13.settings.videoCodec, 'H264');
  assert.equal(window.__b13.currentBitrate(), 22_000_000);

  // 2. Auto-update dentro do app: baixar -> pill na sidebar + instalar ao confirmar
  assert.equal(document.getElementById('download-update-btn').classList.contains('hidden'), false);
  document.getElementById('download-update-btn').click();
  await delay(20);
  assert.equal(downloadCalls, 1);
  assert.equal(document.getElementById('install-update-btn').classList.contains('hidden'), false);
  assert.equal(document.getElementById('sidebar-update-pill').classList.contains('hidden'), false);
  document.getElementById('sidebar-update-pill').click();
  assert.equal(document.getElementById('confirm-overlay').classList.contains('hidden'), false);
  document.getElementById('confirm-yes').click();
  await delay(20);
  assert.equal(installCalls, 1);

  // 3. Notificação nativa do Windows quando uma sala começa a transmitir
  liveCount = 1;
  await window.__b13.refreshSpaces({ silent: true });
  assert.ok(nativeNotifs.some(n => n.route?.kind === 'space' && n.route?.spaceId === sp1));

  // 4. Autocompletar de @usuário no modal Criar sala (puxando membro conhecido @willsxn)
  document.getElementById('spaces-create-toggle').click();
  await delay(20);
  const suggestions = [...document.querySelectorAll('#spaces-create-suggestions .contact-suggestion-item')];
  assert.equal(suggestions.length, 1);
  assert.match(suggestions[0].textContent, /@willsxn/);
  suggestions[0].click();
  assert.equal(document.querySelectorAll('#spaces-create-invite-chips .invite-chip').length, 1);
  document.querySelector('[data-modal-close="modal-space-create"]').click();

  // 5. Entrar na sala: Modo Grade (G), Reconectar vídeo (R) e detecção de 0 fps
  document.getElementById('detail-space-enter').click();
  await delay(70);
  assert.equal(document.getElementById('view-room').classList.contains('hidden'), false);
  window.__b13.state.remoteStreams.set('p2', new window.MediaStream());
  window.__b13.state.remoteStreams.set('p3', new window.MediaStream());
  window.__b13.renderPlayer();

  // Alternar para Modo Grade com tecla G
  assert.equal(document.getElementById('layout-mode-btn').classList.contains('hidden'), false);
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'g', bubbles: true, cancelable: true }));
  assert.equal(document.getElementById('video-grid').classList.contains('hidden'), false);
  assert.equal(document.querySelectorAll('#video-grid .video-grid-tile').length, 2);

  // Voltar ao Modo Foco
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'g', bubbles: true, cancelable: true }));
  assert.equal(document.getElementById('video-grid').classList.contains('hidden'), true);

  // Reconectar vídeo pela tecla R envia webrtc-retry
  wsSent.length = 0;
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', bubbles: true, cancelable: true }));
  assert.ok(wsSent.some(m => m.type === 'webrtc-retry' && m.to === 'p2' && m.streamId === 'p2'));

  // Detecção automática de 0 fps mostra banner de reconexão
  window.__b13.state.peers.set('in:p2', {
    async getStats() {
      return new Map([['in1', { id: 'in1', type: 'inbound-rtp', kind: 'video', framesPerSecond: 0 }]]);
    },
  });
  await window.__b13.collectLiveStats();
  await window.__b13.collectLiveStats();
  await window.__b13.collectLiveStats();
  assert.equal(document.getElementById('video-stall-banner').classList.contains('hidden'), false);
  document.getElementById('video-stall-banner').click();
  assert.equal(document.getElementById('video-stall-banner').classList.contains('hidden'), true);

  // 6. Última fonte + atalho global Ctrl+Shift+S inicia captura da última janela
  window.__b13.settings.audio = false;
  globalShortcutCb();
  await delay(40);
  assert.equal(selectedSourceArg?.id, 'window:42:0');
  assert.equal(selectedSourceArg?.audio, false);

  assert.deepEqual(errors, []);
});

test('Beta.14: volume amplificado até 200% via GainNode e botões Convidar/Gerenciar no cabeçalho da sala', async t => {
  const errors = [];
  let createdGainNode = null;
  let disconnectedCount = 0;
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', e => errors.push(e.message));
  const dom = new JSDOM(fs.readFileSync(path.join(__dirname, 'src/index-v4.html'), 'utf8'), {
    runScripts: 'outside-only', url: 'https://nexo.local/', virtualConsole,
  });
  t.after(() => dom.window.close());
  const { window } = dom;
  const { document, Event } = window;

  window.HTMLMediaElement.prototype.play = () => Promise.resolve();
  window.HTMLMediaElement.prototype.pause = () => {};
  window.AudioContext = class {
    constructor() { this.state = 'running'; this.destination = {}; }
    resume() { return Promise.resolve(); }
    createMediaStreamSource() { return { connect() {}, disconnect() { disconnectedCount++; } }; }
    createGain() {
      createdGainNode = { gain: { value: 1 }, connect() {}, disconnect() { disconnectedCount++; } };
      return createdGainNode;
    }
    createDynamicsCompressor() {
      return {
        threshold: { value: 0 }, knee: { value: 0 }, ratio: { value: 1 },
        attack: { value: 0 }, release: { value: 0 },
        connect() {}, disconnect() { disconnectedCount++; },
      };
    }
  };
  window.MediaStream = class {};

  window.nexo = {
    accountSessionGet: async () => 's'.repeat(43),
    accountSessionSet: async () => true,
    accountSessionClear: async () => true,
    getCloseToTray: async () => true,
    setCloseToTray: async v => v,
    onCloseToTrayChanged: () => {},
    getStartWithWindows: async () => false,
    setStartWithWindows: async v => v,
    onStartWithWindowsChanged: () => {},
    onWindowState: () => {},
    version: async () => '0.5.0-beta.14',
    copy: async () => true,
    exportDiagnostics: async () => ({ saved: true }),
    sources: async () => [],
    selectSource: async () => true,
    audioStop: async () => true,
    windowAction: async () => true,
    fullscreen: async () => true,
    onAudioPCM: () => {},
    onAudioEnded: () => {},
  };

  const sp1 = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
  window.fetch = async url => {
    const route = new URL(url).pathname;
    if (route === '/api/auth/me') return {
      ok: true,
      json: async () => ({ user: { id: 'u1', username: 'alex', displayName: 'Alex', bio: '', hasAvatar: false } }),
    };
    if (route === '/api/spaces') return {
      ok: true,
      json: async () => ({ spaces: [{ id: sp1, name: 'Nexo Squad', description: 'sala da galera', role: 'owner', member_count: 2, online_count: 1, live_count: 1 }] }),
    };
    if (route === `/api/spaces/${sp1}`) return {
      ok: true,
      json: async () => ({ space: { id: sp1, name: 'Nexo Squad', description: 'sala da galera', role: 'owner' }, members: [] }),
    };
    if (route === `/api/spaces/${sp1}/connect`) return {
      ok: true,
      json: async () => ({ roomId: 'r_b14', participantId: 'self', role: 'host', sessionToken: 'tok-b14' }),
    };
    if (route === '/api/notifications') return { ok: true, json: async () => ({ notifications: [] }) };
    if (route === '/api/config') return { ok: true, json: async () => ({ iceServers: [] }) };
    return { ok: true, json: async () => ({ ok: true }) };
  };

  window.WebSocket = class {
    static OPEN = 1;
    constructor() {
      this.readyState = 0;
      this.handlers = new Map();
      setTimeout(() => { this.readyState = 1; this.emit('open', {}); }, 0);
    }
    addEventListener(type, fn) { this.handlers.set(type, [...(this.handlers.get(type) || []), fn]); }
    emit(type, event) { for (const fn of this.handlers.get(type) || []) fn(event); }
    send(raw) {
      const msg = JSON.parse(raw);
      if (msg.type === 'auth') {
        setTimeout(() => this.emit('message', {
          data: JSON.stringify({
            type: 'welcome',
            selfId: 'self',
            participants: [
              { id: 'self', role: 'host', name: 'Alex', live: false, connected: true },
              { id: 'p2', role: 'member', name: 'Ramos', live: true, connected: true },
            ],
          }),
        }), 0);
      }
    }
    close() { this.readyState = 3; }
  };

  window.eval(fs.readFileSync(path.join(__dirname, 'src/diagnostics.js'), 'utf8'));
  window.eval(fs.readFileSync(path.join(__dirname, 'src/renderer.js'), 'utf8') +
    '\nwindow.__b14 = { state, renderPlayer, clearRemoteAudio };');
  await delay(60);

  // 1. Botões Convidar e Gerenciar estão dentro do cabeçalho da sala (.room-heading) e fora da native-titlebar
  const heading = document.querySelector('.room-heading');
  const titlebar = document.getElementById('native-titlebar');
  assert.ok(heading.contains(document.getElementById('titlebar-space-manage')));
  assert.ok(heading.contains(document.getElementById('titlebar-space-invite')));
  assert.equal(titlebar.contains(document.getElementById('titlebar-space-manage')), false);

  // 2. Entrar na sala e testar volume 0% -> 200% com GainNode
  document.getElementById('detail-space-enter').click();
  await delay(60);
  window.__b14.state.remoteStreams.set('p2', new window.MediaStream());
  window.__b14.renderPlayer();

  const slider = document.getElementById('volume-input');
  assert.equal(slider.max, '200');
  assert.equal(document.getElementById('player-audio').classList.contains('is-boosted'), false);

  // Amplificar para 175%
  slider.value = '175';
  slider.dispatchEvent(new Event('input'));
  assert.equal(document.getElementById('volume-value').textContent, '175%');
  assert.equal(document.getElementById('player-audio').classList.contains('is-boosted'), true);
  assert.ok(createdGainNode, 'deve criar GainNode ao passar de 100%');
  assert.equal(createdGainNode.gain.value, 1.75);
  assert.equal(window.__b14.state.audioPlayers.get('p2').muted, true, '<audio> deve ficar mudo para não duplicar som com o GainNode');

  // Limpar áudio desconecta nós Web Audio
  window.__b14.clearRemoteAudio();
  assert.ok(disconnectedCount >= 2);

  assert.deepEqual(errors, []);
});

test('Beta.15: navegar para Home sem sair da sala, pausar/retomar transmissão e seletor de foto minimalista', async t => {
  const errors = [];
  const replacedTracks = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', e => errors.push(e.message));
  const dom = new JSDOM(fs.readFileSync(path.join(__dirname, 'src/index-v4.html'), 'utf8'), {
    runScripts: 'outside-only', url: 'https://nexo.local/', virtualConsole,
  });
  t.after(() => dom.window.close());
  const { window } = dom;
  const { document } = window;

  window.HTMLMediaElement.prototype.play = () => Promise.resolve();
  window.HTMLMediaElement.prototype.pause = () => {};
  const videoTrack = { kind: 'video', enabled: true, stop() {}, applyConstraints: async () => {}, getSettings: () => ({ frameRate: 60 }) };
  const audioTrack = { kind: 'audio', enabled: true, stop() {} };
  const fakePausedTrack = { kind: 'video', id: 'paused-track', stop() {} };

  // Simula canvas.captureStream(2) para validar replaceTrack com a tela "Transmissão pausada"
  window.HTMLCanvasElement.prototype.getContext = () => ({
    fillRect() {}, beginPath() {}, rect() {}, fill() {}, stroke() {}, fillText() {},
  });
  window.HTMLCanvasElement.prototype.captureStream = () => ({
    getVideoTracks: () => [fakePausedTrack],
    getTracks: () => [fakePausedTrack],
  });
  window.MediaStream = class {
    constructor(tracks = []) { this._tracks = [...tracks]; }
    getTracks() { return this._tracks; }
    getVideoTracks() { return this._tracks.filter(tr => tr.kind === 'video'); }
    getAudioTracks() { return this._tracks.filter(tr => tr.kind === 'audio'); }
  };

  window.nexo = {
    accountSessionGet: async () => 's'.repeat(43),
    accountSessionSet: async () => true,
    accountSessionClear: async () => true,
    getCloseToTray: async () => true,
    setCloseToTray: async v => v,
    onCloseToTrayChanged: () => {},
    getStartWithWindows: async () => false,
    setStartWithWindows: async v => v,
    onStartWithWindowsChanged: () => {},
    onWindowState: () => {},
    version: async () => '0.5.0-beta.15',
    copy: async () => true,
    exportDiagnostics: async () => ({ saved: true }),
    sources: async () => [],
    selectSource: async () => true,
    audioStop: async () => true,
    windowAction: async () => true,
    fullscreen: async () => true,
    onAudioPCM: () => {},
    onAudioEnded: () => {},
  };

  const sp1 = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
  let connectCalls = 0;
  window.fetch = async url => {
    const route = new URL(url).pathname;
    if (route === '/api/auth/me') return {
      ok: true,
      json: async () => ({ user: { id: 'u1', username: 'alex', displayName: 'Alex', bio: '', hasAvatar: false } }),
    };
    if (route === '/api/spaces') return {
      ok: true,
      json: async () => ({ spaces: [{ id: sp1, name: 'Nexo Squad', description: '', role: 'owner', member_count: 2, online_count: 1, live_count: 0 }] }),
    };
    if (route === `/api/spaces/${sp1}`) return {
      ok: true,
      json: async () => ({ space: { id: sp1, name: 'Nexo Squad', description: '', role: 'owner' }, members: [] }),
    };
    if (route === `/api/spaces/${sp1}/connect`) {
      connectCalls++;
      return { ok: true, json: async () => ({ roomId: 'r_b15', participantId: 'self', role: 'host', sessionToken: 'tok-b15' }) };
    }
    if (route === '/api/notifications') return { ok: true, json: async () => ({ notifications: [] }) };
    if (route === '/api/config') return { ok: true, json: async () => ({ iceServers: [] }) };
    return { ok: true, json: async () => ({ ok: true }) };
  };

  window.WebSocket = class {
    static OPEN = 1;
    constructor() {
      this.readyState = 0;
      this.handlers = new Map();
      setTimeout(() => { this.readyState = 1; this.emit('open', {}); }, 0);
    }
    addEventListener(type, fn) { this.handlers.set(type, [...(this.handlers.get(type) || []), fn]); }
    emit(type, event) { for (const fn of this.handlers.get(type) || []) fn(event); }
    send(raw) {
      const msg = JSON.parse(raw);
      if (msg.type === 'auth') {
        setTimeout(() => this.emit('message', {
          data: JSON.stringify({
            type: 'welcome',
            selfId: 'self',
            participants: [{ id: 'self', role: 'host', name: 'Alex', live: true, connected: true }],
          }),
        }), 0);
      }
    }
    close() { this.readyState = 3; }
  };

  window.eval(fs.readFileSync(path.join(__dirname, 'src/diagnostics.js'), 'utf8'));
  window.eval(fs.readFileSync(path.join(__dirname, 'src/renderer.js'), 'utf8') +
    '\nwindow.__b15 = { state, setLive, renderPlayer, togglePauseSharing };');
  await delay(60);

  // 1. Inputs nativos de foto ficam ocultos (.sr-only) com rótulos minimalistas
  for (const id of ['profile-avatar-file', 'space-manage-avatar-file', 'spaces-create-avatar-file']) {
    assert.equal(document.getElementById(id).classList.contains('sr-only'), true, `${id} deve usar .sr-only`);
  }

  // 2. Entrar na sala, simular transmissão ativa com peer de saída
  document.getElementById('detail-space-enter').click();
  await delay(60);
  assert.equal(connectCalls, 1);
  window.__b15.state.stream = new window.MediaStream([videoTrack, audioTrack]);
  window.__b15.state.watchingId = 'self';
  window.__b15.state.peers.set('out:p2', {
    getSenders: () => [{ track: videoTrack, replaceTrack: async tr => { replacedTracks.push(tr); } }],
  });
  window.__b15.setLive(true);
  window.__b15.renderPlayer();

  // 3. Pausar transmissão troca track via replaceTrack e muta áudio da live
  assert.equal(document.getElementById('pause-share-btn').classList.contains('hidden'), false);
  await window.__b15.togglePauseSharing();
  assert.equal(window.__b15.state.streamPaused, true);
  assert.equal(replacedTracks[0], fakePausedTrack);
  assert.equal(audioTrack.enabled, false);
  assert.equal(document.getElementById('self-paused-banner').classList.contains('hidden'), false);

  // 4. Voltar para a Home pelo rail SEM sair da sala -> mostra barrinha ativa na sidebar
  document.getElementById('room-rail-home').click();
  await delay(20);
  assert.equal(document.getElementById('view-home').classList.contains('hidden'), false);
  assert.ok(window.__b15.state.room, 'voltar para a Home não deve desconectar da sala');
  assert.equal(document.getElementById('home-active-call').classList.contains('hidden'), false);
  assert.equal(document.getElementById('active-call-status').textContent, 'Tela pausada');

  // Clicar em "Entrar na sala" da mesma sala apenas volta para a tela sem reconectar
  document.getElementById('detail-space-enter').click();
  assert.equal(document.getElementById('view-room').classList.contains('hidden'), false);
  assert.equal(connectCalls, 1, 'voltar para a mesma sala não deve criar nova conexão');

  // 5. Retomar transmissão devolve track original e reativa áudio
  await window.__b15.togglePauseSharing(false);
  assert.equal(window.__b15.state.streamPaused, false);
  assert.equal(replacedTracks[1], videoTrack);
  assert.equal(audioTrack.enabled, true);
  assert.equal(document.getElementById('self-paused-banner').classList.contains('hidden'), true);

  // 6. Ocultar e mostrar própria prévia (anti-espelho infinito)
  assert.equal(document.getElementById('hide-self-preview-btn').classList.contains('hidden'), false);
  document.getElementById('hide-self-preview-btn').click();
  assert.equal(window.__b15.state.selfPreviewHidden, true);
  assert.equal(document.getElementById('self-preview-hidden').classList.contains('hidden'), false);
  assert.equal(document.getElementById('video').classList.contains('hidden'), true);
  assert.equal(document.getElementById('video').srcObject, null);
  document.getElementById('show-self-preview-btn').click();
  assert.equal(window.__b15.state.selfPreviewHidden, false);
  assert.equal(document.getElementById('self-preview-hidden').classList.contains('hidden'), true);
  assert.equal(document.getElementById('video').classList.contains('hidden'), false);
  assert.equal(document.getElementById('video').srcObject, window.__b15.state.stream);

  assert.deepEqual(errors, []);
});
