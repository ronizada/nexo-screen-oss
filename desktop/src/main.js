'use strict';

const path = require('node:path');
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const { app, BrowserWindow, ipcMain, desktopCapturer, clipboard, dialog, session, shell, Tray, Menu, nativeImage, safeStorage, Notification, globalShortcut, screen } = require('electron');
const { checkForUpdates, isAllowedReleaseUrl, downloadUpdateInstaller, cleanupOldUpdateInstallers } = require('./updates');
const { serverUrl: CONFIGURED_SERVER_URL, healthUrl: SERVER_HEALTH_URL } = require('./config');
const LOGIN_ARG = '--nexo-start-hidden';
const GLOBAL_SHARE_SHORTCUT = 'CommandOrControl+Shift+F10';

if (process.platform === 'win32') {
  app.setAppUserModelId('br.nexoscreen.desktop');
}

let win = null;
let splashWin = null;
let splashFlowActive = false;
let splashReconnectMode = false;
let splashSkipped = false;
let splashRetryCount = 0;
let splashRetryTimer = null;
let splashCountdownTimer = null;
let splashState = {
  phase: 'checking',
  status: 'Verificando atualizações...',
  detail: 'Conectando ao Nexo Screen',
  version: '',
  showProgress: false,
  indeterminate: false,
  percent: 0,
  canRetry: false,
  canSkip: false,
  skipLabel: 'Pular por agora',
};
let selectedSource = null;
let audioProcess = null;
let tray = null;
let closeToTray = true;
let hardwareAcceleration = true;
let activeHardwareAcceleration = true;
let autoDownloadUpdates = true;
let globalShareShortcut = true;
let globalShortcutRegistered = false;
let lastUpdateInfo = null;
let updateInstallLaunched = false;
let updateDownloadPromise = null;
let updateDownloadState = {
  status: 'idle',
  version: null,
  percent: 0,
  transferred: 0,
  total: 0,
  filePath: null,
  error: null,
  installOnQuit: false,
};
let isQuitting = false;

// Ícone compacto da marca, independente de recursos externos ou do instalador.
const trayPng = 'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAA90lEQVR4nM2XMQ6DMAxFHdSTMDBxOCQkDoGEhLr1Ir1eOqUKIQnY/k7rNeD/+LGJ4/ph9FSIaV5LS6zYt6W45nIAKOE7IAeAVLhGzola3i9A/BBKuAYSNLr0ISvxUu4uJrMUTyGC5smB1uGer7cnavP1cbAdsGrNB0d0mtdLp7itzK4BtBOiIkRCiLsABaFqQwQECyBXUFoItgPo/4VoC1IIjQviGkBBQM8CCYQKAFEPage0EJAt0EDAakAKAS1CCUT1OJYk3Lfl1rEdwvXD6FvOhETHGfTnM2EXSIjsxq44UrdPDlhC5HL/z9Ws9gIqLi+nViA1Jz93f3BHrTYXUQAAAABJRU5ErkJggg==';

function preferencesFile() { return path.join(app.getPath('userData'), 'window-preferences.json'); }
function sessionFile() { return path.join(app.getPath('userData'), 'account-session.bin'); }

function readAccountSession() {
  if (!safeStorage.isEncryptionAvailable()) return null;
  try {
    const token = safeStorage.decryptString(fs.readFileSync(sessionFile()));
    return /^[A-Za-z0-9_-]{40,80}$/.test(token) ? token : null;
  } catch (_) { return null; }
}

function saveAccountSession(token) {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{40,80}$/.test(token))
    throw new Error('Sessão inválida');
  if (!safeStorage.isEncryptionAvailable())
    throw new Error('Armazenamento criptografado indisponível neste dispositivo.');
  fs.writeFileSync(sessionFile(), safeStorage.encryptString(token), { mode: 0o600 });
  return true;
}

