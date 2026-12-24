'use strict';

const $ = id => document.getElementById(id);
const SERVER = (typeof window !== 'undefined' && window.nexo?.serverUrl) || 'http://localhost:8080';
let appVersionCache = '';
const accents = { graphite: '#d8dadc', violet: '#a292f5', blue: '#70a2ff', teal: '#4dcab9', amber: '#e4a86c', rose: '#e49bbd', mint: '#8bdcb8', steel: '#9299b6' };
const themes = {
  soft: { name: 'Soft Dark', bg: '#202228', panel: '#282a31', panel2: '#30323b', title: '#25272e', stroke: '#3b3e49', accent: 'violet' },
  graphite: { name: 'Nexo Graphite', bg: '#151618', panel: '#242628', panel2: '#34373a', title: '#1b1d1f', stroke: '#34373a', accent: 'graphite' },
  midnight: { name: 'Midnight', bg: '#151e30', panel: '#1d293d', panel2: '#27354a', title: '#192437', stroke: '#394a63', accent: 'blue' },
  ocean: { name: 'Deep Ocean', bg: '#122428', panel: '#1c3035', panel2: '#273c40', title: '#172b30', stroke: '#365054', accent: 'teal' },
  dusk: { name: 'Warm Dusk', bg: '#272027', panel: '#342a33', panel2: '#40343f', title: '#2e252e', stroke: '#524451', accent: 'rose' },
  oled: { name: 'OLED Black', bg: '#0e0f12', panel: '#1a1b20', panel2: '#26282e', title: '#16171b', stroke: '#34363e', accent: 'mint' },
};
const defaults = { audio: true, quality: '720-60', bitrate: 'medium', videoCodec: 'auto', accent: 'graphite', theme: 'graphite',
  playbackVolume: 80, playbackMuted: false, closeToTray: true, mixAllAudio: false,
  notificationSounds: true, nativeNotifications: true, showStreamStats: false, layoutMode: 'focus' };
const FALLBACK_STUN = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun.cloudflare.com:3478' },
];
const RECOVERY_DELAYS = [800, 2200, 5000, 8500];
const savedSettings = JSON.parse(localStorage.getItem('nexoSettings') || '{}');
const settings = { ...defaults, ...savedSettings };
// A primeira execução deste redesenho migra apenas quem usava o tema padrão antigo.
// Quem escolheu outro tema continua com a própria preferência.
if (!savedSettings.graphiteMigrated) {
  if (!savedSettings.theme || savedSettings.theme === 'soft') {
    settings.theme = 'graphite';
    settings.accent = 'graphite';
  }
  settings.graphiteMigrated = true;
}
if (!savedSettings.theme) settings.accent = defaults.accent;
if (!['720-30', '720-60', '1080-30', '1080-60', '1440-30', '1440-60'].includes(settings.quality)) settings.quality = '720-60';
if (!['low', 'medium', 'high', 'ultra'].includes(settings.bitrate)) settings.bitrate = 'medium';
if (!['auto', 'H264', 'VP9', 'AV1'].includes(settings.videoCodec)) settings.videoCodec = 'auto';
if (!['focus', 'grid'].includes(settings.layoutMode)) settings.layoutMode = 'focus';
settings.playbackVolume = Math.max(1, Math.min(200, Number(settings.playbackVolume) || 80));
const state = {
  room: null, ws: null, connected: false, manualClose: false, reconnectCount: 0,
  reconnectTimer: null, participants: new Map(), peers: new Map(), pendingIce: new Map(),
  peerRecovery: new Map(), peerDiagnostics: new Map(), outgoingOffers: new Set(), offerCounter: 0,
  stream: null, streamPaused: false, selfPreviewHidden: false, pausedCanvasStream: null, pausedVideoTrack: null,
  remoteStreams: new Map(), watchingId: null,
  audioPlayers: new Map(), audioBoosters: new Map(), audioLevels: new Map(), audioMuted: new Map(),
  muteIncomingWhileSharingScreen: false,
  iceServers: FALLBACK_STUN,
  view: 'home', statsTimer: null, diagnosticStatsTimer: null, audioContext: null, audioNode: null,
  liveStats: null,
};
const account = { token: null, user: null };
let savedSessionToken = null;
let accountReconnectTimer = null;
let accountValidationPromise = null;
let accountValidationEpoch = 0;
let backupContinue = null;
const avatarUrls = new Map();
const avatarPending = new Set();
const bannerUrls = new Map();
const bannerPending = new Set();
const profileCache = new Map();
const profileVersionMap = new Map();
let activeProfileAccent = '#8093ff';
let activeProfileBgPrimary = '';
let activeProfileBgSecondary = '';
let activeViewedProfile = null;
let hoverProfileOpenTimer = null;
let hoverProfileCloseTimer = null;
let hoverProfilePinned = false;
let hoverProfileAnchor = null;
let hoverProfilePoint = null;
const spaceAvatarUrls = new Map();
const spaceAvatarPending = new Set();
const diagnostics = new window.NexoDiagnostics();
const candidateCounts = new WeakMap();
let toastTimer = null;
let fullscreenHideTimer = null;
let activeHomeAction = null;
let lastSharedSourceId = null;
let isSwitchingSource = false;
let settingsOpen = false;
let pendingConfirmation = null;
let lastConfirmationFocus = null;
let diagnosticAckTimer = null;
const modalStack = [];
let activeInviteContext = null;
const customSelectRefreshers = new Map();
let notificationAudioCtx = null;
let playbackAudioCtx = null;
let latestUpdateInfo = null;
let updateDownloadState = { status: 'idle', version: null, percent: 0, transferred: 0, total: 0, error: null, autoDownloadUpdates: true, canAutoInstall: false };
let checkingUpdates = false;
let spacesPresenceTimer = null;
let managedSpace = null;
const cachedSpaces = new Map();
const lastSpaceLiveCounts = new Map();
let spacesLiveInitialized = false;
let homeWorkspaceMode = 'detail';
let selectedSpaceId = null;
let spacesSearchQuery = '';
const spaceMembersCache = new Map();
let notificationsList = [];
const seenNotificationIds = new Set();
let notificationsInitialized = false;
let notificationsPopoverOpen = false;
let pendingCreateAvatarFile = null;
let pendingCreateAvatarUrl = null;
let pendingCreateInvites = [];
let videoStallTracker = { key: null, zeroTicks: 0 };
let contactsWarming = false;

function loadRecentContacts() {
  try {
    const parsed = JSON.parse(localStorage.getItem('nexoRecentContacts') || '[]');
    return Array.isArray(parsed) ? parsed.filter(item => item && typeof item.username === 'string') : [];
  } catch (_) {
    return [];
  }
}

let recentContacts = loadRecentContacts();

function recordRecentContact(contact) {
  const username = String(contact?.username || '').replace(/^@+/, '').trim().toLowerCase();
  if (!/^[a-z0-9_]{3,24}$/.test(username)) return;
  if (username === (account.user?.username || '').toLowerCase()) return;
  const displayName = String(contact?.displayName || contact?.display_name || '').trim() || username;
  const entry = {
    username,
    displayName,
    id: contact?.id || null,
    updatedAt: Date.now(),
  };
  recentContacts = [entry, ...recentContacts.filter(item => item.username !== username)].slice(0, 24);
  try { localStorage.setItem('nexoRecentContacts', JSON.stringify(recentContacts)); } catch (_) { /* ok */ }
}

function loadLastUsedSource() {
  try {
    const parsed = JSON.parse(localStorage.getItem('nexoLastSource') || 'null');
    return parsed && typeof parsed.name === 'string' && parsed.name.trim() ? parsed : null;
  } catch (_) {
    return null;
  }
}

let lastUsedSource = loadLastUsedSource();

function saveLastUsedSource(source) {
  if (!source?.id || !source?.name) return;
  lastUsedSource = {
    id: String(source.id),
    name: String(source.name).trim(),
    kind: String(source.id).startsWith('screen:') ? 'screen' : 'window',
  };
  try { localStorage.setItem('nexoLastSource', JSON.stringify(lastUsedSource)); } catch (_) { /* ok */ }
  updateLastSourceButtons();
}

function updateLastSourceButtons() {
  const hasLast = !!lastUsedSource?.name;
  const shortName = hasLast
    ? (lastUsedSource.name.length > 34 ? lastUsedSource.name.slice(0, 33) + '…' : lastUsedSource.name)
    : '';
  const menuBtn = $('share-last-source-btn');
  const menuLabel = $('share-last-source-label');
  const emptyBtn = $('share-last-empty');
  if (menuBtn && menuLabel) {
    menuBtn.classList.toggle('hidden', !hasLast);
    menuLabel.textContent = hasLast ? `Repetir: ${shortName}` : 'Repetir última tela';
    menuBtn.title = hasLast ? `Compartilhar "${lastUsedSource.name}" diretamente` : '';
  }
  if (emptyBtn) {
    emptyBtn.classList.toggle('hidden', !hasLast || !!state.watchingId);
    emptyBtn.textContent = hasLast ? `Repetir: ${shortName}` : 'Repetir última tela';
  }
}

function notifyNative({ title, body, route = null }) {
  if (!settings.nativeNotifications) return;
  if (typeof window.nexo?.showNotification !== 'function') return;
  window.nexo.showNotification({ title, body, route }).catch(() => {});
}

function collectKnownContacts(excludeHandles = []) {
  const excluded = new Set([
    (account.user?.username || '').toLowerCase(),
    ...excludeHandles.map(h => String(h || '').replace(/^@+/, '').toLowerCase()),
  ]);
  const map = new Map();
  for (const [spaceId, cached] of spaceMembersCache.entries()) {
    const spaceName = cachedSpaces.get(spaceId)?.name || 'Sala';
    for (const member of cached?.members || []) {
      const username = String(member?.username || '').toLowerCase();
      if (!username || excluded.has(username)) continue;
      if (!map.has(username)) {
        map.set(username, {
          username,
          displayName: member.display_name || member.displayName || username,
          id: member.id || null,
          tag: spaceName,
          priority: 2,
        });
      }
    }
  }
  for (const item of recentContacts) {
    const username = String(item?.username || '').toLowerCase();
    if (!username || excluded.has(username)) continue;
    if (!map.has(username)) {
      map.set(username, {
        username,
        displayName: item.displayName || username,
        id: item.id || null,
        tag: 'Recente',
        priority: 1,
      });
    } else {
      map.get(username).priority = 3;
    }
  }
  return [...map.values()].sort((a, b) => (b.priority - a.priority) || a.username.localeCompare(b.username));
}

async function warmContactsCache() {
  if (!account.token || contactsWarming) return;
  const pending = [...cachedSpaces.keys()].filter(id => !spaceMembersCache.has(id)).slice(0, 6);
  if (!pending.length) return;
  contactsWarming = true;
  try {
    await Promise.all(pending.map(async spaceId => {
      try {
        const data = await api(`/api/spaces/${spaceId}`);
        if (Array.isArray(data.members)) {
          spaceMembersCache.set(spaceId, { fetchedAt: Date.now(), members: data.members });
        }
      } catch (_) { /* ok */ }
    }));
  } finally {
    contactsWarming = false;
  }
}

function renderContactSuggestions(inputEl, listEl, { onPick, excludeHandles = [] } = {}) {
  if (!inputEl || !listEl) return;
  const raw = String(inputEl.value || '').trim();
  const query = raw.split(/[\s,;]+/).pop()?.replace(/^@+/, '').toLowerCase() || '';
  const contacts = collectKnownContacts(excludeHandles).filter(item => {
    if (!query) return true;
    return item.username.includes(query) || item.displayName.toLowerCase().includes(query);
  }).slice(0, 6);

  listEl.replaceChildren();
  if (!contacts.length) {
    listEl.classList.add('hidden');
    return;
  }
  for (const contact of contacts) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'contact-suggestion-item';
    btn.setAttribute('role', 'option');
    const avatar = document.createElement('span');
    avatar.className = 'contact-suggestion-avatar';
    avatar.setAttribute('aria-hidden', 'true');
    const photoUrl = contact.id ? avatarUrls.get(contact.id) : null;
    if (photoUrl) {
      const img = document.createElement('img');
      img.src = photoUrl;
      img.alt = '';
      avatar.append(img);
    } else {
      avatar.textContent = (contact.displayName || contact.username).trim().charAt(0).toLocaleUpperCase('pt-BR') || '@';
    }
    const meta = document.createElement('span');
    meta.className = 'contact-suggestion-meta';
    const strong = document.createElement('strong');
    strong.textContent = contact.displayName;
    const small = document.createElement('small');
    small.textContent = '@' + contact.username;
    meta.append(strong, small);
    const tag = document.createElement('span');
    tag.className = 'contact-suggestion-tag';
    tag.textContent = contact.tag;
    btn.append(avatar, meta, tag);
    btn.addEventListener('click', () => onPick?.(contact));
    listEl.append(btn);
  }
  listEl.classList.remove('hidden');
}

function playNotificationSound(kind = 'join') {
  if (!settings.notificationSounds) return false;
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (typeof AudioCtx !== 'function') return false;
  try {
    if (!notificationAudioCtx || notificationAudioCtx.state === 'closed') {
      notificationAudioCtx = new AudioCtx();
    }
    if (notificationAudioCtx.state === 'suspended') {
      notificationAudioCtx.resume().catch(() => {});
    }
    const now = notificationAudioCtx.currentTime;
    const profiles = {
      'self-join': { notes: [440, 659.25], step: 0.075, decay: 0.16, peak: 0.06, wave: 'triangle' },
      'self-leave': { notes: [523.25, 349.23], step: 0.075, decay: 0.16, peak: 0.055, wave: 'triangle' },
      join: { notes: [523.25, 659.25], step: 0.09, decay: 0.14, peak: 0.055, wave: 'sine' },
      leave: { notes: [440, 329.63], step: 0.08, decay: 0.14, peak: 0.048, wave: 'sine' },
      stream: { notes: [587.33, 880], step: 0.085, decay: 0.16, peak: 0.055, wave: 'sine' },
      'self-stream': { notes: [440, 554.37, 659.25], step: 0.065, decay: 0.18, peak: 0.048, wave: 'triangle' },
      pause: { notes: [493.88, 369.99], step: 0.07, decay: 0.13, peak: 0.045, wave: 'sine' },
      resume: { notes: [392, 523.25], step: 0.07, decay: 0.13, peak: 0.045, wave: 'sine' },
    };
    const { notes, step, decay, peak, wave } = profiles[kind] || profiles.join;
    notes.forEach((freq, index) => {
      const osc = notificationAudioCtx.createOscillator();
      const gain = notificationAudioCtx.createGain();
      const start = now + index * step;
      osc.type = wave;
      osc.frequency.setValueAtTime(freq, start);
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(peak, start + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + decay);
      osc.connect(gain);
      gain.connect(notificationAudioCtx.destination);
      osc.start(start);
      osc.stop(start + decay + 0.02);
    });
    return true;
  } catch (_) {
    return false;
  }
}

function isEditableTarget(target) {
  if (!target || target.nodeType !== 1) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return !!target.isContentEditable || !!target.closest?.('[contenteditable="true"]');
}

function activeWatchedStream() {
  if (!state.watchingId) return null;
  return state.watchingId === state.room?.participantId
    ? state.stream
    : state.remoteStreams.get(state.watchingId) || null;
}

function routeDisplayLabel(type) {
  if (type === 'relay') return 'Relay';
  if (type === 'srflx') return 'STUN';
  if (type === 'host' || type === 'prflx') return 'Direta';
  return '';
}

function renderStreamStats() {
  const chip = $('screen-stats');
  const toggleBtn = $('stats-toggle-btn');
  toggleBtn.setAttribute('aria-pressed', String(!!settings.showStreamStats));
  toggleBtn.title = settings.showStreamStats ? 'Ocultar estatísticas da transmissão (I)' : 'Estatísticas da transmissão (I)';
  const stream = activeWatchedStream();
  if (!settings.showStreamStats || !stream || state.view !== 'room') {
    chip.classList.add('hidden');
    chip.textContent = '';
    return;
  }
  const player = $('video');
  const videoTrack = typeof stream.getVideoTracks === 'function' ? stream.getVideoTracks()[0] : null;
  const trackSettings = typeof videoTrack?.getSettings === 'function' ? videoTrack.getSettings() : {};
  const width = player.videoWidth || state.liveStats?.width || trackSettings.width || 0;
  const height = player.videoHeight || state.liveStats?.height || trackSettings.height || 0;
  const fps = typeof state.liveStats?.fps === 'number'
    ? state.liveStats.fps
    : (typeof trackSettings.frameRate === 'number' ? trackSettings.frameRate : null);
  const rttMs = typeof state.liveStats?.rttMs === 'number' ? state.liveStats.rttMs : null;
  const route = routeDisplayLabel(state.liveStats?.route);
  const parts = [];
  if (width > 0 && height > 0) parts.push(`${width}×${height}`);
  if (typeof fps === 'number' && fps > 0) parts.push(`${Math.round(fps)} fps`);
  if (typeof rttMs === 'number') parts.push(`${Math.round(rttMs)} ms`);
  if (route) parts.push(route);
  chip.textContent = parts.length ? parts.join(' · ') : 'Coletando métricas...';
  chip.classList.remove('hidden');
}

function toggleStreamStats(enabled, announce = false) {
  settings.showStreamStats = !!enabled;
  persistSettings();
  $('show-stream-stats').checked = settings.showStreamStats;
  renderStreamStats();
  if (settings.showStreamStats && state.room) collectLiveStats();
  if (announce) toast(settings.showStreamStats ? 'Estatísticas no player ativadas.' : 'Estatísticas no player ocultadas.');
  revealFullscreenControls();
}

function toggleMuteWatching(announce = false) {
  if (!state.watchingId || state.watchingId === state.room?.participantId) return false;
  const nextMuted = !audioMuted(state.watchingId);
  state.audioMuted.set(state.watchingId, nextMuted);
  updateAudioControls();
  revealFullscreenControls();
  if (announce) toast(nextMuted ? 'Transmissão silenciada.' : 'Som da transmissão reativado.');
  return true;
}

function togglePeoplePanel() {
  const expanded = document.querySelector('.room-shell').classList.toggle('people-collapsed') === false;
  $('room-people-toggle').setAttribute('aria-pressed', String(expanded));
  $('room-people-toggle').title = expanded ? 'Ocultar painel lateral (P)' : 'Mostrar painel lateral (P)';
  revealFullscreenControls();
  return expanded;
}

function hasOpenModal() {
  return modalStack.length > 0 || settingsOpen ||
    !$('source-modal').classList.contains('hidden') ||
    !$('confirm-overlay').classList.contains('hidden');
}

function focusableIn(container) {
  if (!container) return [];
  return [...container.querySelectorAll(
    'button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]):not(.native-select-hidden), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
  )].filter(el => !el.closest('.hidden'));
}

function openModal(id, { focusEl = null, onClose = null } = {}) {
  const backdrop = $(id);
  if (!backdrop) return;
  closeCustomSelects();
  const existingIndex = modalStack.findIndex(item => item.id === id);
  const returnFocus = existingIndex >= 0 ? modalStack[existingIndex].returnFocus : document.activeElement;
  if (existingIndex >= 0) modalStack.splice(existingIndex, 1);
  backdrop.classList.remove('hidden');
  modalStack.push({ id, returnFocus, onClose });
  const target = focusEl || focusableIn(backdrop)[0];
  target?.focus?.();
}

function closeModal(id, { restoreFocus = true } = {}) {
  const backdrop = $(id);
  if (!backdrop) return;
  const index = modalStack.findIndex(item => item.id === id);
  const entry = index >= 0 ? modalStack.splice(index, 1)[0] : null;
  backdrop.classList.add('hidden');
  closeCustomSelects();
  entry?.onClose?.();
  if (restoreFocus && !modalStack.length) entry?.returnFocus?.focus?.();
  revealFullscreenControls();
}

function closeTopModal() {
  const top = modalStack.at(-1);
  if (!top) return false;
  const backdrop = $(top.id);
  if (backdrop?.dataset.dismiss === 'locked') return true;
  closeModal(top.id);
  return true;
}

function closeAllModals(exceptIds = []) {
  const keep = new Set(exceptIds);
  for (const item of [...modalStack].reverse()) {
    if (keep.has(item.id)) continue;
    const backdrop = $(item.id);
    if (backdrop?.dataset.dismiss === 'locked') continue;
    closeModal(item.id, { restoreFocus: false });
  }
}

function resetPasswordVisibility() {
  for (const button of document.querySelectorAll('.password-toggle')) {
    const input = $(button.dataset.passwordTarget);
    if (input) input.type = 'password';
    button.textContent = 'Mostrar';
    button.setAttribute('aria-pressed', 'false');
    button.setAttribute('aria-label', 'Mostrar senha');
  }
}

function renderCreateAvatarPreview() {
  const preview = $('spaces-create-avatar-preview');
  const clearBtn = $('spaces-create-avatar-clear');
  preview.replaceChildren();
  if (pendingCreateAvatarUrl) {
    const img = document.createElement('img');
    img.src = pendingCreateAvatarUrl;
    img.alt = '';
    preview.append(img);
    clearBtn.classList.remove('hidden');
  } else {
    const name = $('spaces-name').value.trim();
    preview.textContent = (name || 'S').charAt(0).toLocaleUpperCase('pt-BR') || 'S';
    clearBtn.classList.add('hidden');
  }
}

function clearPendingCreateAvatar() {
  pendingCreateAvatarFile = null;
  if (pendingCreateAvatarUrl) {
    try { URL.revokeObjectURL(pendingCreateAvatarUrl); } catch (_) { /* ok */ }
    pendingCreateAvatarUrl = null;
  }
  $('spaces-create-avatar-file').value = '';
  renderCreateAvatarPreview();
}

function renderCreateInviteChips() {
  const container = $('spaces-create-invite-chips');
  container.replaceChildren();
  container.classList.toggle('hidden', pendingCreateInvites.length === 0);
  for (const handle of pendingCreateInvites) {
    const chip = document.createElement('span');
    chip.className = 'invite-chip';
    const label = document.createElement('span');
    label.textContent = '@' + handle;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = '×';
    remove.setAttribute('aria-label', `Remover @${handle} da lista`);
    remove.addEventListener('click', () => {
      pendingCreateInvites = pendingCreateInvites.filter(item => item !== handle);
      renderCreateInviteChips();
    });
    chip.append(label, remove);
    container.append(chip);
  }
}

function addPendingCreateInvites(rawInput) {
  const tokens = String(rawInput || '').split(/[\s,;]+/).filter(Boolean);
  if (!tokens.length) return false;
  const selfHandle = (account.user?.username || '').toLowerCase();
  let added = 0;
  for (const token of tokens) {
    const clean = token.replace(/^@+/, '').toLowerCase();
    if (!/^[a-z0-9_]{3,24}$/.test(clean)) {
      toast(`@${clean || token} não é um usuário válido.`, true);
      continue;
    }
    if (clean === selfHandle) continue;
    if (pendingCreateInvites.includes(clean)) continue;
    if (pendingCreateInvites.length >= 9) {
      toast('Limite de 9 convidados por sala.', true);
      break;
    }
    pendingCreateInvites.push(clean);
    added++;
  }
  if (added) renderCreateInviteChips();
  return added > 0;
}

function resetSpaceCreateDraft() {
  clearPendingCreateAvatar();
  pendingCreateInvites = [];
  renderCreateInviteChips();
  $('spaces-create-invite-input').value = '';
  $('spaces-create-enter-now').checked = true;
}

function closeSpaceCreateModal(restoreFocus = true) {
  $('spaces-create-form').classList.add('hidden');
  closeModal('modal-space-create', { restoreFocus });
}

function openSpaceCreateModal() {
  closeSpaceJoinModal(false);
  closeQuickRoomModal(false);
  renderCreateAvatarPreview();
  renderCreateInviteChips();
  $('spaces-create-form').classList.remove('hidden');
  const refreshCreateSuggestions = () => renderContactSuggestions(
    $('spaces-create-invite-input'),
    $('spaces-create-suggestions'),
    {
      excludeHandles: pendingCreateInvites,
      onPick: contact => {
        if (addPendingCreateInvites('@' + contact.username)) {
          $('spaces-create-invite-input').value = '';
        }
        refreshCreateSuggestions();
        $('spaces-create-invite-input').focus();
      },
    }
  );
  refreshCreateSuggestions();
  warmContactsCache().then(() => {
    if (!$('modal-space-create').classList.contains('hidden')) refreshCreateSuggestions();
  });
  openModal('modal-space-create', {
    focusEl: $('spaces-name'),
    onClose: () => {
      $('spaces-create-form').classList.add('hidden');
      $('spaces-create-suggestions').classList.add('hidden');
    },
  });
}

function closeSpaceJoinModal(restoreFocus = true) {
  $('spaces-join-form').classList.add('hidden');
  closeModal('modal-space-join', { restoreFocus });
}

function openSpaceJoinModal() {
  closeSpaceCreateModal(false);
  closeQuickRoomModal(false);
  $('spaces-join-form').classList.remove('hidden');
  openModal('modal-space-join', {
    focusEl: $('spaces-token'),
    onClose: () => { $('spaces-join-form').classList.add('hidden'); },
  });
}

function closeQuickRoomModal(restoreFocus = true) {
  $('home-fields').classList.add('hidden');
  activeHomeAction = null;
  closeModal('modal-quick-room', { restoreFocus });
}

function closeProfileFloatMenus() {
  $('profile-avatar-menu').classList.add('hidden');
  $('profile-banner-menu').classList.add('hidden');
  $('profile-avatar-edit-trigger').setAttribute('aria-expanded', 'false');
  $('profile-banner-edit-trigger').setAttribute('aria-expanded', 'false');
}

function toggleProfileFloatMenu(which) {
  const isAvatar = which === 'avatar';
  const menu = $(isAvatar ? 'profile-avatar-menu' : 'profile-banner-menu');
  const trigger = $(isAvatar ? 'profile-avatar-edit-trigger' : 'profile-banner-edit-trigger');
  const shouldOpen = menu.classList.contains('hidden');
  closeProfileFloatMenus();
  if (shouldOpen) {
    menu.classList.remove('hidden');
    trigger.setAttribute('aria-expanded', 'true');
  }
}

function setInlineProfileEditor(field, editing) {
  const map = {
    name: { trigger: $('profile-name-trigger'), input: $('profile-display-name') },
    status: { trigger: $('profile-preview-status-bubble'), input: $('profile-custom-status') },
    bio: { trigger: $('profile-bio-trigger'), input: $('profile-bio'), counter: $('profile-bio-count') },
  };
  const entry = map[field];
  if (!entry) return;
  entry.trigger.classList.toggle('hidden', editing);
  entry.input.classList.toggle('hidden', !editing);
  if (entry.counter) entry.counter.classList.toggle('hidden', !editing);
  if (editing) {
    entry.input.focus();
    if (typeof entry.input.setSelectionRange === 'function') {
      const len = entry.input.value.length;
      entry.input.setSelectionRange(len, len);
    }
  } else {
    renderProfileEditorPreview();
  }
}

function closeAllInlineProfileEditors() {
  setInlineProfileEditor('name', false);
  setInlineProfileEditor('status', false);
  setInlineProfileEditor('bio', false);
}

function normalizeOptionalHex(value) {
  const s = String(value || '').trim().toLowerCase();
  return /^#[0-9a-f]{6}$/.test(s) ? s : '';
}

function isProfileEditorDirty() {
  if (!account.user) return false;
  const savedAccent = /^#[0-9a-fA-F]{6}$/.test(account.user.accentColor || '')
    ? account.user.accentColor
    : (accents[settings.accent] || '#8093ff');
  const savedBg1 = normalizeOptionalHex(account.user.profileBgPrimary ?? account.user.profile_bg_primary);
  const savedBg2 = savedBg1 ? (normalizeOptionalHex(account.user.profileBgSecondary ?? account.user.profile_bg_secondary) || savedBg1) : '';
  const curBg1 = normalizeOptionalHex(activeProfileBgPrimary);
  const curBg2 = curBg1 ? (normalizeOptionalHex(activeProfileBgSecondary) || curBg1) : '';
  return $('profile-display-name').value.trim() !== (account.user.displayName || '').trim() ||
    $('profile-custom-status').value.trim() !== (account.user.customStatus || '').trim() ||
    $('profile-bio').value.trim() !== (account.user.bio || '').trim() ||
    activeProfileAccent.toLowerCase() !== savedAccent.toLowerCase() ||
    curBg1 !== savedBg1 || curBg2 !== savedBg2;
}

function resetProfileEditorFields() {
  if (!account.user) return;
  $('profile-display-name').value = account.user.displayName || '';
  $('profile-custom-status').value = account.user.customStatus || '';
  $('profile-bio').value = account.user.bio || '';
  activeProfileAccent = /^#[0-9a-fA-F]{6}$/.test(account.user.accentColor || '')
    ? account.user.accentColor
    : (accents[settings.accent] || '#8093ff');
  activeProfileBgPrimary = normalizeOptionalHex(account.user.profileBgPrimary ?? account.user.profile_bg_primary);
  activeProfileBgSecondary = activeProfileBgPrimary
    ? (normalizeOptionalHex(account.user.profileBgSecondary ?? account.user.profile_bg_secondary) || activeProfileBgPrimary)
    : '';
  closeAllInlineProfileEditors();
  renderProfileEditorPreview();
}

function openProfileModal() {
  closeProfileFloatMenus();
  closeUserProfileHoverImmediate();
  if (account.user) {
    resetProfileEditorFields();
    if (account.user.hasBanner && !bannerUrls.has(account.user.id)) loadBanner(account.user.id);
  }
  showProfileAvatar();
  renderProfileEditorPreview();
  openModal('modal-profile', {
    focusEl: $('profile-name-trigger'),
    onClose: () => {
      closeProfileFloatMenus();
      closeAllInlineProfileEditors();
    },
  });
}

function openDiagnosticsModal() {
  renderDiagnostics();
  renderRecentEvents();
  refreshPeerStats().catch(() => {});
  openModal('modal-diagnostics');
}

const WHATS_NEW_STORAGE_KEY = 'nexoLastSeenRelease';
const WHATS_NEW_RELEASES = [
  {
    version: '1.0.0',
    slides: [
      {
        tag: 'MINI-PLAYER FLUTUANTE',
        title: 'Continue assistindo ao sair da sala',
        desc: 'Voltou para a Home para ver suas salas ou convidar alguém? A transmissão vira uma miniatura flutuante arrastável no canto da tela — sem desconectar, sem eco e com 1 clique para voltar.',
        tip: 'Arraste para qualquer canto da tela ou clique para retornar à sala.',
        mediaType: 'gif',
        mediaBadge: 'GIF',
        src: '../assets/whats-new/mini-player.gif',
        alt: 'Animação do Mini-Player flutuante arrastável na Home do Nexo Screen',
      },
      {
        tag: 'PICTURE-IN-PICTURE',
        title: 'Janela flutuante por cima de tudo no Windows',
        desc: 'Clique no botão Picture-in-Picture (na sala ou nos controles do Mini-Player) para destacar a live em uma janela nativa sempre no topo enquanto você navega ou abre outros programas.',
        tip: 'Funciona por cima de navegadores, chats e jogos em modo janela sem borda.',
        mediaType: 'gif',
        mediaBadge: 'GIF',
        src: '../assets/whats-new/pip-mode.gif',
        alt: 'Animação do modo Picture-in-Picture nativo flutuando sobre outros programas no Windows',
      },
      {
        tag: 'ATALHO INTELIGENTE',
        title: 'Ctrl + Shift + F10 adapta-se à sua tela',
        desc: 'Dentro de um jogo ou vídeo em tela cheia, o atalho compartilha automaticamente só aquela janela com áudio isolado. Em modo janela, compartilha o monitor inteiro na hora — e apertar de novo encerra.',
        tip: 'Dica extra: dentro do Nexo, Ctrl Esq + Ctrl Dir também compartilha a tela inteira.',
        mediaType: 'gif',
        mediaBadge: 'GIF',
        src: '../assets/whats-new/smart-shortcut.gif',
        alt: 'Animação do atalho inteligente Ctrl + Shift + F10 alternando entre jogo em tela cheia e monitor inteiro',
      },
      {
        tag: 'SALAS & SELF-HOSTING',
        title: 'Membros ONLINE/OFFLINE e servidor configurável',
        desc: 'Veja rapidamente quem está ao vivo ou na sala separado de quem está offline no estilo Discord, com suporte a servidor próprio via config.json ou variável NEXO_SERVER_URL.',
        tip: 'Você pode rever esta tela quando quiser clicando na versão no canto da janela.',
        mediaType: 'image',
        mediaBadge: 'FOTO',
        src: '../assets/whats-new/rooms-online.png',
        alt: 'Prévia da lista de membros ONLINE e OFFLINE e novos recursos visuais do Nexo Screen',
      },
    ],
  },
];

const whatsNewState = { release: null, index: 0, switchTimer: null };

function getWhatsNewRelease(version) {
  const key = String(version || '').trim();
  if (!key) return null;
  return WHATS_NEW_RELEASES.find(item => item.version === key) || null;
}

function getLatestWhatsNewRelease() {
  return WHATS_NEW_RELEASES[0] || null;
}

function markWhatsNewSeen(version) {
  const key = String(version || '').trim();
  if (!key) return;
  try { localStorage.setItem(WHATS_NEW_STORAGE_KEY, key); } catch (_) {}
}

function hasSeenWhatsNew(version) {
  const key = String(version || '').trim();
  if (!key) return true;
  try { return localStorage.getItem(WHATS_NEW_STORAGE_KEY) === key; } catch (_) { return false; }
}

function renderWhatsNewSlide(index, { animate = true } = {}) {
  const release = whatsNewState.release;
  if (!release || !release.slides?.length) return;
  const total = release.slides.length;
  const safeIndex = Math.max(0, Math.min(index, total - 1));
  whatsNewState.index = safeIndex;
  const slide = release.slides[safeIndex];

  $('whats-new-version-badge').textContent = `v${release.version}`;
  $('whats-new-counter').textContent = `${safeIndex + 1} / ${total}`;
  $('whats-new-tag').textContent = slide.tag || 'NOVIDADE';
  $('whats-new-title').textContent = slide.title || 'Novidades da atualização';
  $('whats-new-desc').textContent = slide.desc || '';

  const tipEl = $('whats-new-tip');
  if (slide.tip) {
    tipEl.textContent = slide.tip;
    tipEl.classList.remove('hidden');
  } else {
    tipEl.textContent = '';
    tipEl.classList.add('hidden');
  }

  const mediaWrap = $('whats-new-media');
  const img = $('whats-new-image');
  const badge = $('whats-new-media-badge');
  badge.textContent = slide.mediaBadge || (slide.mediaType === 'gif' ? 'GIF' : 'FOTO');
  const applyMedia = () => {
    img.src = slide.src || '';
    img.alt = slide.alt || slide.title || '';
    mediaWrap.classList.remove('is-switching');
  };
  if (whatsNewState.switchTimer) {
    clearTimeout(whatsNewState.switchTimer);
    whatsNewState.switchTimer = null;
  }
  if (animate && img.getAttribute('src')) {
    mediaWrap.classList.add('is-switching');
    whatsNewState.switchTimer = setTimeout(applyMedia, 90);
  } else {
    applyMedia();
  }

  const dots = $('whats-new-dots');
  dots.replaceChildren();
  release.slides.forEach((item, idx) => {
    const dot = document.createElement('button');
    dot.type = 'button';
    dot.className = 'whats-new-dot' + (idx === safeIndex ? ' is-active' : '');
    dot.setAttribute('role', 'tab');
    dot.setAttribute('aria-selected', String(idx === safeIndex));
    dot.setAttribute('aria-label', `Novidade ${idx + 1}: ${item.title}`);
    dot.addEventListener('click', () => renderWhatsNewSlide(idx));
    dots.append(dot);
  });

  const prevBtn = $('whats-new-prev');
  const nextBtn = $('whats-new-next');
  prevBtn.disabled = safeIndex === 0;
  prevBtn.classList.toggle('hidden', safeIndex === 0);
  nextBtn.textContent = safeIndex >= total - 1 ? 'Começar a usar' : 'Próximo';
}

