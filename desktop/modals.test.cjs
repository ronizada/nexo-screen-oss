'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM, VirtualConsole } = require('jsdom');

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

function pressEscape(window) {
  window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
}

async function bootApp(t, { version = '0.5.0-beta.8', seenRelease = null } = {}) {
  const errors = [];
  const copied = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', e => errors.push(e.message));
  const dom = new JSDOM(fs.readFileSync(path.join(__dirname, 'src/index-v4.html'), 'utf8'), {
    runScripts: 'outside-only', url: 'https://nexo.local/', virtualConsole,
  });
  t.after(() => dom.window.close());
  const { window } = dom;
  if (seenRelease) window.localStorage.setItem('nexoLastSeenRelease', seenRelease);
  const spaceId = '63c9a963-ffbe-4c87-a3e2-7101e63c3cc5';
  const user = { id: 'u1', username: 'alex', displayName: 'Alex', bio: 'Criador', hasAvatar: false };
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
    onWindowState: () => {},
    version: async () => version,
    copy: async text => { copied.push(text); },
    exportDiagnostics: async () => ({ saved: true }),
    sources: async () => [{ id: 'screen:1:0', name: 'Monitor 1', image: 'data:image/png;base64,' }],
    selectSource: async () => true,
    audioStop: async () => true,
    windowAction: async () => true,
    fullscreen: async () => true,
    onAudioPCM: () => {},
    onAudioEnded: () => {},
  };
  window.fetch = async url => {
    const route = new URL(url).pathname;
    if (route === '/api/auth/login') return { ok: true, json: async () => ({ user, sessionToken: 't'.repeat(43) }) };
    if (route === '/api/auth/register') return {
      ok: true, json: async () => ({ user, sessionToken: 't'.repeat(43), recoveryCode: 'NEXO-ABCD-1234' }),
    };
    if (route === '/api/spaces') return {
      ok: true, json: async () => ({ spaces: [{ id: spaceId, name: 'Call das Amigas', role: 'owner', member_count: 3 }] }),
    };
    if (route === `/api/spaces/${spaceId}/invite`) return {
      ok: true, json: async () => ({ inviteToken: 'inv_permanent_token_99' }),
    };
    if (route === '/api/rooms') return {
      ok: true, json: async () => ({ roomId: 'r_1', role: 'host', inviteCode: '9182', sessionToken: 'room-tok' }),
    };
    if (route === '/api/config') return { ok: true, json: async () => ({ iceServers: [] }) };
    return { ok: true, json: async () => ({ ok: true }) };
  };
  window.WebSocket = class {
    static OPEN = 1;
    constructor() { this.readyState = 0; this.handlers = new Map(); }
    addEventListener(name, fn) { this.handlers.set(name, [...(this.handlers.get(name) || []), fn]); }
    send() {}
    close() { this.readyState = 3; }
  };
  window.eval(fs.readFileSync(path.join(__dirname, 'src/diagnostics.js'), 'utf8'));
  window.eval(fs.readFileSync(path.join(__dirname, 'src/renderer.js'), 'utf8'));
  await delay(30);
  return { window, document: window.document, errors, copied };
}

