'use strict';
// Protege a fronteira entre interface (HTML/CSS) e lógica (renderer.js):
// redesenhar a tela não pode remover nada de que o WebRTC, a captura, o áudio
// ou a comunicação com o servidor dependem.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = f => fs.readFileSync(path.join(__dirname, 'src', f), 'utf8');

test('todo ID usado pelo renderer.js existe em index-v4.html', () => {
  const html = read('index-v4.html');
  const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]));
  const used = new Set([...read('renderer.js').matchAll(/\$\('([a-z0-9-]+)'\)/g)].map(m => m[1]));
  const missing = [...used].filter(id => !ids.has(id));
  assert.deepEqual(missing, [], 'IDs exigidos pelo JS e ausentes no HTML: ' + missing.join(', '));
  assert.equal(ids.size, [...html.matchAll(/\bid="/g)].length, 'IDs duplicados no HTML');
});

test('seletores estruturais usados pelo JS continuam presentes', () => {
  const html = read('index-v4.html');
  for (const cls of ['room-shell', 'settings-tab', 'password-toggle', 'room-aside', 'home-featured']) {
    assert.match(html, new RegExp(`class="[^"]*\\b${cls}\\b`), `classe .${cls} ausente`);
  }
  for (const key of ['general', 'stream', 'audio', 'appearance', 'updates']) {
    assert.match(html, new RegExp(`data-settings="${key}"`), `aba ${key} ausente`);
  }
  assert.match(html, /<video id="video"[^>]*autoplay[^>]*playsinline[^>]*muted/, 'elemento <video> da transmissão alterado');
});

test('CSP e folhas de estilo permanecem compatíveis com o Electron', () => {
  const html = read('index-v4.html');
  assert.match(html, /style-src 'self'/);
  assert.doesNotMatch(html, /<style|style="/, 'estilos inline violariam a CSP');
  for (const sheet of ['soft-dark.css', 'auth-v5.css', 'graphite.css', 'refine.css']) {
    assert.ok(html.includes(`href="./${sheet}"`), sheet + ' não está ligada');
    assert.ok(fs.existsSync(path.join(__dirname, 'src', sheet)), sheet + ' não existe');
  }
  assert.ok(html.indexOf('refine.css') > html.indexOf('graphite.css'), 'refine.css deve carregar por último');
});

test('fonte Inter embutida existe, é referenciada e acompanha a licença', () => {
  const css = read('refine.css');
  for (const f of ['inter-latin-opsz-normal.woff2', 'inter-latin-ext-opsz-normal.woff2']) {
    assert.ok(css.includes('./fonts/' + f), f + ' não referenciada no CSS');
    assert.ok(fs.statSync(path.join(__dirname, 'src', 'fonts', f)).size > 10000, f + ' ausente ou vazia');
  }
  assert.ok(fs.existsSync(path.join(__dirname, 'src', 'fonts', 'Inter-OFL.txt')), 'licença OFL da fonte ausente');
  assert.match(css, /--font:'Inter Variable'/);
});


test('Graphite Studio mantém shell desktop em 3 colunas e rail de salas', () => {
  const html = read('index-v4.html');
  const shellCss = read('shell.css');
  assert.ok(html.includes('href="./shell.css"'), 'shell.css não está ligada');
  assert.ok(html.indexOf('shell.css') > html.indexOf('refine.css'), 'shell.css deve carregar depois de refine.css');
  assert.ok(html.indexOf('modals.css') > html.indexOf('shell.css'), 'modals.css deve carregar depois de shell.css');
  for (const cls of ['desktop-shell', 'app-sidebar', 'home-main', 'home-activity', 'room-rail']) {
    assert.match(html, new RegExp(`class="[^"]*\\b${cls}\\b`), `classe .${cls} ausente`);
  }
  assert.match(html, /id="spaces-list"/);
  assert.match(html, /id="space-detail-pane"/);
  assert.match(html, /id="featured-space-enter"/);
  assert.match(html, /id="room-rail-spaces"/);
  assert.doesNotMatch(html, /Seu espaço\. Seu ritmo\./, 'slogan de landing page deve permanecer removido');
  assert.match(shellCss, /grid-template-columns:\s*256px minmax\(0, 1fr\) 296px/);
  assert.match(shellCss, /grid-template-columns:\s*64px minmax\(0, 1fr\)/);
  assert.match(shellCss, /\.desktop-shell\.sidebar-collapsed/);
  assert.match(shellCss, /#spaces-search\s*\{[^}]*padding:\s*0 10px 0 34px/);
});

test('sistema unificado de modais mantém acessibilidade e CSP', () => {
  const html = read('index-v4.html');
  assert.ok(html.includes('href="./modals.css"'), 'modals.css não está ligada');
  assert.ok(fs.existsSync(path.join(__dirname, 'src', 'modals.css')), 'modals.css não existe');
  assert.ok(html.indexOf('modals.css') > html.indexOf('refine.css'), 'modals.css deve carregar depois de refine.css');
  for (const id of [
    'modal-space-create', 'modal-space-join', 'modal-quick-room',
    'settings-drawer', 'modal-profile', 'modal-diagnostics',
    'modal-changelog', 'modal-whats-new', 'modal-invite', 'share-menu', 'modal-space-manage',
    'auth-backup-card', 'modal-auth-recovery', 'source-modal', 'confirm-overlay', 'server-reconnect-overlay',
  ]) {
    const match = html.match(new RegExp(`id="${id}"[^>]*>`));
    assert.ok(match, `modal #${id} ausente`);
    assert.match(match[0], /role="dialog"/, `#${id} precisa de role="dialog"`);
    assert.match(match[0], /aria-modal="true"/, `#${id} precisa de aria-modal="true"`);
  }
  for (const splashFile of ['splash.html', 'splash.css', 'splash.js', 'splash-preload.js']) {
    assert.ok(fs.existsSync(path.join(__dirname, 'src', splashFile)), `arquivo da splash ausente: ${splashFile}`);
  }
  const splashHtml = read('splash.html');
  assert.match(splashHtml, /style-src 'self'/);
  assert.doesNotMatch(splashHtml, /<style|style="/, 'splash.html não pode usar estilos inline');
  for (const media of ['mini-player.gif', 'pip-mode.gif', 'smart-shortcut.gif', 'rooms-online.png']) {
    const mediaPath = path.join(__dirname, 'assets', 'whats-new', media);
    assert.ok(fs.existsSync(mediaPath), `mídia de novidades ausente: ${media}`);
    assert.ok(fs.statSync(mediaPath).size > 5000, `mídia de novidades vazia: ${media}`);
  }
  assert.match(html, /id="auth-backup-card"[^>]*data-dismiss="locked"/, 'modal de código de recuperação deve bloquear fechamento acidental');
  assert.match(read('modals.css'), /\.share-menu\.nx-modal-backdrop\s*\{[^}]*transform:\s*none;/, '#share-menu deve resetar transform herdado de graphite.css');
});