function stepWhatsNewSlide(delta) {
  if (!whatsNewState.release) return;
  const nextIndex = whatsNewState.index + delta;
  if (nextIndex < 0) return;
  if (nextIndex >= whatsNewState.release.slides.length) {
    closeModal('modal-whats-new');
    return;
  }
  renderWhatsNewSlide(nextIndex);
}

function openWhatsNewModal(release = null, { markSeenVersion = '' } = {}) {
  const target = release || getWhatsNewRelease(appVersionCache) || getLatestWhatsNewRelease();
  if (!target || !target.slides?.length) return false;
  whatsNewState.release = target;
  whatsNewState.index = 0;
  if (markSeenVersion) markWhatsNewSeen(markSeenVersion);
  renderWhatsNewSlide(0, { animate: false });
  openModal('modal-whats-new', {
    focusEl: $('whats-new-next'),
    onClose: () => {
      if (whatsNewState.switchTimer) {
        clearTimeout(whatsNewState.switchTimer);
        whatsNewState.switchTimer = null;
      }
      if (markSeenVersion) markWhatsNewSeen(markSeenVersion);
    },
  });
  return true;
}

function maybeShowWhatsNewOnFirstLaunch(version = appVersionCache) {
  const key = String(version || '').trim();
  if (!key || state.view !== 'home' || hasOpenModal()) return false;
  const release = getWhatsNewRelease(key);
  if (!release || hasSeenWhatsNew(key)) return false;
  return openWhatsNewModal(release, { markSeenVersion: key });
}

function openChangelogModal() {
  renderChangelog();
  openModal('modal-changelog');
}

function closeShareMenuModal(restoreFocus = true) {
  $('titlebar-share').setAttribute('aria-expanded', 'false');
  closeModal('share-menu', { restoreFocus });
}

function openShareMenuModal() {
  updateLastSourceButtons();
  $('share-menu-badge').classList.toggle('nx-modal-badge--live', !!state.stream);
  $('share-menu-subtitle').textContent = state.stream
    ? 'Você está ao vivo. Ajuste a taxa de bits, troque a janela ou encerre quando quiser.'
    : 'Ajuste qualidade e taxa de bits ou selecione a tela para começar.';
  $('titlebar-share').setAttribute('aria-expanded', 'true');
  openModal('share-menu', {
    focusEl: $('change-source-btn'),
    onClose: () => { $('titlebar-share').setAttribute('aria-expanded', 'false'); },
  });
}

function setInviteStatus(text, copied = false) {
  const status = $('invite-modal-status');
  status.textContent = text;
  status.classList.toggle('is-copied', copied);
}

async function copyActiveInvite() {
  if (!activeInviteContext?.code) return;
  try {
    await window.nexo.copy(activeInviteContext.code);
    setInviteStatus('Copiado para a área de transferência', true);
    toast(activeInviteContext.kind === 'space'
      ? 'Convite permanente copiado. Envie a quem vai participar.'
      : 'Código copiado.');
  } catch (_) {
    toast('Não foi possível copiar o convite.', true);
  }
}

async function openRoomInviteModal({ autoCopy = true } = {}) {
  if (!state.room?.inviteCode) return;
  activeInviteContext = { kind: 'room', code: state.room.inviteCode };
  $('invite-direct-section').classList.add('hidden');
  $('invite-modal-title').textContent = 'Código da sala rápida';
  $('invite-modal-subtitle').textContent = 'Envie este código de 4 dígitos para seus amigos entrarem.';
  $('invite-modal-code').textContent = state.room.inviteCode;
  $('invite-modal-code').classList.remove('nx-invite-code-display--token');
  $('invite-modal-note').textContent = 'O código expira automaticamente quando a sala rápida for encerrada.';
  $('invite-modal-regenerate').classList.add('hidden');
  $('invite-modal-copy').disabled = false;
  $('invite-modal-copy').textContent = 'Copiar código';
  setInviteStatus('Pronto para compartilhar', false);
  openModal('modal-invite', { focusEl: $('invite-modal-copy') });
  if (autoCopy) await copyActiveInvite();
}

function refreshInviteDirectSuggestions() {
  if (activeInviteContext?.kind !== 'space') {
    $('invite-direct-suggestions').classList.add('hidden');
    return;
  }
  const existingMembers = (spaceMembersCache.get(activeInviteContext.spaceId)?.members || [])
    .map(m => m.username)
    .filter(Boolean);
  renderContactSuggestions(
    $('invite-direct-username'),
    $('invite-direct-suggestions'),
    {
      excludeHandles: existingMembers,
      onPick: contact => {
        $('invite-direct-username').value = '@' + contact.username;
        $('invite-direct-suggestions').classList.add('hidden');
        $('invite-direct-username').focus();
      },
    }
  );
}

function openSpaceInviteModal(space) {
  activeInviteContext = { kind: 'space', spaceId: space.id, spaceName: space.name, code: null };
  $('invite-direct-section').classList.remove('hidden');
  $('invite-direct-username').value = '';
  $('invite-direct-feedback').textContent = 'O convite aparece na aba Notificações do jogador.';
  $('invite-modal-title').textContent = `Convidar para ${space.name}`;
  $('invite-modal-subtitle').textContent = 'Convide direto pelo @usuário ou gere um código permanente.';
  $('invite-modal-code').textContent = 'Nenhum novo código gerado ainda';
  $('invite-modal-code').classList.add('nx-invite-code-display--token');
  $('invite-modal-note').textContent = 'Ao gerar um novo código, o anterior é revogado por segurança. Quem já entrou continua membro.';
  $('invite-modal-regenerate').classList.remove('hidden');
  $('invite-modal-regenerate').textContent = 'Gerar novo convite';
  $('invite-modal-copy').disabled = true;
  $('invite-modal-copy').textContent = 'Copiar convite';
  setInviteStatus('Aguardando geração', false);
  refreshInviteDirectSuggestions();
  warmContactsCache().then(() => {
    if (!$('modal-invite').classList.contains('hidden')) refreshInviteDirectSuggestions();
  });
  openModal('modal-invite', {
    focusEl: $('invite-direct-username'),
    onClose: () => { $('invite-direct-suggestions').classList.add('hidden'); },
  });
}

async function sendDirectSpaceInvite(event) {
  event.preventDefault();
  if (activeInviteContext?.kind !== 'space') return;
  const raw = $('invite-direct-username').value.trim();
  const clean = raw.replace(/^@+/, '').toLowerCase();
  if (!/^[a-z0-9_]{3,24}$/.test(clean)) {
    $('invite-direct-feedback').textContent = 'Informe um @usuário válido (3 a 24 caracteres).';
    return toast('Informe um @usuário válido.', true);
  }
  const submitBtn = $('invite-direct-submit');
  submitBtn.disabled = true;
  try {
    const result = await api(`/api/spaces/${activeInviteContext.spaceId}/invite-user`, {
      method: 'POST',
      body: { username: clean },
    });
    const invitee = result.invite?.invitee || result.invitee || null;
    const handle = invitee?.username || clean;
    recordRecentContact({ username: handle, displayName: invitee?.displayName || handle, id: invitee?.id });
    if (result.alreadyPending) {
      $('invite-direct-feedback').textContent = `Já existe um convite pendente para @${handle}.`;
      toast(`Convite já enviado para @${handle}.`);
    } else {
      $('invite-direct-feedback').textContent = `Convite enviado para @${handle}! Ele verá na aba Notificações.`;
      toast(`Convite enviado para @${handle}!`);
    }
    $('invite-direct-username').value = '';
    refreshInviteDirectSuggestions();
  } catch (error) {
    $('invite-direct-feedback').textContent = error.message;
    toast(error.message, true);
  } finally {
    submitBtn.disabled = false;
  }
}

async function generateSpaceInvite() {
  if (activeInviteContext?.kind !== 'space') return;
  const button = $('invite-modal-regenerate');
  button.disabled = true;
  try {
    const value = await api(`/api/spaces/${activeInviteContext.spaceId}/invite`, { method: 'POST', body: {} });
    activeInviteContext.code = value.inviteToken;
    $('invite-modal-code').textContent = value.inviteToken;
    $('invite-modal-code').classList.add('nx-invite-code-display--token');
    $('invite-modal-copy').disabled = false;
    button.textContent = 'Gerar outro código';
    await copyActiveInvite();
  } catch (error) {
    toast('Erro no convite: ' + error.message, true);
  } finally {
    button.disabled = false;
  }
}

function finishConfirmation(accepted) {
  if (!pendingConfirmation) return;
  const resolve = pendingConfirmation;
  pendingConfirmation = null;
  $('confirm-overlay').classList.add('hidden');
  lastConfirmationFocus?.focus?.();
  lastConfirmationFocus = null;
  resolve(accepted);
}

function confirmAction({ title, message, action = 'Confirmar' }) {
  if (pendingConfirmation) finishConfirmation(false);
  lastConfirmationFocus = document.activeElement;
  $('confirm-title').textContent = title;
  $('confirm-message').textContent = message;
  $('confirm-yes').textContent = action;
  $('confirm-overlay').classList.remove('hidden');
  $('confirm-cancel').focus();
  return new Promise(resolve => { pendingConfirmation = resolve; });
}

// Substitui menus nativos do Windows por opcoes que acompanham o tema ativo.
function enhanceSelects() {
  for (const select of document.querySelectorAll('select')) {
    if (select.closest('.custom-select')) continue;
    const wrapper = document.createElement('div'); wrapper.className = 'custom-select';
    select.before(wrapper); wrapper.append(select);
    select.classList.add('native-select-hidden'); select.tabIndex = -1;
    select.setAttribute('aria-hidden', 'true');
    const trigger = document.createElement('button'); trigger.type = 'button';
    trigger.className = 'custom-select-trigger'; trigger.setAttribute('aria-haspopup', 'listbox');
    trigger.setAttribute('aria-expanded', 'false');
    trigger.setAttribute('aria-label', document.querySelector(`label[for="${select.id}"]`)?.textContent || 'Selecionar opção');
    const value = document.createElement('span'); value.className = 'custom-select-value';
    const chevron = document.createElement('span'); chevron.className = 'custom-select-chevron';
    chevron.textContent = '⌄'; chevron.setAttribute('aria-hidden', 'true');
    trigger.append(value, chevron);
    const menu = document.createElement('div'); menu.className = 'custom-select-menu hidden';
    menu.id = `${select.id}-options`; menu.setAttribute('role', 'listbox');
    trigger.setAttribute('aria-controls', menu.id);
    for (const option of select.options) {
      const button = document.createElement('button'); button.type = 'button';
      button.className = 'custom-select-option'; button.setAttribute('role', 'option');
      button.dataset.value = option.value; button.textContent = option.textContent;
      button.addEventListener('click', () => {
        select.value = option.value;
        select.dispatchEvent(new Event('change', { bubbles: true }));
        closeCustomSelects(); trigger.focus();
      });
      menu.append(button);
    }
    wrapper.append(trigger, menu);
    const refresh = () => {
      const selected = select.selectedOptions[0];
      value.textContent = selected?.textContent || '';
      menu.querySelectorAll('.custom-select-option').forEach(button => {
        const chosen = selected?.value === button.dataset.value;
        button.setAttribute('aria-selected', String(chosen));
        let mark = button.querySelector('.selection-mark');
        if (chosen && !mark) {
          mark = document.createElement('span'); mark.className = 'selection-mark'; mark.textContent = '✓';
          mark.setAttribute('aria-hidden', 'true'); button.append(mark);
        } else if (!chosen) mark?.remove();
      });
    };
    select.addEventListener('change', refresh);
    customSelectRefreshers.set(select.id, refresh);
    const open = () => {
      closeCustomSelects(); wrapper.classList.add('open'); menu.classList.remove('hidden');
      trigger.setAttribute('aria-expanded', 'true');
    };
    trigger.addEventListener('click', () => wrapper.classList.contains('open') ? closeCustomSelects() : open());
    const options = [...menu.querySelectorAll('.custom-select-option')];
    trigger.addEventListener('keydown', event => {
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter', ' '].includes(event.key)) return;
      event.preventDefault(); open();
      const selectedIndex = Math.max(0, options.findIndex(b => b.dataset.value === select.value));
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1 :
        event.key === 'ArrowUp' ? Math.max(0, selectedIndex - 1) :
        event.key === 'ArrowDown' ? Math.min(options.length - 1, selectedIndex + 1) : selectedIndex;
      options[next]?.focus();
    });
    menu.addEventListener('keydown', event => {
      const index = options.indexOf(document.activeElement);
      if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
        event.preventDefault(); const next = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1 :
          Math.max(0, Math.min(options.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)));
        options[next]?.focus();
      } else if (event.key === 'Escape') { event.preventDefault(); closeCustomSelects(); trigger.focus(); }
    });
    refresh();
  }
  document.addEventListener('click', event => {
    if (!event.target.closest('.custom-select')) closeCustomSelects();
  });
}

function closeCustomSelects() {
  for (const wrapper of document.querySelectorAll('.custom-select.open')) {
    wrapper.classList.remove('open');
    wrapper.querySelector('.custom-select-menu').classList.add('hidden');
    wrapper.querySelector('.custom-select-trigger').setAttribute('aria-expanded', 'false');
  }
}

function syncCustomSelects() {
  for (const refresh of customSelectRefreshers.values()) refresh();
}

function persistSettings() { localStorage.setItem('nexoSettings', JSON.stringify(settings)); }
function audioLevel(id) { return state.audioLevels.get(id) ?? settings.playbackVolume; }
function audioMuted(id) { return state.audioMuted.get(id) ?? !!settings.playbackMuted; }

function releaseAudioBooster(id) {
  const booster = state.audioBoosters.get(id);
  if (!booster) return;
  try { booster.source.disconnect(); } catch (_) { /* ok */ }
  try { booster.gain.disconnect(); } catch (_) { /* ok */ }
  try { booster.limiter?.disconnect(); } catch (_) { /* ok */ }
  state.audioBoosters.delete(id);
}

function ensureAudioBooster(id, stream) {
  const existing = state.audioBoosters.get(id);
  if (existing && existing.stream === stream) return existing;
  if (existing) releaseAudioBooster(id);
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (typeof AudioCtx !== 'function') return null;
  try {
    if (!playbackAudioCtx || playbackAudioCtx.state === 'closed') {
      playbackAudioCtx = new AudioCtx();
    }
    if (typeof playbackAudioCtx.createMediaStreamSource !== 'function' || typeof playbackAudioCtx.createGain !== 'function') {
      return null;
    }
    if (playbackAudioCtx.state === 'suspended') {
      playbackAudioCtx.resume().catch(() => {});
    }
    const source = playbackAudioCtx.createMediaStreamSource(stream);
    const gain = playbackAudioCtx.createGain();
    let limiter = null;
    if (typeof playbackAudioCtx.createDynamicsCompressor === 'function') {
      limiter = playbackAudioCtx.createDynamicsCompressor();
      limiter.threshold.value = -3;
      limiter.knee.value = 6;
      limiter.ratio.value = 12;
      limiter.attack.value = 0.003;
      limiter.release.value = 0.15;
      source.connect(gain);
      gain.connect(limiter);
      limiter.connect(playbackAudioCtx.destination);
    } else {
      source.connect(gain);
      gain.connect(playbackAudioCtx.destination);
    }
    const booster = { stream, source, gain, limiter };
    state.audioBoosters.set(id, booster);
    return booster;
  } catch (_) {
    return null;
  }
}

function clearRemoteAudio() {
  for (const id of [...state.audioBoosters.keys()]) releaseAudioBooster(id);
  for (const element of state.audioPlayers.values()) { element.pause(); element.srcObject = null; element.remove(); }
  state.audioPlayers.clear(); state.audioLevels.clear(); state.audioMuted.clear();
}

function syncRemoteAudio() {
  for (const [id, stream] of state.remoteStreams) {
    if (!state.audioPlayers.has(id)) {
      const element = document.createElement('audio');
      element.autoplay = true; element.style.display = 'none';
      element.dataset.participantId = id; document.body.append(element);
      state.audioPlayers.set(id, element);
    }
    const element = state.audioPlayers.get(id);
    if (element.srcObject !== stream) {
      releaseAudioBooster(id);
      element.srcObject = stream;
      element.play().catch(() => {});
    }
  }
  for (const [id, element] of state.audioPlayers) {
    if (!state.remoteStreams.has(id)) {
      releaseAudioBooster(id);
      element.pause(); element.srcObject = null; element.remove(); state.audioPlayers.delete(id);
      state.audioLevels.delete(id); state.audioMuted.delete(id);
    }
  }
  for (const [id, element] of state.audioPlayers) {
    const level = Math.max(0, Math.min(200, Number(audioLevel(id)) || 0));
    const muted = state.muteIncomingWhileSharingScreen || audioMuted(id) ||
      (!settings.mixAllAudio && state.watchingId !== id);
    const stream = state.remoteStreams.get(id);
    let booster = state.audioBoosters.get(id) || null;
    if (!booster && level > 100 && stream) {
      booster = ensureAudioBooster(id, stream);
    }
    if (booster) {
      // Mantém o <audio> mudo como âncora de decodificação WebRTC e amplifica via GainNode (até 2.0x).
      element.muted = true;
      element.volume = 1;
      booster.gain.gain.value = muted ? 0 : level / 100;
      if (!muted && playbackAudioCtx?.state === 'suspended') {
        playbackAudioCtx.resume().catch(() => {});
      }
    } else {
      element.volume = Math.min(1, level / 100);
      element.muted = muted;
    }
  }
}

function currentBitrate() {
  const scale = settings.quality.startsWith('1440')
    ? '1440'
    : (settings.quality.startsWith('1080') ? '1080' : '720');
  const table = {
    low: { '720': 2_000_000, '1080': 4_000_000, '1440': 6_500_000 },
    medium: { '720': 4_500_000, '1080': 8_000_000, '1440': 11_000_000 },
    high: { '720': 7_000_000, '1080': 12_000_000, '1440': 16_000_000 },
    ultra: { '720': 10_000_000, '1080': 16_000_000, '1440': 22_000_000 },
  };
  return (table[settings.bitrate] || table.medium)[scale];
}

function applyPreferredVideoCodec(transceiver) {
  if (!transceiver || typeof transceiver.setCodecPreferences !== 'function') return;
  if (!settings.videoCodec || settings.videoCodec === 'auto') return;
  try {
    const capabilities = typeof RTCRtpSender !== 'undefined' ? RTCRtpSender.getCapabilities?.('video') : null;
    const codecs = capabilities?.codecs;
    if (!Array.isArray(codecs) || !codecs.length) return;
    const wanted = `video/${settings.videoCodec.toLowerCase()}`;
    const preferred = codecs.filter(c => String(c.mimeType || '').toLowerCase() === wanted);
    if (!preferred.length) return;
    const rest = codecs.filter(c => String(c.mimeType || '').toLowerCase() !== wanted);
    transceiver.setCodecPreferences([...preferred, ...rest]);
  } catch (_) { /* navegador ou driver ignora preferência de codec */ }
}

function updateAudioControls() {
  const self = state.watchingId === state.room?.participantId;
  const incoming = !self && !!state.remoteStreams.get(state.watchingId);
  $('player-audio').classList.toggle('hidden', !incoming);
  const locked = !!state.muteIncomingWhileSharingScreen;
  const muted = !incoming || audioMuted(state.watchingId) || locked;
  const volumeButton = $('mute-btn');
  $('mute-btn').disabled = locked;
  $('mute-btn').setAttribute('aria-label', muted ? 'Ativar som da transmissão' : 'Silenciar transmissão');
  $('mute-btn').title = locked ? 'Som desativado para evitar eco' : (muted ? 'Ativar som' : 'Silenciar');
  volumeButton.classList.toggle('is-muted', muted);
  volumeButton.classList.toggle('is-low', !muted && audioLevel(state.watchingId) < 50);
  volumeButton.setAttribute('aria-pressed', String(muted));
  $('volume-input').disabled = locked;
  const percent = muted ? 0 : Math.max(0, Math.min(200, Math.round(audioLevel(state.watchingId))));
  $('volume-input').value = String(percent);
  $('volume-input').style.setProperty('--volume-fill', (percent / 2) + '%');
  $('volume-value').textContent = percent + '%';
  $('player-audio').classList.toggle('is-boosted', !muted && percent > 100);
  $('video').muted = true; // os streams remotos têm players de áudio individuais
  const activeStreams = [...state.participants.values()].filter(p => p.live).length;
  $('all-audio-btn').classList.toggle('hidden', activeStreams < 2);
  $('all-audio-btn').textContent = settings.mixAllAudio ? '♫ Ouvir todas' : '♫ Só principal';
  $('all-audio-btn').setAttribute('aria-pressed', String(settings.mixAllAudio));
  $('mix-all-audio').checked = settings.mixAllAudio;
  syncRemoteAudio();
  syncMiniPlayerAudioUi();
}

function fullscreenActive() {
  return !!document.fullscreenElement || document.body.classList.contains('native-fullscreen');
}

function revealFullscreenControls() {
  clearTimeout(fullscreenHideTimer);
  $('screen-container').classList.remove('controls-idle');
  fullscreenHideTimer = setTimeout(function hideWhenIdle() {
    if (hasOpenModal()) return;
    if ($('player-controls').matches(':hover') || $('fullscreen-stream-list').matches(':hover')) {
      fullscreenHideTimer = setTimeout(hideWhenIdle, 1000);
    } else $('screen-container').classList.add('controls-idle');
  }, 2700);
}

function syncFullscreenControls() {
  const full = fullscreenActive();
  $('fullscreen-stream-list').classList.toggle('hidden', !full);
  $('fullscreen-btn').title = full ? 'Sair da tela cheia' : 'Abrir tela cheia';
  $('fullscreen-btn').setAttribute('aria-label', $('fullscreen-btn').title);
  revealFullscreenControls();
}

function toast(message, error = false) {
  const el = $('toast');
  el.textContent = message;
  el.className = 'toast' + (error ? ' error' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 6500);
}

// Combina ICE da Discloud (incluindo um eventual TURN futuro) com STUN públicos.
// Não incorpora credenciais novas nem altera a URL fixa da API.
function combineIceServers(configured) {
  const result = [], seen = new Set();
  for (const item of [...(Array.isArray(configured) ? configured : []), ...FALLBACK_STUN]) {
    if (!item || !item.urls) continue;
    const urls = (Array.isArray(item.urls) ? item.urls : [item.urls])
      .filter(url => typeof url === 'string' && /^(?:stun|stuns|turn|turns):[^\s]+$/i.test(url));
    const unique = urls.filter(url => { if (seen.has(url)) return false; seen.add(url); return true; });
    if (unique.length) result.push({ ...item, urls: unique.length === 1 ? unique[0] : unique });
    if (result.length >= 8) break;
  }
  return result;
}

function logDiagnostic(event, fields = {}) {
  diagnostics.add(event, fields);
  const view = $('diagnostic-events');
  if (view && $('network-diagnostics')?.open) renderRecentEvents();
}

function renderRecentEvents() {
  const view = $('diagnostic-events');
  if (!view) return;
  view.textContent = diagnostics.entries.slice(-12).reverse().map(entry => {
    const at = entry.at.slice(11, 19);
    const fields = Object.entries(entry).filter(([key]) => key !== 'at' && key !== 'event')
      .map(([key, value]) => `${key}:${value}`).join(' ');
    return `${at} ${entry.event}${fields ? ' · ' + fields : ''}`;
  }).join('\n') || 'Aguardando eventos...';
}

function candidateType(candidate) {
  const type = candidate?.type || /\btyp\s+(host|srflx|prflx|relay)\b/i.exec(candidate?.candidate || '')?.[1];
  return ['host', 'srflx', 'prflx', 'relay'].includes(type) ? type : 'unknown';
}

function peerSnapshot() {
  return [...state.peerDiagnostics.entries()].map(([key, item]) => {
    const [direction, id] = key.split(':');
    return {
      peer: diagnostics.peer(id), direction: direction === 'out' ? 'out' : 'in',
      state: item.state || 'unknown', ice: item.ice || 'unknown',
      attempts: item.attempts || 0,
      offer: state.peers.get(key)?.nexoOfferId || 'none',
      local: item.local || {}, remote: item.remote || {},
      route: item.route || null, metrics: item.metrics || null,
    };
  });
}

function diagnosticReport() { return diagnostics.snapshot(peerSnapshot()); }

function diagnosticSummary() {
  const report = diagnosticReport();
  const lines = [`Nexo Screen v${report.version} — diagnóstico`,
    `Registrado: ${report.exportedAt}`, `Servidor: ${state.connected ? 'conectado' : 'desconectado'}`,
    'Privacidade: sem IPs, nomes, códigos, credenciais ou conteúdo de mídia.', ''];
  for (const peer of report.peers) {
    const route = peer.route ? ` · rota ${peer.route.localType || '?'} / ${peer.route.remoteType || '?'} (${peer.route.transport || '?'})` : '';
    const metrics = peer.metrics ? ` · RTT ${peer.metrics.rttMs ?? '?'}ms · fps ${peer.metrics.fps ?? '?'}` : '';
    lines.push(`${peer.peer} ${peer.direction === 'out' ? 'envio' : 'recepção'}: ${peer.state}, ICE ${peer.ice}, tentativas ${peer.attempts}, rodada ${peer.offer}${route}${metrics}`);
  }
  if (!report.peers.length) lines.push('Nenhum peer ativo.');
  lines.push('', 'Últimos eventos:', ...report.entries.slice(-70).map(item => JSON.stringify(item)));
  return lines.join('\n');
}

async function refreshPeerStats() {
  for (const [key, pc] of state.peers) {
    if (typeof pc.getStats !== 'function') continue;
    try {
      const stats = await pc.getStats();
      if (state.peers.get(key) !== pc) continue;
      let pair = null, transport = null;
      const metrics = { bytesSent: 0, bytesReceived: 0, packetsLost: 0 };
      stats.forEach(item => {
        if (item.type === 'transport' && item.selectedCandidatePairId) transport = item;
        if (item.type === 'candidate-pair' && item.state === 'succeeded' && item.nominated) pair = item;
        if (['inbound-rtp', 'outbound-rtp'].includes(item.type)) {
          metrics.bytesSent += Number(item.bytesSent) || 0;
          metrics.bytesReceived += Number(item.bytesReceived) || 0;
          metrics.packetsLost += Math.max(0, Number(item.packetsLost) || 0);
          if (item.kind === 'video' && Number.isFinite(item.framesPerSecond)) metrics.fps = Math.round(item.framesPerSecond);
        }
      });
      if (transport?.selectedCandidatePairId) pair = stats.get(transport.selectedCandidatePairId) || pair;
      if (pair && typeof pair.currentRoundTripTime === 'number') metrics.rttMs = Math.round(pair.currentRoundTripTime * 1000);
      const local = pair ? stats.get(pair.localCandidateId) : null;
      const remote = pair ? stats.get(pair.remoteCandidateId) : null;
      const safeType = item => ['host', 'srflx', 'prflx', 'relay'].includes(item?.candidateType) ? item.candidateType : 'unknown';
      const route = pair ? { localType: safeType(local), remoteType: safeType(remote),
        transport: ['udp', 'tcp'].includes(local?.protocol) ? local.protocol : 'unknown' } : null;
      const previous = state.peerDiagnostics.get(key) || {};
      if (JSON.stringify(route) !== JSON.stringify(previous.route) && route)
        logDiagnostic('ice-route', { peer: diagnostics.peer(key.split(':')[1]),
          direction: key.split(':')[0], offer: pc.nexoOfferId, ...route });
      state.peerDiagnostics.set(key, { ...previous, route, metrics });
    } catch (_) { /* peer foi encerrado durante a amostragem */ }
  }
  if ($('network-diagnostics')?.open) renderDiagnostics();
}

function updatePeerDiagnostic(key, stateName, extra = {}) {
  const previous = state.peerDiagnostics.get(key) || {};
  state.peerDiagnostics.set(key, { ...previous, ...extra, state: stateName });
  if (previous.state !== stateName || (extra.ice && previous.ice !== extra.ice))
    logDiagnostic('peer-status', { peer: diagnostics.peer(key.split(':')[1]), direction: key.split(':')[0],
      state: stateName === 'Conectado' ? 'connected' : stateName === 'Sem rota' ? 'unreachable' :
        stateName === 'Instável' ? 'disconnected' : stateName === 'Reconectando' ? 'retrying' : 'negotiating',
      ice: extra.ice || previous.ice || 'unknown', attempt: extra.attempts || 0 });
  renderDiagnostics();
}

function renderDiagnostics() {
  const list = $('diagnostics-list');
  if (!list) return;
  list.replaceChildren();
  const lines = [];
  for (const [key, item] of state.peerDiagnostics) {
    const [direction, id] = key.split(':');
    const participant = state.participants.get(id);
    if (!participant) continue;
    const label = `${direction === 'out' ? 'Enviando para' : 'Recebendo de'} ${participant.name}`;
    const status = `${item.state || 'Aguardando'}${item.attempts ? ` · tentativa ${item.attempts}/${RECOVERY_DELAYS.length}` : ''}${item.ice ? ` · ICE: ${item.ice}` : ''}${item.errorCode ? ` · erro ${item.errorCode}` : ''}`;
    const entry = document.createElement('div');
    entry.className = 'diagnostic-entry' + (item.state === 'Conectado' ? ' is-connected' :
      item.state === 'Sem rota' ? ' is-failed' : '');
    const name = document.createElement('strong'); name.textContent = label;
    const details = document.createElement('span'); details.textContent = status;
    entry.append(name, details);
    const extra = [];
    if (item.route) extra.push(`Rota ${item.route.localType}/${item.route.remoteType} · ${item.route.transport}`);
    if (item.metrics?.rttMs != null) extra.push(`RTT ${item.metrics.rttMs} ms`);
    if (item.metrics?.fps != null) extra.push(`${item.metrics.fps} FPS`);
    if (extra.length) { const caption = document.createElement('em'); caption.textContent = extra.join(' · '); entry.append(caption); }
    list.append(entry);
    lines.push(`${label}: ${status}`);
  }
  if (!lines.length) list.textContent = state.room ? 'Nenhuma transmissão em negociação.' : 'Entre em uma sala para consultar.';
  const hasFailures = [...state.peerDiagnostics.values()].some(item => item.state === 'Sem rota');
  const hasRetries = [...state.peerDiagnostics.values()].some(item => item.state === 'Reconectando');
  if (state.room && state.connected) {
    if (hasFailures) $('connection-info').textContent = 'Uma conexão sem rota · veja Diagnóstico';
    else if (hasRetries) $('connection-info').textContent = 'Recuperando transmissão...';
    else if (lines.length && [...state.peerDiagnostics.values()].every(item => item.state === 'Conectado'))
      $('connection-info').textContent = 'Conectado';
  }
}

function syncSidebarPresenceDot() {
  const dot = $('sidebar-user-dot');
  if (!dot) return;
  const cls = !state.connected
    ? 'is-offline'
    : (state.stream ? 'is-live' : (state.room ? 'is-in-room' : 'is-online'));
  dot.className = 'member-presence-dot sidebar-user-dot ' + cls;
}

function setConnection(connected, message) {
  state.connected = connected;
  const statusEl = $('status-text');
  const custom = account.user?.customStatus?.trim();
  const cleanLabel = connected
    ? (state.stream ? (state.streamPaused ? 'Tela pausada' : 'Transmitindo') : (state.room ? 'Na sala' : (custom || 'Online')))
    : (message || 'Desconectado');
  statusEl.textContent = cleanLabel;
  statusEl.classList.toggle('is-online', !!connected);
  statusEl.classList.toggle('is-offline', !connected);
  syncSidebarPresenceDot();
  $('connection-info').textContent = connected ? 'Conectado' : 'Sem conexão';
  const asideConn = $('connection-info').parentElement;
  if (asideConn) {
    asideConn.classList.toggle('is-online', !!connected);
    asideConn.classList.toggle('is-offline', !connected);
  }
  renderDiagnostics();
}

let miniPlayerDismissed = false;
let quickShareBusy = false;
let lastDualCtrlAt = 0;
const pressedCtrlCodes = new Set();

function resolveMiniPlayerTarget() {
  if (!state.room || state.view === 'room') return null;
  const selfId = state.room.participantId;
  let targetId = state.watchingId;
  let stream = null;
  if (targetId === selfId) {
    stream = state.stream || null;
  } else if (targetId && state.remoteStreams.has(targetId)) {
    stream = state.remoteStreams.get(targetId);
  }
  if (!stream) {
    for (const [id, remoteStream] of state.remoteStreams.entries()) {
      if (remoteStream) { targetId = id; stream = remoteStream; break; }
    }
  }
  if (!stream && state.stream) {
    targetId = selfId;
    stream = state.stream;
  }
  if (!stream) return null;
  const isSelf = targetId === selfId;
  const participant = state.participants.get(targetId);
  const label = isSelf
    ? (state.streamPaused ? 'Sua tela (pausada)' : 'Sua transmissão')
    : `${participant?.name || 'Ao vivo'} · Ao vivo`;
  const roomName = state.room.spaceName || (state.room.inviteCode ? `Sala ${state.room.inviteCode}` : 'Sala rápida');
  return { stream, label, roomName, isSelf, targetId };
}

function syncMiniPlayerAudioUi() {
  const muteBtn = $('mini-player-mute');
  if (!muteBtn) return;
  const self = !state.watchingId || state.watchingId === state.room?.participantId;
  const incoming = !self && !!state.remoteStreams.get(state.watchingId);
  muteBtn.classList.toggle('hidden', !incoming);
  if (!incoming) return;
  const locked = !!state.muteIncomingWhileSharingScreen;
  const muted = audioMuted(state.watchingId) || locked;
  muteBtn.disabled = locked;
  muteBtn.classList.toggle('is-muted', muted);
  muteBtn.setAttribute('aria-pressed', String(muted));
  muteBtn.title = locked ? 'Som desativado para evitar eco' : (muted ? 'Ativar som' : 'Silenciar');
}

function syncMiniPlayer() {
  const box = $('mini-player');
  const video = $('mini-player-video');
  if (!box || !video) return;
  const target = miniPlayerDismissed ? null : resolveMiniPlayerTarget();
  if (!target) {
    if (!box.classList.contains('hidden')) box.classList.add('hidden');
    if (video.srcObject) {
      try { video.pause(); } catch (_) {}
      video.srcObject = null;
    }
    return;
  }
  box.classList.remove('hidden');
  if (video.srcObject !== target.stream) {
    video.muted = true;
    video.srcObject = target.stream;
  }
  video.play?.().catch(() => {});
  $('mini-player-title').textContent = target.label;
  $('mini-player-room').textContent = target.roomName;
  const canPip = !!document.pictureInPictureEnabled && typeof video.requestPictureInPicture === 'function';
  $('mini-player-pip')?.classList.toggle('hidden', !canPip);
  syncMiniPlayerAudioUi();
}

async function toggleNativePiP(preferredVideo) {
  try {
    if (document.pictureInPictureElement) {
      await document.exitPictureInPicture();
      return;
    }
    const video = preferredVideo && preferredVideo.srcObject ? preferredVideo : ($('video')?.srcObject ? $('video') : $('mini-player-video'));
    if (!video || !video.srcObject || typeof video.requestPictureInPicture !== 'function') {
      toast('Nenhuma transmissão ativa para destacar em janela flutuante.');
      return;
    }
    await video.requestPictureInPicture();
  } catch (_) {
    toast('Não foi possível abrir a janela flutuante do Windows.', true);
  }
}

async function quickToggleFullScreenShare() {
  if (quickShareBusy) return;
  if (!state.room) {
    toast('Entre em uma sala para compartilhar a tela inteira.');
    return;
  }
  if (state.stream) {
    stopSharing(true);
    toast('Transmissão encerrada (Ctrl Esq + Ctrl Dir).');
    return;
  }
  quickShareBusy = true;
  try {
    const sources = await window.nexo.sources();
    if (!sources || !sources.length) {
      toast('Nenhum monitor encontrado para compartilhar.', true);
      return;
    }
    const primaryScreen = sources.find(item => String(item.id || '').startsWith('screen:')) || sources[0];
    closeShareMenuModal(false);
    await beginShare(primaryScreen);
    toast(`Compartilhando ${primaryScreen.name} (Ctrl Esq + Ctrl Dir)`);
  } catch (_) {
    toast('Não foi possível iniciar o compartilhamento rápido.', true);
  } finally {
    quickShareBusy = false;
  }
}