test('todos os 12 modais abrem, fecham com Esc/backdrop e respeitam empilhamento', async t => {
  const { window, document, errors, copied } = await bootApp(t);
  const { Event } = window;
  const hidden = id => document.getElementById(id).classList.contains('hidden');

  // 12. Recuperar senha (modal sobre login)
  document.getElementById('auth-recover-tab').click();
  assert.equal(hidden('modal-auth-recovery'), false);
  assert.equal(hidden('auth-recovery-form'), false);
  const recPass = document.getElementById('auth-recovery-password');
  document.querySelector('[data-password-target="auth-recovery-password"]').click();
  assert.equal(recPass.type, 'text');
  pressEscape(window);
  assert.equal(hidden('modal-auth-recovery'), true);
  assert.equal(recPass.type, 'password', 'fechar modal de recuperação deve ocultar a senha novamente');

  // 11. Código de recuperação (modal bloqueado contra fechamento acidental)
  document.getElementById('auth-register-tab').click();
  document.getElementById('auth-reg-username').value = 'alex';
  document.getElementById('auth-reg-display').value = 'Alex';
  document.getElementById('auth-reg-email').value = 'alex@example.com';
  document.getElementById('auth-reg-password').value = 'senha-segura-123';
  document.getElementById('auth-reg-answer').value = 'Vermelho';
  document.getElementById('auth-register-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await delay(40);
  assert.equal(hidden('auth-backup-card'), false);
  assert.equal(document.getElementById('auth-backup-code').textContent, 'NEXO-ABCD-1234');
  pressEscape(window);
  assert.equal(hidden('auth-backup-card'), false, 'Esc não pode fechar o código de backup obrigatório');
  document.getElementById('auth-backup-card').click();
  assert.equal(hidden('auth-backup-card'), false, 'clicar fora não pode fechar o código de backup obrigatório');
  document.getElementById('auth-copy-backup').click();
  await delay(0);
  assert.equal(copied.at(-1), 'NEXO-ABCD-1234');
  document.getElementById('auth-backup-continue').click();
  assert.equal(hidden('auth-backup-card'), true);
  assert.equal(hidden('view-home'), false);

  // 1. Criar sala permanente (modal)
  document.getElementById('spaces-create-toggle').click();
  assert.equal(hidden('modal-space-create'), false);
  assert.equal(hidden('spaces-create-form'), false);
  pressEscape(window);
  assert.equal(hidden('modal-space-create'), true);
  assert.equal(hidden('spaces-create-form'), true);

  // 2. Entrar com convite permanente (modal)
  document.getElementById('spaces-join-toggle').click();
  assert.equal(hidden('modal-space-join'), false);
  assert.equal(hidden('spaces-join-form'), false);
  document.getElementById('modal-space-join').click();
  assert.equal(hidden('modal-space-join'), true);

  // 3 & 4. Entrar com código de 4 dígitos (logado não pede apelido)
  document.getElementById('home-join').click();
  assert.equal(hidden('modal-quick-room'), false);
  assert.equal(hidden('home-nickname-field'), true, 'usuário logado não precisa digitar apelido');
  assert.equal(hidden('home-code-field'), false);
  document.getElementById('home-back').click();
  assert.equal(hidden('modal-quick-room'), true);

  // 9a. Convite de sala permanente (modal com geração e cópia)
  const inviteBtn = document.querySelector('.spaces-card .btn.secondary');
  inviteBtn.click();
  assert.equal(hidden('modal-invite'), false);
  assert.equal(hidden('invite-modal-regenerate'), false);
  document.getElementById('invite-modal-regenerate').click();
  await delay(30);
  assert.equal(document.getElementById('invite-modal-code').textContent, 'inv_permanent_token_99');
  assert.equal(copied.at(-1), 'inv_permanent_token_99');
  pressEscape(window);
  assert.equal(hidden('modal-invite'), true);

  // 6. Meu Perfil (modal próprio via @perfil na barra)
  document.getElementById('account-profile').click();
  assert.equal(hidden('modal-profile'), false);
  assert.equal(hidden('settings-overlay'), true, 'abrir perfil não precisa abrir configurações');
  pressEscape(window);
  assert.equal(hidden('modal-profile'), true);

  // 5 & 7. Configurações (modal 2 colunas) + Diagnóstico empilhado por cima
  document.getElementById('open-settings').click();
  assert.equal(hidden('settings-overlay'), false);
  document.getElementById('open-diagnostics').click();
  assert.equal(hidden('modal-diagnostics'), false);
  pressEscape(window);
  assert.equal(hidden('modal-diagnostics'), true, 'primeiro Esc fecha apenas o modal de diagnóstico');
  assert.equal(hidden('settings-overlay'), false, 'configurações permanece aberto por baixo');
  pressEscape(window);
  assert.equal(hidden('settings-overlay'), true, 'segundo Esc fecha configurações');

  // 8. Novidades / Histórico de versões pelo rodapé
  document.getElementById('app-version').click();
  assert.equal(hidden('modal-changelog'), false);
  assert.ok([...document.querySelectorAll('#changelog-modal-list .release-entry')]
    .some(e => e.textContent.includes('1.0.0')));
  pressEscape(window);
  assert.equal(hidden('modal-changelog'), true);

  // 9b & 10. Dentro da sala: sala rápida em 1 clique para usuário logado + modal de convite rápido + transmissão
  document.getElementById('home-create').click();
  await delay(40);
  assert.equal(hidden('view-room'), false);

  document.getElementById('room-code-pill').click();
  await delay(10);
  assert.equal(hidden('modal-invite'), false);
  assert.equal(document.getElementById('invite-modal-code').textContent, '9182');
  assert.equal(copied.at(-1), '9182');
  pressEscape(window);
  assert.equal(hidden('modal-invite'), true);

  document.getElementById('titlebar-share').click();
  assert.equal(hidden('share-menu'), false);
  assert.equal(document.getElementById('titlebar-share').getAttribute('aria-expanded'), 'true');
  pressEscape(window);
  assert.equal(hidden('share-menu'), true);
  assert.equal(document.getElementById('titlebar-share').getAttribute('aria-expanded'), 'false');

  assert.deepEqual(errors, []);
});

test('tela de Novidades pós-atualização abre só na primeira vez, navega pelos GIFs/fotos e permite replay', async t => {
  // 1) Primeira abertura na versão 1.0.0: deve abrir automaticamente ao chegar na Home
  const first = await bootApp(t, { version: '1.0.0' });
  const hidden1 = id => first.document.getElementById(id).classList.contains('hidden');

  first.document.getElementById('auth-identifier').value = 'alex';
  first.document.getElementById('auth-password').value = 'Segredo123';
  first.document.getElementById('auth-login-form').dispatchEvent(new first.window.Event('submit', { bubbles: true, cancelable: true }));
  await delay(40);

  assert.equal(hidden1('view-home'), false);
  assert.equal(hidden1('modal-whats-new'), false, 'deve abrir automaticamente na 1ª vez após atualizar');
  assert.equal(first.window.localStorage.getItem('nexoLastSeenRelease'), '1.0.0');
  assert.equal(first.document.getElementById('whats-new-counter').textContent, '1 / 4');
  assert.match(first.document.getElementById('whats-new-image').getAttribute('src'), /mini-player\.gif$/);
  assert.equal(first.document.getElementById('whats-new-media-badge').textContent, 'GIF');
  assert.equal(hidden1('whats-new-prev'), true, 'botão Anterior fica oculto no 1º slide');

  // Avança via botão Próximo e via seta do teclado até o último slide (foto PNG)
  first.document.getElementById('whats-new-next').click();
  await delay(120);
  assert.equal(first.document.getElementById('whats-new-counter').textContent, '2 / 4');
  assert.match(first.document.getElementById('whats-new-image').getAttribute('src'), /pip-mode\.gif$/);

  first.window.document.dispatchEvent(new first.window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
  await delay(120);
  assert.equal(first.document.getElementById('whats-new-counter').textContent, '3 / 4');
  assert.match(first.document.getElementById('whats-new-image').getAttribute('src'), /smart-shortcut\.gif$/);

  first.document.getElementById('whats-new-next').click();
  await delay(120);
  assert.equal(first.document.getElementById('whats-new-counter').textContent, '4 / 4');
  assert.match(first.document.getElementById('whats-new-image').getAttribute('src'), /rooms-online\.png$/);
  assert.equal(first.document.getElementById('whats-new-media-badge').textContent, 'FOTO');
  assert.equal(first.document.getElementById('whats-new-next').textContent, 'Começar a usar');

  // Fecha ao clicar em "Começar a usar"
  first.document.getElementById('whats-new-next').click();
  assert.equal(hidden1('modal-whats-new'), true);
  assert.deepEqual(first.errors, []);

  // 2) Segunda abertura na mesma versão: NÃO deve abrir automaticamente
  const second = await bootApp(t, { version: '1.0.0', seenRelease: '1.0.0' });
  const hidden2 = id => second.document.getElementById(id).classList.contains('hidden');
  second.document.getElementById('auth-identifier').value = 'alex';
  second.document.getElementById('auth-password').value = 'Segredo123';
  second.document.getElementById('auth-login-form').dispatchEvent(new second.window.Event('submit', { bubbles: true, cancelable: true }));
  await delay(40);
  assert.equal(hidden2('view-home'), false);
  assert.equal(hidden2('modal-whats-new'), true, 'não deve reabrir automaticamente na 2ª abertura');

  // 3) Replay manual pelo histórico de versões (#changelog-open-whats-new)
  second.document.getElementById('app-version').click();
  assert.equal(hidden2('modal-changelog'), false);
  second.document.getElementById('changelog-open-whats-new').click();
  assert.equal(hidden2('modal-changelog'), true);
  assert.equal(hidden2('modal-whats-new'), false, 'botão Ver destaques visuais reabre o carrossel');
  pressEscape(second.window);
  assert.equal(hidden2('modal-whats-new'), true);
  assert.deepEqual(second.errors, []);
});

test('janela Splash Updater alterna entre verificação, offline com contagem e barra de download', async t => {
  const errors = [];
  const calls = [];
  let listener = null;
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', e => errors.push(e.message));
  const dom = new JSDOM(fs.readFileSync(path.join(__dirname, 'src/splash.html'), 'utf8'), {
    runScripts: 'outside-only', url: 'https://nexo.local/', virtualConsole,
  });
  t.after(() => dom.window.close());
  const { window } = dom;
  const { document } = window;
  window.nexoSplash = {
    onState: fn => { listener = fn; },
    ready: async () => ({ phase: 'checking', status: 'Verificando atualizações...', detail: 'Conectando ao Nexo Screen', version: '0.5.0-beta.41' }),
    close: async () => { calls.push('close'); return true; },
  };
  window.eval(fs.readFileSync(path.join(__dirname, 'src/splash.js'), 'utf8'));
  await delay(20);

  assert.equal(document.getElementById('splash-status').textContent, 'Verificando atualizações...');
  assert.equal(document.getElementById('splash-version').textContent, 'v0.5.0-beta.41');
  assert.equal(document.getElementById('splash-retry'), null, 'splash minimalista não deve exibir botão Tentar agora');
  assert.equal(document.getElementById('splash-skip'), null, 'splash minimalista não deve exibir botão Abrir mesmo assim');

  // Estado offline (servidor caiu na abertura)
  listener({
    phase: 'offline', status: 'Sem conexão com o servidor', detail: 'Tentando reconectar em 5s...',
    showProgress: false,
  });
  assert.equal(document.getElementById('splash-card').dataset.phase, 'offline');
  assert.equal(document.getElementById('splash-detail').textContent, 'Tentando reconectar em 5s...');

  // Estado baixando atualização (barra de progresso estilo Discord)
  listener({
    phase: 'downloading', status: 'Baixando atualização...', detail: 'v0.5.0-beta.42 · 64%',
    showProgress: true, indeterminate: false, percent: 64,
  });
  assert.equal(document.getElementById('splash-progress-wrap').classList.contains('hidden'), false);
  assert.equal(document.getElementById('splash-progress-wrap').getAttribute('aria-valuenow'), '64');
  assert.equal(document.getElementById('splash-progress-fill').style.width, '64%');

  document.getElementById('splash-close').click();
  assert.equal(calls.at(-1), 'close');
  assert.deepEqual(errors, []);
});

test('overlay de reconexão aparece quando o servidor cai com o app aberto e fecha ao restabelecer', async t => {
  const { window, document, errors } = await bootApp(t);
  const hidden = id => document.getElementById(id).classList.contains('hidden');

  // Faz login para ir para Home
  document.getElementById('auth-identifier').value = 'alex';
  document.getElementById('auth-password').value = 'Segredo123';
  document.getElementById('auth-login-form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  await delay(40);
  assert.equal(hidden('view-home'), false);
  assert.equal(hidden('server-reconnect-overlay'), true);

  // Simula servidor caindo (evento offline + /healthz falhando)
  const origFetch = window.fetch;
  let serverDown = true;
  window.fetch = async (url, opts) => {
    const route = new URL(url).pathname;
    if (route === '/healthz' && serverDown) throw new Error('Failed to fetch');
    return origFetch(url, opts);
  };
  window.dispatchEvent(new window.Event('offline'));
  await delay(30);
  assert.equal(hidden('server-reconnect-overlay'), false, 'deve exibir overlay de reconexão ao perder servidor');

  // Servidor volta -> clicar em "Tentar agora" fecha overlay automaticamente
  serverDown = false;
  document.getElementById('server-reconnect-now').click();
  await delay(30);
  assert.equal(hidden('server-reconnect-overlay'), true, 'deve fechar overlay automaticamente quando o servidor volta');

  // Simula Discloud desligada devolvendo página HTML (<!doctype html>) em vez de JSON ao tentar criar sala
  window.fetch = async () => ({
    ok: false,
    status: 502,
    text: async () => '<!doctype html><html><body>App offline on Discloud</body></html>',
  });
  document.getElementById('home-create').click();
  await delay(40);
  assert.equal(hidden('server-reconnect-overlay'), false, 'HTML 502 da Discloud deve abrir overlay de reconexão imediatamente');
  assert.doesNotMatch(document.getElementById('toast').textContent, /Unexpected token/i, 'não deve exibir erro cru de JSON inválido');

  // Restaura servidor -> overlay fecha sozinho
  window.fetch = origFetch;
  document.getElementById('server-reconnect-now').click();
  await delay(30);
  assert.equal(hidden('server-reconnect-overlay'), true);
  assert.deepEqual(errors, []);
});

test('modo Discord nativo: queda do servidor aciona janela Splash e retorno limpa sessão morta', async t => {
  const { window, document, errors } = await bootApp(t);
  let offlineCalls = 0;
  let reconnectedCb = null;
  window.nexo = {
    ...window.nexo,
    reportServerOffline: async () => { offlineCalls++; return true; },
    onServerReconnected: cb => { reconnectedCb = cb; },
  };
  // Re-bind handler no teste via novo boot já com os métodos nativos
  const errors2 = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', e => errors2.push(e.message));
  const dom2 = new JSDOM(fs.readFileSync(path.join(__dirname, 'src/index-v4.html'), 'utf8'), {
    runScripts: 'outside-only', url: 'https://nexo.local/', virtualConsole,
  });
  t.after(() => dom2.window.close());
  const w2 = dom2.window;
  const d2 = w2.document;
  w2.HTMLMediaElement.prototype.play = () => Promise.resolve();
  w2.HTMLMediaElement.prototype.pause = () => {};
  w2.nexo = {
    ...window.nexo,
    reportServerOffline: async () => { offlineCalls++; return true; },
    onServerReconnected: cb => { reconnectedCb = cb; },
  };
  let discloudDown = false;
  const spaceId = '63c9a963-ffbe-4c87-a3e2-7101e63c3cc5';
  const user = { id: 'u1', username: 'alex', displayName: 'Alex', bio: '', hasAvatar: false };
  w2.fetch = async url => {
    if (discloudDown) return { ok: false, status: 502, text: async () => '<!doctype html>Offline</html>' };
    const route = new URL(url).pathname;
    if (route === '/api/auth/login') return { ok: true, json: async () => ({ user, sessionToken: 't'.repeat(43) }) };
    if (route === '/api/spaces') return { ok: true, json: async () => ({ spaces: [{ id: spaceId, name: 'Nexo Squad', role: 'owner', member_count: 2 }] }) };
    if (route === '/api/config') return { ok: true, json: async () => ({ iceServers: [] }) };
    return { ok: true, json: async () => ({ ok: true }) };
  };
  w2.WebSocket = window.WebSocket;
  w2.eval(fs.readFileSync(path.join(__dirname, 'src/diagnostics.js'), 'utf8'));
  w2.eval(fs.readFileSync(path.join(__dirname, 'src/renderer.js'), 'utf8'));
  await delay(30);

  d2.getElementById('auth-identifier').value = 'alex';
  d2.getElementById('auth-password').value = 'Segredo123';
  d2.getElementById('auth-login-form').dispatchEvent(new w2.Event('submit', { bubbles: true, cancelable: true }));
  await delay(40);
  assert.equal(typeof reconnectedCb, 'function');

  // Servidor cai na Discloud -> aciona janela Splash nativa (reportServerOffline)
  discloudDown = true;
  d2.getElementById('home-create').click();
  await delay(30);
  assert.equal(offlineCalls, 1, 'deve acionar a janela Splash nativa ao detectar servidor offline');

  // Servidor volta -> main dispara server:reconnected -> app volta online limpo
  discloudDown = false;
  reconnectedCb();
  await delay(40);
  assert.equal(d2.getElementById('view-home').classList.contains('hidden'), false);
  assert.match(d2.getElementById('toast').textContent, /restabelecida/i);
  assert.deepEqual(errors, []);
  assert.deepEqual(errors2, []);
});
