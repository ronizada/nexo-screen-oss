'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM, VirtualConsole } = require('jsdom');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

test('login obrigatório, sessão protegida e entrada em sala permanente', async t => {
  const errors = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', error => errors.push(error.message));
  const dom = new JSDOM(fs.readFileSync(path.join(__dirname, 'src/index-v4.html'), 'utf8'), {
    runScripts: 'outside-only', url: 'https://nexo.local/', virtualConsole,
  });
  t.after(() => dom.window.close());
  const { window } = dom;
  let saved = null;
  const token = 'x'.repeat(43);
  const spaceId = '63c9a963-ffbe-4c87-a3e2-7101e63c3cc5';
  const user = { id: 'u1', username: 'alex', displayName: 'Alex', bio: '', hasAvatar: false };
  window.nexo = {
    accountSessionGet: async () => saved, accountSessionSet: async value => { saved = value; return true; },
    accountSessionClear: async () => { saved = null; },
    getCloseToTray: async () => true, onCloseToTrayChanged: () => {},
    getStartWithWindows: async () => false, setStartWithWindows: async () => false,
    onWindowState: () => {}, version: async () => '0.5.0',
    copy: async () => {}, windowAction: async () => true,
    onAudioPCM: () => {}, onAudioEnded: () => {},
  };
  window.fetch = async url => {
    const route = new URL(url).pathname;
    const body = route === '/api/auth/login' ? { user, sessionToken: token } :
      route === '/api/spaces' ? { spaces: [{ id: spaceId, name: 'Call das Amigas', role: 'owner', member_count: 4 }] } :
      route === `/api/spaces/${spaceId}/connect` ? { roomId: 'r_sp_' + spaceId.replace(/-/g, ''),
        participantId: 'p1', role: 'host', sessionToken: 'room-token' } :
      route === '/api/config' ? { iceServers: [] } : { ok: true };
    return { ok: true, json: async () => body };
  };
  window.WebSocket = class {
    static OPEN = 1;
    constructor() { this.readyState = 0; this.handlers = new Map(); }
    addEventListener(name, fn) { this.handlers.set(name, fn); }
    close() { this.readyState = 3; }
  };
  window.eval(fs.readFileSync(path.join(__dirname, 'src/diagnostics.js'), 'utf8'));
  window.eval(fs.readFileSync(path.join(__dirname, 'src/renderer.js'), 'utf8'));
  const { document, Event } = window;
  await delay(20);
  assert.equal(document.getElementById('view-auth').classList.contains('hidden'), false);
  assert.equal(document.getElementById('view-home').classList.contains('hidden'), true);
  assert.equal(document.querySelectorAll('.password-toggle').length, 3);
  assert.equal(document.getElementById('auth-reg-password').minLength, 8);
  assert.equal(document.getElementById('auth-recovery-password').minLength, 8);
  const loginPassword = document.getElementById('auth-password');
  const loginVisibility = document.querySelector('[data-password-target="auth-password"]');
  loginVisibility.click();
  assert.equal(loginPassword.type, 'text');
  assert.equal(loginVisibility.textContent, 'Ocultar');
  assert.equal(loginVisibility.getAttribute('aria-pressed'), 'true');
  document.getElementById('auth-register-tab').click();
  assert.equal(loginPassword.type, 'password');
  const registerPassword = document.getElementById('auth-reg-password');
  document.querySelector('[data-password-target="auth-reg-password"]').click();
  assert.equal(registerPassword.type, 'text');
  document.getElementById('auth-recovery-back').click();
  assert.equal(registerPassword.type, 'password');
  document.getElementById('auth-recover-tab').click();
  document.querySelector('[data-password-target="auth-recovery-password"]').click();
  assert.equal(document.getElementById('auth-recovery-password').type, 'text');
  document.getElementById('auth-recovery-back').click();
  assert.equal(document.getElementById('auth-recovery-password').type, 'password');
  document.getElementById('auth-identifier').value = 'alex';
  document.getElementById('auth-password').value = 'senha muito longa';
  document.getElementById('auth-login-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await delay(40);
  assert.equal(saved, token);
  assert.equal(document.getElementById('view-home').classList.contains('hidden'), false);
  assert.ok(document.querySelector('.desktop-shell'));
  assert.equal(document.querySelectorAll('.spaces-card').length, 1);
  assert.equal(document.querySelector('.spaces-card-symbol').textContent, 'C');
  assert.match(document.querySelector('.spaces-card-content small').textContent, /4 membros/);
  assert.equal(document.getElementById('featured-space-name').textContent, 'Call das Amigas');
  assert.equal(document.getElementById('featured-space-enter').disabled, false);
  assert.match(document.getElementById('featured-space-status').textContent, /4 membros/);
  assert.equal(document.getElementById('account-profile').textContent, '@alex');
  document.getElementById('spaces-create-toggle').click();
  assert.equal(document.getElementById('spaces-create-form').classList.contains('hidden'), false);
  document.getElementById('spaces-join-toggle').click();
  assert.equal(document.getElementById('spaces-create-form').classList.contains('hidden'), true);
  assert.equal(document.getElementById('spaces-join-form').classList.contains('hidden'), false);
  document.getElementById('spaces-join-toggle').click();
  assert.equal(document.getElementById('spaces-join-form').classList.contains('hidden'), true);
  document.getElementById('featured-space-enter').click();
  await delay(30);
  assert.equal(document.getElementById('view-room').classList.contains('hidden'), false);
  assert.equal(document.getElementById('active-room-name').textContent, 'Call das Amigas');
  assert.equal(document.getElementById('room-code-pill').classList.contains('hidden'), true);
  assert.deepEqual(errors, []);
});

test('foto de participante é recortada em círculo', () => {
  const css = fs.readFileSync(path.join(__dirname, 'src/auth-v5.css'), 'utf8');
  assert.match(css, /\.participant \.avatar\{overflow:hidden\}/);
  assert.match(css, /\.participant \.avatar img\{display:block;border-radius:50%\}/);
});

async function startSavedSession(t, authResponse) {
  const virtualConsole = new VirtualConsole();
  const errors = [];
  virtualConsole.on('jsdomError', error => errors.push(error.message));
  const dom = new JSDOM(fs.readFileSync(path.join(__dirname, 'src/index-v4.html'), 'utf8'), {
    runScripts: 'outside-only', url: 'https://nexo.local/', virtualConsole,
  });
  t.after(() => dom.window.close());
  const { window } = dom;
  const token = 'z'.repeat(43);
  let stored = token;
  let clears = 0;
  let authChecks = 0;
  window.nexo = {
    accountSessionGet: async () => stored,
    accountSessionSet: async value => { stored = value; },
    accountSessionClear: async () => { clears++; stored = null; },
    getCloseToTray: async () => true, onCloseToTrayChanged: () => {},
    getStartWithWindows: async () => false, setStartWithWindows: async () => false,
    onWindowState: () => {}, version: async () => '0.5.0',
    copy: async () => {}, windowAction: async () => true,
    onAudioPCM: () => {}, onAudioEnded: () => {},
  };
  window.fetch = async url => {
    const route = new URL(url).pathname;
    if (route === '/api/auth/me') { authChecks++; return authResponse(); }
    return { ok: true, json: async () => route === '/api/spaces' ? { spaces: [] } : { ok: true, iceServers: [] } };
  };
  window.eval(fs.readFileSync(path.join(__dirname, 'src/diagnostics.js'), 'utf8'));
  window.eval(fs.readFileSync(path.join(__dirname, 'src/renderer.js'), 'utf8'));
  await delay(40);
  return { window, token, errors, getStored: () => stored, getClears: () => clears, getAuthChecks: () => authChecks };
}

test('falha de internet mantém login salvo e permite retomar sem senha', async t => {
  let online = false;
  const result = await startSavedSession(t, async () => {
    if (!online) throw new TypeError('Failed to fetch');
    return { ok: true, json: async () => ({
      user: { id: 'u1', username: 'alex', displayName: 'Alex', hasAvatar: false },
    }) };
  });
  assert.equal(result.getStored(), result.token);
  assert.equal(result.getClears(), 0);
  assert.equal(result.window.document.getElementById('auth-connection-wait').classList.contains('hidden'), false);
  online = true;
  result.window.document.getElementById('auth-connection-retry').click();
  await delay(40);
  assert.equal(result.window.document.getElementById('view-home').classList.contains('hidden'), false);
  assert.equal(result.getClears(), 0);
  assert.equal(result.getStored(), result.token);
  assert.deepEqual(result.errors, []);
});

test('somente sessão explicitamente inválida é removida automaticamente', async t => {
  const result = await startSavedSession(t, async () => ({
    ok: false, status: 401,
    json: async () => ({ error: { code: 'UNAUTHORIZED', message: 'Sessão expirada.' } }),
  }));
  assert.equal(result.getStored(), null);
  assert.equal(result.getClears(), 1);
  assert.equal(result.window.document.getElementById('auth-login-form').classList.contains('hidden'), false);
  assert.equal(result.window.document.getElementById('auth-connection-wait').classList.contains('hidden'), true);
  assert.deepEqual(result.errors, []);
});

test('servidor indisponível mantém sessão até usuário escolher outra conta', async t => {
  const result = await startSavedSession(t, async () => ({
    ok: false, status: 503, json: async () => ({ error: { code: 'UNAVAILABLE', message: 'Indisponível.' } }),
  }));
  assert.equal(result.getStored(), result.token);
  assert.equal(result.getClears(), 0);
  result.window.document.getElementById('auth-connection-switch').click();
  await delay(20);
  assert.equal(result.getStored(), null);
  assert.equal(result.getClears(), 1);
  assert.equal(result.window.document.getElementById('auth-login-form').classList.contains('hidden'), false);
  assert.deepEqual(result.errors, []);
});