function initMiniPlayerInteractions() {
  const box = $('mini-player');
  if (!box) return;
  let dragging = false;
  let moved = false;
  let startX = 0, startY = 0, origLeft = 0, origTop = 0;

  box.addEventListener('pointerdown', event => {
    if (event.button !== 0 || event.target.closest('button')) return;
    const rect = box.getBoundingClientRect();
    dragging = true;
    moved = false;
    startX = event.clientX;
    startY = event.clientY;
    origLeft = rect.left;
    origTop = rect.top;
    box.setPointerCapture?.(event.pointerId);
  });

  box.addEventListener('pointermove', event => {
    if (!dragging) return;
    const dx = event.clientX - startX;
    const dy = event.clientY - startY;
    if (!moved && Math.hypot(dx, dy) < 6) return;
    moved = true;
    box.classList.add('is-dragging');
    const margin = 12;
    const maxLeft = Math.max(margin, window.innerWidth - box.offsetWidth - margin);
    const maxTop = Math.max(42, window.innerHeight - box.offsetHeight - margin);
    const nextLeft = Math.min(maxLeft, Math.max(margin, origLeft + dx));
    const nextTop = Math.min(maxTop, Math.max(42, origTop + dy));
    box.style.left = `${Math.round(nextLeft)}px`;
    box.style.top = `${Math.round(nextTop)}px`;
    box.style.right = 'auto';
    box.style.bottom = 'auto';
  });

  const finishDrag = event => {
    if (!dragging) return;
    dragging = false;
    box.classList.remove('is-dragging');
    try { box.releasePointerCapture?.(event.pointerId); } catch (_) {}
    if (!moved && state.room) showView('room');
  };
  box.addEventListener('pointerup', finishDrag);
  box.addEventListener('pointercancel', finishDrag);

  $('mini-player-close')?.addEventListener('click', event => {
    event.stopPropagation();
    miniPlayerDismissed = true;
    syncMiniPlayer();
  });
  $('mini-player-expand')?.addEventListener('click', event => {
    event.stopPropagation();
    if (state.room) showView('room');
  });
  $('mini-player-mute')?.addEventListener('click', event => {
    event.stopPropagation();
    toggleMuteWatching(false);
  });
  $('mini-player-pip')?.addEventListener('click', event => {
    event.stopPropagation();
    toggleNativePiP($('mini-player-video'));
  });
  $('pip-btn')?.addEventListener('click', () => toggleNativePiP($('video')));
}

function renderActiveCallDock() {
  const dock = $('home-active-call');
  if (!dock) return;
  const active = !!state.room;
  dock.classList.toggle('hidden', !active);
  syncSidebarPresenceDot();
  if (state.connected) {
    const custom = account.user?.customStatus?.trim();
    $('status-text').textContent = state.stream
      ? (state.streamPaused ? 'Tela pausada' : 'Transmitindo')
      : (active ? 'Na sala' : (custom || 'Online'));
  }
  if (!active) return;
  const paused = !!state.stream && !!state.streamPaused;
  dock.classList.toggle('is-paused', paused);
  $('active-call-name').textContent = state.room.spaceName ||
    (state.room.inviteCode ? `Sala ${state.room.inviteCode}` : 'Sala rápida');
  $('active-call-status').textContent = state.stream
    ? (paused ? 'Tela pausada' : 'Ao vivo')
    : 'Conectado';
  const pauseBtn = $('active-call-pause');
  pauseBtn.classList.toggle('hidden', !state.stream);
  pauseBtn.classList.toggle('is-paused', paused);
  pauseBtn.setAttribute('aria-pressed', String(paused));
  pauseBtn.title = paused ? 'Retomar transmissão' : 'Pausar transmissão';
  pauseBtn.setAttribute('aria-label', pauseBtn.title);
}

function showView(name) {
  state.view = name;
  for (const view of ['auth', 'home', 'room']) {
    $('view-' + view).classList.toggle('hidden', view !== name);
    document.body.classList.toggle('view-' + view, view === name);
  }
  const inPermanentRoom = name === 'room' && !!state.room?.spaceId;
  const canInviteSpace = inPermanentRoom && ['owner', 'moderator'].includes(state.room?.spaceRole);
  $('room-code-pill').classList.toggle('hidden', name !== 'room' || !!state.room?.spaceId);
  $('titlebar-space-invite').classList.toggle('hidden', !canInviteSpace);
  $('titlebar-space-manage').classList.toggle('hidden', !inPermanentRoom);
  $('titlebar-share').classList.toggle('hidden', name !== 'room');
  renderActiveCallDock();
  if (name === 'room') miniPlayerDismissed = false;
  syncMiniPlayer();
  if (name !== 'room') {
    closeShareMenuModal(false);
    if (activeInviteContext?.kind === 'room') closeModal('modal-invite', { restoreFocus: false });
  }
  if (name === 'home') {
    maybeShowWhatsNewOnFirstLaunch();
    tryConsumeAutoRejoinSpace();
  }
}

async function api(path, options = {}) {
  let res;
  try {
    res = await fetch(SERVER + path, {
      method: options.method || 'GET',
      headers: { 'Content-Type': 'application/json',
        ...((options.token || account.token) ? { Authorization: 'Bearer ' + (options.token || account.token) } : {}) },
      ...(options.body ? { body: JSON.stringify(options.body) } : {}),
      signal: AbortSignal.timeout(9000),
    });
  } catch (netErr) {
    const error = new Error('Sem conexão com o servidor. Tentando reconectar...');
    error.code = 'SERVER_UNAVAILABLE';
    error.isServerOffline = true;
    error.cause = netErr;
    if (path !== '/healthz' && state.view !== 'auth' && hasEverReachedServer) {
      serverReconnectDismissed = false;
      showServerReconnectOverlay();
    }
    throw error;
  }

  let data = null;
  let nonJson = false;
  if (typeof res.text === 'function') {
    const rawText = await res.text();
    try { data = rawText ? JSON.parse(rawText) : {}; }
    catch (_) { nonJson = true; }
  } else if (typeof res.json === 'function') {
    try { data = await res.json(); }
    catch (_) { nonJson = true; }
  }

  const isGatewayOffline = nonJson || (res.status >= 502 && res.status <= 504);
  if (isGatewayOffline) {
    const error = new Error('Servidor indisponível no momento. Tentando reconectar...');
    error.status = res.status || 503;
    error.code = 'SERVER_UNAVAILABLE';
    error.isServerOffline = true;
    if (path !== '/healthz' && state.view !== 'auth') {
      serverReconnectDismissed = false;
      showServerReconnectOverlay();
    }
    throw error;
  }

  if (!res.ok) {
    const error = new Error(data?.error?.message || 'Falha na comunicação.');
    error.status = res.status;
    error.code = data?.error?.code;
    throw error;
  }

  hasEverReachedServer = true;
  if (path !== '/healthz') {
    serverHealthFailures = 0;
    hideServerReconnectOverlay({ restored: true });
  }
  return data;
}

let dismissedAnnouncementAt = '';
let activeServerAnnouncement = null;
let serverAnnouncementTimer = null;
let serverClockOffsetMs = 0;

function clearServerAnnouncementTimer() {
  if (serverAnnouncementTimer) {
    clearTimeout(serverAnnouncementTimer);
    clearInterval(serverAnnouncementTimer);
    serverAnnouncementTimer = null;
  }
}

function formatAnnouncementRemaining(expiresMs, nowSyncedMs) {
  const diffSec = Math.max(0, Math.ceil((expiresMs - nowSyncedMs) / 1000));
  if (diffSec <= 0) return '';
  if (diffSec < 60) return `· expira em ${diffSec}s`;
  if (diffSec < 3600) {
    const m = Math.floor(diffSec / 60);
    const s = diffSec % 60;
    return s > 0 ? `· expira em ${m}m ${String(s).padStart(2, '0')}s` : `· expira em ${m}m`;
  }
  try {
    const localTime = new Date(expiresMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    return `· até ${localTime}`;
  } catch (_) {
    return '';
  }
}

function applyServerAnnouncement(_ann, _opts = {}) {
  clearServerAnnouncementTimer();
  activeServerAnnouncement = null;
  const bar = $('server-announcement-bar');
  if (bar) {
    bar.classList.add('hidden');
    bar.classList.remove('is-info', 'is-warn', 'is-maintenance');
  }
}

async function loadConfig() {
  const data = await api('/api/config');
  state.iceServers = combineIceServers(data.iceServers);
  if ('announcement' in data) applyServerAnnouncement(data.announcement);
  const urls = state.iceServers.flatMap(item => Array.isArray(item.urls) ? item.urls : [item.urls]);
  logDiagnostic('ice-config', { stunCount: urls.filter(s => s.startsWith('stun:')).length,
    turnCount: urls.filter(s => /^turns?:/.test(s)).length });
  return data;
}

let hasEverReachedServer = false;
let serverHealthFailures = 0;
let serverReconnectDismissed = false;
let serverReconnectRetryCount = 0;
let serverReconnectRetryTimer = null;
let serverReconnectCountdownTimer = null;
let splashReconnectActive = false;
let pendingReconnectSpace = null;
let lastRoomSessionRefreshAt = 0;

function clearServerReconnectTimers() {
  if (serverReconnectRetryTimer) { clearTimeout(serverReconnectRetryTimer); serverReconnectRetryTimer = null; }
  if (serverReconnectCountdownTimer) { clearInterval(serverReconnectCountdownTimer); serverReconnectCountdownTimer = null; }
}

function suspendStaleRoomForReconnect() {
  if (!state.room) return;
  if (state.room.spaceId && !pendingReconnectSpace) {
    pendingReconnectSpace = {
      spaceId: state.room.spaceId,
      spaceName: state.room.spaceName || '',
      wasInRoomView: state.view === 'room',
    };
    try { sessionStorage.setItem('nexoAutoRejoinSpace', JSON.stringify(pendingReconnectSpace)); } catch (_) {}
  }
  clearTimeout(state.reconnectTimer);
  state.reconnectTimer = null;
  state.manualClose = true;
  try { state.ws?.close(); } catch (_) {}
  state.ws = null;
}

function tryConsumeAutoRejoinSpace() {
  if (!account.token || state.room) return;
  let raw = null;
  try {
    raw = sessionStorage.getItem('nexoAutoRejoinSpace');
    if (raw) sessionStorage.removeItem('nexoAutoRejoinSpace');
  } catch (_) { return; }
  if (!raw) return;
  try {
    const target = JSON.parse(raw);
    if (!target?.spaceId) return;
    toast('Servidor reconectado! Voltando para a sala...');
    connectSpace(target.spaceId, target.spaceName || '')
      .then(() => { if (!target.wasInRoomView) showView('home'); })
      .catch(() => {});
  } catch (_) {}
}

async function handleServerReconnectedFromSplash() {
  splashReconnectActive = false;
  hasEverReachedServer = true;
  serverHealthFailures = 0;
  serverReconnectRetryCount = 0;
  serverReconnectDismissed = false;
  clearServerReconnectTimers();
  const overlay = $('server-reconnect-overlay');
  if (overlay) overlay.classList.add('hidden');

  const targetSpace = pendingReconnectSpace;
  pendingReconnectSpace = null;

  // Limpa sessão de sala antiga (morta na RAM do servidor após reinício) antes de reconectar
  if (state.room) {
    clearInterval(state.diagnosticStatsTimer);
    clearInterval(state.statsTimer);
    clearTimeout(state.reconnectTimer);
    state.manualClose = true;
    try { state.ws?.close(); } catch (_) {}
    state.ws = null;
    closeAllPeers();
    state.remoteStreams.clear();
    syncRemoteAudio();
    if (state.stream) await stopSharing(true).catch(() => {});
    state.room = null;
    state.participants.clear();
    renderActiveCallDock();
    syncMiniPlayer();
  }

  setConnection(true, 'Online');
  if (account.token) {
    await Promise.allSettled([loadConfig(), refreshSpaces({ silent: true })]);
  }
  if (targetSpace && account.token) {
    toast('Servidor reconectado! Voltando para a sala...');
    try {
      await connectSpace(targetSpace.spaceId, targetSpace.spaceName);
      if (!targetSpace.wasInRoomView) showView('home');
      return;
    } catch (_) {
      showView('home');
      return;
    }
  }
  showView('home');
  toast('Conexão com o servidor restabelecida!');
}

function hideServerReconnectOverlay({ restored = false } = {}) {
  clearServerReconnectTimers();
  const overlay = $('server-reconnect-overlay');
  const wasVisible = overlay && !overlay.classList.contains('hidden');
  if (overlay) overlay.classList.add('hidden');
  if (restored) {
    splashReconnectActive = false;
    serverHealthFailures = 0;
    serverReconnectRetryCount = 0;
    serverReconnectDismissed = false;
    if (wasVisible) {
      toast('Conexão com o servidor restabelecida!');
      if (account.token) {
        refreshSpaces({ silent: true }).catch(() => {});
        loadConfig().catch(() => {});
      }
    }
  }
}

function showServerReconnectOverlay() {
  if (state.view === 'auth' || serverReconnectDismissed) return;
  // Modo nativo estilo Discord: esconde a janela principal e fica só a janelinha Splash reconectando
  if (typeof window.nexo?.reportServerOffline === 'function') {
    if (splashReconnectActive) return;
    splashReconnectActive = true;
    clearServerReconnectTimers();
    suspendStaleRoomForReconnect();
    window.nexo.reportServerOffline().catch(() => { splashReconnectActive = false; });
    return;
  }
  const overlay = $('server-reconnect-overlay');
  const detailEl = $('server-reconnect-detail');
  if (!overlay || !detailEl) return;
  overlay.classList.remove('hidden');
  clearServerReconnectTimers();
  serverReconnectRetryCount++;
  let remaining = Math.min(12, 3 + serverReconnectRetryCount * 2);
  detailEl.textContent = `A conexão com o Nexo Screen foi perdida. Tentando reconectar em ${remaining}s...`;
  serverReconnectCountdownTimer = setInterval(() => {
    remaining = Math.max(0, remaining - 1);
    if (remaining > 0) {
      detailEl.textContent = `A conexão com o Nexo Screen foi perdida. Tentando reconectar em ${remaining}s...`;
    } else {
      detailEl.textContent = 'Testando conexão com o servidor...';
    }
  }, 1000);
  serverReconnectRetryTimer = setTimeout(() => {
    clearServerReconnectTimers();
    probe({ fromReconnect: true });
  }, remaining * 1000);
}

let serverHeartbeatTimer = null;

function startServerHealthHeartbeat() {
  if (serverHeartbeatTimer) return;
  serverHeartbeatTimer = setInterval(() => {
    if (state.view === 'auth' || document.hidden || splashReconnectActive) return;
    const overlay = $('server-reconnect-overlay');
    if (overlay && !overlay.classList.contains('hidden')) return;
    if (!hasEverReachedServer) return;
    probe();
  }, 6000);
}

async function probe({ fromReconnect = false, forceOverlay = false } = {}) {
  try {
    const data = await api('/healthz');
    if (!data || data.ok !== true) throw new Error('Servidor indisponível');
    hasEverReachedServer = true;
    serverHealthFailures = 0;
    hideServerReconnectOverlay({ restored: true });
    if (!state.room) setConnection(true, 'Online');
    return true;
  } catch (error) {
    serverHealthFailures++;
    if (!state.room) setConnection(false, 'Offline');
    const immediateOffline = !!(error && error.isServerOffline && hasEverReachedServer);
    if (state.view !== 'auth' && (forceOverlay || fromReconnect || immediateOffline || (hasEverReachedServer && serverHealthFailures >= 2))) {
      showServerReconnectOverlay();
    }
    return false;
  }
}

function send(msg) {
  if (state.ws?.readyState === WebSocket.OPEN) {
    state.ws.send(JSON.stringify(msg));
    return true;
  }
  return false;
}

function wsAddress() {
  return SERVER.replace(/^https:/, 'wss:') + '/signal';
}

function connect() {
  if (!state.room || state.manualClose) return;
  const ws = new WebSocket(wsAddress());
  state.ws = ws;
  logDiagnostic('ws-connecting');
  ws.addEventListener('open', () => {
    if (state.ws !== ws) return;
    logDiagnostic('ws-open');
    send({ type: 'auth', roomId: state.room.roomId, token: state.room.sessionToken });
  });
  ws.addEventListener('message', async event => {
    if (state.ws !== ws) return;
    try { await handleMessage(JSON.parse(event.data)); }
    catch (error) { logDiagnostic('ws-message-failed', { reason: 'processing' });
      console.error('Evento não processado:', error); toast(error.message || 'Erro ao negociar vídeo.', true); }
  });
  ws.addEventListener('close', event => {
    if (state.ws !== ws) return;
    logDiagnostic('ws-closed', { errorCode: Number(event.code) || 0, attempt: state.reconnectCount });
    clearTimeout(diagnosticAckTimer);
    diagnosticAckTimer = null;
    $('send-diagnostics').disabled = false;
    setConnection(false, 'Reconectando...');
    closeAllPeers();
    state.remoteStreams.clear();
    syncRemoteAudio();
    if (state.watchingId !== state.room?.participantId) state.watchingId = null;
    renderPlayer();
    if (state.manualClose || !state.room) return;
    if (state.reconnectCount >= 1) probe();
    const delay = Math.min(9000, 750 * 2 ** Math.min(state.reconnectCount++, 4));
    state.reconnectTimer = setTimeout(connect, delay);
  });
  ws.addEventListener('error', () => { logDiagnostic('ws-error'); /* close fará reconexão */ });
}

async function handleMessage(msg) {
  switch (msg.type) {
    case 'welcome': {
      logDiagnostic('ws-welcome', { count: msg.participants.length });
      const firstJoin = !state.room?.welcomed;
      if (state.room) state.room.welcomed = true;
      state.reconnectCount = 0;
      hasEverReachedServer = true;
      hideServerReconnectOverlay({ restored: true });
      setConnection(true, 'Conectado à sala');
      state.participants = new Map(msg.participants.map(p => [p.id, p]));
      state.room.participantId = msg.selfId;
      renderParticipants();
      renderStreams();
      if (firstJoin) playNotificationSound('self-join');
      if (state.stream) {
        send({ type: 'stream-status', live: true });
        for (const p of state.participants.values()) if (p.id !== msg.selfId && p.connected) await createOffer(p.id);
      }
      selectFirstLive();
      break;
    }
    case 'participant-joined': {
      logDiagnostic('participant-online', { peer: diagnostics.peer(msg.participant.id) });
      const prevMember = state.participants.get(msg.participant.id);
      const isNewOnline = msg.participant.id !== state.room?.participantId &&
        (!prevMember || !prevMember.connected) && msg.participant.connected !== false;
      state.participants.set(msg.participant.id, msg.participant);
      renderParticipants(); renderStreams();
      if (isNewOnline) playNotificationSound('join');
      if (state.stream && msg.participant.connected) await createOffer(msg.participant.id);
      break;
    }
    case 'participant-left': {
      logDiagnostic('participant-left', { peer: diagnostics.peer(msg.participantId) });
      const departed = state.participants.get(msg.participantId);
      const shouldChime = Boolean(departed && msg.participantId !== state.room?.participantId);
      state.participants.delete(msg.participantId);
      closePeersFor(msg.participantId);
      state.remoteStreams.delete(msg.participantId);
      syncRemoteAudio();
      if (state.watchingId === msg.participantId) state.watchingId = null;
      renderParticipants(); renderStreams(); selectFirstLive();
      if (shouldChime) playNotificationSound('leave');
      break;
    }
    case 'participant-offline': {
      logDiagnostic('participant-offline', { peer: diagnostics.peer(msg.participantId) });
      const member = state.participants.get(msg.participantId);
      if (member) { member.connected = false; member.live = false; }
      closePeersFor(msg.participantId);
      state.remoteStreams.delete(msg.participantId);
      syncRemoteAudio();
      if (state.watchingId === msg.participantId) state.watchingId = null;
      renderParticipants(); renderStreams(); selectFirstLive();
      break;
    }
    case 'stream-status': {
      const existing = state.participants.get(msg.participantId);
      const startedNow = msg.participantId !== state.room?.participantId && !!msg.live && !existing?.live;
      if (existing) existing.live = msg.live;
      if (!msg.live) {
        closePeer('in:' + msg.participantId);
        state.remoteStreams.delete(msg.participantId);
        syncRemoteAudio();
        if (state.watchingId === msg.participantId) state.watchingId = null;
      }
      renderParticipants(); renderStreams(); selectFirstLive();
      if (startedNow) playNotificationSound('stream');
      break;
    }
    case 'profile-updated': {
      if (msg.userId) {
        handleRemoteProfileUpdated(msg.userId, msg.updatedAt || String(Date.now()));
      }
      break;
    }
    case 'server-announcement': {
      applyServerAnnouncement(msg.announcement, { notify: true });
      break;
    }
    case 'webrtc-offer':
      logDiagnostic('offer-received', { peer: diagnostics.peer(msg.from), offer: msg.offerId || 'legacy' });
      await receiveOffer(msg);
      break;
    case 'webrtc-answer':
      logDiagnostic('answer-received', { peer: diagnostics.peer(msg.from), offer: msg.offerId || 'legacy' });
      await receiveAnswer(msg);
      break;
    case 'webrtc-ice':
      await receiveIce(msg);
      break;
    case 'webrtc-retry':
      logDiagnostic('retry-request-received', { peer: diagnostics.peer(msg.from) });
      if (msg.streamId === state.room?.participantId && state.stream &&
        state.participants.get(msg.from)?.connected) await createOffer(msg.from);
      break;
    case 'session-ended':
      toast(msg.reason === 'KICKED' ? 'Você foi removido pelo dono da sala.' : 'Sala encerrada.');
      await exitRoom(false);
      break;
    case 'error':
      logDiagnostic('server-error', { reason: /^[a-zA-Z0-9_-]{1,80}$/.test(msg.code) ? msg.code : 'unknown' });
      if (msg.code === 'DIAGNOSTIC_LIMIT' || msg.code === 'BAD_DIAGNOSTIC' || msg.code === 'BAD_MESSAGE') {
        clearTimeout(diagnosticAckTimer); diagnosticAckTimer = null;
        $('send-diagnostics').disabled = false;
      }
      if (state.room && (msg.code === 'AUTH_FAILED' || msg.code === 'SESSION_INVALID' || /sess[aã]o inv[aá]lida/i.test(String(msg.message || '')))) {
        const spaceId = state.room.spaceId;
        const spaceName = state.room.spaceName || '';
        const wasRoomView = state.view === 'room';
        clearTimeout(state.reconnectTimer);
        state.manualClose = true;
        try { state.ws?.close(); } catch (_) {}
        state.ws = null;
        if (spaceId && account.token && (Date.now() - lastRoomSessionRefreshAt) > 5000) {
          lastRoomSessionRefreshAt = Date.now();
          state.room = null;
          connectSpace(spaceId, spaceName)
            .then(() => { if (!wasRoomView) showView('home'); })
            .catch(() => { showView('home'); });
          break;
        }
        await exitRoom(false);
        toast('Sessão da sala reiniciada após reconexão com o servidor.');
        break;
      }
      toast(msg.message || 'Erro do servidor', true);
      break;
    case 'diagnostic-ack':
      logDiagnostic('diagnostic-upload-ack');
      clearTimeout(diagnosticAckTimer);
      diagnosticAckTimer = null;
      $('send-diagnostics').disabled = false;
      toast('Relatório recebido pela Discloud. Confira o painel de logs.');
      break;
    default: break;
  }
}

function setLive(live) {
  const streaming = !!state.stream;
  const paused = streaming && !!state.streamPaused;
  $('titlebar-share').classList.toggle('live', streaming);
  $('share-icon').textContent = streaming ? (paused ? '❚❚' : '●') : '▣';
  $('share-label').classList.toggle('hidden', !streaming);
  $('share-label').textContent = paused ? 'Pausada' : 'Ao vivo';
  $('titlebar-share').title = streaming ? (paused ? 'Transmissão pausada: abrir opções' : 'Transmitindo: abrir opções') : 'Compartilhar tela';
  $('share-menu-title').textContent = streaming ? (paused ? 'Transmissão pausada' : 'Sua transmissão') : 'Compartilhar tela';
  $('share-menu-badge').classList.toggle('nx-modal-badge--live', streaming && !paused);
  $('change-source-label').textContent = streaming ? 'Trocar janela ou monitor' : 'Selecionar tela ou janela';
  $('pause-share-menu').classList.toggle('hidden', !streaming);
  $('pause-share-menu-label').textContent = paused ? 'Retomar transmissão' : 'Pausar transmissão';
  $('stop-share-menu').classList.toggle('hidden', !streaming);
  $('room-share-action').classList.toggle('is-live', streaming);
  $('room-share-action').setAttribute('aria-pressed', String(streaming));
  $('room-share-action').setAttribute('aria-label', streaming ? 'Opções da transmissão' : 'Compartilhar tela');
  $('room-share-action').title = streaming ? 'Opções da transmissão' : 'Compartilhar tela';
  const pauseBtn = $('pause-share-btn');
  pauseBtn.classList.toggle('hidden', !streaming);
  pauseBtn.classList.toggle('is-paused', paused);
  pauseBtn.setAttribute('aria-pressed', String(paused));
  pauseBtn.title = paused ? 'Retomar transmissão' : 'Pausar transmissão';
  pauseBtn.setAttribute('aria-label', pauseBtn.title);
  renderActiveCallDock();
}

function showPlaceholder(title, description) {
  $('screen-message').textContent = title;
  $('screen-description').textContent = description;
  $('screen-placeholder').classList.remove('hidden');
}
function hidePlaceholder() { $('screen-placeholder').classList.add('hidden'); }
function clearPlayer() {
  $('video').pause();
  $('video').srcObject = null;
  showPlaceholder('Nenhuma transmissão ativa', 'Compartilhe sua tela ou aguarde um participante iniciar.');
}

function renderParticipants() {
  if (!state.room) return;
  const list = $('participant-list'); list.replaceChildren();
  $('room-count').textContent = `${state.participants.size}/10`;
  for (const p of state.participants.values()) {
    const item = document.createElement('div');
    item.className = 'participant' + (p.live ? ' live' : '') + (p.id === state.watchingId ? ' selected' : '');
    item.title = p.name + (p.live ? ' · Transmitindo (clique para assistir)' : ' · Na sala');
    const icon = document.createElement('span'); icon.className = 'avatar';
    if (p.userId && avatarUrls.get(p.userId)) {
      const photo = document.createElement('img'); photo.alt = ''; photo.src = avatarUrls.get(p.userId);
      icon.append(photo);
    } else {
      icon.textContent = p.name.slice(0, 1).toUpperCase();
      if (p.userId && !avatarUrls.has(p.userId)) loadAvatar(p.userId);
    }
    const name = document.createElement('span'); name.className = 'participant-name'; name.textContent = p.name;
    item.append(icon, name);
    if (p.live) {
      item.tabIndex = 0; item.setAttribute('role', 'button');
      const focus = () => { state.watchingId = p.id; renderStreams(); renderPlayer(); renderParticipants(); };
      item.addEventListener('click', event => {
        if (event.target.closest('.kick')) return;
        if (p.userId && event.target.closest('.avatar')) {
          openUserProfileModal({ id: p.userId, displayName: p.name, status: 'live' });
          return;
        }
        focus();
      });
      item.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); focus(); } });
    } else if (p.userId) {
      item.tabIndex = 0; item.setAttribute('role', 'button');
      item.title = `${p.name} · Ver perfil`;
      const showProfile = () => openUserProfileModal({ id: p.userId, displayName: p.name, status: 'in_room' });
      item.addEventListener('click', event => { if (!event.target.closest('.kick')) showProfile(); });
      item.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); showProfile(); } });
    }
    if (state.room.role === 'host' && p.role !== 'host') {
      const kick = document.createElement('button'); kick.className = 'kick'; kick.textContent = '×'; kick.title = `Remover ${p.name}`;
      kick.addEventListener('click', async event => { event.stopPropagation();
        if (await confirmAction({ title: 'Remover participante?',
          message: `${p.name} será removido da sala.`, action: 'Remover' }) && state.room?.role === 'host')
          send({ type: 'kick', targetId: p.id });
      });
      item.append(kick);
    }
    list.append(item);
  }
  setLive(!!state.stream);
}

function activeLiveParticipants() {
  return [...state.participants.values()].filter(p => p.live || (p.id === state.room?.participantId && state.stream));
}

function setLayoutMode(mode, announce = false) {
  settings.layoutMode = mode === 'grid' ? 'grid' : 'focus';
  persistSettings();
  renderStreams();
  renderPlayer();
  if (announce) toast(settings.layoutMode === 'grid' ? 'Modo grade ativado.' : 'Modo foco ativado.');
  revealFullscreenControls();
}

function reconnectActiveVideo(targetId = null) {
  if (!state.room || !state.connected) {
    toast('Aguarde a conexão com a sala.', true);
    return false;
  }
  const id = targetId || state.watchingId;
  if (!id) return false;
  $('video-stall-banner').classList.add('hidden');
  videoStallTracker = { key: null, zeroTicks: 0 };
  if (id === state.room.participantId && state.stream) {
    let count = 0;
    for (const member of state.participants.values()) {
      if (member.id !== state.room.participantId && member.connected) {
        count++;
        createOffer(member.id).catch(() => {});
      }
    }
    toast(count ? 'Renegociando sua transmissão com a sala...' : 'Nenhum participante conectado para renegociar.');
    return count > 0;
  }
  const key = 'in:' + id;
  cancelRecoveryTimers(state.peerRecovery.get(key));
  state.peerRecovery.delete(key);
  logDiagnostic('manual-video-reconnect', { peer: diagnostics.peer(id), direction: 'in' });
  const sent = send({ type: 'webrtc-retry', to: id, streamId: id });
  if (sent) {
    const targetName = state.participants.get(id)?.name || 'transmissão';
    toast(`Reconectando vídeo de ${targetName}...`);
  } else {
    toast('Sem conexão com o servidor para reconectar.', true);
  }
  return sent;
}

function renderStreams() {
  const active = activeLiveParticipants();
  const gridActive = settings.layoutMode === 'grid' && active.length >= 2;
  const others = active.filter(p => p.id !== state.watchingId);
  $('streams-empty').classList.toggle('hidden', active.length >= 2);
  const layoutBtn = $('layout-mode-btn');
  if (layoutBtn) {
    layoutBtn.classList.toggle('hidden', active.length < 2);
    layoutBtn.setAttribute('aria-pressed', String(gridActive));
    layoutBtn.title = gridActive ? 'Voltar ao modo foco (G)' : 'Modo grade (G)';
  }
  for (const containerId of ['stream-list', 'fullscreen-stream-list']) {
    const list = $(containerId); list.replaceChildren();
    if (containerId === 'stream-list') list.classList.toggle('hidden', active.length < 2);
    for (const p of others) {
      const button = document.createElement('button'); button.type = 'button';
      button.className = 'stream-card'; button.title = `Assistir ${p.name} · duplo clique para tela cheia`;
      const stream = p.id === state.room?.participantId ? state.stream : state.remoteStreams.get(p.id);
      if (stream) {
        const mini = document.createElement('video'); mini.autoplay = true; mini.muted = true; mini.playsInline = true;
        mini.srcObject = stream; mini.play().catch(() => {}); button.append(mini);
      } else {
        const fallback = document.createElement('span'); fallback.className = 'mini-fallback'; fallback.textContent = 'Conectando...'; button.append(fallback);
      }
      const label = document.createElement('span'); label.className = 'mini-label';
      label.textContent = p.name + (p.id === state.room?.participantId ? ' (você)' : ''); button.append(label);
      button.addEventListener('click', () => { state.watchingId = p.id; renderStreams(); renderPlayer(); renderParticipants(); });
      button.addEventListener('dblclick', () => enterFullscreen().catch(error => toast(error.message, true)));
      list.append(button);
    }
  }
  setLive(!!state.stream);
}

function renderGridPlayer(active) {
  const grid = $('video-grid');
  const tiles = active.slice(0, 4);
  grid.className = `video-grid grid-${Math.min(4, Math.max(2, tiles.length))}`;
  grid.replaceChildren();
  for (const p of tiles) {
    const isSelf = p.id === state.room?.participantId;
    const stream = isSelf ? state.stream : state.remoteStreams.get(p.id);
    const tile = document.createElement('div');
    tile.className = 'video-grid-tile' + (p.id === state.watchingId ? ' is-focused' : '');
    tile.dataset.participantId = p.id;
    tile.tabIndex = 0;
    tile.setAttribute('role', 'button');
    tile.setAttribute('aria-label', `Focar transmissão de ${p.name}`);
    if (isSelf && stream && state.selfPreviewHidden && !state.streamPaused) {
      const hiddenBox = document.createElement('div');
      hiddenBox.className = 'video-grid-hidden-preview';
      const title = document.createElement('strong');
      title.textContent = 'Sua transmissão está ao vivo';
      const sub = document.createElement('small');
      sub.textContent = 'Prévia oculta para evitar espelho infinito';
      hiddenBox.append(title, sub);
      tile.append(hiddenBox);
    } else if (stream) {
      const vid = document.createElement('video');
      vid.autoplay = true;
      vid.muted = true;
      vid.playsInline = true;
      vid.srcObject = stream;
      vid.play().catch(() => {});
      tile.append(vid);
    } else {
      const fb = document.createElement('span');
      fb.className = 'video-grid-fallback';
      fb.textContent = 'Conectando...';
      tile.append(fb);
    }
    const overlay = document.createElement('div');
    overlay.className = 'video-grid-overlay';
    const label = document.createElement('span');
    label.className = 'video-grid-label';
    label.textContent = isSelf ? '● Sua transmissão' : `● ${p.name}`;
    const actions = document.createElement('div');
    actions.className = 'video-grid-actions';
    if (isSelf && stream && !state.streamPaused) {
      const togglePreviewBtn = document.createElement('button');
      togglePreviewBtn.type = 'button';
      togglePreviewBtn.className = 'video-grid-btn';
      togglePreviewBtn.textContent = state.selfPreviewHidden ? 'Mostrar prévia' : 'Ocultar prévia';
      togglePreviewBtn.addEventListener('click', event => {
        event.stopPropagation();
        state.selfPreviewHidden = !state.selfPreviewHidden;
        renderPlayer();
      });
      actions.append(togglePreviewBtn);
    }
    if (!isSelf) {
      const reconnectTileBtn = document.createElement('button');
      reconnectTileBtn.type = 'button';
      reconnectTileBtn.className = 'video-grid-btn';
      reconnectTileBtn.textContent = 'Reconectar';
      reconnectTileBtn.title = `Reconectar vídeo de ${p.name}`;
      reconnectTileBtn.addEventListener('click', event => {
        event.stopPropagation();
        reconnectActiveVideo(p.id);
      });
      actions.append(reconnectTileBtn);
    }
    const focusBtn = document.createElement('button');
    focusBtn.type = 'button';
    focusBtn.className = 'video-grid-btn';
    focusBtn.textContent = 'Focar';
    focusBtn.addEventListener('click', event => {
      event.stopPropagation();
      state.watchingId = p.id;
      setLayoutMode('focus');
      renderParticipants();
    });
    actions.append(focusBtn);
    overlay.append(label, actions);
    tile.append(overlay);
    tile.addEventListener('click', () => {
      state.watchingId = p.id;
      renderGridPlayer(active);
      updateAudioControls();
      renderParticipants();
    });
    tile.addEventListener('dblclick', () => {
      state.watchingId = p.id;
      setLayoutMode('focus');
      renderParticipants();
    });
    grid.append(tile);
  }
}

function selectFirstLive() {
  if (!state.room) return;
  if (!state.watchingId) {
    const first = [...state.participants.values()].find(p => p.live);
    state.watchingId = first?.id || (state.stream ? state.room.participantId : null);
  }
  renderStreams(); renderPlayer();
}