function clearAccountSession() {
  try { fs.unlinkSync(sessionFile()); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  return true;
}

function readWindowPreferences() {
  try {
    const saved = JSON.parse(fs.readFileSync(preferencesFile(), 'utf8'));
    return saved && typeof saved === 'object' ? saved : {};
  } catch (_) {
    return {};
  }
}

function writeWindowPreferences(patch) {
  const next = { ...readWindowPreferences(), ...patch };
  fs.mkdirSync(path.dirname(preferencesFile()), { recursive: true });
  fs.writeFileSync(preferencesFile(), JSON.stringify(next), { mode: 0o600 });
  return next;
}

const initialPreferences = readWindowPreferences();
if (typeof initialPreferences.closeToTray === 'boolean') closeToTray = initialPreferences.closeToTray;
if (typeof initialPreferences.hardwareAcceleration === 'boolean') hardwareAcceleration = initialPreferences.hardwareAcceleration;
if (typeof initialPreferences.autoDownloadUpdates === 'boolean') autoDownloadUpdates = initialPreferences.autoDownloadUpdates;
if (typeof initialPreferences.globalShareShortcut === 'boolean') globalShareShortcut = initialPreferences.globalShareShortcut;
activeHardwareAcceleration = hardwareAcceleration;
if (!hardwareAcceleration) {
  app.disableHardwareAcceleration();
}

function updateStatePayload() {
  return {
    ...updateDownloadState,
    autoDownloadUpdates,
    canAutoInstall: process.platform === 'win32' && app.isPackaged,
  };
}

function emitUpdateState(patch = {}) {
  updateDownloadState = { ...updateDownloadState, ...patch };
  if (win && !win.isDestroyed()) {
    win.webContents.send('updates:state', updateStatePayload());
  }
  if (splashFlowActive && !splashSkipped && splashWin && !splashWin.isDestroyed()) {
    if (updateDownloadState.status === 'downloading') {
      const pct = Math.max(0, Math.min(100, Math.round(Number(updateDownloadState.percent) || 0)));
      const mbDone = ((updateDownloadState.transferred || 0) / 1048576).toFixed(1);
      const mbTotal = updateDownloadState.total ? ((updateDownloadState.total / 1048576).toFixed(1)) : null;
      const detail = mbTotal
        ? `v${updateDownloadState.version || ''} · ${mbDone} MB / ${mbTotal} MB (${pct}%)`
        : `v${updateDownloadState.version || ''} · ${pct}%`;
      sendSplashState({
        phase: 'downloading',
        status: `Baixando atualização...`,
        detail,
        showProgress: true,
        indeterminate: false,
        percent: pct,
        canRetry: false,
        canSkip: true,
        skipLabel: 'Pular por agora',
      });
    }
  }
  return updateStatePayload();
}

function updatesDir() {
  return path.join(app.getPath('userData'), 'updates');
}

function startUpdateDownload(info = lastUpdateInfo) {
  const installer = info?.installer;
  if (!info?.available || !installer?.url) {
    throw new Error('Instalador direto indisponível para esta versão.');
  }
  if (updateDownloadPromise) return updateDownloadPromise;
  if (updateDownloadState.status === 'downloaded' &&
    updateDownloadState.version === info.latestVersion &&
    updateDownloadState.filePath &&
    fs.existsSync(updateDownloadState.filePath)) {
    return Promise.resolve(updateStatePayload());
  }
  emitUpdateState({
    status: 'downloading',
    version: info.latestVersion,
    percent: 0,
    transferred: 0,
    total: installer.size || 0,
    filePath: null,
    error: null,
    installOnQuit: false,
  });
  updateDownloadPromise = downloadUpdateInstaller({
    url: installer.url,
    name: installer.name,
    expectedSha256: installer.sha256,
    expectedSize: installer.size,
    destDir: updatesDir(),
    onProgress: progress => emitUpdateState({
      status: 'downloading',
      percent: progress.percent,
      transferred: progress.transferred,
      total: progress.total,
    }),
  }).then(result => emitUpdateState({
    status: 'downloaded',
    version: info.latestVersion,
    percent: 100,
    transferred: result.size,
    total: result.size,
    filePath: result.filePath,
    error: null,
    installOnQuit: true,
  })).catch(error => {
    emitUpdateState({
      status: 'error',
      error: error.message || 'Falha ao baixar atualização.',
      installOnQuit: false,
    });
    throw error;
  }).finally(() => {
    updateDownloadPromise = null;
  });
  return updateDownloadPromise;
}

function launchDownloadedUpdate({ forceRun = true } = {}) {
  if (updateInstallLaunched) return false;
  const filePath = updateDownloadState.filePath;
  if (updateDownloadState.status !== 'downloaded' || !filePath || !fs.existsSync(filePath)) {
    return false;
  }
  updateInstallLaunched = true;
  const args = forceRun ? ['--updated', '/S', '--force-run'] : ['--updated', '/S'];
  const child = spawn(filePath, args, {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  child.unref();
  return true;
}

function syncGlobalShortcut() {
  globalShortcut.unregisterAll();
  globalShortcutRegistered = false;
  if (!globalShareShortcut) return false;
  try {
    globalShortcutRegistered = globalShortcut.register(GLOBAL_SHARE_SHORTCUT, () => {
      if (win && !win.isDestroyed()) {
        win.webContents.send('shortcut:toggle-share');
      }
    });
  } catch (_) {
    globalShortcutRegistered = false;
  }
  return globalShortcutRegistered;
}

function showNativeNotification({ title, body, route = null }) {
  if (!Notification.isSupported()) return false;
  const focused = !!win && !win.isDestroyed() && win.isVisible() && win.isFocused();
  if (focused) return false;
  const safeTitle = String(title || 'Nexo Screen').trim().slice(0, 90);
  const safeBody = String(body || '').trim().slice(0, 220);
  if (!safeBody) return false;
  const brandIcon = nativeImage.createFromPath(path.join(__dirname, '..', 'assets', 'nexo.png'));
  const notification = new Notification({
    title: safeTitle,
    body: safeBody,
    icon: brandIcon.isEmpty() ? undefined : brandIcon,
  });
  notification.on('click', () => {
    openFromTray();
    if (route && win && !win.isDestroyed()) {
      win.webContents.send('notifications:clicked', route);
    }
  });
  notification.show();
  return true;
}

function hardwareAccelerationState() {
  return {
    enabled: hardwareAcceleration,
    active: activeHardwareAcceleration,
    restartRequired: hardwareAcceleration !== activeHardwareAcceleration,
  };
}

function persistHardwareAcceleration(value) {
  hardwareAcceleration = !!value;
  writeWindowPreferences({ hardwareAcceleration });
  const nextState = hardwareAccelerationState();
  if (win && !win.isDestroyed()) win.webContents.send('preferences:hardware-acceleration', nextState);
  return nextState;
}

function persistCloseToTray(value) {
  closeToTray = !!value;
  writeWindowPreferences({ closeToTray });
  updateTrayMenu();
  if (win && !win.isDestroyed()) win.webContents.send('preferences:close-to-tray', closeToTray);
}

function openFromTray() {
  if (splashWin && !splashWin.isDestroyed()) {
    splashWin.show();
    splashWin.focus();
    return;
  }
  if (!win || win.isDestroyed()) createWindow();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function updateTrayMenu() {
  if (!tray) return;
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Abrir Nexo Screen', click: openFromTray },
    { label: 'Minimizar para a bandeja ao clicar no X', type: 'checkbox', checked: closeToTray,
      click: item => persistCloseToTray(item.checked) },
    { label: 'Iniciar com o Windows', type: 'checkbox', checked: readStartWithWindows(),
      enabled: process.platform === 'win32' && app.isPackaged,
      click: item => writeStartWithWindows(item.checked) },
    { type: 'separator' },
    { label: 'Sair do Nexo Screen', click: () => { isQuitting = true; app.quit(); } },
  ]));
}

function createTray() {
  if (tray) return;
  const brandIcon = nativeImage.createFromPath(path.join(__dirname, '..', 'assets', 'nexo.png'));
  tray = new Tray(brandIcon.isEmpty() ? nativeImage.createFromDataURL('data:image/png;base64,' + trayPng) : brandIcon);
  tray.setToolTip('Nexo Screen — Compartilhamento de tela');
  tray.on('double-click', openFromTray);
  // No Windows, um clique simples também reabre o aplicativo.
  if (process.platform === 'win32') tray.on('click', openFromTray);
  updateTrayMenu();
}

function stopAudio() {
  if (audioProcess) { audioProcess.kill(); audioProcess = null; }
}

function probeForegroundWindow() {
  return new Promise(resolve => {
    const helper = app.isPackaged
      ? path.join(process.resourcesPath, 'native', 'NexoWindowProbe.exe')
      : path.join(__dirname, '..', 'native', 'bin', 'NexoWindowProbe.exe');
    if (process.platform !== 'win32' || !fs.existsSync(helper)) {
      resolve(null);
      return;
    }
    let out = '';
    let settled = false;
    const finish = val => { if (!settled) { settled = true; resolve(val); } };
    try {
      const child = spawn(helper, [], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
      const timer = setTimeout(() => {
        try { child.kill(); } catch (_) {}
        finish(null);
      }, 1500);
      child.stdout.on('data', chunk => {
        out += chunk.toString('utf8');
        if (out.length > 8192) out = out.slice(0, 8192);
      });
      child.on('error', () => { clearTimeout(timer); finish(null); });
      child.on('close', () => {
        clearTimeout(timer);
        try { finish(JSON.parse(out.trim())); } catch (_) { finish(null); }
      });
    } catch (_) {
      finish(null);
    }
  });
}

function startAudio(sourceId) {
  stopAudio();
  const helper = app.isPackaged
    ? path.join(process.resourcesPath, 'native', 'NexoAudioCapture.exe')
    : path.join(__dirname, '..', 'native', 'bin', 'NexoAudioCapture.exe');
  if (process.platform !== 'win32' || !fs.existsSync(helper)) {
    throw new Error('Captura de áudio isolado indisponível nesta instalação.');
  }
  const args = sourceId.startsWith('window:') ? ['window', sourceId.split(':')[1]] : ['screen'];
  const child = spawn(helper, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  audioProcess = child;
  return new Promise((resolve, reject) => {
    let ready = false; let header = Buffer.alloc(0); let output = ''; let pending = Buffer.alloc(0);
    const timeout = setTimeout(() => {
      if (!ready) { stopAudio(); reject(new Error('Tempo excedido ao inicializar áudio nativo.')); }
    }, 7500);
    child.stderr.on('data', buf => { output = (output + buf.toString()).slice(-500); });
    child.stdout.on('data', chunk => {
      if (audioProcess !== child) return;
      if (!ready) {
        header = Buffer.concat([header, chunk]);
        if (header.length < 12) return;
        if (header.toString('ascii', 0, 4) !== 'NEXA') {
          clearTimeout(timeout); stopAudio(); reject(new Error('Resposta inválida do capturador.')); return;
        }
        ready = true; clearTimeout(timeout);
        resolve({ sampleRate: header.readUInt32LE(4), channels: header.readUInt16LE(8) });
        chunk = header.subarray(12); header = null;
      }
      if (chunk.length && win && !win.isDestroyed()) {
        pending = Buffer.concat([pending, chunk]);
        const aligned = pending.length - (pending.length % 4); // quadro PCM estéreo completo
        if (aligned) win.webContents.send('audio:pcm', Uint8Array.from(pending.subarray(0, aligned)));
        pending = pending.subarray(aligned);
      }
    });
    child.on('error', error => { clearTimeout(timeout); if (!ready) reject(error); });
    child.on('exit', () => {
      if (audioProcess === child) {
        audioProcess = null;
        win?.webContents.send('audio:ended', output || 'O mecanismo de áudio foi encerrado.');
      }
      if (!ready) { clearTimeout(timeout); reject(new Error(output || 'Falha na captura nativa.')); }
    });
  });
}

function isMainWindow(event) { return !!win && event.sender === win.webContents; }
function isSplashWindow(event) { return !!splashWin && !splashWin.isDestroyed() && event.sender === splashWin.webContents; }

function clearSplashTimers() {
  if (splashRetryTimer) { clearTimeout(splashRetryTimer); splashRetryTimer = null; }
  if (splashCountdownTimer) { clearInterval(splashCountdownTimer); splashCountdownTimer = null; }
}

function sendSplashState(patch = {}) {
  splashState = { ...splashState, version: app.getVersion(), ...patch };
  if (splashWin && !splashWin.isDestroyed()) {
    try { splashWin.webContents.send('splash:state', splashState); } catch (_) { /* ok */ }
  }
}

function closeSplashWindow() {
  clearSplashTimers();
  splashFlowActive = false;
  if (splashWin && !splashWin.isDestroyed()) {
    try { splashWin.destroy(); } catch (_) { /* ok */ }
  }
  splashWin = null;
}

async function checkServerHealth(timeoutMs = 3500) {
  try {
    const res = await fetch(SERVER_HEALTH_URL, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res || !res.ok) return false;
    const text = await res.text();
    const data = text ? JSON.parse(text) : null;
    return !!(data && data.ok === true);
  } catch (_) {
    return false;
  }
}

function finishSplashAndOpenMain({ reconnected = false } = {}) {
  clearSplashTimers();
  const wasReconnect = splashReconnectMode;
  splashFlowActive = false;
  splashReconnectMode = false;
  if (win && !win.isDestroyed()) {
    const revealExisting = () => {
      if (win && !win.isDestroyed()) {
        if (win.isMinimized()) win.restore();
        win.show();
        win.focus();
      }
      closeSplashWindow();
    };
    if (wasReconnect && reconnected) {
      let revealed = false;
      const done = () => {
        if (revealed) return;
        revealed = true;
        revealExisting();
      };
      win.webContents.once('did-finish-load', () => setTimeout(done, 180));
      setTimeout(done, 2800);
      try { win.webContents.reloadIgnoringCache(); } catch (_) { done(); }
      return;
    }
    revealExisting();
    return;
  }
  createWindow(true);
  let shown = false;
  const reveal = () => {
    if (shown) return;
    shown = true;
    if (win && !win.isDestroyed()) {
      win.show();
      win.focus();
    }
    closeSplashWindow();
  };
  win.once('ready-to-show', reveal);
  setTimeout(reveal, 1800);
}

async function runSplashStartupFlow() {
  clearSplashTimers();
  if (!splashFlowActive || splashSkipped) {
    finishSplashAndOpenMain();
    return;
  }

  // 1) Verifica se o servidor oficial está online
  sendSplashState({
    phase: 'checking',
    status: 'Conectando ao servidor...',
    detail: 'Verificando conexão com o Nexo Screen',
    showProgress: false,
    indeterminate: false,
    canRetry: false,
    canSkip: false,
  });

  const serverOnline = await checkServerHealth(3500);
  if (!splashFlowActive || splashSkipped) {
    finishSplashAndOpenMain();
    return;
  }

  if (!serverOnline) {
    splashRetryCount++;
    let remaining = Math.min(12, 3 + splashRetryCount * 2);
    const updateOfflineDetail = () => sendSplashState({
      phase: 'offline',
      status: 'Sem conexão com o servidor',
      detail: `Tentando reconectar em ${remaining}s...`,
      showProgress: false,
      indeterminate: false,
      canRetry: true,
      canSkip: true,
      skipLabel: 'Abrir mesmo assim',
    });
    updateOfflineDetail();
    splashCountdownTimer = setInterval(() => {
      remaining = Math.max(0, remaining - 1);
      if (remaining > 0) updateOfflineDetail();
    }, 1000);
    splashRetryTimer = setTimeout(() => {
      clearSplashTimers();
      runSplashStartupFlow();
    }, remaining * 1000);
    return;
  }

  // 2) Servidor online — verifica atualizações (estilo Discord)
  splashRetryCount = 0;
  sendSplashState({
    phase: 'checking',
    status: 'Verificando atualizações...',
    detail: 'Consultando versão mais recente',
    showProgress: true,
    indeterminate: true,
    canRetry: false,
    canSkip: false,
  });

  let info = null;
  try {
    info = await Promise.race([
      checkForUpdates(app.getVersion()),
      new Promise(resolve => setTimeout(() => resolve(null), 9000)),
    ]);
  } catch (_) {
    info = null;
  }

  if (!splashFlowActive || splashSkipped) {
    finishSplashAndOpenMain();
    return;
  }

  const canAutoInstallHere = process.platform === 'win32' && app.isPackaged && autoDownloadUpdates;
  if (info?.available && info.installer?.url && canAutoInstallHere) {
    lastUpdateInfo = info;
    sendSplashState({
      phase: 'downloading',
      status: 'Baixando atualização...',
      detail: `v${info.latestVersion} · iniciando download`,
      showProgress: true,
      indeterminate: false,
      percent: 0,
      canRetry: false,
      canSkip: true,
      skipLabel: 'Pular por agora',
    });
    try {
      await startUpdateDownload(info);
      if (!splashFlowActive || splashSkipped) {
        finishSplashAndOpenMain();
        return;
      }
      if (updateDownloadState.status === 'downloaded') {
        sendSplashState({
          phase: 'installing',
          status: 'Instalando atualização...',
          detail: `Reiniciando para v${info.latestVersion}...`,
          showProgress: true,
          indeterminate: true,
          canRetry: false,
          canSkip: false,
        });
        await new Promise(resolve => setTimeout(resolve, 480));
        if (launchDownloadedUpdate({ forceRun: true })) {
          isQuitting = true;
          stopAudio();
          closeSplashWindow();
          app.exit(0);
          return;
        }
      }
    } catch (_) {
      // Falha no download na splash não bloqueia o usuário de usar o app
    }
  }

  sendSplashState({
    phase: 'starting',
    status: splashReconnectMode ? 'Servidor reconectado!' : 'Iniciando Nexo Screen...',
    detail: splashReconnectMode ? 'Voltando para o Nexo Screen...' : (info?.available ? `v${info.latestVersion} disponível` : 'Tudo pronto'),
    showProgress: false,
    indeterminate: false,
    canRetry: false,
    canSkip: false,
  });
  await new Promise(resolve => setTimeout(resolve, 260));
  finishSplashAndOpenMain({ reconnected: true });
}

function createSplashWindow() {
  if (splashWin && !splashWin.isDestroyed()) return splashWin;
  splashWin = new BrowserWindow({
    width: 300,
    height: 350,
    frame: false,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    center: true,
    show: true,
    backgroundColor: '#15161a',
    title: 'Nexo Screen',
    webPreferences: {
      preload: path.join(__dirname, 'splash-preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
    },
  });
  splashWin.setMenuBarVisibility(false);
  splashWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  splashWin.webContents.on('will-navigate', event => event.preventDefault());
  splashWin.loadFile(path.join(__dirname, 'splash.html'));
  splashWin.on('closed', () => {
    clearSplashTimers();
    splashWin = null;
    if (splashFlowActive && !isQuitting) {
      isQuitting = true;
      app.quit();
    }
  });
  return splashWin;
}

function startWithSplash() {
  splashFlowActive = true;
  splashReconnectMode = false;
  splashSkipped = false;
  splashRetryCount = 0;
  createSplashWindow();
  runSplashStartupFlow();
}

function enterSplashReconnectMode() {
  if (splashFlowActive) return true;
  splashFlowActive = true;
  splashReconnectMode = true;
  splashSkipped = false;
  splashRetryCount = 0;
  if (win && !win.isDestroyed()) {
    win.hide();
  }
  createSplashWindow();
  sendSplashState({
    phase: 'offline',
    status: 'Sem conexão com o servidor',
    detail: 'Tentando reconectar...',
    showProgress: false,
    indeterminate: false,
    canRetry: true,
    canSkip: true,
    skipLabel: 'Abrir mesmo assim',
  });
  runSplashStartupFlow();
  return true;
}

function readStartWithWindows() {
  if (process.platform !== 'win32' || !app.isPackaged) return false;
  return !!app.getLoginItemSettings({ args: [LOGIN_ARG] }).openAtLogin;
}

function writeStartWithWindows(enabled) {
  if (process.platform !== 'win32' || !app.isPackaged)
    throw new Error('A inicialização com Windows está disponível no aplicativo instalado.');
  app.setLoginItemSettings({ openAtLogin: !!enabled, args: [LOGIN_ARG] });
  updateTrayMenu();
  const actual = readStartWithWindows();
  win?.webContents.send('preferences:start-with-windows', actual);
  return actual;
}

function createWindow(startHidden = false) {
  win = new BrowserWindow({
    width: 1120, height: 760, minWidth: 760, minHeight: 530,
    frame: false,
    show: !startHidden,
    backgroundColor: '#202228', autoHideMenuBar: true,
    title: 'Nexo Screen',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
    },
  });
  win.setMenuBarVisibility(false);
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', event => event.preventDefault());
  win.webContents.on('did-finish-load', () => {
    try {
      win.webContents.setZoomLevel(0);
      win.webContents.setZoomFactor(1);
    } catch (_) { /* ok */ }
  });
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || !(input.control || input.meta) || input.alt) return;
    const isPlus = input.key === '+' || input.key === '=' || input.code === 'Equal' || input.code === 'NumpadAdd';
    const isMinus = input.key === '-' || input.key === '_' || input.code === 'Minus' || input.code === 'NumpadSubtract';
    const isReset = input.key === '0' || input.code === 'Digit0' || input.code === 'Numpad0';
    if (!isPlus && !isMinus && !isReset) return;
    event.preventDefault();
    try {
      const curr = win.webContents.getZoomFactor() || 1;
      const next = isReset ? 1 : isPlus
        ? Math.min(1.3, Math.round((curr + 0.05) * 100) / 100)
        : Math.max(0.85, Math.round((curr - 0.05) * 100) / 100);
      win.webContents.setZoomFactor(next);
    } catch (_) { /* ok */ }
  });
  win.loadFile(path.join(__dirname, 'index-v4.html'));
  const reportWindowState = () => win?.webContents.send('window:state', { maximized: win.isMaximized() });
  win.on('maximize', reportWindowState);
  win.on('unmaximize', reportWindowState);
  win.on('close', event => {
    if (!isQuitting && closeToTray && tray) {
      event.preventDefault();
      win.hide(); // mantém WebSocket, transmissão, áudio e sala ativos
    }
  });
  win.on('closed', () => { stopAudio(); win = null; selectedSource = null; });
}