function renderPlayer() {
  const active = activeLiveParticipants();
  const gridActive = settings.layoutMode === 'grid' && active.length >= 2;
  const self = state.watchingId === state.room?.participantId;
  const stream = self ? state.stream : state.remoteStreams.get(state.watchingId);
  const player = $('video');
  const grid = $('video-grid');

  const hideSelfPreview = !gridActive && self && !!stream && state.selfPreviewHidden && !state.streamPaused;

  if (gridActive) {
    player.pause();
    player.srcObject = null;
    player.classList.add('hidden');
    hidePlaceholder();
    $('self-preview-hidden').classList.add('hidden');
    renderGridPlayer(active);
    grid.classList.remove('hidden');
  } else {
    grid.classList.add('hidden');
    grid.replaceChildren();
    if (hideSelfPreview) {
      player.pause();
      player.srcObject = null;
      player.classList.add('hidden');
      hidePlaceholder();
      $('self-preview-hidden').classList.remove('hidden');
    } else if (stream) {
      $('self-preview-hidden').classList.add('hidden');
      player.classList.remove('hidden');
      if (player.srcObject !== stream) player.srcObject = stream;
      hidePlaceholder();
      player.play().catch(() => {});
    } else {
      $('self-preview-hidden').classList.add('hidden');
      player.classList.remove('hidden');
      player.pause(); player.srcObject = null;
      showPlaceholder(state.watchingId ? 'Conectando transmissão...' : 'Nenhuma transmissão ativa',
        state.watchingId ? 'Aguarde a conexão do vídeo e do áudio.' : 'Compartilhe sua tela ou aguarde um participante iniciar.');
    }
  }
  $('share-empty').classList.toggle('hidden', !!state.watchingId);
  updateLastSourceButtons();
  $('screen-corner').classList.toggle('hidden', gridActive || !stream);
  $('screen-corner').textContent = (!gridActive && stream)
    ? (self ? (state.streamPaused ? '❚❚ Transmissão pausada' : '● Sua transmissão') : '● ' + (state.participants.get(state.watchingId)?.name || 'Ao vivo'))
    : '';
  $('hide-self-preview-btn').classList.toggle('hidden', gridActive || !(self && !!stream && !state.selfPreviewHidden && !state.streamPaused));
  $('self-paused-banner').classList.toggle('hidden', !(self && state.stream && state.streamPaused));
  const canReconnect = !!state.watchingId && ((!self && !!state.participants.get(state.watchingId)?.live) || (self && !!state.stream));
  $('reconnect-video-btn').classList.toggle('hidden', !canReconnect);
  const canRoomPip = !!stream && !gridActive && !!document.pictureInPictureEnabled && typeof player.requestPictureInPicture === 'function';
  $('pip-btn')?.classList.toggle('hidden', !canRoomPip);
  $('video-stall-banner').classList.add('hidden');
  videoStallTracker = { key: null, zeroTicks: 0 };
  state.liveStats = null;
  renderStreamStats();
  if (settings.showStreamStats && stream) collectLiveStats();
  updateAudioControls();
  syncMiniPlayer();
}

async function enterRoom(data) {
  logDiagnostic('room-enter');
  state.room = data;
  state.manualClose = false;
  state.reconnectCount = 0;
  state.participants.clear();
  state.remoteStreams.clear(); clearRemoteAudio(); state.watchingId = null;
  $('room-code').textContent = data.inviteCode || '';
  $('active-room-name').textContent = data.spaceName || (data.spaceId ? 'Sala permanente' : 'Sala rápida');
  $('active-room-description').textContent = data.spaceDescription || (data.spaceId
    ? 'Sua sala fica aqui, mesmo quando todos saem.'
    : 'Convide seus amigos usando o código da sala.');
  document.querySelector('.room-shell').classList.remove('people-collapsed');
  $('room-people-toggle').setAttribute('aria-pressed', 'true');
  $('video').muted = true;
  closeQuickRoomModal(false);
  closeSpaceCreateModal(false);
  closeSpaceJoinModal(false);
  showPlaceholder('Nenhuma transmissão ativa', 'Compartilhe sua tela ou aguarde um participante iniciar.');
  setLive(false); showView('room');
  renderRoomRail();
  setConnection(false, 'Entrando na sala...');
  try { await loadConfig(); } catch (_) { /* configuração ICE local permanece */ }
  clearInterval(state.diagnosticStatsTimer);
  state.diagnosticStatsTimer = setInterval(refreshPeerStats, 5500);
  state.liveStats = null;
  startStats();
  connect();
}

async function createRoom() {
  $('home-submit').disabled = true;
  try {
    if (state.room) await exitRoom(true);
    const data = await api('/api/rooms', { method: 'POST', body: { displayName: $('home-nickname').value.trim() } });
    await enterRoom(data);
    toast('Sala criada! Copie o convite para seus amigos.');
  } catch (error) { toast('Não foi possível criar a sala: ' + error.message, true); }
  finally { $('home-submit').disabled = false; }
}

async function joinRoom() {
  $('home-submit').disabled = true;
  try {
    if (state.room) await exitRoom(true);
    const code = $('invite-code').value.trim().split('/').pop();
    const data = await api('/api/rooms/join', { method: 'POST', body: {
      inviteCode: code, displayName: $('home-nickname').value.trim(),
    } });
    await enterRoom(data);
  } catch (error) { toast('Não foi possível entrar: ' + error.message, true); }
  finally { $('home-submit').disabled = false; }
}

async function exitRoom(sendLeave = true) {
  if (!state.room) return;
  logDiagnostic('room-leave');
  playNotificationSound('self-leave');
  clearInterval(state.diagnosticStatsTimer);
  state.diagnosticStatsTimer = null;
  clearInterval(state.statsTimer);
  state.statsTimer = null;
  state.liveStats = null;
  if (document.fullscreenElement) await document.exitFullscreen().catch(() => {});
  if (document.body.classList.contains('native-fullscreen')) {
    await window.nexo.fullscreen(false).catch(() => {});
    document.body.classList.remove('native-fullscreen');
  }
  syncFullscreenControls();
  state.manualClose = true;
  clearTimeout(state.reconnectTimer);
  if (state.room.role === 'host' && !state.room.spaceId) {
    if (sendLeave) {
      try { await api(`/api/rooms/${state.room.roomId}/close`, { method: 'POST', body: {}, token: state.room.sessionToken }); }
      catch (_) { send({ type: 'leave' }); }
    }
  } else if (sendLeave) send({ type: 'leave' });
  stopSharing(false);
  closeAllPeers();
  state.ws?.close();
  state.ws = null;
  state.room = null;
  state.participants.clear();
  state.remoteStreams.clear(); clearRemoteAudio(); state.watchingId = null;
  clearPlayer();
  showView('home');
  probe();
  if (account.token) refreshSpaces({ silent: true });
}

function recoveryFor(key) {
  if (!state.peerRecovery.has(key)) state.peerRecovery.set(key, { attempts: 0, timer: null, watchdog: null, followup: null });
  return state.peerRecovery.get(key);
}

function cancelRecoveryTimers(recovery) {
  if (!recovery) return;
  for (const kind of ['timer', 'watchdog', 'followup']) {
    clearTimeout(recovery[kind]); recovery[kind] = null;
  }
}

function schedulePeerRecovery(key, pc) {
  if (!state.connected || !state.room || state.peers.get(key) !== pc) return;
  const recovery = recoveryFor(key);
  if (recovery.timer || recovery.followup) return;
  if (recovery.attempts >= RECOVERY_DELAYS.length) {
    logDiagnostic('peer-retries-exhausted', { peer: diagnostics.peer(key.split(':')[1]),
      direction: key.split(':')[0], offer: pc.nexoOfferId, attempt: recovery.attempts });
    updatePeerDiagnostic(key, 'Sem rota', { ice: pc.iceConnectionState || 'failed', attempts: recovery.attempts });
    return;
  }
  const attempt = ++recovery.attempts;
  logDiagnostic('peer-retry-scheduled', { peer: diagnostics.peer(key.split(':')[1]),
    direction: key.split(':')[0], offer: pc.nexoOfferId, attempt, delayMs: RECOVERY_DELAYS[attempt - 1] });
  updatePeerDiagnostic(key, 'Reconectando', { ice: pc.iceConnectionState || 'checking', attempts: attempt });
  recovery.timer = setTimeout(async () => {
    recovery.timer = null;
    if (state.peers.get(key) !== pc || !state.connected || !state.room) return;
    const id = key.slice(key.indexOf(':') + 1);
    try {
      if (key.startsWith('out:')) await createOffer(id);
      else {
        // O receptor solicita nova oferta ao dono da transmissão, sem recriar a sala.
        logDiagnostic('peer-retry-request', { peer: diagnostics.peer(id), direction: 'in', offer: pc.nexoOfferId });
        send({ type: 'webrtc-retry', to: id, streamId: id });
        recovery.followup = setTimeout(() => {
          recovery.followup = null;
          if (state.peers.get(key) === pc && pc.connectionState !== 'connected') schedulePeerRecovery(key, pc);
        }, 7000);
      }
    } catch (error) {
      logDiagnostic('peer-retry-error', { peer: diagnostics.peer(id), direction: key.split(':')[0],
        offer: pc.nexoOfferId, reason: 'negotiation' });
      console.warn('Não foi possível recuperar', key, error);
      if (state.peers.get(key) === pc) schedulePeerRecovery(key, pc);
    }
  }, RECOVERY_DELAYS[attempt - 1]);
}

function onPeerConnectivity(key, pc) {
  if (state.peers.get(key) !== pc) return;
  const status = pc.connectionState;
  const ice = pc.iceConnectionState;
  if (status === 'connected' || ice === 'connected' || ice === 'completed') {
    cancelRecoveryTimers(state.peerRecovery.get(key));
    state.peerRecovery.delete(key);
    updatePeerDiagnostic(key, 'Conectado', { ice, attempts: 0, errorCode: null });
  } else if (status === 'failed' || ice === 'failed') {
    schedulePeerRecovery(key, pc);
  } else if (status === 'disconnected' || ice === 'disconnected') {
    const recovery = recoveryFor(key);
    if (!recovery.watchdog) recovery.watchdog = setTimeout(() => {
      recovery.watchdog = null;
      if (state.peers.get(key) === pc && pc.connectionState !== 'connected') schedulePeerRecovery(key, pc);
    }, 5000);
    updatePeerDiagnostic(key, 'Instável', { ice, attempts: recovery.attempts });
  } else if (!state.peerRecovery.get(key)?.timer) updatePeerDiagnostic(key, 'Negociando', { ice });
}

function noteCandidate(key, pc, side, candidate) {
  const type = candidateType(candidate);
  const counts = candidateCounts.get(pc) || { local: {}, remote: {} };
  counts[side][type] = (counts[side][type] || 0) + 1;
  candidateCounts.set(pc, counts);
  const current = state.peerDiagnostics.get(key) || {};
  state.peerDiagnostics.set(key, { ...current, local: { ...counts.local }, remote: { ...counts.remote } });
  const count = counts[side][type];
  if (count <= 3 || count % 10 === 0) logDiagnostic('ice-candidate', {
    peer: diagnostics.peer(key.split(':')[1]), direction: key.split(':')[0],
    offer: pc.nexoOfferId, phase: side, candidateType: type, count,
  });
}

function makePeer(id, direction, streamId, offerId = 'legacy') {
  const key = direction + ':' + id;
  const queueKey = `${key}|${offerId}`;
  const earlyCandidates = state.pendingIce.get(queueKey);
  closePeer(key, true);
  if (earlyCandidates) state.pendingIce.set(queueKey, earlyCandidates);
  const pc = new RTCPeerConnection({ iceServers: state.iceServers });
  pc.nexoOfferId = offerId;
  state.peers.set(key, pc);
  candidateCounts.set(pc, { local: {}, remote: {} });
  logDiagnostic('peer-created', { peer: diagnostics.peer(id), direction, offer: offerId });
  updatePeerDiagnostic(key, 'Negociando', { ice: 'new', errorCode: null, attempts: recoveryFor(key).attempts });
  pc.onicecandidate = event => {
    if (state.peers.get(key) !== pc) return;
    if (event.candidate) {
      noteCandidate(key, pc, 'local', event.candidate);
      const ok = send({ type: 'webrtc-ice', to: id, streamId, offerId, candidate: event.candidate.toJSON() });
      if (!ok) logDiagnostic('ice-send-failed', { peer: diagnostics.peer(id), direction, offer: offerId });
    } else logDiagnostic('ice-complete', { peer: diagnostics.peer(id), direction, offer: offerId });
  };
  pc.onconnectionstatechange = () => onPeerConnectivity(key, pc);
  pc.oniceconnectionstatechange = () => onPeerConnectivity(key, pc);
  pc.onsignalingstatechange = () => {
    if (state.peers.get(key) === pc) logDiagnostic('peer-signaling', {
      peer: diagnostics.peer(id), direction, offer: offerId, signaling: pc.signalingState });
  };
  pc.onicegatheringstatechange = () => {
    if (state.peers.get(key) === pc) logDiagnostic('ice-gathering', {
      peer: diagnostics.peer(id), direction, offer: offerId, gathering: pc.iceGatheringState });
  };
  pc.onicecandidateerror = event => {
    if (state.peers.get(key) === pc) {
      logDiagnostic('ice-error', { peer: diagnostics.peer(id), direction,
        offer: offerId, errorCode: Number(event.errorCode) || 0 });
      updatePeerDiagnostic(key, 'Negociando', { errorCode: event.errorCode || 'ICE', ice: pc.iceConnectionState });
    }
  };
  recoveryFor(key).watchdog = setTimeout(() => {
    const recovery = state.peerRecovery.get(key);
    if (recovery) recovery.watchdog = null;
    if (state.peers.get(key) === pc && pc.connectionState !== 'connected' &&
      pc.iceConnectionState !== 'connected' && pc.iceConnectionState !== 'completed') schedulePeerRecovery(key, pc);
  }, 18000);
  if (direction === 'in') {
    pc.ontrack = event => {
      if (state.peers.get(key) !== pc) return;
      logDiagnostic('remote-track', { peer: diagnostics.peer(id), direction, offer: offerId,
        kind: event.track?.kind || 'unknown' });
      const stream = event.streams?.[0];
      if (stream) {
        state.remoteStreams.set(id, stream);
        if (!state.watchingId) state.watchingId = id;
        renderStreams(); renderPlayer();
      }
    };
  }
  return pc;
}

async function applyIce(key) {
  const pc = state.peers.get(key);
  if (!pc?.remoteDescription) return;
  const queueKey = `${key}|${pc.nexoOfferId}`;
  const queue = state.pendingIce.get(queueKey) || [];
  state.pendingIce.delete(queueKey);
  if (queue.length) logDiagnostic('ice-queue-flush', { peer: diagnostics.peer(key.split(':')[1]),
    direction: key.split(':')[0], offer: pc.nexoOfferId, queued: queue.length });
  for (const candidate of queue) {
    noteCandidate(key, pc, 'remote', candidate);
    try { await pc.addIceCandidate(candidate); }
    catch (_) { logDiagnostic('ice-add-failed', { peer: diagnostics.peer(key.split(':')[1]),
      direction: key.split(':')[0], offer: pc.nexoOfferId }); }
  }
}

async function createOffer(id) {
  if (!state.stream || !state.connected || id === state.room?.participantId || state.outgoingOffers.has(id)) return;
  state.outgoingOffers.add(id);
  try {
    const offerId = `${Date.now().toString(36)}-${++state.offerCounter}-${Math.random().toString(36).slice(2, 8)}`;
    logDiagnostic('offer-start', { peer: diagnostics.peer(id), direction: 'out', offer: offerId });
    const pc = makePeer(id, 'out', state.room.participantId, offerId);
    for (const track of state.stream.getTracks()) {
      if (track.kind === 'video') {
        const outboundVideo = (state.streamPaused && state.pausedVideoTrack) ? state.pausedVideoTrack : track;
        try {
          const transceiver = pc.addTransceiver(outboundVideo, { direction: 'sendonly', streams: [state.stream],
            sendEncodings: [{ maxBitrate: currentBitrate(),
              maxFramerate: settings.quality.endsWith('60') ? 60 : 30 }] });
          applyPreferredVideoCodec(transceiver);
        } catch (_) { pc.addTrack(outboundVideo, state.stream); }
      } else pc.addTrack(track, state.stream);
    }
    const sender = pc.getSenders().find(s => s.track?.kind === 'video');
    if (sender) await configureVideoSender(sender);
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    if (state.peers.get('out:' + id) === pc)
      logDiagnostic(send({ type: 'webrtc-offer', to: id, streamId: state.room.participantId,
        offerId, sdp: pc.localDescription.sdp }) ? 'offer-sent' : 'offer-send-failed',
        { peer: diagnostics.peer(id), direction: 'out', offer: offerId });
  } catch (error) {
    logDiagnostic('offer-error', { peer: diagnostics.peer(id), direction: 'out', reason: 'negotiation' });
    throw error;
  } finally { state.outgoingOffers.delete(id); }
}

async function configureVideoSender(sender) {
  try {
    const parameters = sender.getParameters();
    if (!parameters.encodings?.length) return;
    parameters.encodings[0].maxBitrate = currentBitrate();
    parameters.encodings[0].maxFramerate = settings.quality.endsWith('60') ? 60 : 30;
    await sender.setParameters(parameters);
  } catch (_) { /* encoder ou driver pode restringir a taxa solicitada */ }
}

async function receiveOffer(msg) {
  if (msg.streamId !== msg.from) { logDiagnostic('offer-rejected', { reason: 'stream-mismatch' }); return; }
  const offerId = msg.offerId || 'legacy';
  if (offerId !== 'legacy' && state.peers.get('in:' + msg.from)?.nexoOfferId === offerId) {
    logDiagnostic('offer-duplicate', { peer: diagnostics.peer(msg.from), offer: offerId }); return;
  }
  const pc = makePeer(msg.from, 'in', msg.streamId, offerId);
  await pc.setRemoteDescription({ type: 'offer', sdp: msg.sdp });
  logDiagnostic('offer-applied', { peer: diagnostics.peer(msg.from), direction: 'in', offer: offerId });
  await applyIce('in:' + msg.from);
  const answer = await pc.createAnswer();
  await pc.setLocalDescription(answer);
  if (state.peers.get('in:' + msg.from) === pc)
    logDiagnostic(send({ type: 'webrtc-answer', to: msg.from, streamId: msg.streamId,
      offerId, sdp: pc.localDescription.sdp }) ? 'answer-sent' : 'answer-send-failed',
      { peer: diagnostics.peer(msg.from), direction: 'in', offer: offerId });
}

async function receiveAnswer(msg) {
  if (msg.streamId !== state.room?.participantId) { logDiagnostic('answer-rejected', { reason: 'stream-mismatch' }); return; }
  const pc = state.peers.get('out:' + msg.from);
  if (!pc || pc.signalingState !== 'have-local-offer') {
    logDiagnostic('answer-rejected', { peer: diagnostics.peer(msg.from), reason: 'peer-not-ready' }); return;
  }
  if (msg.offerId && msg.offerId !== pc.nexoOfferId) {
    logDiagnostic('answer-rejected', { peer: diagnostics.peer(msg.from), reason: 'stale-round' }); return;
  }
  await pc.setRemoteDescription({ type: 'answer', sdp: msg.sdp });
  logDiagnostic('answer-applied', { peer: diagnostics.peer(msg.from), direction: 'out', offer: pc.nexoOfferId });
  await applyIce('out:' + msg.from);
}

async function receiveIce(msg) {
  const direction = msg.streamId === state.room?.participantId ? 'out' : 'in';
  if (direction === 'in' && msg.streamId !== msg.from) { logDiagnostic('ice-rejected', { reason: 'stream-mismatch' }); return; }
  const key = direction + ':' + msg.from;
  const pc = state.peers.get(key);
  const offerId = msg.offerId || pc?.nexoOfferId || 'legacy';
  if (!pc || pc.nexoOfferId !== offerId || !pc.remoteDescription) {
    const queueKey = `${key}|${offerId}`;
    const queue = state.pendingIce.get(queueKey) || [];
    if (queue.length < 80) queue.push(msg.candidate);
    state.pendingIce.set(queueKey, queue);
    if (queue.length === 1 || queue.length === 80) logDiagnostic('ice-queued', {
      peer: diagnostics.peer(msg.from), direction, offer: offerId, queued: queue.length });
    return;
  }
  noteCandidate(key, pc, 'remote', msg.candidate);
  try { await pc.addIceCandidate(msg.candidate); }
  catch (_) { logDiagnostic('ice-add-failed', { peer: diagnostics.peer(msg.from), direction, offer: offerId }); }
}

function closePeer(key, preserveRecovery = false) {
  const pc = state.peers.get(key);
  if (pc) { logDiagnostic('peer-closed', { peer: diagnostics.peer(key.split(':')[1]),
    direction: key.split(':')[0], offer: pc.nexoOfferId }); pc.close(); state.peers.delete(key); }
  for (const queueKey of state.pendingIce.keys()) if (queueKey.startsWith(key + '|')) state.pendingIce.delete(queueKey);
  cancelRecoveryTimers(state.peerRecovery.get(key));
  if (!preserveRecovery) {
    state.peerRecovery.delete(key);
    state.peerDiagnostics.delete(key);
    renderDiagnostics();
  }
}
function closePeersFor(id) {
  closePeer('in:' + id); closePeer('out:' + id);
}
function closeAllPeers() {
  for (const id of [...state.peers.keys()]) closePeer(id);
  state.pendingIce.clear();
  state.outgoingOffers.clear();
}

async function chooseSource() {
  if (!state.connected) return toast('Aguarde a conexão com o servidor.', true);
  try {
    const sources = await window.nexo.sources();
    const grid = $('source-grid'); grid.replaceChildren();
    if (!sources.length) return toast('Nenhuma janela ou monitor disponível.', true);
    for (const source of sources) {
      const btn = document.createElement('button'); btn.className = 'source-item';
      const image = document.createElement('img'); image.src = source.image; image.alt = '';
      const name = document.createElement('span'); name.textContent = source.name;
      btn.append(image, name);
      btn.addEventListener('click', () => beginShare(source));
      grid.append(btn);
    }
    $('source-modal').classList.remove('hidden');
  } catch (error) { toast('Não foi possível listar telas: ' + error.message, true); }
}

async function shareLastUsedSource() {
  if (!state.room || !state.connected) return toast('Entre em uma sala conectada para compartilhar.', true);
  if (!lastUsedSource?.name) return chooseSource();
  try {
    const sources = await window.nexo.sources();
    const exact = sources.find(item => item.id === lastUsedSource.id) ||
      sources.find(item => item.name === lastUsedSource.name);
    if (exact) {
      closeShareMenuModal(false);
      await beginShare(exact);
      return true;
    }
    toast(`"${lastUsedSource.name}" não está aberta agora. Escolha outra origem.`);
    await chooseSource();
    return false;
  } catch (error) {
    toast('Não foi possível abrir a última tela: ' + error.message, true);
    return false;
  }
}

async function quickToggleSmartShare() {
  if (quickShareBusy) return;
  if (!state.room) {
    toast('Entre em uma sala para compartilhar a tela.');
    return;
  }
  if (state.stream) {
    stopSharing(true);
    toast('Transmissão encerrada (Ctrl+Shift+F10).');
    return;
  }
  quickShareBusy = true;
  try {
    const smart = await window.nexo.smartShareTarget();
    if (smart?.source?.id) {
      closeShareMenuModal(false);
      await beginShare(smart.source);
      if (smart.mode === 'fullscreen-window') {
        toast(`Tela cheia detectada · Compartilhando ${smart.source.name}`);
      } else if (smart.mode === 'fullscreen-monitor') {
        toast(`Tela cheia detectada · Compartilhando ${smart.source.name}`);
      } else {
        toast(`Compartilhando tela toda (${smart.source.name})`);
      }
      return;
    }
    await quickToggleFullScreenShare();
  } catch (_) {
    await quickToggleFullScreenShare();
  } finally {
    quickShareBusy = false;
  }
}

async function handleGlobalToggleShare() {
  if (!state.room) return;
  if (state.stream) {
    stopSharing();
    toast('Transmissão encerrada pelo atalho global (Ctrl+Shift+F10).');
    return;
  }
  if (typeof window.nexo?.smartShareTarget === 'function') {
    await quickToggleSmartShare();
    return;
  }
  if (lastUsedSource) {
    await shareLastUsedSource();
    return;
  }
  await quickToggleFullScreenShare();
}

async function beginShare(source) {
  $('source-modal').classList.add('hidden');
  isSwitchingSource = !!state.stream;
  try {
    await window.nexo.selectSource({ id: source.id, audio: false });
    const quality = {
      '720-30': [1280, 720, 30], '720-60': [1280, 720, 60],
      '1080-30': [1920, 1080, 30], '1080-60': [1920, 1080, 60],
      '1440-30': [2560, 1440, 30], '1440-60': [2560, 1440, 60],
    }[settings.quality] || [1280, 720, 60];
    const display = await navigator.mediaDevices.getDisplayMedia({
      audio: false, video: { width: { ideal: quality[0] }, height: { ideal: quality[1] },
        frameRate: { ideal: quality[2], max: quality[2] } },
    });
    if (!state.room) { display.getTracks().forEach(t => t.stop()); return; }
    try {
      await display.getVideoTracks()[0]?.applyConstraints({
        width: { ideal: quality[0] }, height: { ideal: quality[1] },
        frameRate: { ideal: quality[2], max: quality[2] },
      });
    } catch (_) { /* o driver pode reduzir a resolução ou a taxa de quadros */ }
    const stream = new MediaStream(display.getVideoTracks());
    let hasAudio = false;
    let newAudioContext = null;
    let newAudioNode = null;
    if (settings.audio) {
      try {
        newAudioContext = new AudioContext({ sampleRate: 48000 });
        await newAudioContext.audioWorklet.addModule('./audio-worklet.js');
        newAudioNode = new AudioWorkletNode(newAudioContext, 'nexo-pcm', { outputChannelCount: [2] });
        const destination = newAudioContext.createMediaStreamDestination();
        newAudioNode.connect(destination);
        const info = await window.nexo.audioStart(source.id);
        if (info.sampleRate !== 48000 || info.channels !== 2) throw new Error('Formato inesperado do áudio.');
        await newAudioContext.resume();
        destination.stream.getAudioTracks().forEach(track => stream.addTrack(track));
        hasAudio = true;
      } catch (audioError) {
        await window.nexo.audioStop();
        newAudioNode?.disconnect(); newAudioNode = null;
        await newAudioContext?.close().catch(() => {}); newAudioContext = null;
        toast('Vídeo iniciado sem áudio: ' + audioError.message, true);
      }
    } else if (isSwitchingSource) {
      await window.nexo.audioStop().catch(() => {});
    }
    const previousStream = state.stream;
    const previousContext = state.audioContext;
    const previousNode = state.audioNode;
    state.audioContext = newAudioContext;
    state.audioNode = newAudioNode;
    state.stream = stream;
    state.streamPaused = false;
    clearPausedVideoTrack();
    lastSharedSourceId = source.id;
    saveLastUsedSource(source);
    // Evita retransmitir o áudio recebido pelo Nexo durante captura do monitor
    // e oculta a própria prévia por padrão em tela cheia (evita espelho infinito).
    const isFullMonitor = source.id.startsWith('screen:');
    state.muteIncomingWhileSharingScreen = isFullMonitor;
    state.selfPreviewHidden = isFullMonitor;
    const videoTracks = stream.getVideoTracks();
    if (videoTracks[0]) videoTracks[0].onended = () => { if (state.stream === stream) stopSharing(); };
    state.watchingId = state.room.participantId;
    const actual = stream.getVideoTracks()[0]?.getSettings() || {};
    state.participants.get(state.room.participantId).live = true;
    if (previousStream) {
      // Troca a origem do vídeo sem fechar a sala ou recriar os peers existentes.
      for (const [key, pc] of state.peers) {
        if (!key.startsWith('out:')) continue;
        const videoSender = pc.getSenders().find(s => s.track?.kind === 'video');
        const audioSender = pc.getSenders().find(s => s.track?.kind === 'audio');
        try {
          if (videoSender) { await videoSender.replaceTrack(stream.getVideoTracks()[0]); await configureVideoSender(videoSender); }
          if (audioSender) await audioSender.replaceTrack(stream.getAudioTracks()[0] || null);
          if (!audioSender && stream.getAudioTracks().length) await createOffer(key.slice(4));
        } catch (error) { console.warn('Renegociando transmissão com', key, error); await createOffer(key.slice(4)); }
      }
      for (const track of previousStream.getTracks()) { track.onended = null; track.stop(); }
      previousNode?.disconnect(); await previousContext?.close().catch(() => {});
    }
    renderStreams(); renderPlayer();
    send({ type: 'stream-status', live: true });
    if (!previousStream) {
      playNotificationSound('self-stream');
      for (const member of state.participants.values()) {
        if (member.id !== state.room.participantId && member.connected) await createOffer(member.id);
      }
    }
    toast(`${quality[1]}p · ${Math.round(actual.frameRate || quality[2])} FPS · ${hasAudio ? 'áudio incluído' : 'sem áudio'}`);
    startStats();
  } catch (error) {
    toast('Falha na captura: ' + (error.message || 'Permissão negada.'), true);
  } finally { isSwitchingSource = false; }
}

function clearPausedVideoTrack() {
  if (state.pausedCanvasStream) {
    for (const t of state.pausedCanvasStream.getTracks()) {
      try { t.stop(); } catch (_) { /* ok */ }
    }
  }
  state.pausedCanvasStream = null;
  state.pausedVideoTrack = null;
}

function createPausedVideoTrack() {
  if (state.pausedVideoTrack) return state.pausedVideoTrack;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 1280;
    canvas.height = 720;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = '#151618';
      ctx.fillRect(0, 0, 1280, 720);
      ctx.fillStyle = '#202226';
      ctx.strokeStyle = '#34373a';
      ctx.lineWidth = 2;
      ctx.beginPath();
      if (typeof ctx.roundRect === 'function') ctx.roundRect(380, 235, 520, 250, 20);
      else ctx.rect(380, 235, 520, 250);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#e4a86c';
      ctx.fillRect(618, 286, 14, 48);
      ctx.fillRect(648, 286, 14, 48);

      ctx.fillStyle = '#eceef1';
      ctx.font = '600 32px Inter, Segoe UI, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Transmissão pausada', 640, 388);

      ctx.fillStyle = '#9aa0a8';
      ctx.font = '400 19px Inter, Segoe UI, sans-serif';
      ctx.fillText('O apresentador pausou temporariamente a tela', 640, 428);
    }
    if (typeof canvas.captureStream === 'function') {
      const pausedStream = canvas.captureStream(2);
      const track = pausedStream.getVideoTracks()[0] || null;
      if (track) {
        state.pausedCanvasStream = pausedStream;
        state.pausedVideoTrack = track;
        return track;
      }
    }
  } catch (_) { /* fallback abaixo */ }
  return null;
}

async function togglePauseSharing(forceState = null) {
  if (!state.stream) return false;
  const nextPaused = typeof forceState === 'boolean' ? forceState : !state.streamPaused;
  if (nextPaused === state.streamPaused) return state.streamPaused;

  state.streamPaused = nextPaused;
  const originalVideoTrack = state.stream.getVideoTracks()[0] || null;
  let outboundTrack = originalVideoTrack;

  if (nextPaused) {
    outboundTrack = createPausedVideoTrack() || originalVideoTrack;
    if (!state.pausedVideoTrack && originalVideoTrack) originalVideoTrack.enabled = false;
  } else {
    if (originalVideoTrack) originalVideoTrack.enabled = true;
  }

  for (const audioTrack of state.stream.getAudioTracks()) {
    audioTrack.enabled = !nextPaused;
  }

  for (const [key, pc] of state.peers) {
    if (!key.startsWith('out:') || typeof pc.getSenders !== 'function') continue;
    const videoSender = pc.getSenders().find(s => s.track?.kind === 'video');
    if (videoSender && outboundTrack && typeof videoSender.replaceTrack === 'function') {
      try { await videoSender.replaceTrack(outboundTrack); } catch (_) { /* ok */ }
    }
  }

  if (!nextPaused) clearPausedVideoTrack();
  setLive(true);
  renderPlayer();
  playNotificationSound(nextPaused ? 'pause' : 'resume');
  toast(nextPaused ? 'Transmissão pausada (tela e som ocultos).' : 'Transmissão retomada!');
  return state.streamPaused;
}

function stopSharing(broadcastStop = true) {
  if (!state.stream) return;
  const stream = state.stream;
  state.stream = null;
  state.streamPaused = false;
  state.selfPreviewHidden = false;
  clearPausedVideoTrack();
  lastSharedSourceId = null;
  state.muteIncomingWhileSharingScreen = false;
  for (const track of stream.getTracks()) { track.onended = null; track.stop(); }
  window.nexo.audioStop().catch(() => {});
  state.audioNode?.disconnect(); state.audioNode = null;
  state.audioContext?.close().catch(() => {}); state.audioContext = null;
  for (const key of [...state.peers.keys()]) if (key.startsWith('out:')) closePeer(key);
  if (!state.room) { clearInterval(state.statsTimer); state.statsTimer = null; }
  if (state.room?.participantId && state.participants.has(state.room.participantId))
    state.participants.get(state.room.participantId).live = false;
  if (state.watchingId === state.room?.participantId) state.watchingId = null;
  $('share-menu').classList.add('hidden');
  renderStreams(); selectFirstLive();
  if (broadcastStop) send({ type: 'stream-status', live: false });
}

async function collectLiveStats() {
  if (!state.room) return;
  const watchingSelf = state.watchingId === state.room.participantId;
  const targetEntry = (!watchingSelf && state.watchingId && state.peers.has('in:' + state.watchingId))
    ? ['in:' + state.watchingId, state.peers.get('in:' + state.watchingId)]
    : [...state.peers.entries()].find(([key]) => key.startsWith('out:')) || null;
  if (!targetEntry) {
    state.liveStats = null;
    renderStreamStats();
    return;
  }
  const [peerKey, pc] = targetEntry;
  if (typeof pc?.getStats !== 'function') return;
  try {
    const stats = await pc.getStats();
    let rtt = null, fps = null, width = 0, height = 0, pair = null;
    const candidates = new Map();
    stats.forEach(s => {
      if (s.type === 'local-candidate' || s.type === 'remote-candidate') candidates.set(s.id, s);
      if (s.type === 'candidate-pair' && (s.selected || s.nominated || s.state === 'succeeded')) {
        if (!pair || s.selected || s.nominated) pair = s;
        if (typeof s.currentRoundTripTime === 'number') rtt = s.currentRoundTripTime;
      }
      if ((s.type === 'outbound-rtp' || s.type === 'inbound-rtp') && s.kind === 'video') {
        if (typeof s.framesPerSecond === 'number') fps = s.framesPerSecond;
        if (typeof s.frameWidth === 'number' && s.frameWidth > 0) width = s.frameWidth;
        if (typeof s.frameHeight === 'number' && s.frameHeight > 0) height = s.frameHeight;
      }
    });
    const localType = pair ? candidates.get(pair.localCandidateId)?.candidateType : null;
    const remoteType = pair ? candidates.get(pair.remoteCandidateId)?.candidateType : null;
    const route = localType === 'relay' || remoteType === 'relay'
      ? 'relay'
      : (localType === 'srflx' || remoteType === 'srflx' ? 'srflx' : (localType || remoteType || null));
    const rttMs = typeof rtt === 'number' ? Math.round(rtt * 1000) : null;
    state.liveStats = { width, height, fps, rttMs, route };
    renderStreamStats();
    if (peerKey.startsWith('in:') && state.remoteStreams.has(peerKey.slice(3))) {
      if (videoStallTracker.key !== peerKey) videoStallTracker = { key: peerKey, zeroTicks: 0 };
      if (fps === 0) videoStallTracker.zeroTicks++;
      else if (typeof fps === 'number' && fps > 0) videoStallTracker.zeroTicks = 0;
      $('video-stall-banner').classList.toggle('hidden', videoStallTracker.zeroTicks < 3);
    } else {
      $('video-stall-banner').classList.add('hidden');
    }
    if (peerKey.startsWith('out:')) {
      const metrics = [];
      if (typeof fps === 'number') metrics.push(`${Math.round(fps)} fps`);
      if (typeof rttMs === 'number') metrics.push(`${rttMs} ms RTT`);
      const recovering = [...state.peerDiagnostics.values()].some(item =>
        item.state === 'Sem rota' || item.state === 'Reconectando' || item.state === 'Instável');
      if (metrics.length && !recovering) $('connection-info').textContent = metrics.join(' • ');
    }
  } catch (_) { /* conexão já encerrada */ }
}

function startStats() {
  clearInterval(state.statsTimer);
  state.statsTimer = setInterval(collectLiveStats, 2000);
}

function setAccent(name) {
  if (!accents[name]) return;
  settings.accent = name;
  document.documentElement.style.setProperty('--accent', accents[name]);
  document.querySelectorAll('.swatch').forEach(b => {
    b.classList.toggle('chosen', b.dataset.accent === name);
    b.setAttribute('aria-pressed', String(b.dataset.accent === name));
  });
  persistSettings();
}

function setTheme(name, chooseMatchingAccent = true) {
  const theme = themes[name]; if (!theme) return;
  settings.theme = name;
  const root = document.documentElement;
  root.dataset.theme = name;
  for (const key of ['bg', 'panel', 'panel2', 'title', 'stroke'])
    root.style.setProperty('--' + (key === 'title' ? 'titlebar' : key), theme[key]);
  document.querySelectorAll('.theme-option').forEach(button => {
    const selected = button.dataset.theme === name;
    button.classList.toggle('chosen', selected);
    button.setAttribute('aria-pressed', String(selected));
  });
  if (chooseMatchingAccent) setAccent(theme.accent);
  persistSettings();
}

// Interface v0.4: configurações nunca desmontam a sala nem os players.
function showSettingsPage(page) {
  for (const name of ['general', 'stream', 'audio', 'appearance', 'updates'])
    $('settings-' + name).classList.toggle('hidden', name !== page);
  document.querySelectorAll('.settings-tab').forEach(btn => {
    btn.classList.toggle('selected', btn.dataset.settings === page);
    btn.setAttribute('aria-current', btn.dataset.settings === page ? 'page' : 'false');
  });
}
function openSettings(page = 'general') {
  settingsOpen = true; closeShareMenuModal(false);
  $('settings-overlay').classList.remove('hidden');
  showSettingsPage(page);
  $('close-settings').focus();
}
function closeSettings() { settingsOpen = false; $('settings-overlay').classList.add('hidden'); revealFullscreenControls(); }

async function applyTransmissionPreferences() {
  settings.quality = $('quality').value;
  settings.bitrate = $('bitrate').value;
  settings.videoCodec = $('video-codec').value;
  $('quick-quality').value = settings.quality;
  $('quick-bitrate').value = settings.bitrate;
  syncCustomSelects();
  persistSettings();
  for (const [key, pc] of state.peers) {
    if (!key.startsWith('out:')) continue;
    const sender = pc.getSenders().find(item => item.track?.kind === 'video');
    if (sender) await configureVideoSender(sender);
  }
}

function setAudioMix(enabled) {
  settings.mixAllAudio = !!enabled; persistSettings(); updateAudioControls();
}

function chooseHomeAction(action) {
  closeSpaceCreateModal(false);
  closeSpaceJoinModal(false);
  const accountName = account.user ? (account.user.displayName || account.user.username || '').trim() : '';
  if (action === 'create' && accountName) {
    $('home-nickname').value = accountName;
    createRoom();
    return;
  }
  activeHomeAction = action;
  const hideNickname = !!accountName;
  const remembered = accountName || localStorage.getItem('nexoNickname') || '';
  $('home-nickname').value = remembered;
  $('home-nickname-field').classList.toggle('hidden', hideNickname);
  $('home-fields').classList.remove('hidden');
  $('home-fields-title').textContent = action === 'create' ? 'Criar sala rápida' : 'Entrar com código';
  $('home-fields-subtitle').textContent = action === 'create'
    ? 'Um código temporário de 4 dígitos será gerado para o seu grupo.'
    : (hideNickname ? 'Digite o código de 4 dígitos da sala.' : 'Digite seu apelido e o código de 4 dígitos da sala.');
  $('home-code-field').classList.toggle('hidden', action !== 'join');
  $('home-submit').textContent = action === 'create' ? 'Criar sala' : 'Entrar na sala';
  openModal('modal-quick-room', {
    focusEl: (action === 'join' && (hideNickname || remembered.trim())) ? $('invite-code') : $('home-nickname'),
    onClose: () => { $('home-fields').classList.add('hidden'); activeHomeAction = null; },
  });
}

async function exitFullscreen() {
  if (document.fullscreenElement) await document.exitFullscreen();
  if (document.body.classList.contains('native-fullscreen')) {
    await window.nexo.fullscreen(false);
    document.body.classList.remove('native-fullscreen');
  }
  syncFullscreenControls();
}
async function enterFullscreen() {
  if (fullscreenActive()) return exitFullscreen();
  try { await $('screen-container').requestFullscreen(); }
  catch (_) {
    await window.nexo.fullscreen(true);
    document.body.classList.add('native-fullscreen');
  }
  syncFullscreenControls();
}

const changelog = [
  { version: '1.0.0', title: 'Nexo Screen Open Source — Edição Self-Hosted', changes: [
    'Transmissão de tela WebRTC P2P/TURN em até 1440p 60 FPS com seleção de codec (H.264, VP9, AV1), Modo Grade, Picture-in-Picture nativo e Mini-Player flutuante arrastável.',
    'Captura nativa de áudio no Windows em C++17 (WASAPI Process Loopback) com exclusão automática de chamadas (Discord/voz) para transmissão sem eco e amplificação de volume até 200%.',
    'Atalho global inteligente (Ctrl+Shift+F10) com detecção nativa de jogos e vídeos em tela cheia (NexoWindowProbe.exe) e atalho interno Ctrl Esq + Ctrl Dir.',
    'Salas permanentes com presença ONLINE/OFFLINE em tempo real, convites por @usuário, notificações nativas, Estúdio de Perfil com banners/temas personalizados e salas rápidas de 4 dígitos.',
    'Janela Splash Updater (300×350) com verificação SHA-256, reconexão automática ao servidor com recarregamento limpo nos bastidores e correção completa de zoom ABNT2 (Ctrl +/-/0).',
    'Totalmente configurável para hospedagem própria via server/.env, desktop/config.json, Docker Compose e workflow pronto de GitHub Actions.',
  ]},
];

function renderChangelog() {
  for (const id of ['release-notes', 'changelog-modal-list']) {
    const list = $(id);
    if (!list) continue;
    list.replaceChildren();
    for (const release of changelog) {
      const article = document.createElement('article'); article.className = 'release-entry';
      const title = document.createElement('h4'); title.textContent = release.title;
      const number = document.createElement('small'); number.textContent = `Versão ${release.version}`;
      const changes = document.createElement('ul');
      for (const item of release.changes) { const li = document.createElement('li'); li.textContent = item; changes.append(li); }
      article.append(title, number, changes); list.append(article);
    }
  }
}

function formatMegabytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
}

function syncUpdateActionUI() {
  const info = latestUpdateInfo;
  const dl = updateDownloadState || {};
  const card = $('update-card');
  const title = $('update-status-title');
  const detail = $('update-status-detail');
  const progressWrap = $('update-progress');
  const progressBar = $('update-progress-bar');
  const progressLabel = $('update-progress-label');
  const downloadBtn = $('download-update-btn');
  const installBtn = $('install-update-btn');
  const openBtn = $('open-update-btn');
  const sidebarPill = $('sidebar-update-pill');
  const sidebarPillText = $('sidebar-update-pill-text');
  const changelogAction = $('changelog-open-update');

  const hasInstaller = !!info?.installer?.url && typeof window.nexo?.downloadUpdate === 'function';
  const downloading = dl.status === 'downloading';
  const downloaded = dl.status === 'downloaded' && (!info?.latestVersion || dl.version === info.latestVersion);
  const autoCheckbox = $('auto-download-updates');
  if (autoCheckbox && typeof dl.autoDownloadUpdates === 'boolean') {
    autoCheckbox.checked = dl.autoDownloadUpdates;
  }

  progressWrap.classList.toggle('hidden', !downloading);
  if (downloading) {
    const pct = Math.max(0, Math.min(100, Number(dl.percent) || 0));
    progressBar.style.width = pct + '%';
    const sizes = dl.total > 0 ? ` (${formatMegabytes(dl.transferred)} / ${formatMegabytes(dl.total)})` : '';
    progressLabel.textContent = `${pct}%${sizes}`;
  }

  sidebarPill.classList.toggle('hidden', !downloaded);
  if (downloaded) {
    sidebarPillText.textContent = `Atualizar para v${dl.version}`;
  }

  if (downloaded) {
    card.classList.add('has-update');
    title.textContent = `Atualização pronta: v${dl.version}`;
    detail.textContent = 'Instalador verificado (SHA-256). Clique para reiniciar e instalar agora, ou feche o app para aplicar.';
    downloadBtn.classList.add('hidden');
    installBtn.classList.remove('hidden');
    openBtn.classList.add('hidden');
    changelogAction.textContent = 'Reiniciar e instalar';
    return;
  }

  if (downloading) {
    card.classList.add('has-update');
    title.textContent = `Baixando atualização v${dl.version || info?.latestVersion || ''}...`;
    detail.textContent = 'Você pode continuar usando o Nexo normalmente enquanto o download termina.';
    downloadBtn.classList.add('hidden');
    installBtn.classList.add('hidden');
    openBtn.classList.add('hidden');
    changelogAction.textContent = 'Baixando...';
    return;
  }

  installBtn.classList.add('hidden');
  changelogAction.textContent = hasInstaller ? 'Baixar e atualizar' : 'Baixar atualização';
  if (info?.available && info.latestVersion) {
    card.classList.add('has-update');
    title.textContent = `Nova versão disponível: v${info.latestVersion}`;
    detail.textContent = dl.status === 'error' && dl.error
      ? `Download automático falhou: ${dl.error}`
      : (info.title || 'Baixe e instale diretamente pelo Nexo Screen.');
    downloadBtn.classList.toggle('hidden', !hasInstaller);
    openBtn.classList.remove('hidden');
    openBtn.textContent = hasInstaller ? 'Ver no GitHub' : 'Baixar atualização';
  } else {
    downloadBtn.classList.add('hidden');
  }
}

function renderUpdateStatus(info, { error = false, loading = false } = {}) {
  const card = $('update-card');
  const title = $('update-status-title');
  const detail = $('update-status-detail');
  const openBtn = $('open-update-btn');
  const downloadBtn = $('download-update-btn');
  const installBtn = $('install-update-btn');
  const checkBtn = $('check-updates-btn');
  const footerBtn = $('app-version');
  const banner = $('changelog-update-banner');
  checkBtn.disabled = !!loading;

  if (loading) {
    card.classList.remove('has-update');
    title.textContent = 'Verificando atualizações...';
    detail.textContent = 'Consultando releases oficiais no GitHub.';
    openBtn.classList.add('hidden');
    downloadBtn.classList.add('hidden');
    installBtn.classList.add('hidden');
    return;
  }

  if (error) {
    card.classList.remove('has-update');
    title.textContent = 'Não foi possível verificar agora';
    detail.textContent = typeof error === 'string' && error.trim()
      ? error.trim()
      : 'Verifique sua conexão com a internet e tente novamente.';
    openBtn.classList.add('hidden');
    downloadBtn.classList.add('hidden');
    installBtn.classList.add('hidden');
    return;
  }

  if (!info) {
    card.classList.remove('has-update');
    title.textContent = 'Verificação manual';
    detail.textContent = 'Clique em verificar para consultar novas versões no GitHub.';
    openBtn.classList.add('hidden');
    downloadBtn.classList.add('hidden');
    installBtn.classList.add('hidden');
    return;
  }

  latestUpdateInfo = info;
  if (info.downloadState) updateDownloadState = { ...updateDownloadState, ...info.downloadState };
  if (info.available && info.latestVersion) {
    card.classList.add('has-update');
    footerBtn.classList.add('has-update');
    $('sidebar-open-settings').classList.add('has-update');
    footerBtn.title = `Nova versão disponível (v${info.latestVersion}) — clique para ver`;
    banner.classList.remove('hidden');
    $('changelog-update-title').textContent = `Nova versão disponível: v${info.latestVersion}`;
    $('changelog-update-detail').textContent = info.title || 'Baixe o novo instalador oficial no GitHub.';
    syncUpdateActionUI();
  } else {
    card.classList.remove('has-update');
    title.textContent = 'Você está atualizado';
    detail.textContent = info.latestVersion
      ? `Versão mais recente publicada no GitHub: v${info.latestVersion}.`
      : 'Nenhuma atualização pública mais recente encontrada.';
    openBtn.classList.add('hidden');
    downloadBtn.classList.add('hidden');
    installBtn.classList.add('hidden');
    $('update-progress').classList.add('hidden');
    $('sidebar-update-pill').classList.add('hidden');
    footerBtn.classList.remove('has-update');
    $('sidebar-open-settings').classList.remove('has-update');
    footerBtn.title = 'Ver novidades e histórico de versões';
    banner.classList.add('hidden');
  }
}

async function startInAppUpdateDownload() {
  if (typeof window.nexo?.downloadUpdate !== 'function') {
    return openLatestRelease();
  }
  try {
    const stateResult = await window.nexo.downloadUpdate();
    if (stateResult) {
      updateDownloadState = { ...updateDownloadState, ...stateResult };
      syncUpdateActionUI();
    }
    if (updateDownloadState.status === 'downloaded') {
      toast(`Atualização v${updateDownloadState.version} pronta! Clique em Reiniciar e instalar.`);
    }
  } catch (error) {
    toast('Não foi possível baixar a atualização: ' + error.message, true);
  }
}

async function installDownloadedUpdate() {
  if (typeof window.nexo?.installUpdate !== 'function') return;
  const confirmed = await confirmAction({
    title: `Instalar v${updateDownloadState.version || latestUpdateInfo?.latestVersion || ''} agora?`,
    message: 'O Nexo Screen será fechado por alguns segundos para aplicar a atualização e abrirá automaticamente em seguida.',
    action: 'Reiniciar e instalar',
  });
  if (!confirmed) return;
  try {
    await window.nexo.installUpdate();
  } catch (error) {
    toast('Não foi possível iniciar a instalação: ' + error.message, true);
  }
}

async function checkForAppUpdates({ manual = false } = {}) {
  if (checkingUpdates) return latestUpdateInfo;
  if (typeof window.nexo?.checkUpdates !== 'function') {
    renderUpdateStatus(null);
    return null;
  }
  checkingUpdates = true;
  renderUpdateStatus(null, { loading: true });
  try {
    const info = await window.nexo.checkUpdates();
    renderUpdateStatus(info);
    if (manual) {
      toast(info?.available
        ? `Nova versão disponível: v${info.latestVersion}!`
        : 'Você já está na versão mais recente.');
    }
    return info;
  } catch (err) {
    const cleanMsg = String(err?.message || '').replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/i, '').trim();
    renderUpdateStatus(null, { error: cleanMsg || true });
    if (manual) toast(cleanMsg || 'Não foi possível consultar atualizações.', true);
    return null;
  } finally {
    checkingUpdates = false;
  }
}

async function openLatestRelease() {
  if (!latestUpdateInfo?.url || typeof window.nexo?.openExternalRelease !== 'function') return;
  try {
    await window.nexo.openExternalRelease(latestUpdateInfo.url);
  } catch (error) {
    toast('Não foi possível abrir o link da atualização: ' + error.message, true);
  }
}

function showAuth(mode = 'login') {
  // Ao alternar entre os formulários, nunca deixe uma senha visível na tela.
  resetPasswordVisibility();
  showView('auth');
  $('auth-tabs').classList.remove('hidden');
  $('auth-connection-wait').classList.add('hidden');
  closeModal('auth-backup-card', { restoreFocus: false });
  if (mode === 'recovery') {
    $('auth-login-form').classList.remove('hidden');
    $('auth-register-form').classList.add('hidden');
    $('auth-recovery-form').classList.remove('hidden');
    $('auth-login-tab').className = 'btn primary';
    $('auth-register-tab').className = 'btn secondary';
    $('auth-heading').textContent = 'Bem-vindo ao Nexo.';
    $('auth-description').textContent = 'Entre com seu usuário ou e-mail para continuar.';
    openModal('modal-auth-recovery', {
      focusEl: $('auth-recovery-identifier'),
      onClose: () => {
        resetPasswordVisibility();
        $('auth-recovery-form').classList.add('hidden');
      },
    });
    return;
  }
  closeModal('modal-auth-recovery', { restoreFocus: false });
  $('auth-recovery-form').classList.add('hidden');
  for (const id of ['login', 'register'])
    $(`auth-${id}-form`).classList.toggle('hidden', id !== mode);
  $('auth-login-tab').className = `btn ${mode === 'login' ? 'primary' : 'secondary'}`;
  $('auth-register-tab').className = `btn ${mode === 'register' ? 'primary' : 'secondary'}`;
  $('auth-heading').textContent = mode === 'login' ? 'Bem-vindo ao Nexo.' : 'Crie sua conta.';
  $('auth-description').textContent = mode === 'login' ? 'Entre com seu usuário ou e-mail para continuar.' :
    'Seu perfil e suas salas vão acompanhar você.';
}

function showAccountConnectionWait() {
  showView('auth');
  closeAllModals();
  closeModal('auth-backup-card', { restoreFocus: false });
  $('auth-heading').textContent = 'Vamos conectar você.';
  $('auth-description').textContent = 'Aguardando conexão com o servidor.';
  $('auth-tabs').classList.add('hidden');
  for (const mode of ['login', 'register', 'recovery'])
    $(`auth-${mode}-form`).classList.add('hidden');
  $('auth-connection-wait').classList.remove('hidden');
}

function revealRecoveryCode(code, onContinue) {
  // Nunca persistir códigos de recuperação ou registrá-los em diagnósticos.
  closeModal('modal-auth-recovery', { restoreFocus: false });
  $('auth-recovery-form').classList.add('hidden');
  $('auth-backup-code').textContent = code;
  backupContinue = onContinue;
  openModal('auth-backup-card', { focusEl: $('auth-copy-backup') });
}

function renderAccountProfileButton() {
  const button = $('account-profile');
  if (!account.user) return;
  const initial = (account.user.displayName || account.user.username || 'N').trim().charAt(0).toLocaleUpperCase('pt-BR') || 'N';
  const avatarUrl = avatarUrls.get(account.user.id);
  const avatar = document.createElement('span');
  avatar.className = 'account-profile-avatar';
  avatar.setAttribute('aria-hidden', 'true');
  if (avatarUrl) {
    const img = document.createElement('img');
    img.src = avatarUrl;
    img.alt = '';
    avatar.append(img);
  } else {
    avatar.classList.add('is-initial');
    avatar.dataset.initial = initial;
  }
  const handle = document.createElement('span');
  handle.className = 'account-profile-handle';
  handle.textContent = '@' + account.user.username;
  button.replaceChildren(avatar, handle);

  const sideAvatar = $('sidebar-user-avatar');
  sideAvatar.replaceChildren();
  if (avatarUrl) {
    sideAvatar.classList.remove('is-initial');
    delete sideAvatar.dataset.initial;
    const img = document.createElement('img');
    img.src = avatarUrl;
    img.alt = '';
    sideAvatar.append(img);
  } else {
    sideAvatar.classList.add('is-initial');
    sideAvatar.dataset.initial = initial;
  }
  $('sidebar-user-name').textContent = account.user.displayName || '@' + account.user.username;
}

function showProfileAvatar() {
  const preview = $('profile-avatar-preview'); preview.replaceChildren();
  if (account.user && avatarUrls.get(account.user.id)) {
    const img = document.createElement('img'); img.src = avatarUrls.get(account.user.id); img.alt = 'Foto de perfil';
    preview.append(img);
  } else preview.textContent = (account.user?.displayName || 'N').charAt(0).toUpperCase();
  renderAccountProfileButton();
  renderProfileEditorPreview();
}

function formatMemberSince(iso) {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  try {
    return date.toLocaleDateString('pt-BR', { day: 'numeric', month: 'short', year: 'numeric' });
  } catch (_) {
    return date.toISOString().slice(0, 10);
  }
}

function fillProfileBanner(container, userId, accentColor) {
  if (!container) return;
  container.replaceChildren();
  const safeColor = /^#[0-9a-fA-F]{6}$/.test(accentColor || '') ? accentColor : '#8093ff';
  container.style.setProperty('--profile-accent', safeColor);
  const url = userId ? bannerUrls.get(userId) : null;
  if (url) {
    const img = document.createElement('img');
    img.src = url;
    img.alt = '';
    container.append(img);
  }
}

function fillProfileAvatarNode(node, userId, displayName) {
  if (!node) return;
  node.replaceChildren();
  const url = userId ? avatarUrls.get(userId) : null;
  if (url) {
    const img = document.createElement('img');
    img.src = url;
    img.alt = '';
    node.append(img);
  } else {
    node.textContent = (displayName || 'N').trim().charAt(0).toLocaleUpperCase('pt-BR') || 'N';
  }
}

function hexRelativeLuminance(hex) {
  const clean = normalizeOptionalHex(hex);
  if (!clean) return 0;
  const r = parseInt(clean.slice(1, 3), 16) / 255;
  const g = parseInt(clean.slice(3, 5), 16) / 255;
  const b = parseInt(clean.slice(5, 7), 16) / 255;
  const lin = c => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function applyProfileCardTheme(cardEl, primary, secondary) {
  if (!cardEl) return;
  const bg1 = normalizeOptionalHex(primary);
  const bg2 = bg1 ? (normalizeOptionalHex(secondary) || bg1) : '';
  if (!bg1) {
    cardEl.classList.remove('has-custom-theme', 'is-light-theme', 'is-deep-dark-theme', 'is-bright-white-theme');
    cardEl.style.removeProperty('--profile-bg-1');
    cardEl.style.removeProperty('--profile-bg-2');
    return;
  }
  const avgLum = (hexRelativeLuminance(bg1) + hexRelativeLuminance(bg2)) / 2;
  const isLight = avgLum > 0.42;
  cardEl.classList.add('has-custom-theme');
  cardEl.classList.toggle('is-light-theme', isLight);
  cardEl.classList.toggle('is-deep-dark-theme', !isLight && avgLum < 0.045);
  cardEl.classList.toggle('is-bright-white-theme', isLight && avgLum > 0.84);
  cardEl.style.setProperty('--profile-bg-1', bg1);
  cardEl.style.setProperty('--profile-bg-2', bg2);
}

function renderProfileEditorPreview() {
  if (!account.user) return;
  const name = $('profile-display-name').value.trim() || account.user.displayName || account.user.username || 'Perfil';
  const customStatus = $('profile-custom-status').value.trim();
  const bio = $('profile-bio').value.trim();
  const bg1 = normalizeOptionalHex(activeProfileBgPrimary);
  const bg2 = bg1 ? (normalizeOptionalHex(activeProfileBgSecondary) || bg1) : '';
  $('profile-bio-count').textContent = `${$('profile-bio').value.length}/180`;
  $('profile-preview-name').textContent = name;
  $('settings-username').textContent = '@' + (account.user.username || 'perfil');
  $('profile-preview-since').textContent = formatMemberSince(account.user.createdAt);
  const bioEl = $('profile-preview-bio');
  bioEl.textContent = bio || 'Sem biografia ainda.';
  bioEl.classList.toggle('is-empty', !bio);
  const bubble = $('profile-preview-status-bubble');
  bubble.textContent = customStatus || '+ No que você está pensando?';
  bubble.classList.toggle('is-placeholder', !customStatus);
  fillProfileBanner($('profile-preview-banner'), account.user.id, activeProfileAccent);
  fillProfileBanner($('studio-banner-thumb'), account.user.id, activeProfileAccent);
  fillProfileAvatarNode($('profile-avatar-preview'), account.user.id, name);
  fillProfileAvatarNode($('studio-avatar-thumb'), account.user.id, name);
  applyProfileCardTheme($('profile-editor-preview'), bg1, bg2);
  $('profile-studio-stage').style.setProperty('--profile-accent', bg1 || activeProfileAccent);
  const themePreview = $('profile-theme-preview');
  themePreview.style.setProperty('--theme-preview-1', bg1 || '#23252c');
  themePreview.style.setProperty('--theme-preview-2', bg2 || '#141519');
  $('profile-bg-primary').value = bg1 || '#f5f6f8';
  $('profile-bg-secondary').value = bg2 || '#cfd4dc';
  $('profile-bg-reset').classList.toggle('hidden', !bg1);
  document.querySelectorAll('#profile-theme-presets .studio-theme-preset').forEach(btn => {
    const p1 = normalizeOptionalHex(btn.dataset.bgPrimary);
    const p2 = p1 ? (normalizeOptionalHex(btn.dataset.bgSecondary) || p1) : '';
    btn.classList.toggle('is-selected', p1 === bg1 && p2 === bg2);
  });
  const hasBanner = Boolean(account.user.hasBanner || bannerUrls.get(account.user.id));
  const hasAvatar = Boolean(account.user.hasAvatar || avatarUrls.get(account.user.id));
  $('profile-banner-clear').classList.toggle('hidden', !hasBanner);
  $('profile-avatar-remove-opt').classList.toggle('hidden', !hasAvatar);
  const dirty = isProfileEditorDirty();
  const studioBar = $('profile-studio-bar');
  studioBar.classList.toggle('is-visible', dirty);
  studioBar.setAttribute('aria-hidden', String(!dirty));
  document.querySelectorAll('#profile-color-swatches .profile-color-swatch').forEach(btn => {
    const selected = (btn.dataset.profileColor || '').toLowerCase() === activeProfileAccent.toLowerCase();
    btn.classList.toggle('is-selected', selected);
    btn.setAttribute('aria-checked', String(selected));
  });
}

function renderViewedUserProfile(profile, role = null) {
  if (!profile) return;
  const displayName = profile.displayName || profile.display_name || profile.username || 'Usuário';
  const username = profile.username || '';
  const bio = String(profile.bio || '').trim();
  const customStatus = String(profile.customStatus ?? profile.custom_status ?? '').trim();
  const accentColor = profile.accentColor || profile.accent_color || '#8093ff';
  const bgPrimary = normalizeOptionalHex(profile.profileBgPrimary ?? profile.profile_bg_primary);
  const bgSecondary = normalizeOptionalHex(profile.profileBgSecondary ?? profile.profile_bg_secondary);
  const status = normalizeMemberStatus(profile);
  const statusClass = 'is-' + status.replace('_', '-');

  applyProfileCardTheme($('user-profile-card'), bgPrimary, bgSecondary);
  fillProfileBanner($('user-profile-banner'), profile.id, accentColor);
  fillProfileAvatarNode($('user-profile-avatar'), profile.id, displayName);

  const dot = $('user-profile-dot');
  dot.className = 'member-presence-dot profile-card-dot profile-card-dot--lg ' + statusClass;
  const presence = $('user-profile-presence');
  presence.className = 'member-status-text ' + statusClass;
  presence.textContent = memberStatusLabel(status);

  const bubble = $('user-profile-status-bubble');
  bubble.textContent = customStatus;
  bubble.classList.toggle('hidden', !customStatus);

  $('user-profile-name').textContent = displayName;
  $('user-profile-handle').textContent = username ? '@' + username : '';
  const roleEl = $('user-profile-role');
  if (role) {
    roleEl.textContent = spaceRoleLabel(role);
    roleEl.className = 'space-member-role' + (role === 'owner' ? ' is-owner' : '');
  } else {
    roleEl.className = 'space-member-role hidden';
  }

  const bioEl = $('user-profile-bio');
  bioEl.textContent = bio || 'Sem biografia ainda.';
  bioEl.classList.toggle('is-empty', !bio);

  $('user-profile-since').textContent = formatMemberSince(profile.createdAt || profile.created_at);

  const isSelf = Boolean(account.user?.id && profile.id === account.user.id);
  const sharedWrap = $('user-profile-shared-wrap');
  const sharedCount = Number(profile.sharedSpacesCount);
  if (!isSelf && Number.isFinite(sharedCount) && sharedCount > 0) {
    $('user-profile-shared').textContent = `${sharedCount} ${sharedCount === 1 ? 'sala' : 'salas'}`;
    sharedWrap.classList.remove('hidden');
  } else {
    sharedWrap.classList.add('hidden');
  }
  $('user-profile-actions').classList.toggle('hidden', !isSelf);
}

function clearUserProfileHoverTimers() {
  if (hoverProfileOpenTimer !== null) { clearTimeout(hoverProfileOpenTimer); hoverProfileOpenTimer = null; }
  if (hoverProfileCloseTimer !== null) { clearTimeout(hoverProfileCloseTimer); hoverProfileCloseTimer = null; }
}

function positionHoverProfileCard(anchorEl) {
  const modalBox = $('modal-user-profile').querySelector('.nx-modal--profile-card');
  if (!modalBox || !anchorEl || typeof anchorEl.getBoundingClientRect !== 'function') return;
  const rect = anchorEl.getBoundingClientRect();
  const cardW = 344;
  const cardH = Math.min(modalBox.offsetHeight || 350, window.innerHeight - 24);
  const gap = 18;
  const hasCursor = hoverProfilePoint && Number.isFinite(hoverProfilePoint.x) && Number.isFinite(hoverProfilePoint.y);
  const baseX = hasCursor ? hoverProfilePoint.x : rect.right;
  const baseY = hasCursor ? hoverProfilePoint.y : rect.top;

  // Abre à frente (direita) do cursor; inverte para a esquerda se estiver perto da borda direita.
  let left = baseX + gap;
  if (left + cardW > window.innerWidth - 12) {
    left = baseX - cardW - gap;
  }
  if (left < 12) {
    left = Math.max(12, window.innerWidth - cardW - 12);
  }
  let top = baseY - 28;
  if (top + cardH > window.innerHeight - 12) top = window.innerHeight - cardH - 12;
  if (top < 46) top = 46;

  modalBox.style.left = `${Math.round(left)}px`;
  modalBox.style.top = `${Math.round(top)}px`;
}

function closeUserProfileHoverImmediate() {
  clearUserProfileHoverTimers();
  const backdrop = $('modal-user-profile');
  if (backdrop.classList.contains('is-hover-card')) {
    backdrop.classList.remove('is-hover-card');
    backdrop.classList.add('hidden');
    const modalBox = backdrop.querySelector('.nx-modal--profile-card');
    if (modalBox) { modalBox.style.left = ''; modalBox.style.top = ''; }
    hoverProfileAnchor = null;
    hoverProfilePoint = null;
    hoverProfilePinned = false;
  }
}

function scheduleCloseUserProfileHover() {
  if (hoverProfilePinned) return;
  if (hoverProfileOpenTimer !== null) { clearTimeout(hoverProfileOpenTimer); hoverProfileOpenTimer = null; }
  if (hoverProfileCloseTimer !== null) clearTimeout(hoverProfileCloseTimer);
  hoverProfileCloseTimer = setTimeout(() => {
    hoverProfileCloseTimer = null;
    if (!hoverProfilePinned) closeUserProfileHoverImmediate();
  }, 220);
}

function scheduleOpenUserProfileHover(anchorEl, userLike, { role = null } = {}) {
  if (!userLike?.id || !account.token) return;
  if (hoverProfilePinned) return;
  if (hoverProfileCloseTimer !== null) { clearTimeout(hoverProfileCloseTimer); hoverProfileCloseTimer = null; }
  if (hoverProfileOpenTimer !== null) { clearTimeout(hoverProfileOpenTimer); hoverProfileOpenTimer = null; }
  const backdrop = $('modal-user-profile');
  const alreadyShowingHover = !backdrop.classList.contains('hidden') && backdrop.classList.contains('is-hover-card');
  const delayMs = alreadyShowingHover ? 60 : 260;
  hoverProfileOpenTimer = setTimeout(() => {
    hoverProfileOpenTimer = null;
    if (hoverProfilePinned) return;
    openUserProfileModal(userLike, { role, hoverAnchor: anchorEl });
  }, delayMs);
}

function attachMemberProfileHover(el, userLike, { role = null } = {}) {
  if (!el || !userLike?.id) return;
  el.addEventListener('mouseenter', event => {
    hoverProfilePoint = { x: event.clientX, y: event.clientY };
    scheduleOpenUserProfileHover(el, userLike, { role });
  });
  el.addEventListener('mousemove', event => {
    if (hoverProfileOpenTimer !== null) {
      hoverProfilePoint = { x: event.clientX, y: event.clientY };
    }
  });
  el.addEventListener('mouseleave', () => scheduleCloseUserProfileHover());
}

async function openUserProfileModal(userLike, { role = null, hoverAnchor = null } = {}) {
  if (!userLike?.id || !account.token) return;
  clearUserProfileHoverTimers();
  const userId = userLike.id;
  const cached = profileCache.get(userId);
  const initial = {
    ...(cached || {}),
    ...userLike,
    displayName: userLike.displayName || userLike.display_name || cached?.displayName || userLike.username || 'Usuário',
    bio: userLike.bio ?? cached?.bio ?? '',
    customStatus: userLike.customStatus ?? userLike.custom_status ?? cached?.customStatus ?? '',
    accentColor: userLike.accentColor || userLike.accent_color || cached?.accentColor || '#8093ff',
    profileBgPrimary: userLike.profileBgPrimary ?? userLike.profile_bg_primary ?? cached?.profileBgPrimary ?? '',
    profileBgSecondary: userLike.profileBgSecondary ?? userLike.profile_bg_secondary ?? cached?.profileBgSecondary ?? '',
    createdAt: userLike.createdAt || userLike.created_at || cached?.createdAt || null,
    hasBanner: userLike.hasBanner ?? userLike.has_banner ?? cached?.hasBanner ?? false,
  };
  activeViewedProfile = { id: userId, role, data: initial };
  renderViewedUserProfile(initial, role);
  if (!avatarUrls.has(userId)) loadAvatar(userId);
  if (initial.hasBanner && !bannerUrls.has(userId)) loadBanner(userId);

  const backdrop = $('modal-user-profile');
  const modalBox = backdrop.querySelector('.nx-modal--profile-card');
  if (hoverAnchor) {
    hoverProfilePinned = false;
    hoverProfileAnchor = hoverAnchor;
    backdrop.classList.add('is-hover-card');
    backdrop.classList.remove('hidden');
    positionHoverProfileCard(hoverAnchor);
  } else {
    hoverProfilePinned = true;
    hoverProfileAnchor = null;
    backdrop.classList.remove('is-hover-card');
    if (modalBox) { modalBox.style.left = ''; modalBox.style.top = ''; }
    openModal('modal-user-profile', {
      onClose: () => {
        hoverProfilePinned = false;
        backdrop.classList.remove('is-hover-card');
      },
    });
  }

  try {
    const res = await api(`/api/profiles/${userId}`);
    if (res?.profile) {
      const merged = { ...res.profile };
      if (userLike.status === 'live' || userLike.status === 'in_room') {
        merged.status = userLike.status;
      }
      syncUserProfileMediaVersion(merged);
      profileCache.set(userId, merged);
      if (merged.hasBanner && !bannerUrls.has(userId)) loadBanner(userId);
      if (merged.hasAvatar && !avatarUrls.has(userId)) loadAvatar(userId);
      if (activeViewedProfile?.id === userId && !backdrop.classList.contains('hidden')) {
        activeViewedProfile.data = merged;
        renderViewedUserProfile(merged, role);
        if (backdrop.classList.contains('is-hover-card') && hoverProfileAnchor) {
          positionHoverProfileCard(hoverProfileAnchor);
        }
      }
    }
  } catch (_) { /* mantém os dados iniciais da lista se offline ou servidor antigo */ }
}

function invalidateUserProfileMedia(userId, { reloadAvatar = true, reloadBanner = true } = {}) {
  if (!userId) return;
  const oldAvatar = avatarUrls.get(userId);
  if (oldAvatar) URL.revokeObjectURL(oldAvatar);
  avatarUrls.delete(userId);
  const oldBanner = bannerUrls.get(userId);
  if (oldBanner) URL.revokeObjectURL(oldBanner);
  bannerUrls.delete(userId);
  profileCache.delete(userId);
  if (reloadAvatar) loadAvatar(userId, { force: true });
  if (reloadBanner) loadBanner(userId, { force: true });
}

function syncUserProfileMediaVersion(userLike) {
  const userId = userLike?.id;
  const rawVersion = userLike?.updatedAt ?? userLike?.updated_at;
  if (!userId || !rawVersion) return false;
  const version = String(rawVersion);
  const prev = profileVersionMap.get(userId);
  profileVersionMap.set(userId, version);
  if (prev && prev !== version && userId !== account.user?.id) {
    const wantsAvatar = userLike.hasAvatar !== false && userLike.has_avatar !== false;
    const wantsBanner = Boolean(userLike.hasBanner || userLike.has_banner);
    invalidateUserProfileMedia(userId, { reloadAvatar: wantsAvatar, reloadBanner: wantsBanner });
    return true;
  }
  return false;
}

async function handleRemoteProfileUpdated(userId, updatedAt) {
  if (!userId || userId === account.user?.id || !account.token) return;
  if (updatedAt) profileVersionMap.set(userId, String(updatedAt));
  invalidateUserProfileMedia(userId, { reloadAvatar: true, reloadBanner: false });
  try {
    const res = await api(`/api/profiles/${userId}`);
    if (res?.profile) {
      if (res.profile.updatedAt) profileVersionMap.set(userId, String(res.profile.updatedAt));
      profileCache.set(userId, res.profile);
      if (res.profile.hasBanner) loadBanner(userId, { force: true });
      if (res.profile.hasAvatar) loadAvatar(userId, { force: true });
      for (const p of state.participants.values()) {
        if (p.userId === userId && res.profile.displayName) p.name = res.profile.displayName;
      }
      if (state.room) renderParticipants();
      if (activeViewedProfile?.id === userId && !$('modal-user-profile').classList.contains('hidden')) {
        activeViewedProfile.data = { ...activeViewedProfile.data, ...res.profile };
        renderViewedUserProfile(activeViewedProfile.data, activeViewedProfile.role);
      }
      if (state.view === 'home' && homeWorkspaceMode === 'detail' && selectedSpaceId) {
        loadDetailMembers(selectedSpaceId, { force: true, silent: true });
      }
    }
  } catch (_) { /* mantém cache limpo para próxima abertura */ }
}

async function loadBanner(userId, { force = false } = {}) {
  if (!account.token || !userId || bannerPending.has(userId) || (!force && bannerUrls.has(userId))) return;
  bannerPending.add(userId);
  try {
    const bust = force ? `?v=${Date.now()}` : '';
    const response = await fetch(`${SERVER}/api/profiles/${userId}/banner${bust}`, {
      headers: { Authorization: 'Bearer ' + account.token }, signal: AbortSignal.timeout(9000) });
    if (!response.ok) {
      const old = bannerUrls.get(userId);
      if (old) URL.revokeObjectURL(old);
      bannerUrls.set(userId, null);
      if (activeViewedProfile?.id === userId && !$('modal-user-profile').classList.contains('hidden')) {
        renderViewedUserProfile(activeViewedProfile.data, activeViewedProfile.role);
      }
      return;
    }
    const blob = await response.blob();
    const old = bannerUrls.get(userId);
    if (old) URL.revokeObjectURL(old);
    bannerUrls.set(userId, URL.createObjectURL(blob));
    if (account.user?.id === userId) renderProfileEditorPreview();
    if (activeViewedProfile?.id === userId && !$('modal-user-profile').classList.contains('hidden')) {
      renderViewedUserProfile(activeViewedProfile.data, activeViewedProfile.role);
    }
  } catch (_) { /* usa cor de destaque como fallback */ }
  finally { bannerPending.delete(userId); }
}

async function uploadBanner(file) {
  if (!file || !/^image\/(png|jpeg|webp)$/.test(file.type))
    throw new Error('Selecione um PNG, JPG ou WEBP.');
  if (file.size > 10 * 1024 * 1024) throw new Error('Imagem de origem muito grande (máximo 10 MB).');
  const bitmap = await createImageBitmap(file);
  try {
    const targetW = 640;
    const targetH = 240;
    const canvas = document.createElement('canvas'); canvas.width = targetW; canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    const targetRatio = targetW / targetH;
    const srcRatio = bitmap.width / bitmap.height;
    let sx = 0, sy = 0, sw = bitmap.width, sh = bitmap.height;
    if (srcRatio > targetRatio) {
      sw = bitmap.height * targetRatio;
      sx = (bitmap.width - sw) / 2;
    } else {
      sh = bitmap.width / targetRatio;
      sy = (bitmap.height - sh) / 2;
    }
    ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, targetW, targetH);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.85));
    if (!blob || blob.size > 512 * 1024) throw new Error('Não foi possível comprimir o banner.');
    const response = await fetch(SERVER + '/api/profile/banner', { method: 'POST',
      headers: { Authorization: 'Bearer ' + account.token, 'Content-Type': 'image/jpeg' },
      body: blob, signal: AbortSignal.timeout(10000) });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error?.message || 'Upload do banner falhou.');
    const old = bannerUrls.get(account.user.id);
    if (old) URL.revokeObjectURL(old);
    bannerUrls.set(account.user.id, URL.createObjectURL(blob));
    account.user.hasBanner = true;
    profileCache.delete(account.user.id);
    renderProfileEditorPreview();
  } finally { bitmap.close(); }
}