app.whenReady().then(() => {
  try { cleanupOldUpdateInstallers(updatesDir(), app.getVersion()); } catch (_) { /* ok */ }
  createTray();
  ipcMain.handle('account-session:get', event => {
    if (!isMainWindow(event)) throw new Error('Não autorizado');
    return readAccountSession();
  });
  ipcMain.handle('account-session:set', (event, token) => {
    if (!isMainWindow(event)) throw new Error('Não autorizado');
    return saveAccountSession(token);
  });
  ipcMain.handle('account-session:clear', event => {
    if (!isMainWindow(event)) throw new Error('Não autorizado');
    return clearAccountSession();
  });
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback) => {
    callback(!!win && contents === win.webContents && ['display-capture', 'fullscreen'].includes(permission));
  });
  session.defaultSession.setPermissionCheckHandler((contents, permission) =>
    !!win && contents === win.webContents &&
    (permission === 'fullscreen' || (permission === 'display-capture' && !!selectedSource)));

  session.defaultSession.setDisplayMediaRequestHandler(async (request, callback) => {
    // Nenhum aplicativo inicia captura sem escolha prévia + gesto do usuário.
    if (!selectedSource || !request.videoRequested || !win ||
      request.frame?.top !== win.webContents.mainFrame) return callback(null);
    const sourceRequest = selectedSource;
    selectedSource = null; // autorização descartável
    try {
      const sources = await desktopCapturer.getSources({ types: ['screen', 'window'] });
      const source = sources.find(item => item.id === sourceRequest.id);
      if (!source) return callback(null);
      // NUNCA habilitar loopback global: ele transmitiria também as vozes do Discord.
      callback({ video: source });
    } catch (_) { callback(null); }
  });

  ipcMain.handle('sources:list', async event => {
    if (!isMainWindow(event)) throw new Error('Janela não autorizada');
    const sources = await desktopCapturer.getSources({
      types: ['screen', 'window'], thumbnailSize: { width: 260, height: 160 },
    });
    return sources.filter(item => item.name !== 'Nexo Screen').map(item => ({
      id: item.id, name: item.name, image: item.thumbnail.toDataURL(),
    }));
  });
  ipcMain.handle('sources:smart-target', async event => {
    if (!isMainWindow(event)) throw new Error('Janela não autorizada');
    const probe = await probeForegroundWindow();
    const sources = await desktopCapturer.getSources({
      types: ['screen', 'window'], thumbnailSize: { width: 1, height: 1 },
    });
    const screenSources = sources.filter(item => String(item.id || '').startsWith('screen:'));
    const windowSources = sources.filter(item => String(item.id || '').startsWith('window:') && item.name !== 'Nexo Screen');

    // Identifica o monitor exato onde a janela em foco (ou cursor) está
    let targetDisplay = null;
    try {
      const displays = screen.getAllDisplays();
      if (probe?.ok && Number.isFinite(probe.monitorLeft) && Number.isFinite(probe.monitorTop)) {
        targetDisplay = displays.find(d => {
          const sf = d.scaleFactor || 1;
          const pxLeft = Math.round(d.bounds.x * sf);
          const pxTop = Math.round(d.bounds.y * sf);
          return (Math.abs(d.bounds.x - probe.monitorLeft) <= 12 && Math.abs(d.bounds.y - probe.monitorTop) <= 12) ||
                 (Math.abs(pxLeft - probe.monitorLeft) <= 16 && Math.abs(pxTop - probe.monitorTop) <= 16);
        }) || null;
      }
      if (!targetDisplay) {
        const pt = screen.getCursorScreenPoint();
        targetDisplay = screen.getDisplayNearestPoint(pt) || screen.getPrimaryDisplay();
      }
    } catch (_) { targetDisplay = null; }

    const monitorSource = (targetDisplay && screenSources.find(s => String(s.display_id) === String(targetDisplay.id)))
      || screenSources[0]
      || sources[0]
      || null;

    if (probe?.ok && probe.isFullscreen && !probe.isDesktopShell && probe.title !== 'Nexo Screen' && probe.hwnd) {
      const exactWin = windowSources.find(w => w.id === `window:${probe.hwnd}:0` || w.id.startsWith(`window:${probe.hwnd}:`));
      if (exactWin) {
        return {
          mode: 'fullscreen-window',
          source: { id: exactWin.id, name: exactWin.name },
          title: probe.title || exactWin.name,
        };
      }
      if (monitorSource) {
        return {
          mode: 'fullscreen-monitor',
          source: { id: monitorSource.id, name: monitorSource.name },
          title: probe.title || monitorSource.name,
        };
      }
    }

    if (monitorSource) {
      return {
        mode: 'monitor',
        source: { id: monitorSource.id, name: monitorSource.name },
        title: monitorSource.name,
      };
    }
    return { mode: 'none', source: null, title: '' };
  });
  ipcMain.handle('sources:select', async (event, data) => {
    if (!isMainWindow(event) || typeof data?.id !== 'string' || data.id.length > 150 ||
      typeof data.audio !== 'boolean') throw new Error('Fonte inválida');
    selectedSource = { id: data.id, audio: data.audio };
    return true;
  });
  ipcMain.handle('clipboard:write', (event, value) => {
    if (!isMainWindow(event) || typeof value !== 'string' || value.length > 150_000) throw new Error('Texto inválido');
    clipboard.writeText(value);
    return true;
  });
  ipcMain.handle('diagnostics:export', async (event, contents) => {
    if (!isMainWindow(event) || typeof contents !== 'string' || contents.length > 180_000)
      throw new Error('Relatório inválido');
    const report = JSON.parse(contents);
    if (report?.app !== 'Nexo Screen' || report?.version !== '0.4.3' ||
      !Array.isArray(report.entries) || !Array.isArray(report.peers)) throw new Error('Formato inválido');
    const result = await dialog.showSaveDialog(win, {
      title: 'Exportar diagnóstico Nexo Screen',
      defaultPath: `nexo-diagnostico-${new Date().toISOString().slice(0, 10)}.json`,
      filters: [{ name: 'Relatório JSON', extensions: ['json'] }],
    });
    if (result.canceled || !result.filePath) return { saved: false };
    await fs.promises.writeFile(result.filePath, contents, { encoding: 'utf8', mode: 0o600 });
    return { saved: true };
  });
  ipcMain.handle('app:version', event => {
    if (!isMainWindow(event)) throw new Error('Não autorizado');
    return app.getVersion();
  });
  ipcMain.handle('updates:check', async event => {
    if (!isMainWindow(event)) throw new Error('Não autorizado');
    const info = await checkForUpdates(app.getVersion());
    lastUpdateInfo = info;
    if (info?.available && info?.installer?.url && autoDownloadUpdates && process.platform === 'win32' && app.isPackaged) {
      startUpdateDownload(info).catch(() => {});
    }
    return { ...info, downloadState: updateStatePayload() };
  });
  ipcMain.handle('updates:state', event => {
    if (!isMainWindow(event)) throw new Error('Não autorizado');
    return updateStatePayload();
  });
  ipcMain.handle('updates:download', async event => {
    if (!isMainWindow(event)) throw new Error('Não autorizado');
    if (!lastUpdateInfo?.available) {
      lastUpdateInfo = await checkForUpdates(app.getVersion());
    }
    return startUpdateDownload(lastUpdateInfo);
  });
  ipcMain.handle('updates:install', event => {
    if (!isMainWindow(event)) throw new Error('Não autorizado');
    if (!launchDownloadedUpdate({ forceRun: true })) {
      throw new Error('Nenhuma atualização baixada pronta para instalar.');
    }
    isQuitting = true;
    stopAudio();
    app.exit(0);
    return true;
  });
  ipcMain.handle('preferences:auto-update:set', (event, value) => {
    if (!isMainWindow(event) || typeof value !== 'boolean') throw new Error('Não autorizado');
    autoDownloadUpdates = value;
    writeWindowPreferences({ autoDownloadUpdates });
    return updateStatePayload();
  });
  ipcMain.handle('updates:open', async (event, url) => {
    if (!isMainWindow(event) || !isAllowedReleaseUrl(url)) throw new Error('Endereço de release inválido');
    await shell.openExternal(url);
    return true;
  });
  ipcMain.handle('notifications:show', (event, payload) => {
    if (!isMainWindow(event) || !payload || typeof payload !== 'object') throw new Error('Não autorizado');
    return showNativeNotification(payload);
  });
  ipcMain.handle('preferences:global-shortcut:get', event => {
    if (!isMainWindow(event)) throw new Error('Não autorizado');
    return { enabled: globalShareShortcut, registered: globalShortcutRegistered, accelerator: 'Ctrl+Shift+F10' };
  });
  ipcMain.handle('preferences:global-shortcut:set', (event, value) => {
    if (!isMainWindow(event) || typeof value !== 'boolean') throw new Error('Não autorizado');
    globalShareShortcut = value;
    writeWindowPreferences({ globalShareShortcut });
    syncGlobalShortcut();
    return { enabled: globalShareShortcut, registered: globalShortcutRegistered, accelerator: 'Ctrl+Shift+F10' };
  });
  ipcMain.handle('window:fullscreen', (event, full) => {
    if (!isMainWindow(event) || typeof full !== 'boolean') throw new Error('Não autorizado');
    win.setFullScreen(full);
    return true;
  });
  ipcMain.handle('window:action', (event, action) => {
    if (!isMainWindow(event) || !['minimize', 'toggle-maximize', 'close'].includes(action))
      throw new Error('Não autorizado');
    if (action === 'minimize') win.minimize();
    else if (action === 'toggle-maximize') win.isMaximized() ? win.unmaximize() : win.maximize();
    else win.close();
    return true;
  });
  ipcMain.handle('preferences:close-to-tray:get', event => {
    if (!isMainWindow(event)) throw new Error('Não autorizado');
    return closeToTray;
  });
  ipcMain.handle('preferences:close-to-tray:set', (event, value) => {
    if (!isMainWindow(event) || typeof value !== 'boolean') throw new Error('Não autorizado');
    persistCloseToTray(value);
    return closeToTray;
  });
  ipcMain.handle('preferences:start-with-windows:get', event => {
    if (!isMainWindow(event)) throw new Error('Não autorizado');
    return readStartWithWindows();
  });
  ipcMain.handle('preferences:start-with-windows:set', (event, value) => {
    if (!isMainWindow(event) || typeof value !== 'boolean') throw new Error('Não autorizado');
    return writeStartWithWindows(value);
  });
  ipcMain.handle('preferences:hardware-acceleration:get', event => {
    if (!isMainWindow(event)) throw new Error('Não autorizado');
    return hardwareAccelerationState();
  });
  ipcMain.handle('preferences:hardware-acceleration:set', (event, value) => {
    if (!isMainWindow(event) || typeof value !== 'boolean') throw new Error('Não autorizado');
    return persistHardwareAcceleration(value);
  });
  ipcMain.handle('app:relaunch', event => {
    if (!isMainWindow(event)) throw new Error('Não autorizado');
    isQuitting = true;
    stopAudio();
    app.relaunch({ args: process.argv.slice(1).filter(arg => arg !== LOGIN_ARG) });
    app.exit(0);
    return true;
  });
  ipcMain.handle('audio:start', (event, sourceId) => {
    if (!isMainWindow(event) || typeof sourceId !== 'string' ||
      !/^(screen|window):\d+:\d+$/.test(sourceId)) throw new Error('Fonte inválida');
    return startAudio(sourceId);
  });
  ipcMain.handle('audio:stop', event => {
    if (!isMainWindow(event)) throw new Error('Não autorizado');
    stopAudio(); return true;
  });
  ipcMain.on('app:server-url', event => {
    event.returnValue = CONFIGURED_SERVER_URL;
  });
  ipcMain.handle('server:offline', event => {
    if (!isMainWindow(event)) throw new Error('Não autorizado');
    return enterSplashReconnectMode();
  });
  ipcMain.handle('splash:ready', event => {
    if (!isSplashWindow(event)) throw new Error('Não autorizado');
    return splashState;
  });
  ipcMain.handle('splash:retry', event => {
    if (!isSplashWindow(event)) throw new Error('Não autorizado');
    clearSplashTimers();
    runSplashStartupFlow();
    return true;
  });
  ipcMain.handle('splash:skip', event => {
    if (!isSplashWindow(event)) throw new Error('Não autorizado');
    splashSkipped = true;
    finishSplashAndOpenMain();
    return true;
  });
  ipcMain.handle('splash:close', event => {
    if (!isSplashWindow(event)) throw new Error('Não autorizado');
    isQuitting = true;
    closeSplashWindow();
    app.quit();
    return true;
  });
  syncGlobalShortcut();
  const startHidden = app.isPackaged && process.argv.includes(LOGIN_ARG);
  if (startHidden) createWindow(true);
  else startWithSplash();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('will-quit', () => { globalShortcut.unregisterAll(); });
app.on('before-quit', () => {
  isQuitting = true;
  stopAudio();
  if (updateDownloadState.status === 'downloaded' && updateDownloadState.installOnQuit) {
    launchDownloadedUpdate({ forceRun: false });
  }
});
app.on('window-all-closed', () => { stopAudio(); if (process.platform !== 'darwin') app.quit(); });