async function removeBanner() {
  await api('/api/profile/banner', { method: 'DELETE' });
  const old = bannerUrls.get(account.user.id);
  if (old) URL.revokeObjectURL(old);
  bannerUrls.set(account.user.id, null);
  account.user.hasBanner = false;
  profileCache.delete(account.user.id);
  renderProfileEditorPreview();
}

async function removeAvatar() {
  await api('/api/profile/avatar', { method: 'DELETE' });
  const old = avatarUrls.get(account.user.id);
  if (old) URL.revokeObjectURL(old);
  avatarUrls.set(account.user.id, null);
  account.user.hasAvatar = false;
  profileCache.delete(account.user.id);
  showProfileAvatar();
  if (state.room) renderParticipants();
  if (selectedSpaceId && homeWorkspaceMode === 'detail' && spaceMembersCache.has(selectedSpaceId)) {
    renderDetailMembers(spaceMembersCache.get(selectedSpaceId).members);
  }
}

async function loadAvatar(userId, { force = false } = {}) {
  if (!account.token || avatarPending.has(userId) || (!force && avatarUrls.has(userId))) return;
  avatarPending.add(userId);
  try {
    const bust = force ? `?v=${Date.now()}` : '';
    const response = await fetch(`${SERVER}/api/profiles/${userId}/avatar${bust}`, {
      headers: { Authorization: 'Bearer ' + account.token }, signal: AbortSignal.timeout(9000) });
    if (!response.ok) {
      const old = avatarUrls.get(userId);
      if (old) URL.revokeObjectURL(old);
      avatarUrls.set(userId, null);
    } else {
      const blob = await response.blob();
      const old = avatarUrls.get(userId);
      if (old) URL.revokeObjectURL(old);
      avatarUrls.set(userId, URL.createObjectURL(blob));
    }
    if (account.user?.id === userId) showProfileAvatar();
    if (activeViewedProfile?.id === userId && !$('modal-user-profile').classList.contains('hidden')) {
      renderViewedUserProfile(activeViewedProfile.data, activeViewedProfile.role);
    }
    if (state.room) renderParticipants();
    if (state.view === 'home' && homeWorkspaceMode === 'detail' && selectedSpaceId && spaceMembersCache.has(selectedSpaceId)) {
      renderDetailMembers(spaceMembersCache.get(selectedSpaceId).members);
    }
    if (managedSpace?.id && spaceMembersCache.has(managedSpace.id)) {
      renderSpaceMembers(spaceMembersCache.get(managedSpace.id).members);
    }
  } catch (_) { /* mostra inicial em caso de falha */ }
  finally { avatarPending.delete(userId); }
}

async function uploadAvatar(file) {
  if (!file || !/^image\/(png|jpeg|webp)$/.test(file.type))
    throw new Error('Selecione um PNG, JPG ou WEBP.');
  if (file.size > 8 * 1024 * 1024) throw new Error('Imagem de origem muito grande (máximo 8 MB).');
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas'); canvas.width = 192; canvas.height = 192;
    const ctx = canvas.getContext('2d');
    const size = Math.min(bitmap.width, bitmap.height);
    ctx.drawImage(bitmap, (bitmap.width - size) / 2, (bitmap.height - size) / 2, size, size,
      0, 0, canvas.width, canvas.height);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.82));
    if (!blob || blob.size > 256 * 1024) throw new Error('Não foi possível comprimir a foto.');
    const response = await fetch(SERVER + '/api/profile/avatar', { method: 'POST',
      headers: { Authorization: 'Bearer ' + account.token, 'Content-Type': 'image/jpeg' },
      body: blob, signal: AbortSignal.timeout(9000) });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error?.message || 'Upload falhou.');
    const old = avatarUrls.get(account.user.id);
    if (old) URL.revokeObjectURL(old);
    avatarUrls.set(account.user.id, URL.createObjectURL(blob));
    account.user.hasAvatar = true; showProfileAvatar();
    if (state.room) renderParticipants();
  } finally { bitmap.close(); }
}

async function setAccount(sessionToken, user) {
  cancelAccountReconnect();
  savedSessionToken = sessionToken;
  account.token = sessionToken;
  account.user = user;
  try { await window.nexo.accountSessionSet(sessionToken); }
  catch (_) { toast('Login ativo, mas não foi possível salvar a sessão neste dispositivo.', true); }
  $('account-profile').classList.remove('hidden');
  $('settings-username').textContent = '@' + user.username;
  $('profile-display-name').value = user.displayName || '';
  $('profile-custom-status').value = user.customStatus || '';
  $('profile-bio').value = user.bio || '';
  activeProfileAccent = /^#[0-9a-fA-F]{6}$/.test(user.accentColor || '')
    ? user.accentColor
    : (accents[settings.accent] || '#8093ff');
  activeProfileBgPrimary = normalizeOptionalHex(user.profileBgPrimary ?? user.profile_bg_primary);
  activeProfileBgSecondary = activeProfileBgPrimary
    ? (normalizeOptionalHex(user.profileBgSecondary ?? user.profile_bg_secondary) || activeProfileBgPrimary)
    : '';
  showProfileAvatar();
  if (user.hasAvatar) loadAvatar(user.id);
  if (user.hasBanner) loadBanner(user.id);
  $('home-nickname').value = user.displayName || user.username;
  await refreshSpaces();
  await refreshNotifications({ silent: true });
  startSpacesPresencePolling();
}

function stopSpacesPresencePolling() {
  if (spacesPresenceTimer !== null) clearInterval(spacesPresenceTimer);
  spacesPresenceTimer = null;
}

function startSpacesPresencePolling() {
  stopSpacesPresencePolling();
  spacesPresenceTimer = setInterval(() => {
    if (!account.token) return;
    if (state.view === 'home') {
      // Mantém a presença online no servidor mesmo quando a janela estiver minimizada.
      refreshSpaces({ silent: true });
      if (!document.hidden) {
        refreshNotifications({ silent: true });
        if (homeWorkspaceMode === 'detail' && selectedSpaceId) {
          loadDetailMembers(selectedSpaceId, { force: true, silent: true });
        }
      }
    }
  }, 20000);
}

function cancelAccountReconnect() {
  if (accountReconnectTimer !== null) clearTimeout(accountReconnectTimer);
  accountReconnectTimer = null;
}

function scheduleAccountReconnect() {
  if (accountReconnectTimer !== null || !savedSessionToken) return;
  accountReconnectTimer = setTimeout(() => {
    accountReconnectTimer = null;
    validateSavedSession();
  }, 10000);
}

function validateSavedSession() {
  if (!savedSessionToken) return Promise.resolve();
  if (accountValidationPromise) return accountValidationPromise;
  const token = savedSessionToken;
  const epoch = accountValidationEpoch;
  accountValidationPromise = (async () => {
    try {
      const ver = appVersionCache || await window.nexo?.version?.().catch(() => '') || '';
      if (ver) appVersionCache = String(ver);
      const mePath = appVersionCache ? `/api/auth/me?v=${encodeURIComponent(appVersionCache)}` : '/api/auth/me';
      const result = await api(mePath, { token });
      if (epoch !== accountValidationEpoch || savedSessionToken !== token) return;
      await setAccount(token, result.user);
      if (epoch === accountValidationEpoch && savedSessionToken === token) showView('home');
    } catch (error) {
      if (epoch !== accountValidationEpoch || savedSessionToken !== token) return;
      if (error.status === 401 && error.code === 'UNAUTHORIZED') {
        // Apenas o servidor pode confirmar que uma sessão não é mais válida.
        accountValidationEpoch++;
        cancelAccountReconnect();
        savedSessionToken = null;
        account.token = null;
        account.user = null;
        await window.nexo.accountSessionClear().catch(() => {});
        showAuth('login');
      } else {
        // Falha de rede, timeout, 5xx ou resposta inesperada: não apagar a sessão.
        showAccountConnectionWait();
        scheduleAccountReconnect();
      }
    }
  })().finally(() => { accountValidationPromise = null; });
  return accountValidationPromise;
}

async function initializeAccount() {
  showAuth('login');
  try { savedSessionToken = await window.nexo.accountSessionGet(); }
  catch (_) { savedSessionToken = null; /* login manual */ }
  if (savedSessionToken) await validateSavedSession();
}

function spaceRoleLabel(role) {
  if (role === 'owner') return 'Criador';
  if (role === 'moderator') return 'Moderador';
  return 'Membro';
}

function fillSpaceIcon(el, space) {
  if (!el || !space) return;
  el.replaceChildren();
  const url = spaceAvatarUrls.get(space.id);
  if (url) {
    const img = document.createElement('img');
    img.src = url;
    img.alt = '';
    el.append(img);
    return;
  }
  el.textContent = (space.name || 'S').trim().charAt(0).toLocaleUpperCase('pt-BR') || 'S';
  if (space.has_avatar && !spaceAvatarUrls.has(space.id)) loadSpaceAvatar(space.id);
}

async function loadSpaceAvatar(spaceId) {
  if (!account.token || !spaceId || spaceAvatarPending.has(spaceId) || spaceAvatarUrls.has(spaceId)) return;
  spaceAvatarPending.add(spaceId);
  try {
    const response = await fetch(`${SERVER}/api/spaces/${spaceId}/avatar`, {
      headers: { Authorization: 'Bearer ' + account.token },
      signal: AbortSignal.timeout(9000),
    });
    if (!response.ok) { spaceAvatarUrls.set(spaceId, null); return; }
    const blob = await response.blob();
    spaceAvatarUrls.set(spaceId, URL.createObjectURL(blob));
    renderHomeWorkspace();
    if (managedSpace?.id === spaceId) fillSpaceIcon($('space-manage-avatar-preview'), managedSpace);
  } catch (_) { /* mantém inicial da sala */ }
  finally { spaceAvatarPending.delete(spaceId); }
}

async function uploadSpaceAvatar(spaceId, file) {
  if (!spaceId) return;
  if (!file || !/^image\/(png|jpeg|webp)$/.test(file.type))
    throw new Error('Selecione um PNG, JPG ou WEBP.');
  if (file.size > 8 * 1024 * 1024) throw new Error('Imagem de origem muito grande (máximo 8 MB).');
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas'); canvas.width = 192; canvas.height = 192;
    const ctx = canvas.getContext('2d');
    const size = Math.min(bitmap.width, bitmap.height);
    ctx.drawImage(bitmap, (bitmap.width - size) / 2, (bitmap.height - size) / 2, size, size,
      0, 0, canvas.width, canvas.height);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.84));
    if (!blob || blob.size > 256 * 1024) throw new Error('Não foi possível comprimir a foto da sala.');
    const response = await fetch(`${SERVER}/api/spaces/${spaceId}/avatar`, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + account.token, 'Content-Type': 'image/jpeg' },
      body: blob,
      signal: AbortSignal.timeout(9000),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error?.message || 'Upload da foto falhou.');
    const old = spaceAvatarUrls.get(spaceId);
    if (old) URL.revokeObjectURL(old);
    spaceAvatarUrls.set(spaceId, URL.createObjectURL(blob));
    const cached = cachedSpaces.get(spaceId);
    if (cached) cached.has_avatar = true;
    if (managedSpace?.id === spaceId) {
      managedSpace.has_avatar = true;
      fillSpaceIcon($('space-manage-avatar-preview'), managedSpace);
    }
    renderHomeWorkspace();
  } finally { bitmap.close(); }
}

function makeGearIcon() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('class', 'ico');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.8');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  const circle = document.createElementNS(ns, 'circle');
  circle.setAttribute('cx', '12'); circle.setAttribute('cy', '12'); circle.setAttribute('r', '3');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', 'M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z');
  svg.append(circle, path);
  return svg;
}

async function removeMemberFromSpace(space, member) {
  if (!space?.id || !member?.id || space.role !== 'owner' || member.role === 'owner') return;
  const displayName = member.display_name || member.displayName || member.username || 'este membro';
  const confirmed = await confirmAction({
    title: `Remover ${displayName}?`,
    message: `${displayName} perderá o acesso à sala ${space.name} e será desconectado se estiver online.`,
    action: 'Remover',
  });
  if (!confirmed) return;
  try {
    await api(`/api/spaces/${space.id}/members/${member.id}`, { method: 'DELETE' });
    const cachedList = spaceMembersCache.get(space.id)?.members;
    const nextMembers = Array.isArray(cachedList)
      ? cachedList.filter(item => item.id !== member.id)
      : null;
    if (nextMembers) {
      spaceMembersCache.set(space.id, { fetchedAt: Date.now(), members: nextMembers });
      if (managedSpace?.id === space.id) renderSpaceMembers(nextMembers);
      if (selectedSpaceId === space.id && homeWorkspaceMode === 'detail') renderDetailMembers(nextMembers);
    } else {
      spaceMembersCache.delete(space.id);
      if (managedSpace?.id === space.id) openSpaceManageModal(managedSpace);
      if (selectedSpaceId === space.id && homeWorkspaceMode === 'detail') loadDetailMembers(space.id, { force: true });
    }
    await refreshSpaces({ silent: true });
    toast(`${displayName} foi removido da sala.`);
  } catch (error) {
    toast('Não foi possível remover o membro: ' + error.message, true);
  }
}

const MEMBER_STATUS_ORDER = { live: 0, in_room: 1, online: 2, offline: 3 };

function normalizeMemberStatus(member) {
  const raw = String(member?.status || '').toLowerCase();
  if (raw === 'live' || raw === 'in_room' || raw === 'online' || raw === 'offline') return raw;
  if (member?.online === true) return 'online';
  if (member?.id && account.user?.id && member.id === account.user.id) return 'online';
  return 'offline';
}

function memberStatusLabel(status) {
  if (status === 'live') return 'Transmitindo';
  if (status === 'in_room') return 'Na sala';
  if (status === 'online') return 'Online';
  return 'Offline';
}

function sortMembersByPresence(items) {
  return items.map((member, index) => ({ member, index, status: normalizeMemberStatus(member) }))
    .sort((a, b) => {
      const rankDiff = MEMBER_STATUS_ORDER[a.status] - MEMBER_STATUS_ORDER[b.status];
      if (rankDiff !== 0) return rankDiff;
      const ownerDiff = (a.member.role === 'owner' ? 0 : 1) - (b.member.role === 'owner' ? 0 : 1);
      if (ownerDiff !== 0) return ownerDiff;
      return a.index - b.index;
    });
}

function buildMemberSubtitle(member, status) {
  const small = document.createElement('small');
  if (member.username) {
    const handle = document.createElement('span');
    handle.textContent = '@' + member.username;
    const sep = document.createElement('span');
    sep.className = 'member-status-sep';
    sep.setAttribute('aria-hidden', 'true');
    sep.textContent = '·';
    small.append(handle, sep);
  }
  const statusEl = document.createElement('span');
  statusEl.className = 'member-status-text is-' + status.replace('_', '-');
  statusEl.textContent = memberStatusLabel(status);
  small.append(statusEl);
  const customStatus = String(member.custom_status ?? member.customStatus ?? '').trim();
  if (customStatus) {
    const sep2 = document.createElement('span');
    sep2.className = 'member-status-sep';
    sep2.setAttribute('aria-hidden', 'true');
    sep2.textContent = '·';
    const note = document.createElement('span');
    note.className = 'member-custom-status';
    note.textContent = customStatus;
    note.title = customStatus;
    small.append(sep2, note);
  }
  return small;
}

function renderSpaceMembers(members) {
  const container = $('space-manage-members');
  container.replaceChildren();
  const list = Array.isArray(members) ? members : [];
  const sorted = sortMembersByPresence(list);
  const onlineCount = sorted.filter(item => item.status !== 'offline').length;
  const totalLabel = `${list.length} ${list.length === 1 ? 'membro' : 'membros'}`;
  $('space-manage-member-count').textContent = onlineCount > 0 ? `${onlineCount} online · ${totalLabel}` : totalLabel;
  if (!list.length) {
    container.textContent = 'Nenhum membro encontrado.';
    return;
  }
  const canRemove = managedSpace?.role === 'owner';
  for (const { member, status } of sorted) {
    syncUserProfileMediaVersion(member);
    const statusClass = 'is-' + status.replace('_', '-');
    const row = document.createElement('div');
    row.className = 'space-member-row ' + statusClass;
    const avatarWrap = document.createElement('span');
    avatarWrap.className = 'space-member-avatar-wrap';
    avatarWrap.setAttribute('aria-hidden', 'true');
    const avatar = document.createElement('span');
    avatar.className = 'space-member-avatar';
    const displayName = member.display_name || member.displayName || member.username || 'Membro';
    const photoUrl = member.id ? avatarUrls.get(member.id) : null;
    if (photoUrl) {
      const img = document.createElement('img');
      img.src = photoUrl;
      img.alt = '';
      avatar.append(img);
    } else {
      avatar.textContent = displayName.trim().charAt(0).toLocaleUpperCase('pt-BR') || 'M';
      if (member.id && !avatarUrls.has(member.id)) loadAvatar(member.id);
    }
    const dot = document.createElement('span');
    dot.className = 'member-presence-dot ' + statusClass;
    dot.title = memberStatusLabel(status);
    avatarWrap.append(avatar, dot);
    const meta = document.createElement('div');
    meta.className = 'space-member-meta';
    const nameEl = document.createElement('strong');
    nameEl.textContent = displayName;
    meta.append(nameEl, buildMemberSubtitle(member, status));
    const badge = document.createElement('span');
    badge.className = 'space-member-role' + (member.role === 'owner' ? ' is-owner' : '');
    badge.textContent = spaceRoleLabel(member.role);
    row.append(avatarWrap, meta, badge);
    if (canRemove && member.role !== 'owner' && member.id !== account.user?.id) {
      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'space-member-remove';
      removeBtn.textContent = '×';
      removeBtn.title = `Remover ${displayName} da sala`;
      removeBtn.setAttribute('aria-label', `Remover ${displayName} da sala`);
      const targetSpace = { ...managedSpace };
      removeBtn.addEventListener('click', event => {
        event.stopPropagation();
        removeMemberFromSpace(targetSpace, member);
      });
      row.append(removeBtn);
    } else if (canRemove) {
      const spacer = document.createElement('span');
      spacer.className = 'space-member-action-spacer';
      spacer.setAttribute('aria-hidden', 'true');
      row.append(spacer);
    }
    if (member.id) {
      row.tabIndex = 0;
      row.setAttribute('role', 'button');
      row.setAttribute('aria-label', `Ver perfil de ${displayName}`);
      const openCard = () => openUserProfileModal({ ...member, status }, { role: member.role });
      attachMemberProfileHover(row, { ...member, status }, { role: member.role });
      row.addEventListener('click', event => { if (!event.target.closest('.space-member-remove')) openCard(); });
      row.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openCard(); } });
    }
    container.append(row);
  }
}

async function openSpaceManageModal(space) {
  if (!space?.id) return;
  managedSpace = { ...space };
  const canEdit = space.role === 'owner' || space.role === 'moderator';
  $('modal-space-manage-title').textContent = `Gerenciar ${space.name}`;
  $('space-manage-subtitle').textContent = canEdit
    ? 'Edite nome e descrição, consulte membros ou gerencie o acesso da sala.'
    : 'Consulte os detalhes e membros desta sala permanente.';
  $('space-manage-name').value = space.name || '';
  $('space-manage-description').value = space.description || '';
  $('space-manage-name').disabled = !canEdit;
  $('space-manage-description').disabled = !canEdit;
  $('space-manage-avatar-file').value = '';
  $('space-manage-avatar-controls').classList.toggle('hidden', !canEdit);
  $('space-manage-avatar-trigger').classList.toggle('is-readonly', !canEdit);
  fillSpaceIcon($('space-manage-avatar-preview'), space);
  $('space-manage-edit-actions').classList.toggle('hidden', !canEdit);
  $('space-manage-invite').classList.toggle('hidden', !canEdit);
  $('space-manage-leave').classList.toggle('hidden', space.role === 'owner');
  $('space-manage-delete').classList.toggle('hidden', space.role !== 'owner');
  $('space-manage-member-count').textContent = `${Number(space.member_count) || 0} ${(Number(space.member_count) || 0) === 1 ? 'membro' : 'membros'}`;
  $('space-manage-members').textContent = 'Carregando membros...';
  openModal('modal-space-manage', {
    focusEl: canEdit ? $('space-manage-name') : null,
    onClose: () => { managedSpace = null; },
  });
  const targetId = space.id;
  try {
    const data = await api(`/api/spaces/${targetId}`);
    if (!managedSpace || managedSpace.id !== targetId) return;
    if (data.space) {
      managedSpace = { ...managedSpace, ...data.space };
      $('space-manage-name').value = managedSpace.name || '';
      $('space-manage-description').value = managedSpace.description || '';
    }
    const members = Array.isArray(data.members) ? data.members : [];
    spaceMembersCache.set(targetId, { fetchedAt: Date.now(), members });
    renderSpaceMembers(members);
  } catch (error) {
    if (!managedSpace || managedSpace.id !== targetId) return;
    $('space-manage-members').textContent = 'Não foi possível carregar os membros: ' + error.message;
  }
}

async function saveManagedSpace(event) {
  event.preventDefault();
  if (!managedSpace?.id) return;
  const name = $('space-manage-name').value.trim();
  const description = $('space-manage-description').value.trim();
  if (name.length < 2) return toast('O nome da sala deve ter pelo menos 2 caracteres.', true);
  const saveBtn = $('space-manage-save');
  saveBtn.disabled = true;
  try {
    await api(`/api/spaces/${managedSpace.id}`, { method: 'PATCH', body: { name, description } });
    managedSpace.name = name;
    managedSpace.description = description;
    const cached = cachedSpaces.get(managedSpace.id);
    if (cached) { cached.name = name; cached.description = description; }
    $('modal-space-manage-title').textContent = `Gerenciar ${name}`;
    if (state.room?.spaceId === managedSpace.id) {
      state.room.spaceName = name;
      state.room.spaceDescription = description;
      $('active-room-name').textContent = name;
      $('active-room-description').textContent = description || 'Sua sala fica aqui, mesmo quando todos saem.';
    }
    await refreshSpaces({ silent: true });
    toast('Sala atualizada.');
  } catch (error) {
    toast('Não foi possível salvar a sala: ' + error.message, true);
  } finally {
    saveBtn.disabled = false;
  }
}

async function leaveManagedSpace() {
  if (!managedSpace?.id || managedSpace.role === 'owner') return;
  const target = { ...managedSpace };
  const confirmed = await confirmAction({
    title: `Sair de ${target.name}?`,
    message: 'Você deixará de ser membro desta sala permanente e precisará de um novo convite para voltar.',
    action: 'Sair da sala',
  });
  if (!confirmed) return;
  try {
    await api(`/api/spaces/${target.id}/leave`, { method: 'POST', body: {} });
    closeModal('modal-space-manage', { restoreFocus: false });
    if (localStorage.getItem('nexoLastSpaceId') === target.id) localStorage.removeItem('nexoLastSpaceId');
    if (state.room?.spaceId === target.id) await exitRoom(false);
    await refreshSpaces({ silent: true });
    toast(`Você saiu da sala ${target.name}.`);
  } catch (error) {
    toast('Não foi possível sair da sala: ' + error.message, true);
  }
}

async function deleteManagedSpace() {
  if (!managedSpace?.id || managedSpace.role !== 'owner') return;
  const target = { ...managedSpace };
  const confirmed = await confirmAction({
    title: `Excluir ${target.name}?`,
    message: 'Esta ação apaga permanentemente a sala, os convites e a lista de membros para todos os participantes.',
    action: 'Excluir sala',
  });
  if (!confirmed) return;
  try {
    await api(`/api/spaces/${target.id}`, { method: 'DELETE' });
    closeModal('modal-space-manage', { restoreFocus: false });
    if (localStorage.getItem('nexoLastSpaceId') === target.id) localStorage.removeItem('nexoLastSpaceId');
    if (state.room?.spaceId === target.id) await exitRoom(false);
    await refreshSpaces({ silent: true });
    toast(`Sala ${target.name} excluída.`);
  } catch (error) {
    toast('Não foi possível excluir a sala: ' + error.message, true);
  }
}

function renderSidebarSpaces(spaces) {
  const container = $('sidebar-spaces-list');
  container.replaceChildren();
  $('sidebar-spaces-count').textContent = String(spaces.length);
  if (!spaces.length) {
    const empty = document.createElement('div');
    empty.className = 'sidebar-space-empty';
    empty.textContent = 'Nenhuma sala ainda';
    container.append(empty);
    return;
  }
  for (const space of spaces) {
    const onlineCount = Number(space.online_count) || 0;
    const liveCount = Number(space.live_count) || 0;
    const memberCount = Number(space.member_count) || 0;
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'sidebar-space-item' +
      (onlineCount > 0 ? ' has-online' : '') +
      (homeWorkspaceMode === 'detail' && selectedSpaceId === space.id ? ' is-selected' : '');
    item.title = `${space.name} · clique para abrir, duplo clique para entrar`;
    const icon = document.createElement('span');
    icon.className = 'sidebar-space-icon';
    icon.setAttribute('aria-hidden', 'true');
    fillSpaceIcon(icon, space);
    const text = document.createElement('span');
    text.className = 'sidebar-space-text';
    const title = document.createElement('strong');
    title.textContent = space.name;
    const sub = document.createElement('small');
    sub.textContent = onlineCount > 0
      ? (liveCount > 0 ? `${onlineCount} online · Ao vivo` : `${onlineCount} online`)
      : `${memberCount} ${memberCount === 1 ? 'membro' : 'membros'}`;
    text.append(title, sub);
    item.append(icon, text);
    item.addEventListener('click', () => selectHomeSpace(space.id));
    item.addEventListener('dblclick', () => connectSpace(space.id, space.name));
    container.append(item);
  }
}

function renderActivityPanel(spaces) {
  const container = $('activity-live-list');
  container.replaceChildren();
  const active = spaces
    .filter(s => (Number(s.online_count) || 0) > 0)
    .sort((a, b) => ((Number(b.live_count) || 0) - (Number(a.live_count) || 0)) ||
      ((Number(b.online_count) || 0) - (Number(a.online_count) || 0)));
  const countEl = $('activity-live-count');
  countEl.textContent = String(active.length);
  countEl.classList.toggle('has-online', active.length > 0);
  if (!active.length) {
    const empty = document.createElement('div');
    empty.className = 'activity-empty';
    const heading = document.createElement('strong');
    heading.textContent = 'Nenhuma sala ativa agora';
    const desc = document.createElement('p');
    desc.textContent = 'Quando alguém entrar ou transmitir em uma das suas salas, ela aparecerá aqui.';
    empty.append(heading, desc);
    container.append(empty);
    return;
  }
  for (const space of active) {
    const onlineCount = Number(space.online_count) || 0;
    const liveCount = Number(space.live_count) || 0;
    const card = document.createElement('div');
    card.className = 'activity-card';
    const head = document.createElement('div');
    head.className = 'activity-card-head';
    const icon = document.createElement('span');
    icon.className = 'sidebar-space-icon';
    icon.setAttribute('aria-hidden', 'true');
    fillSpaceIcon(icon, space);
    const meta = document.createElement('div');
    meta.className = 'activity-card-meta';
    const name = document.createElement('strong');
    name.textContent = space.name;
    const status = document.createElement('small');
    status.textContent = liveCount > 0 ? `${onlineCount} na sala · Ao vivo` : `${onlineCount} na sala agora`;
    meta.append(name, status);
    head.append(icon, meta);
    const enter = document.createElement('button');
    enter.type = 'button';
    enter.className = 'btn primary';
    enter.textContent = 'Entrar →';
    enter.addEventListener('click', () => connectSpace(space.id, space.name));
    card.append(head, enter);
    container.append(card);
  }
}

function renderDetailMembers(members) {
  const list = $('detail-members-list');
  list.replaceChildren();
  const items = Array.isArray(members) ? members : [];
  const sorted = sortMembersByPresence(items);
  const onlineCount = sorted.filter(item => item.status !== 'offline').length;
  const totalLabel = `${items.length} ${items.length === 1 ? 'membro' : 'membros'}`;
  $('detail-members-count').textContent = onlineCount > 0 ? `${onlineCount} online · ${totalLabel}` : totalLabel;
  if (!items.length) {
    list.textContent = 'Nenhum membro encontrado.';
    return;
  }
  const onlineItems = sorted.filter(item => item.status !== 'offline');
  const offlineItems = sorted.filter(item => item.status === 'offline');
  const groups = [];
  if (onlineItems.length) groups.push({ label: `ONLINE — ${onlineItems.length}`, items: onlineItems, online: true });
  if (offlineItems.length) groups.push({ label: `OFFLINE — ${offlineItems.length}`, items: offlineItems, online: false });

  for (const group of groups) {
    const groupHeading = document.createElement('div');
    groupHeading.className = 'detail-members-group-label' + (group.online ? ' is-online' : '');
    groupHeading.textContent = group.label;
    list.append(groupHeading);
    for (const { member, status } of group.items) {
      syncUserProfileMediaVersion(member);
      const statusClass = 'is-' + status.replace('_', '-');
      const card = document.createElement('div');
      card.className = 'detail-member-card ' + statusClass;
      const avatarWrap = document.createElement('span');
      avatarWrap.className = 'detail-member-avatar-wrap';
      avatarWrap.setAttribute('aria-hidden', 'true');
      const avatar = document.createElement('span');
      avatar.className = 'detail-member-avatar';
      const displayName = member.display_name || member.displayName || member.username || 'Membro';
      const photoUrl = member.id ? avatarUrls.get(member.id) : null;
      if (photoUrl) {
        const img = document.createElement('img');
        img.src = photoUrl;
        img.alt = '';
        avatar.append(img);
      } else {
        avatar.textContent = displayName.trim().charAt(0).toLocaleUpperCase('pt-BR') || 'M';
        if (member.id && !avatarUrls.has(member.id)) loadAvatar(member.id);
      }
      const dot = document.createElement('span');
      dot.className = 'member-presence-dot ' + statusClass;
      dot.title = memberStatusLabel(status);
      avatarWrap.append(avatar, dot);
      const meta = document.createElement('div');
      meta.className = 'detail-member-meta';
      const nameEl = document.createElement('strong');
      nameEl.textContent = displayName;
      meta.append(nameEl, buildMemberSubtitle(member, status));
      const role = document.createElement('span');
      role.className = 'space-member-role' + (member.role === 'owner' ? ' is-owner' : '');
      role.textContent = spaceRoleLabel(member.role);
      card.append(avatarWrap, meta, role);
      const selectedSpace = selectedSpaceId ? cachedSpaces.get(selectedSpaceId) : null;
      const ownerCanRemove = selectedSpace?.role === 'owner';
      if (ownerCanRemove && member.role !== 'owner' && member.id !== account.user?.id) {
        const removeBtn = document.createElement('button');
        removeBtn.type = 'button';
        removeBtn.className = 'space-member-remove';
        removeBtn.textContent = '×';
        removeBtn.title = `Remover ${displayName} da sala`;
        removeBtn.setAttribute('aria-label', `Remover ${displayName} da sala`);
        const targetSpace = { ...selectedSpace };
        removeBtn.addEventListener('click', event => {
          event.stopPropagation();
          removeMemberFromSpace(targetSpace, member);
        });
        card.append(removeBtn);
      } else if (ownerCanRemove) {
        const spacer = document.createElement('span');
        spacer.className = 'space-member-action-spacer';
        spacer.setAttribute('aria-hidden', 'true');
        card.append(spacer);
      }
      if (member.id) {
        card.tabIndex = 0;
        card.setAttribute('role', 'button');
        card.setAttribute('aria-label', `Ver perfil de ${displayName}`);
        const openCard = () => openUserProfileModal({ ...member, status }, { role: member.role });
        attachMemberProfileHover(card, { ...member, status }, { role: member.role });
        card.addEventListener('click', event => { if (!event.target.closest('.space-member-remove')) openCard(); });
        card.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openCard(); } });
      }
      list.append(card);
    }
  }
}

async function loadDetailMembers(spaceId, { force = false, silent = false } = {}) {
  if (!spaceId || !account.token) return;
  const cached = spaceMembersCache.get(spaceId);
  if (!force && cached && Date.now() - cached.fetchedAt < 15000) {
    renderDetailMembers(cached.members);
    return;
  }
  if (!silent && !cached) {
    $('detail-members-list').textContent = 'Carregando membros...';
  }
  try {
    const data = await api(`/api/spaces/${spaceId}`);
    const members = Array.isArray(data.members) ? data.members : [];
    spaceMembersCache.set(spaceId, { fetchedAt: Date.now(), members });
    if (selectedSpaceId === spaceId && homeWorkspaceMode === 'detail') {
      renderDetailMembers(members);
    }
  } catch (error) {
    if (!silent && selectedSpaceId === spaceId && homeWorkspaceMode === 'detail') {
      $('detail-members-list').textContent = 'Não foi possível carregar os membros.';
    }
  }
}

function renderHomeCards(spaces) {
  const list = $('spaces-list');
  list.replaceChildren();
  const query = spacesSearchQuery.trim().toLocaleLowerCase('pt-BR');
  const filtered = spaces.filter(space => {
    if (homeWorkspaceMode === 'online' && (Number(space.online_count) || 0) <= 0) return false;
    if (!query) return true;
    return String(space.name || '').toLocaleLowerCase('pt-BR').includes(query) ||
      String(space.description || '').toLocaleLowerCase('pt-BR').includes(query);
  });
  if (!spaces.length) {
    const empty = document.createElement('div'); empty.className = 'spaces-empty';
    const symbol = document.createElement('span'); symbol.className = 'empty-icon'; symbol.textContent = '▣';
    const heading = document.createElement('strong'); heading.textContent = 'Nenhuma sala permanente';
    const detail = document.createElement('span'); detail.textContent = 'Clique em Nova sala na barra lateral para criar sua primeira sala.';
    empty.append(symbol, heading, detail); list.append(empty);
    return;
  }
  if (!filtered.length) {
    const empty = document.createElement('div'); empty.className = 'spaces-empty';
    const heading = document.createElement('strong');
    heading.textContent = homeWorkspaceMode === 'online' ? 'Nenhuma sala online agora' : 'Nenhuma sala encontrada';
    const detail = document.createElement('span');
    detail.textContent = homeWorkspaceMode === 'online'
      ? 'As salas com participantes conectados aparecem nesta aba.'
      : 'Tente outro termo na busca.';
    empty.append(heading, detail); list.append(empty);
    return;
  }
  for (const space of filtered) {
    const onlineCount = Number(space.online_count) || 0;
    const liveCount = Number(space.live_count) || 0;
    const card = document.createElement('div');
    card.className = 'spaces-card' +
      (onlineCount > 0 ? ' has-online' : '') +
      (selectedSpaceId === space.id ? ' is-selected' : '');
    card.addEventListener('click', event => {
      if (event.target.closest('button')) return;
      selectHomeSpace(space.id);
    });
    const symbol = document.createElement('span'); symbol.className = 'spaces-card-symbol';
    fillSpaceIcon(symbol, space);
    symbol.setAttribute('aria-hidden', 'true');
    const content = document.createElement('div'); content.className = 'spaces-card-content';
    const titleRow = document.createElement('div'); titleRow.className = 'spaces-card-title-row';
    const name = document.createElement('strong'); name.textContent = space.name;
    titleRow.append(name);
    if (onlineCount > 0) {
      const pill = document.createElement('span');
      pill.className = 'space-presence-pill' + (liveCount > 0 ? ' is-live' : '');
      pill.textContent = liveCount > 0 ? `${onlineCount} online · Ao vivo` : `${onlineCount} online`;
      titleRow.append(pill);
    }
    const info = document.createElement('small');
    info.className = 'spaces-card-meta';
    const memberCount = Number(space.member_count) || 0;
    const role = spaceRoleLabel(space.role);
    const descText = space.description && String(space.description).trim() ? String(space.description).trim() : '';
    if (descText) {
      const desc = document.createElement('span');
      desc.className = 'spaces-card-desc';
      desc.textContent = descText;
      const sep = document.createElement('span');
      sep.className = 'spaces-card-sep';
      sep.setAttribute('aria-hidden', 'true');
      sep.textContent = '·';
      info.append(desc, sep);
    }
    const meta = document.createElement('span');
    meta.textContent = `${memberCount} ${memberCount === 1 ? 'membro' : 'membros'} · ${role}`;
    info.append(meta);
    content.append(titleRow, info);
    const actions = document.createElement('div'); actions.className = 'spaces-card-actions';
    if (space.role === 'owner' || space.role === 'moderator') {
      const invite = document.createElement('button'); invite.className = 'btn secondary space-detail-ghost-btn';
      invite.type = 'button'; invite.textContent = 'Convidar'; invite.setAttribute('aria-label', `Convidar para ${space.name}`);
      invite.addEventListener('click', () => openSpaceInviteModal(space));
      actions.append(invite);
    }
    const manage = document.createElement('button');
    manage.className = 'btn subtle spaces-card-manage';
    manage.type = 'button';
    manage.title = 'Gerenciar sala';
    manage.setAttribute('aria-label', `Gerenciar sala ${space.name}`);
    manage.append(makeGearIcon());
    manage.addEventListener('click', () => openSpaceManageModal(space));
    actions.append(manage);
    const enter = document.createElement('button'); enter.className = 'btn primary';
    enter.type = 'button'; enter.textContent = 'Entrar'; enter.setAttribute('aria-label', `Entrar na sala ${space.name}`);
    enter.addEventListener('click', () => connectSpace(space.id, space.name));
    actions.append(enter);
    card.append(symbol, content, actions);
    list.append(card);
  }
}

function formatRelativeTime(iso) {
  const ts = Date.parse(iso || '');
  if (!Number.isFinite(ts)) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return 'agora';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `há ${diffMin} min`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `há ${diffHours} h`;
  const diffDays = Math.floor(diffHours / 24);
  return `há ${diffDays} ${diffDays === 1 ? 'dia' : 'dias'}`;
}

function setNotificationsPopover(open) {
  notificationsPopoverOpen = !!open;
  $('notifications-pane').classList.toggle('hidden', !notificationsPopoverOpen);
  $('nav-notifications').classList.toggle('is-active', notificationsPopoverOpen);
  $('nav-notifications').setAttribute('aria-expanded', String(notificationsPopoverOpen));
  if (notificationsPopoverOpen) renderNotifications();
}

function renderNotifications() {
  const count = notificationsList.length;
  const sideBadge = $('notifications-badge');
  sideBadge.textContent = count > 99 ? '99+' : String(count);
  sideBadge.classList.toggle('hidden', count === 0);
  $('nav-notifications').classList.toggle('has-unread', count > 0);
  $('nav-notifications').title = count > 0 ? `Notificações (${count})` : 'Notificações';

  const container = $('notifications-list');
  container.replaceChildren();
  if (!count) {
    const empty = document.createElement('div');
    empty.className = 'notifications-empty';
    const heading = document.createElement('strong');
    heading.textContent = 'Tudo em dia';
    const detail = document.createElement('span');
    detail.textContent = 'Convites recebidos pelo seu @usuário aparecerão aqui.';
    empty.append(heading, detail);
    container.append(empty);
    return;
  }

  for (const item of notificationsList) {
    const card = document.createElement('div');
    card.className = 'notification-card';
    const main = document.createElement('div');
    main.className = 'notification-card-main';
    const icon = document.createElement('span');
    icon.className = 'notification-card-icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = (item.spaceName || 'S').trim().charAt(0).toLocaleUpperCase('pt-BR') || 'S';
    const copy = document.createElement('div');
    copy.className = 'notification-card-copy';
    const title = document.createElement('strong');
    title.textContent = item.spaceName || 'Sala permanente';
    const inviterName = item.inviterDisplayName || ('@' + item.inviterUsername);
    const when = formatRelativeTime(item.createdAt);
    const meta = document.createElement('small');
    meta.textContent = `${inviterName} (@${item.inviterUsername}) convidou você` + (when ? ` · ${when}` : '');
    copy.append(title, meta);
    if (item.spaceDescription && String(item.spaceDescription).trim()) {
      const desc = document.createElement('p');
      desc.textContent = String(item.spaceDescription).trim();
      copy.append(desc);
    }
    main.append(icon, copy);

    const actions = document.createElement('div');
    actions.className = 'notification-card-actions';
    const declineBtn = document.createElement('button');
    declineBtn.type = 'button';
    declineBtn.className = 'btn secondary';
    declineBtn.textContent = 'Recusar';
    const acceptBtn = document.createElement('button');
    acceptBtn.type = 'button';
    acceptBtn.className = 'btn primary';
    acceptBtn.textContent = 'Aceitar';
    declineBtn.addEventListener('click', () => respondNotification(item, 'decline', [declineBtn, acceptBtn]));
    acceptBtn.addEventListener('click', () => respondNotification(item, 'accept', [declineBtn, acceptBtn]));
    actions.append(declineBtn, acceptBtn);
    card.append(main, actions);
    container.append(card);
  }
}

async function refreshNotifications({ silent = false } = {}) {
  if (!account.token) return;
  try {
    const result = await api('/api/notifications');
    const incoming = Array.isArray(result.notifications) ? result.notifications : [];
    const fresh = notificationsInitialized
      ? incoming.filter(item => !seenNotificationIds.has(item.id))
      : [];
    for (const item of incoming) seenNotificationIds.add(item.id);
    notificationsInitialized = true;
    notificationsList = incoming;
    renderNotifications();
    if (fresh.length) {
      playNotificationSound('join');
      const first = fresh[0];
      const message = fresh.length === 1
        ? `@${first.inviterUsername} convidou você para ${first.spaceName}.`
        : `Você recebeu ${fresh.length} novos convites de sala.`;
      toast(message);
      notifyNative({
        title: 'Novo convite no Nexo Screen',
        body: message,
        route: { kind: 'notifications' },
      });
    }
  } catch (error) {
    if (!silent) toast('Não foi possível carregar notificações: ' + error.message, true);
  }
}

async function respondNotification(item, action, buttons = []) {
  for (const btn of buttons) btn.disabled = true;
  try {
    const result = await api(`/api/notifications/${item.id}/respond`, {
      method: 'POST',
      body: { action },
    });
    notificationsList = notificationsList.filter(n => n.id !== item.id);
    renderNotifications();
    if (action === 'accept') {
      await refreshSpaces({ silent: true });
      if (result.spaceId && cachedSpaces.has(result.spaceId)) {
        selectHomeSpace(result.spaceId);
      }
      if (!notificationsList.length) setNotificationsPopover(false);
      toast(`Você entrou na sala ${item.spaceName}!`);
    } else {
      toast(`Convite para ${item.spaceName} recusado.`);
    }
  } catch (error) {
    for (const btn of buttons) btn.disabled = false;
    toast('Não foi possível responder ao convite: ' + error.message, true);
  }
}

function renderHomeWorkspace() {
  const spaces = [...cachedSpaces.values()];
  if (selectedSpaceId && !cachedSpaces.has(selectedSpaceId)) selectedSpaceId = null;
  if (!selectedSpaceId && spaces.length) {
    const lastId = localStorage.getItem('nexoLastSpaceId') || '';
    selectedSpaceId = (pickFeaturedSpace(spaces, lastId) || spaces[0]).id;
  }
  const selected = selectedSpaceId ? cachedSpaces.get(selectedSpaceId) : null;
  if (!selected && homeWorkspaceMode === 'detail') homeWorkspaceMode = 'all';

  renderSidebarSpaces(spaces);
  renderActivityPanel(spaces);
  renderHomeCards(spaces);
  renderRoomRail();

  const tabSelected = $('tab-selected-space');
  tabSelected.classList.toggle('hidden', !selected);
  if (selected) tabSelected.textContent = selected.name;

  $('nav-all-spaces').classList.toggle('is-active', homeWorkspaceMode === 'all' || homeWorkspaceMode === 'online');
  $('tab-all-spaces').classList.toggle('is-active', homeWorkspaceMode === 'all');
  $('tab-all-spaces').setAttribute('aria-selected', String(homeWorkspaceMode === 'all'));
  $('tab-online-spaces').classList.toggle('is-active', homeWorkspaceMode === 'online');
  $('tab-online-spaces').setAttribute('aria-selected', String(homeWorkspaceMode === 'online'));
  tabSelected.classList.toggle('is-active', homeWorkspaceMode === 'detail');
  tabSelected.setAttribute('aria-selected', String(homeWorkspaceMode === 'detail'));

  const showDetail = homeWorkspaceMode === 'detail' && !!selected;
  $('space-detail-pane').classList.toggle('hidden', !showDetail);
  $('spaces-area').classList.toggle('hidden', showDetail);
  $('workspace-title').textContent = showDetail ? selected.name : 'Salas';

  if (showDetail) {
    const onlineCount = Number(selected.online_count) || 0;
    const liveCount = Number(selected.live_count) || 0;
    const canInvite = selected.role === 'owner' || selected.role === 'moderator';
    fillSpaceIcon($('detail-space-symbol'), selected);
    $('detail-space-name').textContent = selected.name;
    $('detail-space-role').textContent = spaceRoleLabel(selected.role);
    const presence = $('detail-space-presence');
    presence.classList.toggle('hidden', onlineCount <= 0);
    presence.classList.toggle('is-live', liveCount > 0);
    presence.textContent = liveCount > 0 ? `${onlineCount} online · Ao vivo` : `${onlineCount} online`;
    $('detail-space-desc').textContent = (selected.description && String(selected.description).trim())
      ? String(selected.description).trim()
      : 'Sem descrição definida.';
    $('detail-space-invite').classList.toggle('hidden', !canInvite);
    $('detail-members-count').textContent = `${Number(selected.member_count) || 0} ${(Number(selected.member_count) || 0) === 1 ? 'membro' : 'membros'}`;
    loadDetailMembers(selected.id);
  }
}

function selectHomeSpace(spaceId) {
  if (!cachedSpaces.has(spaceId)) return;
  selectedSpaceId = spaceId;
  homeWorkspaceMode = 'detail';
  renderHomeWorkspace();
}

function setHomeWorkspaceMode(mode) {
  if (mode === 'detail' && !selectedSpaceId) mode = 'all';
  homeWorkspaceMode = mode;
  renderHomeWorkspace();
}

function renderRoomRail() {
  const container = $('room-rail-spaces');
  if (!container) return;
  container.replaceChildren();
  for (const space of cachedSpaces.values()) {
    const onlineCount = Number(space.online_count) || 0;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'rail-btn' +
      (state.room?.spaceId === space.id ? ' is-current' : '') +
      (onlineCount > 0 ? ' has-online' : '');
    fillSpaceIcon(btn, space);
    btn.title = space.name + (onlineCount > 0 ? ` · ${onlineCount} online` : '');
    btn.setAttribute('aria-label', `Abrir sala ${space.name}`);
    btn.addEventListener('click', () => switchToSpaceFromRoom(space));
    container.append(btn);
  }
}

async function switchToSpaceFromRoom(space) {
  if (!space?.id || state.room?.spaceId === space.id) return;
  if (state.stream) {
    const ok = await confirmAction({
      title: `Trocar para ${space.name}?`,
      message: 'Sua transmissão atual será encerrada ao entrar na outra sala.',
      action: 'Trocar de sala',
    });
    if (!ok) return;
  }
  await exitRoom(true);
  await connectSpace(space.id, space.name);
}

function pickFeaturedSpace(spaces, lastSpaceId) {
  if (!spaces.length) return null;
  const active = spaces
    .filter(s => (Number(s.online_count) || 0) > 0)
    .sort((a, b) => {
      const liveDiff = (Number(b.live_count) || 0) - (Number(a.live_count) || 0);
      if (liveDiff) return liveDiff;
      const onlineDiff = (Number(b.online_count) || 0) - (Number(a.online_count) || 0);
      if (onlineDiff) return onlineDiff;
      return (b.id === lastSpaceId ? 1 : 0) - (a.id === lastSpaceId ? 1 : 0);
    });
  if (active.length) return active[0];
  if (lastSpaceId) {
    const remembered = spaces.find(s => s.id === lastSpaceId);
    if (remembered) return remembered;
  }
  return spaces[0];
}

async function refreshSpaces({ silent = false } = {}) {
  if (!account.token) return;
  const list = $('spaces-list');
  if (!silent && !list.querySelector('.spaces-card')) list.textContent = 'Carregando salas...';
  try {
    const result = await api('/api/spaces');
    list.replaceChildren();
    const spaces = Array.isArray(result.spaces) ? result.spaces : [];
    const newlyLiveSpaces = [];
    for (const space of spaces) {
      const prevLive = lastSpaceLiveCounts.get(space.id) || 0;
      const nowLive = Number(space.live_count) || 0;
      if (spacesLiveInitialized && prevLive === 0 && nowLive > 0 && state.room?.spaceId !== space.id) {
        newlyLiveSpaces.push(space);
      }
      lastSpaceLiveCounts.set(space.id, nowLive);
    }
    spacesLiveInitialized = true;
    cachedSpaces.clear();
    for (const space of spaces) cachedSpaces.set(space.id, space);
    if (newlyLiveSpaces.length) {
      const firstLive = newlyLiveSpaces[0];
      notifyNative({
        title: `${firstLive.name} está ao vivo`,
        body: newlyLiveSpaces.length === 1
          ? `Alguém iniciou uma transmissão em ${firstLive.name}. Clique para entrar.`
          : `${newlyLiveSpaces.length} salas começaram a transmitir agora.`,
        route: { kind: 'space', spaceId: firstLive.id },
      });
    }
    const lastSpaceId = localStorage.getItem('nexoLastSpaceId') || '';
    const featured = pickFeaturedSpace(spaces, lastSpaceId);
    const featuredOnline = Number(featured?.online_count) || 0;
    const featuredLive = Number(featured?.live_count) || 0;
    const featuredMembers = Number(featured?.member_count) || 0;
    $('home-featured').classList.toggle('has-online', featuredOnline > 0);
    $('featured-space-eyebrow').textContent = featuredOnline > 0
      ? (featuredLive > 0 ? 'Ao vivo agora' : 'Acontecendo agora')
      : 'Continue de onde parou';
    $('featured-space-name').textContent = featured?.name || 'Nenhuma sala';
    $('featured-space-description').textContent = featured?.description || (featured
      ? 'Sala permanente pronta para entrar.'
      : 'Crie ou entre em uma sala permanente.');
    $('featured-space-status').textContent = featured
      ? (featuredOnline > 0
        ? `${featuredOnline} na sala agora · ${featuredMembers} ${featuredMembers === 1 ? 'membro' : 'membros'}`
        : `${featuredMembers} ${featuredMembers === 1 ? 'membro' : 'membros'} · Sala permanente`)
      : 'Aguardando salas';
    $('featured-space-enter').disabled = !featured;
    $('featured-space-enter').onclick = featured
      ? () => connectSpace(featured.id, featured.name)
      : null;
    renderHomeWorkspace();
  } catch (error) {
    if (silent) return;
    $('featured-space-enter').disabled = true;
    $('featured-space-enter').onclick = null;
    $('featured-space-status').textContent = 'Não foi possível carregar';
    list.textContent = 'Não foi possível carregar as salas: ' + error.message;
  }
}

async function connectSpace(spaceId, spaceName = '') {
  if (state.room?.spaceId === spaceId) {
    showView('room');
    return;
  }
  if (state.room) {
    const target = cachedSpaces.get(spaceId) || { id: spaceId, name: spaceName || 'outra sala' };
    await switchToSpaceFromRoom(target);
    return;
  }
  try {
    const result = await api(`/api/spaces/${spaceId}/connect`, { method: 'POST', body: {} });
    const cached = cachedSpaces.get(spaceId);
    localStorage.setItem('nexoLastSpaceId', spaceId);
    await enterRoom({
      ...result,
      spaceId,
      spaceName: spaceName || cached?.name || result.spaceName || '',
      spaceDescription: cached?.description || '',
      spaceRole: cached?.role || (result.role === 'host' ? 'owner' : 'member'),
    });
  } catch (error) { toast('Não foi possível entrar na sala: ' + error.message, true); }
}

function initAccounts() {
  $('auth-connection-retry').addEventListener('click', () => {
    cancelAccountReconnect();
    if (savedSessionToken) validateSavedSession();
  });
  $('auth-connection-switch').addEventListener('click', async () => {
    accountValidationEpoch++;
    cancelAccountReconnect();
    savedSessionToken = null;
    account.token = null;
    account.user = null;
    await window.nexo.accountSessionClear().catch(() => {});
    $('account-profile').classList.add('hidden');
    showAuth('login');
  });
  window.addEventListener('online', () => {
    if (savedSessionToken && accountReconnectTimer !== null) {
      cancelAccountReconnect();
      validateSavedSession();
    }
  });
  for (const button of document.querySelectorAll('.password-toggle')) {
    button.addEventListener('click', () => {
      const input = $(button.dataset.passwordTarget);
      if (!input) return;
      const visible = input.type === 'password';
      input.type = visible ? 'text' : 'password';
      button.textContent = visible ? 'Ocultar' : 'Mostrar';
      button.setAttribute('aria-pressed', String(visible));
      button.setAttribute('aria-label', visible ? 'Ocultar senha' : 'Mostrar senha');
    });
  }
  $('auth-login-tab').addEventListener('click', () => showAuth('login'));
  $('auth-register-tab').addEventListener('click', () => showAuth('register'));
  $('auth-recover-tab').addEventListener('click', () => showAuth('recovery'));
  $('auth-recovery-back').addEventListener('click', () => showAuth('login'));
  $('auth-copy-backup').addEventListener('click', async () => {
    try { await window.nexo.copy($('auth-backup-code').textContent); toast('Código copiado. Guarde em local seguro.'); }
    catch (_) { toast('Não foi possível copiar o código.', true); }
  });
  $('auth-backup-continue').addEventListener('click', () => {
    $('auth-backup-code').textContent = '';
    closeModal('auth-backup-card', { restoreFocus: false });
    const next = backupContinue; backupContinue = null;
    next?.();
  });
  $('auth-login-form').addEventListener('submit', async event => {
    event.preventDefault(); const button = $('auth-login-submit'); button.disabled = true;
    try {
      const result = await api('/api/auth/login', { method: 'POST', body: {
        identifier: $('auth-identifier').value.trim(), password: $('auth-password').value } });
      $('auth-password').value = '';
      await setAccount(result.sessionToken, result.user);
      showView('home'); toast('Bem-vindo de volta, ' + result.user.displayName + '!');
    } catch (error) { toast('Falha no login: ' + error.message, true); }
    finally { button.disabled = false; }
  });
  $('auth-register-form').addEventListener('submit', async event => {
    event.preventDefault(); const button = $('auth-register-submit'); button.disabled = true;
    try {
      const result = await api('/api/auth/register', { method: 'POST', body: {
        username: $('auth-reg-username').value, displayName: $('auth-reg-display').value,
        email: $('auth-reg-email').value, password: $('auth-reg-password').value,
        recoveryQuestion: $('auth-reg-question').value, recoveryAnswer: $('auth-reg-answer').value } });
      $('auth-reg-password').value = ''; $('auth-reg-answer').value = '';
      await setAccount(result.sessionToken, result.user);
      revealRecoveryCode(result.recoveryCode, () => { showView('home'); });
    } catch (error) { toast('Falha no cadastro: ' + error.message, true); }
    finally { button.disabled = false; }
  });
  $('auth-recovery-form').addEventListener('submit', async event => {
    event.preventDefault(); const button = $('auth-recovery-submit'); button.disabled = true;
    try {
      const result = await api('/api/auth/recovery/reset', { method: 'POST', body: {
        identifier: $('auth-recovery-identifier').value, recoveryQuestion: $('auth-recovery-question').value,
        recoveryAnswer: $('auth-recovery-answer').value, recoveryCode: $('auth-recovery-code').value,
        newPassword: $('auth-recovery-password').value } });
      $('auth-recovery-answer').value = ''; $('auth-recovery-code').value = '';
      $('auth-recovery-password').value = '';
      revealRecoveryCode(result.recoveryCode, () => { showAuth('login'); toast('Senha alterada. Entre com a senha nova.'); });
    } catch (error) { toast('Recuperação não concluída: ' + error.message, true); }
    finally { button.disabled = false; }
  });
  $('account-profile').addEventListener('click', () => openProfileModal());
  $('open-profile-from-settings').addEventListener('click', () => openProfileModal());
  $('profile-display-name').addEventListener('input', renderProfileEditorPreview);
  $('profile-custom-status').addEventListener('input', renderProfileEditorPreview);
  $('profile-bio').addEventListener('input', renderProfileEditorPreview);
  document.querySelectorAll('#profile-color-swatches .profile-color-swatch').forEach(btn => {
    btn.addEventListener('click', () => {
      if (btn.dataset.profileColor) {
        activeProfileAccent = btn.dataset.profileColor;
        renderProfileEditorPreview();
      }
    });
  });
  $('profile-bg-primary').addEventListener('input', () => {
    activeProfileBgPrimary = normalizeOptionalHex($('profile-bg-primary').value);
    if (!activeProfileBgSecondary) activeProfileBgSecondary = normalizeOptionalHex($('profile-bg-secondary').value) || activeProfileBgPrimary;
    renderProfileEditorPreview();
  });
  $('profile-bg-secondary').addEventListener('input', () => {
    activeProfileBgSecondary = normalizeOptionalHex($('profile-bg-secondary').value);
    if (!activeProfileBgPrimary) activeProfileBgPrimary = normalizeOptionalHex($('profile-bg-primary').value) || activeProfileBgSecondary;
    renderProfileEditorPreview();
  });
  $('profile-bg-reset').addEventListener('click', () => {
    activeProfileBgPrimary = '';
    activeProfileBgSecondary = '';
    renderProfileEditorPreview();
  });
  document.querySelectorAll('#profile-theme-presets .studio-theme-preset').forEach(btn => {
    btn.addEventListener('click', () => {
      activeProfileBgPrimary = normalizeOptionalHex(btn.dataset.bgPrimary);
      activeProfileBgSecondary = activeProfileBgPrimary
        ? (normalizeOptionalHex(btn.dataset.bgSecondary) || activeProfileBgPrimary)
        : '';
      renderProfileEditorPreview();
    });
  });
  $('user-profile-edit-btn').addEventListener('click', () => {
    closeUserProfileHoverImmediate();
    closeModal('modal-user-profile', { restoreFocus: false });
    openProfileModal();
  });
  const hoverCardBox = $('modal-user-profile').querySelector('.nx-modal--profile-card');
  if (hoverCardBox) {
    hoverCardBox.addEventListener('mouseenter', () => {
      if (hoverProfileCloseTimer !== null) { clearTimeout(hoverProfileCloseTimer); hoverProfileCloseTimer = null; }
    });
    hoverCardBox.addEventListener('mouseleave', () => scheduleCloseUserProfileHover());
  }
  $('studio-avatar-tile').addEventListener('click', () => { closeProfileFloatMenus(); $('profile-avatar-file').click(); });
  $('studio-banner-tile').addEventListener('click', () => { closeProfileFloatMenus(); $('profile-banner-file').click(); });
  $('profile-name-trigger').addEventListener('click', () => { closeProfileFloatMenus(); setInlineProfileEditor('name', true); });
  $('profile-display-name').addEventListener('blur', () => setInlineProfileEditor('name', false));
  $('profile-display-name').addEventListener('keydown', event => {
    if (event.key === 'Enter') { event.preventDefault(); setInlineProfileEditor('name', false); }
    else if (event.key === 'Escape') {
      event.stopPropagation();
      $('profile-display-name').value = account.user?.displayName || '';
      setInlineProfileEditor('name', false);
    }
  });
  $('profile-custom-status').addEventListener('blur', () => setInlineProfileEditor('status', false));
  $('profile-custom-status').addEventListener('keydown', event => {
    if (event.key === 'Enter') { event.preventDefault(); setInlineProfileEditor('status', false); }
    else if (event.key === 'Escape') {
      event.stopPropagation();
      $('profile-custom-status').value = account.user?.customStatus || '';
      setInlineProfileEditor('status', false);
    }
  });
  $('profile-bio-trigger').addEventListener('click', () => { closeProfileFloatMenus(); setInlineProfileEditor('bio', true); });
  $('profile-bio-box').addEventListener('click', event => {
    if (event.target.closest('textarea')) return;
    closeProfileFloatMenus();
    setInlineProfileEditor('bio', true);
  });
  $('profile-bio').addEventListener('blur', () => setInlineProfileEditor('bio', false));
  $('profile-bio').addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      $('profile-bio').value = account.user?.bio || '';
      setInlineProfileEditor('bio', false);
    } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      setInlineProfileEditor('bio', false);
    }
  });
  $('profile-discard').addEventListener('click', () => resetProfileEditorFields());
  $('profile-save').addEventListener('click', async () => {
    try {
      const bg1 = normalizeOptionalHex(activeProfileBgPrimary);
      const bg2 = bg1 ? (normalizeOptionalHex(activeProfileBgSecondary) || bg1) : '';
      const value = await api('/api/profile/me', { method: 'PATCH', body: {
        displayName: $('profile-display-name').value,
        bio: $('profile-bio').value,
        customStatus: $('profile-custom-status').value,
        accentColor: activeProfileAccent || accents[settings.accent] || accents.violet,
        profileBgPrimary: bg1,
        profileBgSecondary: bg2,
      } });
      account.user = {
        ...value.user,
        profileBgPrimary: value.user.profileBgPrimary !== undefined ? value.user.profileBgPrimary : bg1,
        profileBgSecondary: value.user.profileBgSecondary !== undefined ? value.user.profileBgSecondary : bg2,
      };
      profileCache.set(account.user.id, { ...account.user, status: 'online', online: true });
      $('home-nickname').value = account.user.displayName;
      closeAllInlineProfileEditors();
      showProfileAvatar();
      setConnection(state.connected, state.connected ? 'Online' : 'Desconectado');
      if (selectedSpaceId && homeWorkspaceMode === 'detail') {
        loadDetailMembers(selectedSpaceId, { force: true, silent: true });
      }
      toast('Perfil atualizado.');
    } catch (error) { toast('Não foi possível salvar o perfil: ' + error.message, true); }
  });
  $('profile-avatar-file').addEventListener('change', async () => {
    const file = $('profile-avatar-file').files[0];
    if (!file) return;
    try { await uploadAvatar(file); toast('Foto de perfil atualizada.'); }
    catch (error) { toast('Falha na foto: ' + error.message, true); }
    finally { $('profile-avatar-file').value = ''; }
  });
  $('profile-banner-file').addEventListener('change', async () => {
    const file = $('profile-banner-file').files[0];
    if (!file) return;
    try { await uploadBanner(file); toast('Banner atualizado.'); }
    catch (error) { toast('Falha no banner: ' + error.message, true); }
    finally { $('profile-banner-file').value = ''; }
  });
  $('profile-banner-clear').addEventListener('click', async () => {
    closeProfileFloatMenus();
    try { await removeBanner(); toast('Banner removido.'); }
    catch (error) { toast('Não foi possível remover o banner: ' + error.message, true); }
  });
  $('profile-avatar-edit-trigger').addEventListener('click', event => {
    event.stopPropagation();
    toggleProfileFloatMenu('avatar');
  });
  $('profile-banner-edit-trigger').addEventListener('click', event => {
    event.stopPropagation();
    toggleProfileFloatMenu('banner');
  });
  $('profile-preview-banner').addEventListener('click', event => {
    event.stopPropagation();
    toggleProfileFloatMenu('banner');
  });
  $('profile-avatar-change-opt').addEventListener('click', () => {
    closeProfileFloatMenus();
    $('profile-avatar-file').click();
  });
  $('profile-avatar-remove-opt').addEventListener('click', async () => {
    closeProfileFloatMenus();
    try { await removeAvatar(); toast('Avatar removido.'); }
    catch (error) { toast('Não foi possível remover o avatar: ' + error.message, true); }
  });
  $('profile-banner-change-opt').addEventListener('click', () => {
    closeProfileFloatMenus();
    $('profile-banner-file').click();
  });
  $('profile-preview-status-bubble').addEventListener('click', () => {
    closeProfileFloatMenus();
    setInlineProfileEditor('status', true);
  });
  $('modal-profile').addEventListener('click', event => {
    if (!event.target.closest('.profile-float-menu') &&
        !event.target.closest('#profile-avatar-edit-trigger') &&
        !event.target.closest('#profile-banner-edit-trigger') &&
        !event.target.closest('#profile-preview-banner')) {
      closeProfileFloatMenus();
    }
  });
  $('account-logout').addEventListener('click', async () => {
    if (!await confirmAction({ title: 'Sair da conta?', message: 'Você poderá entrar novamente com sua senha.', action: 'Sair' })) return;
    accountValidationEpoch++;
    cancelAccountReconnect();
    savedSessionToken = null;
    if (state.room) await exitRoom();
    await api('/api/auth/logout', { method: 'POST', body: {} }).catch(() => {});
    await window.nexo.accountSessionClear().catch(() => {});
    account.token = null; account.user = null;
    stopSpacesPresencePolling();
    spaceMembersCache.clear();
    cachedSpaces.clear();
    lastSpaceLiveCounts.clear();
    spacesLiveInitialized = false;
    notificationsList = [];
    seenNotificationIds.clear();
    notificationsInitialized = false;
    renderNotifications();
    selectedSpaceId = null;
    for (const url of avatarUrls.values()) if (url) URL.revokeObjectURL(url);
    avatarUrls.clear();
    for (const url of bannerUrls.values()) if (url) URL.revokeObjectURL(url);
    bannerUrls.clear();
    profileCache.clear();
    activeViewedProfile = null;
    for (const url of spaceAvatarUrls.values()) if (url) URL.revokeObjectURL(url);
    spaceAvatarUrls.clear();
    $('account-profile').classList.add('hidden'); closeAllModals(); closeSettings(); showAuth('login');
  });
  $('spaces-create-toggle').addEventListener('click', () => {
    if ($('modal-space-create').classList.contains('hidden')) openSpaceCreateModal();
    else closeSpaceCreateModal();
  });
  $('spaces-join-toggle').addEventListener('click', () => {
    if ($('modal-space-join').classList.contains('hidden')) openSpaceJoinModal();
    else closeSpaceJoinModal();
  });
  $('spaces-name').addEventListener('input', renderCreateAvatarPreview);
  $('spaces-create-avatar-file').addEventListener('change', () => {
    const file = $('spaces-create-avatar-file').files?.[0];
    if (!file) return;
    if (!/^image\/(png|jpeg|webp)$/.test(file.type)) {
      $('spaces-create-avatar-file').value = '';
      return toast('Selecione um PNG, JPG ou WEBP.', true);
    }
    if (file.size > 8 * 1024 * 1024) {
      $('spaces-create-avatar-file').value = '';
      return toast('Imagem muito grande (máximo 8 MB).', true);
    }
    if (pendingCreateAvatarUrl) {
      try { URL.revokeObjectURL(pendingCreateAvatarUrl); } catch (_) { /* ok */ }
    }
    pendingCreateAvatarFile = file;
    pendingCreateAvatarUrl = typeof URL.createObjectURL === 'function' ? URL.createObjectURL(file) : null;
    renderCreateAvatarPreview();
  });
  $('spaces-create-avatar-clear').addEventListener('click', clearPendingCreateAvatar);
  $('spaces-create-invite-add').addEventListener('click', () => {
    if (addPendingCreateInvites($('spaces-create-invite-input').value)) {
      $('spaces-create-invite-input').value = '';
    }
    $('spaces-create-invite-input').focus();
  });
  $('spaces-create-invite-input').addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      if (addPendingCreateInvites($('spaces-create-invite-input').value)) {
        $('spaces-create-invite-input').value = '';
      }
    }
  });
  $('spaces-create-form').addEventListener('submit', async event => {
    event.preventDefault();
    const submitBtn = $('spaces-create-submit');
    submitBtn.disabled = true;
    try {
      if ($('spaces-create-invite-input').value.trim()) {
        addPendingCreateInvites($('spaces-create-invite-input').value);
        $('spaces-create-invite-input').value = '';
      }
      const avatarToUpload = pendingCreateAvatarFile;
      const invitesToSend = [...pendingCreateInvites];
      const enterNow = $('spaces-create-enter-now').checked;
      const { space } = await api('/api/spaces', { method: 'POST', body: {
        name: $('spaces-name').value, description: $('spaces-description').value } });
      let avatarWarning = false;
      if (avatarToUpload) {
        try { await uploadSpaceAvatar(space.id, avatarToUpload); }
        catch (_) { avatarWarning = true; }
      }
      let invitedOk = 0;
      const invitedFailed = [];
      if (invitesToSend.length) {
        await Promise.all(invitesToSend.map(async handle => {
          try {
            const inv = await api(`/api/spaces/${space.id}/invite-user`, { method: 'POST', body: { username: handle } });
            const invitee = inv?.invite?.invitee || null;
            recordRecentContact({ username: invitee?.username || handle, displayName: invitee?.displayName || handle, id: invitee?.id });
            invitedOk++;
          } catch (_) {
            invitedFailed.push('@' + handle);
          }
        }));
      }
      $('spaces-create-form').reset();
      resetSpaceCreateDraft();
      closeSpaceCreateModal(false);
      await refreshSpaces();
      if (enterNow) await connectSpace(space.id, space.name);
      else selectHomeSpace(space.id);
      const summary = [];
      if (invitedOk) summary.push(`${invitedOk} ${invitedOk === 1 ? 'convite enviado' : 'convites enviados'}`);
      if (invitedFailed.length) summary.push(`não encontrado: ${invitedFailed.join(', ')}`);
      if (avatarWarning) summary.push('foto não enviada');
      if (summary.length) toast(`Sala criada (${summary.join(' · ')}).`, invitedFailed.length > 0 || avatarWarning);
    } catch (error) {
      toast('Não foi possível criar: ' + error.message, true);
    } finally {
      submitBtn.disabled = false;
    }
  });
  $('spaces-join-form').addEventListener('submit', async event => {
    event.preventDefault();
    try {
      const { spaceId } = await api('/api/spaces/join', { method: 'POST', body: {
        inviteToken: $('spaces-token').value.trim() } });
      $('spaces-join-form').reset(); closeSpaceJoinModal(false);
      await refreshSpaces(); await connectSpace(spaceId);
    } catch (error) { toast('Convite recusado: ' + error.message, true); }
  });
}

function initV4() {
  $('settings-nickname').value = localStorage.getItem('nexoNickname') || '';
  $('settings-nickname').addEventListener('change', () => {
    const name = $('settings-nickname').value.trim();
    if (!name) return;
    localStorage.setItem('nexoNickname', name);
    toast('Apelido salvo para a próxima sala.');
  });
  $('capture-audio').checked = !!settings.audio;
  $('mix-all-audio').checked = !!settings.mixAllAudio;
  $('notification-sounds').checked = settings.notificationSounds !== false;
  $('native-notifications').checked = settings.nativeNotifications !== false;
  $('show-stream-stats').checked = !!settings.showStreamStats;
  $('close-to-tray').checked = !!settings.closeToTray;
  $('quality').value = settings.quality; $('quick-quality').value = settings.quality;
  $('bitrate').value = settings.bitrate; $('quick-bitrate').value = settings.bitrate;
  $('video-codec').value = settings.videoCodec;
  updateLastSourceButtons();
  const themeChoices = $('theme-options');
  for (const [id, theme] of Object.entries(themes)) {
    const button = document.createElement('button'); button.type = 'button';
    button.className = 'theme-option'; button.dataset.theme = id;
    button.setAttribute('aria-label', `Tema ${theme.name}`);
    const preview = document.createElement('span'); preview.className = 'theme-preview';
    preview.style.background = theme.bg;
    preview.style.borderColor = theme.stroke;
    const title = document.createElement('span'); title.className = 'theme-preview-title';
    title.style.background = theme.title;
    const surface = document.createElement('span'); surface.className = 'theme-preview-surface';
    surface.style.background = theme.panel;
    const dot = document.createElement('span'); dot.className = 'theme-preview-dot';
    dot.style.background = accents[theme.accent];
    preview.append(title, surface, dot);
    const name = document.createElement('span'); name.textContent = theme.name;
    button.append(preview, name);
    button.addEventListener('click', () => setTheme(id)); themeChoices.append(button);
  }
  const palette = $('palette-options');
  for (const [name, color] of Object.entries(accents)) {
    const button = document.createElement('button'); button.type = 'button';
    button.className = 'swatch'; button.dataset.accent = name; button.title = name;
    button.style.background = color; button.setAttribute('aria-label', `Cor ${name}`);
    button.addEventListener('click', () => setAccent(name)); palette.append(button);
  }
  setTheme(settings.theme in themes ? settings.theme : defaults.theme, false);
  setAccent(settings.accent in accents ? settings.accent : defaults.accent);
  renderChangelog();
  const serverHostEl = $('settings-server-host');
  if (serverHostEl) {
    try { serverHostEl.textContent = new URL(SERVER).host; } catch (_) { serverHostEl.textContent = SERVER; }
  }
  window.nexo.version().then(version => {
    appVersionCache = String(version || '');
    $('app-version').textContent = `v${version}`;
    $('current-version').textContent = version;
    $('changelog-modal-version').textContent = `Versão instalada ${version}`;
    maybeShowWhatsNewOnFirstLaunch(appVersionCache);
  }).catch(() => {});

  const reflectCloseToTray = value => {
    settings.closeToTray = !!value; $('close-to-tray').checked = !!value;
    $('window-close').title = value ? 'Minimizar para a bandeja' : 'Fechar Nexo Screen'; persistSettings();
  };
  window.nexo.getCloseToTray().then(reflectCloseToTray).catch(() => {});
  window.nexo.onCloseToTrayChanged(reflectCloseToTray);
  $('close-to-tray').addEventListener('change', async () => {
    try { reflectCloseToTray(await window.nexo.setCloseToTray($('close-to-tray').checked)); }
    catch (error) { reflectCloseToTray(settings.closeToTray); toast('Falha ao salvar: ' + error.message, true); }
  });
  $('open-diagnostics').addEventListener('click', () => openDiagnosticsModal());
  $('server-announcement-close')?.addEventListener('click', () => {
    const bar = $('server-announcement-bar');
    if (bar) {
      dismissedAnnouncementAt = bar.dataset.stamp || '';
      bar.classList.add('hidden');
    }
  });
  $('server-reconnect-now')?.addEventListener('click', () => {
    clearServerReconnectTimers();
    const detailEl = $('server-reconnect-detail');
    if (detailEl) detailEl.textContent = 'Testando conexão com o servidor...';
    probe({ fromReconnect: true, forceOverlay: true });
  });
  $('server-reconnect-dismiss')?.addEventListener('click', () => {
    serverReconnectDismissed = true;
    hideServerReconnectOverlay({ restored: false });
  });
  window.addEventListener('offline', () => {
    if (state.view !== 'auth' && hasEverReachedServer) {
      serverReconnectDismissed = false;
      probe({ forceOverlay: true });
    }
  });
  window.addEventListener('online', () => {
    if (state.view !== 'auth' && !splashReconnectActive) probe({ fromReconnect: true });
  });
  window.nexo?.onServerReconnected?.(() => {
    handleServerReconnectedFromSplash();
  });
  $('app-version').addEventListener('click', () => openChangelogModal());
  $('copy-diagnostics').addEventListener('click', async () => {
    try { await refreshPeerStats(); await window.nexo.copy(diagnosticSummary());
      toast('Diagnóstico copiado (sem IPs e códigos).'); }
    catch (_) { toast('Não foi possível copiar o diagnóstico.', true); }
  });
  $('export-diagnostics').addEventListener('click', async () => {
    try {
      await refreshPeerStats();
      const result = await window.nexo.exportDiagnostics(JSON.stringify(diagnosticReport(), null, 2));
      if (result.saved) toast('Relatório salvo com sucesso.');
    } catch (_) { toast('Não foi possível salvar o relatório.', true); }
  });
  $('clear-diagnostics').addEventListener('click', () => {
    diagnostics.clear(); renderRecentEvents(); toast('Histórico local de eventos limpo.');
  });
  $('send-diagnostics').addEventListener('click', async () => {
    if (!state.room || !state.connected) return toast('Entre em uma sala conectada para enviar o relatório.', true);
    if (diagnosticAckTimer) return;
    await refreshPeerStats();
    const summary = diagnosticReport();
    // Apenas dados categóricos e quantitativos. Sem IDs reais, endereços ou mídia.
    const entries = summary.entries.slice(-35).map(({ at, event, ...fields }) => ({ at, event, ...fields }));
    const peers = summary.peers.map(({ peer, direction, state: status, ice, attempts, offer, route, metrics }) => ({
      peer, direction, state: status === 'Conectado' ? 'connected' :
        status === 'Sem rota' ? 'unreachable' : status === 'Instável' ? 'disconnected' : 'negotiating',
      ice, attempts, offer, localType: route?.localType || 'unknown', remoteType: route?.remoteType || 'unknown',
      transport: route?.transport || 'unknown', rttMs: metrics?.rttMs ?? 0,
    }));
    if (send({ type: 'diagnostic-report', version: '0.4.3', peers, entries })) {
      logDiagnostic('diagnostic-upload-request');
      $('send-diagnostics').disabled = true;
      toast('Enviando diagnóstico à Discloud...');
      diagnosticAckTimer = setTimeout(() => {
        diagnosticAckTimer = null; $('send-diagnostics').disabled = false;
        toast('O servidor não confirmou o relatório. Atualize o backend para 0.4.3.', true);
      }, 10000);
    } else toast('Sem conexão com a Discloud para enviar.', true);
  });
  window.nexo.getStartWithWindows().then(enabled => { $('start-with-windows').checked = enabled; })
    .catch(() => { $('start-with-windows').disabled = true; });
  $('start-with-windows').addEventListener('change', async () => {
    try { $('start-with-windows').checked = await window.nexo.setStartWithWindows($('start-with-windows').checked); }
    catch (error) { $('start-with-windows').checked = !$('start-with-windows').checked; toast(error.message, true); }
  });
  $('capture-audio').addEventListener('change', () => { settings.audio = $('capture-audio').checked; persistSettings(); });
  $('mix-all-audio').addEventListener('change', () => setAudioMix($('mix-all-audio').checked));
  $('notification-sounds').addEventListener('change', () => {
    settings.notificationSounds = $('notification-sounds').checked;
    persistSettings();
    if (settings.notificationSounds) playNotificationSound('join');
  });
  $('native-notifications').addEventListener('change', () => {
    settings.nativeNotifications = $('native-notifications').checked;
    persistSettings();
  });
  if (typeof window.nexo?.getGlobalShortcut === 'function') {
    window.nexo.getGlobalShortcut().then(info => {
      $('global-share-shortcut').checked = info?.enabled !== false;
    }).catch(() => {});
  }
  $('global-share-shortcut').addEventListener('change', async () => {
    const enabled = $('global-share-shortcut').checked;
    if (typeof window.nexo?.setGlobalShortcut !== 'function') return;
    try {
      const info = await window.nexo.setGlobalShortcut(enabled);
      $('global-share-shortcut').checked = !!info?.enabled;
      toast(info?.enabled
        ? (info.registered ? 'Atalho global Ctrl+Shift+F10 ativado.' : 'Preferência salva, mas Ctrl+Shift+F10 está em uso por outro app.')
        : 'Atalho global desativado.');
    } catch (error) {
      $('global-share-shortcut').checked = !enabled;
      toast('Falha ao configurar atalho global: ' + error.message, true);
    }
  });
  window.nexo?.onGlobalToggleShare?.(() => { handleGlobalToggleShare(); });
  window.nexo?.onNotificationClicked?.(route => {
    if (!route || typeof route !== 'object') return;
    if (route.kind === 'notifications' && account.user) {
      if (state.view === 'home') {
        setNotificationsPopover(true);
        refreshNotifications({ silent: true });
      }
    } else if (route.kind === 'space' && route.spaceId && cachedSpaces.has(route.spaceId)) {
      if (state.view === 'home') selectHomeSpace(route.spaceId);
    } else if (route.kind === 'updates') {
      openSettings('updates');
    }
  });
  if (typeof window.nexo?.getUpdateState === 'function') {
    window.nexo.getUpdateState().then(dlState => {
      if (dlState) {
        updateDownloadState = { ...updateDownloadState, ...dlState };
        syncUpdateActionUI();
      }
    }).catch(() => {});
  }
  window.nexo?.onUpdateState?.(dlState => {
    if (!dlState) return;
    const prevStatus = updateDownloadState.status;
    updateDownloadState = { ...updateDownloadState, ...dlState };
    syncUpdateActionUI();
    if (prevStatus !== 'downloaded' && updateDownloadState.status === 'downloaded') {
      toast(`Atualização v${updateDownloadState.version} pronta para instalar!`);
      notifyNative({
        title: `Atualização v${updateDownloadState.version} pronta`,
        body: 'Abra o Nexo Screen para reiniciar e aplicar a nova versão.',
        route: { kind: 'updates' },
      });
    }
  });
  $('auto-download-updates').addEventListener('change', async () => {
    const enabled = $('auto-download-updates').checked;
    if (typeof window.nexo?.setAutoDownloadUpdates !== 'function') return;
    try {
      const dlState = await window.nexo.setAutoDownloadUpdates(enabled);
      if (dlState) updateDownloadState = { ...updateDownloadState, ...dlState };
    } catch (error) {
      $('auto-download-updates').checked = !enabled;
      toast('Falha ao salvar preferência de atualização: ' + error.message, true);
    }
  });
  $('download-update-btn').addEventListener('click', startInAppUpdateDownload);
  $('install-update-btn').addEventListener('click', installDownloadedUpdate);
  $('sidebar-update-pill').addEventListener('click', installDownloadedUpdate);
  $('layout-mode-btn').addEventListener('click', () => setLayoutMode(settings.layoutMode === 'grid' ? 'focus' : 'grid', true));
  $('reconnect-video-btn').addEventListener('click', () => reconnectActiveVideo());
  $('video-stall-banner').addEventListener('click', () => reconnectActiveVideo());
  $('share-last-source-btn').addEventListener('click', () => shareLastUsedSource());
  $('share-last-empty').addEventListener('click', () => shareLastUsedSource());
  $('show-stream-stats').addEventListener('change', () => toggleStreamStats($('show-stream-stats').checked));
  let hardwareAccelerationEnabled = true;
  const reflectHardwareAcceleration = info => {
    const enabled = typeof info === 'boolean' ? info : info?.enabled !== false;
    const restartRequired = !!(info && typeof info === 'object' && info.restartRequired);
    hardwareAccelerationEnabled = enabled;
    $('hardware-acceleration').checked = enabled;
    $('hardware-acceleration-restart').classList.toggle('hidden', !restartRequired);
    $('hardware-acceleration-restart-detail').textContent = enabled
      ? 'Reinicie o Nexo Screen para reativar a aceleração de hardware.'
      : 'Reinicie o Nexo Screen para desativar a aceleração de hardware e usar renderização por software.';
  };
  if (typeof window.nexo?.getHardwareAcceleration === 'function') {
    window.nexo.getHardwareAcceleration().then(reflectHardwareAcceleration).catch(() => {});
  }
  window.nexo?.onHardwareAccelerationChanged?.(reflectHardwareAcceleration);
  $('hardware-acceleration').addEventListener('change', async () => {
    const desired = $('hardware-acceleration').checked;
    if (typeof window.nexo?.setHardwareAcceleration !== 'function') {
      reflectHardwareAcceleration({ enabled: desired, restartRequired: true });
      return;
    }
    try {
      const next = await window.nexo.setHardwareAcceleration(desired);
      reflectHardwareAcceleration(next);
      if (next?.restartRequired) {
        const shouldRestart = await confirmAction({
          title: 'Reiniciar o Nexo Screen agora?',
          message: desired
            ? 'A aceleração de hardware será reativada assim que o aplicativo reiniciar.'
            : 'A aceleração de hardware será desativada após reiniciar o aplicativo (ajuda a corrigir tela preta em alguns drivers de vídeo).',
          action: 'Reiniciar agora',
        });
        if (shouldRestart) {
          await window.nexo?.relaunchApp?.();
        } else {
          toast('Preferência salva. Reinicie o aplicativo quando quiser aplicar.');
        }
      } else {
        toast('Aceleração de hardware mantida como estava ao abrir o app.');
      }
    } catch (error) {
      reflectHardwareAcceleration({ enabled: hardwareAccelerationEnabled, restartRequired: false });
      toast('Falha ao salvar: ' + error.message, true);
    }
  });
  $('relaunch-app-btn').addEventListener('click', async () => {
    if (typeof window.nexo?.relaunchApp !== 'function') return;
    try {
      await window.nexo.relaunchApp();
    } catch (error) {
      toast('Não foi possível reiniciar automaticamente: ' + error.message, true);
    }
  });
  $('stats-toggle-btn').addEventListener('click', () => toggleStreamStats(!settings.showStreamStats));
  $('check-updates-btn').addEventListener('click', () => checkForAppUpdates({ manual: true }));
  $('open-update-btn').addEventListener('click', openLatestRelease);
  $('changelog-open-update').addEventListener('click', () => {
    if (updateDownloadState.status === 'downloaded') installDownloadedUpdate();
    else if (latestUpdateInfo?.installer?.url && typeof window.nexo?.downloadUpdate === 'function') startInAppUpdateDownload();
    else openLatestRelease();
  });
  $('changelog-open-whats-new').addEventListener('click', () => {
    closeModal('modal-changelog', { restoreFocus: false });
    openWhatsNewModal(getWhatsNewRelease(appVersionCache) || getLatestWhatsNewRelease());
  });
  $('whats-new-prev').addEventListener('click', () => stepWhatsNewSlide(-1));
  $('whats-new-next').addEventListener('click', () => stepWhatsNewSlide(1));
  $('all-audio-btn').addEventListener('click', () => setAudioMix(!settings.mixAllAudio));
  for (const id of ['quality', 'bitrate', 'video-codec']) $(id).addEventListener('change', applyTransmissionPreferences);
  $('invite-direct-username').addEventListener('input', refreshInviteDirectSuggestions);
  $('invite-direct-username').addEventListener('focus', refreshInviteDirectSuggestions);
  const refreshCreateSuggestionsLive = () => renderContactSuggestions(
    $('spaces-create-invite-input'),
    $('spaces-create-suggestions'),
    {
      excludeHandles: pendingCreateInvites,
      onPick: contact => {
        if (addPendingCreateInvites('@' + contact.username)) {
          $('spaces-create-invite-input').value = '';
        }
        refreshCreateSuggestionsLive();
        $('spaces-create-invite-input').focus();
      },
    }
  );
  $('spaces-create-invite-input').addEventListener('input', refreshCreateSuggestionsLive);
  $('spaces-create-invite-input').addEventListener('focus', refreshCreateSuggestionsLive);
  $('quick-quality').addEventListener('change', () => { $('quality').value = $('quick-quality').value; applyTransmissionPreferences(); });
  $('quick-bitrate').addEventListener('change', () => { $('bitrate').value = $('quick-bitrate').value; applyTransmissionPreferences(); });
  enhanceSelects();

  $('home-create').addEventListener('click', () => chooseHomeAction('create'));
  $('home-join').addEventListener('click', () => chooseHomeAction('join'));
  $('home-fields').addEventListener('submit', event => {
    event.preventDefault();
    const nickname = $('home-nickname').value.trim();
    if (!nickname) return toast('Digite seu apelido.', true);
    if (activeHomeAction === 'join' && !/^\d{4}$/.test($('invite-code').value.trim()))
      return toast('O código deve ter quatro números.', true);
    localStorage.setItem('nexoNickname', nickname);
    if (activeHomeAction === 'create') createRoom(); else joinRoom();
  });
  $('home-back').addEventListener('click', () => closeQuickRoomModal());
  $('invite-code').addEventListener('input', () => { $('invite-code').value = $('invite-code').value.replace(/\D/g, '').slice(0, 4); });

  const applyHomePanels = () => {
    const shell = document.querySelector('.desktop-shell');
    const leftCollapsed = localStorage.getItem('nexoSidebarCollapsed') === '1';
    const rightCollapsed = localStorage.getItem('nexoActivityCollapsed') === '1';
    shell.classList.toggle('sidebar-collapsed', leftCollapsed);
    shell.classList.toggle('activity-collapsed', rightCollapsed);
    $('toggle-left-sidebar').setAttribute('aria-pressed', String(!leftCollapsed));
    $('toggle-left-sidebar').title = leftCollapsed ? 'Expandir barra lateral' : 'Recolher barra lateral';
    $('toggle-right-panel').setAttribute('aria-pressed', String(!rightCollapsed));
    $('toggle-right-panel').title = rightCollapsed ? 'Mostrar Ativo agora' : 'Recolher Ativo agora';
  };
  applyHomePanels();
  $('toggle-left-sidebar').addEventListener('click', () => {
    const next = localStorage.getItem('nexoSidebarCollapsed') !== '1';
    localStorage.setItem('nexoSidebarCollapsed', next ? '1' : '0');
    applyHomePanels();
  });
  $('toggle-right-panel').addEventListener('click', () => {
    const next = localStorage.getItem('nexoActivityCollapsed') !== '1';
    localStorage.setItem('nexoActivityCollapsed', next ? '1' : '0');
    applyHomePanels();
  });
  $('space-manage-avatar-file').addEventListener('change', async () => {
    const file = $('space-manage-avatar-file').files?.[0];
    if (!file || !managedSpace?.id) return;
    try {
      await uploadSpaceAvatar(managedSpace.id, file);
      toast('Foto da sala atualizada.');
    } catch (error) {
      toast('Foto da sala não enviada: ' + error.message, true);
    } finally {
      $('space-manage-avatar-file').value = '';
    }
  });
  $('open-settings').addEventListener('click', () => openSettings());
  $('sidebar-open-settings').addEventListener('click', () => openSettings());
  $('sidebar-profile-trigger').addEventListener('click', () => openProfileModal());
  $('nav-all-spaces').addEventListener('click', () => setHomeWorkspaceMode('all'));
  $('nav-notifications').addEventListener('click', event => {
    event.stopPropagation();
    const next = !notificationsPopoverOpen;
    setNotificationsPopover(next);
    if (next) refreshNotifications({ silent: true });
  });
  document.addEventListener('click', event => {
    if (notificationsPopoverOpen && !$('notifications-bell-wrap').contains(event.target)) {
      setNotificationsPopover(false);
    }
  });
  $('tab-all-spaces').addEventListener('click', () => setHomeWorkspaceMode('all'));
  $('tab-online-spaces').addEventListener('click', () => setHomeWorkspaceMode('online'));
  $('notifications-refresh').addEventListener('click', () => refreshNotifications({ silent: false }));
  $('tab-selected-space').addEventListener('click', () => setHomeWorkspaceMode('detail'));
  $('invite-direct-form').addEventListener('submit', sendDirectSpaceInvite);
  $('spaces-search').addEventListener('input', () => {
    spacesSearchQuery = $('spaces-search').value;
    if (spacesSearchQuery.trim() && homeWorkspaceMode === 'detail') {
      homeWorkspaceMode = 'all';
    }
    renderHomeWorkspace();
  });
  $('detail-space-enter').addEventListener('click', () => {
    const selected = selectedSpaceId ? cachedSpaces.get(selectedSpaceId) : null;
    if (selected) connectSpace(selected.id, selected.name);
  });
  $('detail-space-invite').addEventListener('click', () => {
    const selected = selectedSpaceId ? cachedSpaces.get(selectedSpaceId) : null;
    if (selected) openSpaceInviteModal(selected);
  });
  $('detail-space-manage').addEventListener('click', () => {
    const selected = selectedSpaceId ? cachedSpaces.get(selectedSpaceId) : null;
    if (selected) openSpaceManageModal(selected);
  });
  $('detail-members-refresh').addEventListener('click', () => {
    if (selectedSpaceId) loadDetailMembers(selectedSpaceId, { force: true });
  });
  $('room-rail-home').addEventListener('click', () => {
    showView('home');
    if (account.token) refreshSpaces({ silent: true });
  });
  $('active-call-return').addEventListener('click', () => { if (state.room) showView('room'); });
  $('active-call-pause').addEventListener('click', () => { togglePauseSharing(); });
  $('active-call-leave').addEventListener('click', () => $('leave-btn').click());
  $('pause-share-btn').addEventListener('click', () => { togglePauseSharing(); });
  $('self-paused-banner').addEventListener('click', () => { togglePauseSharing(false); });
  $('show-self-preview-btn').addEventListener('click', () => { state.selfPreviewHidden = false; renderPlayer(); });
  $('hide-self-preview-btn').addEventListener('click', () => { state.selfPreviewHidden = true; renderPlayer(); });
  $('pause-share-menu').addEventListener('click', () => { closeShareMenuModal(false); togglePauseSharing(); });
  $('room-rail-create').addEventListener('click', () => openSpaceCreateModal());
  $('room-rail-settings').addEventListener('click', () => openSettings());
  $('room-settings-action').addEventListener('click', () => openSettings());
  $('room-people-toggle').addEventListener('click', () => togglePeoplePanel());
  $('confirm-cancel').addEventListener('click', () => finishConfirmation(false));
  $('confirm-yes').addEventListener('click', () => finishConfirmation(true));
  $('confirm-overlay').addEventListener('click', event => {
    if (event.target === $('confirm-overlay')) finishConfirmation(false);
  });
  $('close-settings').addEventListener('click', closeSettings);
  $('settings-shade').addEventListener('click', closeSettings);
  document.querySelectorAll('.settings-tab').forEach(btn =>
    btn.addEventListener('click', () => showSettingsPage(btn.dataset.settings)));
  $('window-minimize').addEventListener('click', () => window.nexo.windowAction('minimize'));
  $('window-maximize').addEventListener('click', () => window.nexo.windowAction('toggle-maximize'));
  $('window-close').addEventListener('click', () => window.nexo.windowAction('close'));
  window.nexo.onWindowState(({ maximized }) => { $('window-maximize').textContent = maximized ? '❐' : '□'; });

  $('room-code-pill').addEventListener('click', () => openRoomInviteModal({ autoCopy: true }));
  $('titlebar-space-invite').addEventListener('click', () => {
    if (!state.room?.spaceId) return;
    openSpaceInviteModal({ id: state.room.spaceId, name: state.room.spaceName || 'Sala permanente' });
  });
  $('titlebar-space-manage').addEventListener('click', () => {
    if (!state.room?.spaceId) return;
    const cached = cachedSpaces.get(state.room.spaceId);
    openSpaceManageModal(cached || {
      id: state.room.spaceId,
      name: state.room.spaceName || 'Sala permanente',
      description: state.room.spaceDescription || '',
      role: state.room.spaceRole || 'member',
      member_count: state.participants.size,
    });
  });
  $('space-manage-form').addEventListener('submit', saveManagedSpace);
  $('space-manage-invite').addEventListener('click', () => {
    if (managedSpace) openSpaceInviteModal(managedSpace);
  });
  $('space-manage-leave').addEventListener('click', leaveManagedSpace);
  $('space-manage-delete').addEventListener('click', deleteManagedSpace);
  $('invite-modal-copy').addEventListener('click', () => copyActiveInvite());
  $('invite-modal-regenerate').addEventListener('click', () => generateSpaceInvite());
  $('leave-btn').addEventListener('click', async () => {
    const host = state.room?.role === 'host' && !state.room?.spaceId;
    if (await confirmAction({ title: host ? 'Encerrar esta sala?' : 'Sair da sala?',
      message: host ? 'Todos os participantes serão desconectados quando você sair.' :
        state.room?.spaceId ? 'A sala permanente continuará disponível para todos os membros.' :
          'Sua transmissão será encerrada e você voltará à tela inicial.',
      action: host ? 'Encerrar sala' : 'Sair' })) await exitRoom();
  });
  $('titlebar-share').addEventListener('click', () => {
    if ($('share-menu').classList.contains('hidden')) openShareMenuModal();
    else closeShareMenuModal();
  });
  $('room-share-action').addEventListener('click', async () => {
    if (fullscreenActive()) await exitFullscreen().catch(error => toast(error.message, true));
    if (state.stream) openShareMenuModal();
    else chooseSource();
  });
  $('change-source-btn').addEventListener('click', () => { closeShareMenuModal(false); chooseSource(); });
  $('stop-share-menu').addEventListener('click', () => { closeShareMenuModal(false); stopSharing(); });
  $('share-empty').addEventListener('click', chooseSource);
  for (const id of ['modal-close', 'modal-cancel']) $(id).addEventListener('click', () => {
    $('source-modal').classList.add('hidden');
    revealFullscreenControls();
  });
  $('source-modal').addEventListener('click', event => {
    if (event.target === $('source-modal')) {
      $('source-modal').classList.add('hidden');
      revealFullscreenControls();
    }
  });
  for (const button of document.querySelectorAll('[data-modal-close]')) {
    button.addEventListener('click', () => closeModal(button.dataset.modalClose));
  }
  for (const backdrop of document.querySelectorAll('.nx-modal-backdrop')) {
    backdrop.addEventListener('click', event => {
      if (event.target !== backdrop || backdrop.dataset.dismiss === 'locked') return;
      closeModal(backdrop.id);
    });
  }
  $('fullscreen-btn').addEventListener('click', () => enterFullscreen().catch(error => toast(error.message, true)));
  document.addEventListener('fullscreenchange', syncFullscreenControls);
  document.addEventListener('mousemove', event => {
    if (fullscreenActive() || $('screen-container').contains(event.target)) revealFullscreenControls();
  });
  $('screen-container').addEventListener('touchstart', revealFullscreenControls, { passive: true });
  document.addEventListener('keydown', event => {
    if (!$('confirm-overlay').classList.contains('hidden')) {
      if (event.key === 'Escape') { event.preventDefault(); finishConfirmation(false); }
      else if (event.key === 'Tab') {
        const first = $('confirm-cancel'); const last = $('confirm-yes');
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
      }
      return;
    }
    const topModal = modalStack.at(-1);
    if (event.key === 'Tab' && topModal) {
      const items = focusableIn($(topModal.id));
      if (items.length) {
        const first = items[0]; const last = items.at(-1);
        if (event.shiftKey && (document.activeElement === first || !$(topModal.id).contains(document.activeElement))) {
          event.preventDefault(); last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault(); first.focus();
        }
      }
      return;
    }
    if (topModal?.id === 'modal-whats-new') {
      if (event.key === 'ArrowRight' && whatsNewState.release && whatsNewState.index < whatsNewState.release.slides.length - 1) {
        event.preventDefault();
        stepWhatsNewSlide(1);
        return;
      }
      if (event.key === 'ArrowLeft' && whatsNewState.index > 0) {
        event.preventDefault();
        stepWhatsNewSlide(-1);
        return;
      }
    }
    if (event.key === 'Escape') {
      if (!$('source-modal').classList.contains('hidden')) { $('source-modal').classList.add('hidden'); revealFullscreenControls(); }
      else if (modalStack.length) { event.preventDefault(); closeTopModal(); }
      else if (settingsOpen) closeSettings();
      else if (notificationsPopoverOpen) setNotificationsPopover(false);
      else if (document.body.classList.contains('native-fullscreen')) exitFullscreen().catch(() => {});
      return;
    }
    if (state.view === 'room' && !hasOpenModal() && !event.ctrlKey && !event.metaKey && !event.altKey && !isEditableTarget(event.target)) {
      const key = String(event.key || '').toLowerCase();
      if (key === 'f') {
        event.preventDefault();
        enterFullscreen().catch(error => toast(error.message, true));
      } else if (key === 'm') {
        event.preventDefault();
        toggleMuteWatching(true);
      } else if (key === 'p') {
        event.preventDefault();
        togglePeoplePanel();
      } else if (key === 'i') {
        event.preventDefault();
        toggleStreamStats(!settings.showStreamStats, true);
      } else if (key === 'g' && activeLiveParticipants().length >= 2) {
        event.preventDefault();
        setLayoutMode(settings.layoutMode === 'grid' ? 'focus' : 'grid', true);
      } else if (key === 'r' && state.watchingId) {
        event.preventDefault();
        reconnectActiveVideo();
      }
    }
    if (event.code === 'ControlLeft' || event.code === 'ControlRight') {
      pressedCtrlCodes.add(event.code);
      if (pressedCtrlCodes.has('ControlLeft') && pressedCtrlCodes.has('ControlRight')) {
        const now = Date.now();
        if (now - lastDualCtrlAt > 1200) {
          lastDualCtrlAt = now;
          event.preventDefault();
          quickToggleFullScreenShare();
        }
      }
    }
  });
  document.addEventListener('keyup', event => {
    if (event.code === 'ControlLeft' || event.code === 'ControlRight') {
      pressedCtrlCodes.delete(event.code);
    }
  });
  window.addEventListener('blur', () => pressedCtrlCodes.clear());
  initMiniPlayerInteractions();
  $('mute-btn').addEventListener('click', () => toggleMuteWatching(false));
  $('volume-input').addEventListener('input', () => {
    if (!state.watchingId) return;
    const volume = Number($('volume-input').value);
    if (volume > 0) { state.audioLevels.set(state.watchingId, volume); state.audioMuted.set(state.watchingId, false); }
    else state.audioMuted.set(state.watchingId, true);
    updateAudioControls(); revealFullscreenControls();
  });
  $('player-audio').addEventListener('wheel', event => {
    if (!state.watchingId || $('volume-input').disabled) return;
    event.preventDefault();
    const current = state.audioMuted.get(state.watchingId) ? 0 : (state.audioLevels.get(state.watchingId) ?? settings.playbackVolume);
    const step = event.deltaY < 0 ? 5 : -5;
    const next = Math.max(0, Math.min(200, Math.round(current + step)));
    if (next > 0) { state.audioLevels.set(state.watchingId, next); state.audioMuted.set(state.watchingId, false); }
    else state.audioMuted.set(state.watchingId, true);
    updateAudioControls(); revealFullscreenControls();
  }, { passive: false });
  window.addEventListener('beforeunload', () => {
    state.manualClose = true; if (state.room) send({ type: 'leave' });
    if (state.stream) state.stream.getTracks().forEach(track => track.stop());
    clearRemoteAudio();
  });
  window.nexo.onAudioPCM(bytes => {
    if (state.audioNode) state.audioNode.port.postMessage({ type: 'pcm', bytes: new Uint8Array(bytes) });
  });
  window.nexo.onAudioEnded(reason => {
    if (isSwitchingSource || !state.stream?.getAudioTracks().length) return;
    state.stream.getAudioTracks().forEach(track => track.stop());
    state.audioNode?.disconnect(); state.audioNode = null;
    toast('Captura de áudio interrompida: ' + reason, true);
  });
  initAccounts();
  renderStreamStats();
  syncFullscreenControls(); showView('auth'); probe();
  startServerHealthHeartbeat();
  window.addEventListener('beforeunload', () => {
    clearServerReconnectTimers();
    clearServerAnnouncementTimer();
    if (serverHeartbeatTimer) { clearInterval(serverHeartbeatTimer); serverHeartbeatTimer = null; }
  });
  initializeAccount();
  checkForAppUpdates({ manual: false });
}

initV4();
