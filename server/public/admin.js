(() => {
  'use strict';

  const $ = id => document.getElementById(id);
  const state = {
    tab: 'overview',
    range: '24h',
    live: true,
    timer: null,
    eventKind: '',
    userSearch: '',
    modalUserId: null,
    modalUsername: '',
    drawerUserId: null,
    modalSpaceId: null,
    modalSpaceName: '',
    overview: null,
  };

  const TAB_TITLES = {
    overview: 'Visão Geral',
    users: 'Contas & Gestão',
    rooms: 'Salas & Lives ao Vivo',
    ranking: 'Ranking & Mapa de Calor',
    telemetry: 'Sistema, Banco & Avisos',
    events: 'Auditoria & Logs',
  };
  const RANGE_NAMES = { '24h': '24h', '7d': '7 dias', '30d': '30 dias', 'all': 'Todo o período' };
  const DAYS_PT = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];

  let toastTimer = null;
  function showToast(msg) {
    const el = $('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 3200);
  }

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function formatBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`;
    return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }

  function formatUptime(sec) {
    const s = Math.max(0, Number(sec) || 0);
    const d = Math.floor(s / 86400);
    const h = Math.floor((s % 86400) / 3600);
    const m = Math.floor((s % 3600) / 60);
    if (d > 0) return `${d}d ${h}h`;
    if (h > 0) return `${h}h ${m}m`;
    return `${m}m`;
  }

  function formatRelTime(iso) {
    if (!iso) return '—';
    const ts = new Date(iso).getTime();
    if (!Number.isFinite(ts)) return '—';
    const diff = Math.max(0, Math.round((Date.now() - ts) / 1000));
    if (diff < 60) return 'agora';
    if (diff < 3600) return `há ${Math.floor(diff / 60)} min`;
    if (diff < 86400) return `há ${Math.floor(diff / 3600)}h`;
    return new Date(ts).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  }

  function userAvatarHtml(u) {
    const initial = esc((u.displayName || u.username || u.actor || '?').trim().charAt(0).toUpperCase());
    const bgColor = /^#[0-9a-f]{6}$/i.test(u.accentColor || '') ? u.accentColor : '#927ce7';
    if (u.hasAvatar && (u.id || u.userId)) {
      const uid = u.id || u.userId;
      return `<div class="user-avatar" style="background:${bgColor}"><img src="/api/admin/users/${esc(uid)}/avatar" alt="" loading="lazy" /></div>`;
    }
    return `<div class="user-avatar" style="background:${bgColor}">${initial}</div>`;
  }

  async function api(url, opts = {}) {
    const res = await fetch(url, {
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', ...(opts.headers || {}) },
      ...opts,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data?.error?.message || `Erro HTTP ${res.status}`);
      err.status = res.status;
      err.code = data?.error?.code;
      throw err;
    }
    return data;
  }

  // ---------- SVG Dual Chart ----------
  function renderDualChart(container, samples, seriesA, seriesB) {
    if (!container) return;
    if (!samples || samples.length === 0) {
      container.innerHTML = '<div class="empty-state">Coletando os primeiros pontos de telemetria...</div>';
      return;
    }
    const pts = samples.length === 1 ? [samples[0], samples[0]] : samples;
    const W = 560, H = 190, padL = 36, padR = 12, padT = 14, padB = 24;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const maxA = Math.max(seriesA.minMax || 10, ...pts.map(s => Number(s[seriesA.key]) || 0)) * 1.15;
    const maxB = Math.max(seriesB.minMax || 10, ...pts.map(s => Number(s[seriesB.key]) || 0)) * 1.15;

    const xOf = i => padL + (i / (pts.length - 1)) * plotW;
    const yOfA = v => padT + plotH - (Math.min(maxA, Math.max(0, v)) / maxA) * plotH;
    const yOfB = v => padT + plotH - (Math.min(maxB, Math.max(0, v)) / maxB) * plotH;

    const pathA = pts.map((s, i) => `${i === 0 ? 'M' : 'L'}${xOf(i).toFixed(1)},${yOfA(Number(s[seriesA.key]) || 0).toFixed(1)}`).join(' ');
    const areaA = `${pathA} L${xOf(pts.length - 1).toFixed(1)},${(padT + plotH).toFixed(1)} L${padL},${(padT + plotH).toFixed(1)} Z`;
    const pathB = pts.map((s, i) => `${i === 0 ? 'M' : 'L'}${xOf(i).toFixed(1)},${yOfB(Number(s[seriesB.key]) || 0).toFixed(1)}`).join(' ');

    const gradId = 'g_' + seriesA.key + '_' + Math.random().toString(36).slice(2, 7);
    const gridLines = [0, 0.5, 1].map(frac => {
      const y = (padT + plotH * frac).toFixed(1);
      const val = Math.round(maxA * (1 - frac));
      return `<line class="chart-grid-line" x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" />
              <text class="chart-axis-text" x="${padL - 6}" y="${Number(y) + 3}" text-anchor="end">${val}</text>`;
    }).join('');

    const fmtBucket = iso => {
      const d = new Date(iso);
      if (state.range === '24h') return d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
      if (state.range === '7d') return d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
      return d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
    };
    const firstLabel = fmtBucket(pts[0].bucket);
    const lastLabel = fmtBucket(pts[pts.length - 1].bucket);
    const lastA = Number(pts[pts.length - 1][seriesA.key]) || 0;
    const lastB = Number(pts[pts.length - 1][seriesB.key]) || 0;

    container.innerHTML = `
      <svg class="chart-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
        <defs>
          <linearGradient id="${gradId}" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="${seriesA.color}" stop-opacity="0.32" />
            <stop offset="100%" stop-color="${seriesA.color}" stop-opacity="0.0" />
          </linearGradient>
        </defs>
        ${gridLines}
        <path d="${areaA}" fill="url(#${gradId})" />
        <path d="${pathA}" fill="none" stroke="${seriesA.color}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" />
        <path d="${pathB}" fill="none" stroke="${seriesB.color}" stroke-width="1.8" stroke-dasharray="4 3" stroke-linecap="round" stroke-linejoin="round" />
        <circle cx="${xOf(pts.length - 1).toFixed(1)}" cy="${yOfA(lastA).toFixed(1)}" r="3.5" fill="${seriesA.color}" />
        <text class="chart-axis-text" x="${padL}" y="${H - 4}">${esc(firstLabel)}</text>
        <text class="chart-axis-text" x="${W - padR}" y="${H - 4}" text-anchor="end">${esc(lastLabel)} · ${seriesA.label}: ${lastA}${seriesA.unit} | ${seriesB.label}: ${lastB}${seriesB.unit}</text>
      </svg>
    `;
  }

  // ---------- Render Overview ----------
  function renderOverview(data) {
    state.overview = data;
    const s = data.server;
    const st = data.stats;
    if (!s) return;
    const rLabel = RANGE_NAMES[state.range] || '24h';

    const pill = $('sidebar-health');
    const pillLabel = $('sidebar-health-label');
    pill.className = 'health-pill' + (s.status === 'critical' ? ' is-critical' : s.status === 'degraded' ? ' is-degraded' : '');
    pillLabel.textContent = s.status === 'critical' ? 'Sobrecarga Crítica' : s.status === 'degraded' ? 'Atenção no Servidor' : 'Servidor Saudável';

    const alertsEl = $('alerts-container');
    if (s.alerts && s.alerts.length) {
      alertsEl.classList.remove('hidden');
      alertsEl.innerHTML = s.alerts.map(a =>
        `<div class="alert-bar is-${esc(a.level)}"><span>${a.level === 'critical' ? '● CRÍTICO' : '● AVISO'}</span><span>${esc(a.message)}</span></div>`
      ).join('');
    } else {
      alertsEl.classList.add('hidden');
      alertsEl.innerHTML = '';
    }

    $('kpi-ram-val').textContent = `${s.rssMb} MB`;
    const ramPctEl = $('kpi-ram-pct');
    ramPctEl.textContent = `${Math.round(s.ramPct)}%`;
    ramPctEl.className = 'kpi-chip ' + (s.ramPct >= 88 ? 'is-bad' : s.ramPct >= 75 ? 'is-warn' : 'is-good');
    const ramBar = $('kpi-ram-bar');
    ramBar.style.width = `${Math.min(100, s.ramPct)}%`;
    ramBar.className = 'meter-fill ' + (s.ramPct >= 88 ? 'is-bad' : s.ramPct >= 75 ? 'is-warn' : '');
    $('kpi-ram-sub').textContent = `Heap ${s.heapMb} MB · Limite ${s.ramLimitMb} MB`;

    $('kpi-cpu-val').textContent = `${s.cpuPct}%`;
    const loopBadge = $('kpi-loop-badge');
    loopBadge.textContent = `${s.eventLoopLagMs} ms`;
    loopBadge.className = 'kpi-chip ' + (s.eventLoopLagMs >= 180 ? 'is-bad' : s.eventLoopLagMs >= 80 ? 'is-warn' : 'is-good');
    const cpuBar = $('kpi-cpu-bar');
    cpuBar.style.width = `${Math.min(100, s.cpuPct)}%`;
    cpuBar.className = 'meter-fill ' + (s.cpuPct >= 90 ? 'is-bad' : s.cpuPct >= 75 ? 'is-warn' : 'is-green');
    $('kpi-loop-sub').textContent = `Lag P95: ${s.eventLoopLagMs} ms · Uptime ${formatUptime(s.uptimeSec)}`;

    $('kpi-online-val').textContent = String(s.onlineUsers);
    $('kpi-ws-badge').textContent = `${s.activeWs} WS`;
    $('kpi-online-sub').textContent = `${s.activeLives} em live · ${s.activeRooms} salas ativas · Pico: ${s.peakOnlineUsers}`;
    $('badge-lives').textContent = String(s.activeLives);

    $('kpi-users-val').textContent = String(st.totalUsers);
    $('badge-users').textContent = String(st.totalUsers);
    const dbBadge = $('kpi-db-badge');
    if (s.dbReady === false) {
      dbBadge.textContent = 'DB OFF';
      dbBadge.className = 'kpi-chip is-bad';
    } else if (s.dbReady === true) {
      dbBadge.textContent = s.dbLatencyMs !== null ? `PG ${s.dbLatencyMs}ms` : 'PG OK';
      dbBadge.className = 'kpi-chip ' + ((s.dbLatencyMs || 0) >= 250 ? 'is-warn' : 'is-good');
    } else {
      dbBadge.textContent = 'SEM DB';
      dbBadge.className = 'kpi-chip is-warn';
    }
    $('kpi-users-sub').textContent = state.range === 'all'
      ? `Total histórico · +${st.newUsers24h} hoje · ${st.activeSessions} sessões`
      : `+${st.newUsersRange ?? st.newUsers7d} em ${rLabel} · +${st.newUsers24h} hoje · ${st.activeSessions} sessões`;

    renderDualChart($('chart-health'), data.samples,
      { key: 'rssMb', label: 'RAM', unit: ' MB', color: '#927ce7', minMax: s.ramLimitMb },
      { key: 'eventLoopLagMs', label: 'Lag', unit: ' ms', color: '#fbbf24', minMax: 100 }
    );
    renderDualChart($('chart-traffic'), data.samples,
      { key: 'onlineUsers', label: 'Online', unit: '', color: '#4ade80', minMax: 10 },
      { key: 'reqCount', label: 'Req', unit: '', color: '#60a5fa', minMax: 20 }
    );

    const roomsEl = $('overview-rooms-list');
    if (!data.rooms || !data.rooms.length) {
      roomsEl.innerHTML = '<div class="empty-state">Nenhuma sala conectada neste momento.</div>';
    } else {
      roomsEl.innerHTML = data.rooms.slice(0, 6).map(r => `
        <div class="room-row">
          <div>
            <strong>${esc(r.spaceName || (r.persistent ? 'Sala permanente' : `Sala rápida #${r.inviteCode}`))}</strong>
            <small>${r.connectedCount} conectado(s) · ${r.liveCount} transmitindo</small>
          </div>
          <span class="status-tag ${r.liveCount > 0 ? 'is-live' : 'is-online'}"><i></i>${r.liveCount > 0 ? 'Ao vivo' : 'Ativa'}</span>
        </div>
      `).join('');
    }

    renderEventsList($('overview-events-list'), (data.events || []).slice(0, 8));

    // Telemetry KPIs
    const w = data.webrtc || {};
    $('tel-p2p-pct').textContent = `${w.p2pPct ?? 100}%`;
    $('tel-p2p-bar').style.width = `${w.p2pPct ?? 100}%`;
    $('tel-p2p-sub').textContent = `${w.p2pCandidates || 0} P2P · ${w.turnCandidates || 0} TURN Relay`;
    $('tel-rtt-val').textContent = w.avgRttMs !== null && w.avgRttMs !== undefined ? `${w.avgRttMs} ms` : '—';
    $('tel-fps-sub').textContent = `FPS médio: ${w.avgFps ?? '—'} · Retentativas ICE: ${w.retries || 0}`;

    const dlWeb = (st.downloadsRange?.web ?? st.downloads7d?.web ?? 0) || (data.downloadsSession?.web || 0);
    const dlFull = (st.downloadsRange?.full ?? st.downloads7d?.full ?? 0) || (data.downloadsSession?.full || 0);
    $('tel-dl-label').textContent = `Downloads (${rLabel})`;
    $('tel-dl-total').textContent = String(dlWeb + dlFull);
    $('tel-dl-sub').textContent = `${dlWeb} online (Setup) · ${dlFull} offline`;
    $('tel-live-label').textContent = `Horas Transmitidas (${rLabel})`;
    $('tel-live-hours').textContent = `${st.liveHoursRange ?? st.liveHours7d ?? 0}h`;
    $('tel-http-sub').textContent = `${st.livesStartedRange || 0} live(s) · Erros 4xx: ${s.totalErrors4xx} · 5xx: ${s.totalErrors5xx}`;
    $('signups-title').textContent = `Novas Contas (${rLabel})`;

    const verEl = $('versions-list');
    const versions = st.versions || [];
    if (!versions.length) {
      verEl.innerHTML = '<div class="empty-state">Nenhuma versão registrada ainda.</div>';
    } else {
      const totalV = versions.reduce((acc, v) => acc + (v.count || 0), 0) || 1;
      verEl.innerHTML = versions.map(v => {
        const pct = Math.round(((v.count || 0) / totalV) * 100);
        return `<div class="bar-row">
          <div class="bar-row-head"><span>v${esc(v.version.replace(/^v/, ''))}</span><span>${v.count} (${pct}%)</span></div>
          <div class="meter-track"><div class="meter-fill" style="width:${pct}%"></div></div>
        </div>`;
      }).join('');
    }

    const sigEl = $('signups-list');
    const signups = st.signupsByDay || [];
    if (!signups.length) {
      sigEl.innerHTML = `<div class="empty-state">Sem novos cadastros em ${esc(rLabel)}.</div>`;
    } else {
      const maxS = Math.max(1, ...signups.map(x => x.count));
      sigEl.innerHTML = signups.map(x => {
        const pct = Math.round((x.count / maxS) * 100);
        return `<div class="bar-row">
          <div class="bar-row-head"><span>${esc(x.day)}</span><span>+${x.count}</span></div>
          <div class="meter-track"><div class="meter-fill is-green" style="width:${pct}%"></div></div>
        </div>`;
      }).join('');
    }

    renderRoomsFull(data.rooms || []);
  }

  function renderRoomsFull(rooms) {
    $('rooms-count-label').textContent = `${rooms.length} sala(s) ativa(s)`;
    const el = $('rooms-full-list');
    if (!rooms.length) {
      el.innerHTML = '<div class="empty-state">Nenhuma sala ativa no servidor neste momento.</div>';
      return;
    }
    el.innerHTML = rooms.map(r => `
      <article class="room-card">
        <div class="room-card-head">
          <div>
            <strong>${esc(r.spaceName || (r.persistent ? 'Sala permanente' : `Sala rápida #${r.inviteCode}`))}</strong>
            <small>${r.persistent ? 'Permanente' : 'Temporária'} · ${r.connectedCount} online · ${r.liveCount} em live</small>
          </div>
          <button type="button" class="btn-ghost-sm is-danger" data-close-room="${esc(r.roomId)}">Encerrar</button>
        </div>
        <div class="members-pills">
          ${r.participants.map(p => `<span class="member-pill ${p.live ? 'is-live' : ''}">${esc(p.name)}${p.live ? ' · LIVE' : ''}</span>`).join('')}
        </div>
      </article>
    `).join('');
  }

  function renderEventsList(el, events) {
    if (!el) return;
    if (!events || !events.length) {
      el.innerHTML = '<div class="empty-state">Nenhum evento registrado para este filtro ainda.</div>';
      return;
    }
    el.innerHTML = events.map(e => `
      <div class="event-row">
        <div class="event-left">
          <span class="sev-dot is-${esc(e.severity || 'info')}"></span>
          <span class="event-summary">${esc(e.summary)}</span>
        </div>
        <span class="event-time">${esc(formatRelTime(e.createdAt))}</span>
      </div>
    `).join('');
  }

  async function loadUsers() {
    const tbody = $('users-tbody');
    try {
      const q = encodeURIComponent(state.userSearch);
      const data = await api(`/api/admin/users?q=${q}&limit=80`);
      if (!data.users.length) {
        tbody.innerHTML = '<tr><td colspan="6"><div class="empty-state">Nenhuma conta encontrada.</div></td></tr>';
        return;
      }
      tbody.innerHTML = data.users.map(u => {
        const statusCls = u.suspended ? 'suspended' : u.status;
        const statusLabel = u.suspended ? 'Suspenso'
          : u.status === 'live' ? 'Transmitindo'
          : u.status === 'in_room' ? 'Na sala'
          : u.status === 'online' ? 'Online' : 'Offline';
        return `<tr class="user-row-click" data-open-drawer="${esc(u.id)}">
          <td class="user-cell">
            <div class="user-row-flex">
              ${userAvatarHtml(u)}
              <div>
                <strong>${esc(u.displayName)} <span class="mono-muted">@${esc(u.username)}</span></strong>
                <span>${esc(u.email)}</span>
              </div>
            </div>
          </td>
          <td><span class="status-tag is-${esc(statusCls)}"><i></i>${statusLabel}</span></td>
          <td class="mono-muted">${u.appVersion ? 'v' + esc(u.appVersion.replace(/^v/, '')) : '—'}</td>
          <td class="mono-muted">${esc(formatRelTime(u.lastSeenAt || u.createdAt))}</td>
          <td class="mono-muted">${u.activeSessions}</td>
          <td class="col-actions">
            <div class="action-group">
              <button type="button" class="btn-ghost-sm" data-open-token="${esc(u.id)}" data-username="${esc(u.username)}">Gerar token</button>
              <button type="button" class="btn-ghost-sm" data-open-reset="${esc(u.id)}" data-username="${esc(u.username)}">Nova senha</button>
              <button type="button" class="btn-ghost-sm is-danger" data-revoke-user="${esc(u.id)}" data-username="${esc(u.username)}">Sair</button>
            </div>
          </td>
        </tr>`;
      }).join('');
    } catch (err) {
      tbody.innerHTML = `<tr><td colspan="6"><div class="empty-state">${esc(err.message)}</div></td></tr>`;
    }
  }

  async function openUserDrawer(userId) {
    state.drawerUserId = userId;
    $('drawer-user').classList.remove('hidden');
    $('drawer-user-name').textContent = 'Carregando...';
    $('drawer-user-sub').textContent = '';
    $('drawer-user-body').innerHTML = '<div class="empty-state">Buscando informações da conta...</div>';
    try {
      const data = await api(`/api/admin/users/${userId}/detail`);
      const u = data.user;
      $('drawer-user-avatar').outerHTML = userAvatarHtml(u).replace('class="user-avatar"', 'id="drawer-user-avatar" class="user-avatar"');
      $('drawer-user-name').textContent = u.displayName;
      $('drawer-user-sub').textContent = `@${u.username} · ${u.email}`;

      const spacesHtml = data.spaces.length
        ? data.spaces.map(sp => `<div class="room-row"><strong>${esc(sp.name)}</strong><span class="mono-muted">${esc(sp.role)}</span></div>`).join('')
        : '<div class="empty-state">Não participa de nenhuma sala permanente.</div>';

      const eventsHtml = data.events.length
        ? data.events.map(e => `<div class="event-row"><div class="event-left"><span class="sev-dot is-${esc(e.severity)}"></span><span class="event-summary">${esc(e.summary)}</span></div><span class="event-time">${esc(formatRelTime(e.createdAt))}</span></div>`).join('')
        : '<div class="empty-state">Nenhum evento recente registrado para esta conta.</div>';

      $('drawer-user-body').innerHTML = `
        <div class="drawer-stats">
          <div class="drawer-stat"><strong>${u.totalLives}</strong><span>Lives</span></div>
          <div class="drawer-stat"><strong>${u.totalLiveHours}h</strong><span>Em live</span></div>
          <div class="drawer-stat"><strong>${u.activeSessions}</strong><span>Sessões</span></div>
        </div>

        <div class="drawer-section">
          <h4>Informações</h4>
          <div class="mono-muted">Cadastro: ${new Date(u.createdAt).toLocaleDateString('pt-BR')} · Versão: ${u.appVersion ? 'v' + esc(u.appVersion.replace(/^v/, '')) : '—'}</div>
          ${u.customStatus ? `<div class="modal-desc">Status: "${esc(u.customStatus)}"</div>` : ''}
          ${u.bio ? `<div class="modal-desc">${esc(u.bio)}</div>` : ''}
          ${u.suspended ? `<div class="alert-bar is-critical">Conta suspensa${u.suspendedReason ? `: ${esc(u.suspendedReason)}` : ''}</div>` : ''}
        </div>

        <div class="drawer-section">
          <h4>Ações rápidas</h4>
          <div class="drawer-actions">
            <button type="button" class="btn-ghost-sm" data-open-token="${esc(u.id)}" data-username="${esc(u.username)}">Gerar token</button>
            <button type="button" class="btn-ghost-sm" data-open-reset="${esc(u.id)}" data-username="${esc(u.username)}">Nova senha</button>
            <button type="button" class="btn-ghost-sm" data-toggle-suspend="${esc(u.id)}" data-suspended="${u.suspended ? '1' : '0'}" data-username="${esc(u.username)}">${u.suspended ? 'Reativar conta' : 'Suspender conta'}</button>
            <button type="button" class="btn-ghost-sm is-danger" data-delete-user="${esc(u.id)}" data-username="${esc(u.username)}">Excluir conta</button>
          </div>
        </div>

        <div class="drawer-section">
          <h4>Salas permanentes (${data.spaces.length})</h4>
          <div class="compact-list">${spacesHtml}</div>
        </div>

        <div class="drawer-section">
          <h4>Atividade recente</h4>
          <div class="event-list">${eventsHtml}</div>
        </div>
      `;
    } catch (err) {
      $('drawer-user-body').innerHTML = `<div class="empty-state">${esc(err.message)}</div>`;
    }
  }

  async function loadRoomsAndSpaces() {
    try {
      const data = await api('/api/admin/rooms');
      renderRoomsFull(data.rooms || []);
      const spaces = data.spaces || [];
      $('spaces-count-label').textContent = `${spaces.length} sala(s)`;
      const spEl = $('spaces-full-list');
      if (!spaces.length) {
        spEl.innerHTML = '<div class="empty-state">Nenhuma sala permanente cadastrada no banco ainda.</div>';
        return;
      }
      spEl.innerHTML = spaces.map(sp => {
        const initials = esc((sp.name || 'S').trim().slice(0, 2).toUpperCase());
        const avHtml = sp.hasAvatar
          ? `<div class="space-avatar"><img src="/api/admin/spaces/${esc(sp.id)}/avatar" alt="" loading="lazy" /></div>`
          : `<div class="space-avatar">${initials}</div>`;
        const statusCls = sp.liveCount > 0 ? 'is-live' : sp.onlineCount > 0 ? 'is-online' : '';
        const statusTxt = sp.liveCount > 0
          ? `${sp.liveCount} em live · ${sp.onlineCount} na sala`
          : sp.onlineCount > 0 ? `${sp.onlineCount} na sala` : 'Sem call ativa';
        return `<article class="room-card">
          <div class="room-card-head">
            <div class="user-row-flex">
              ${avHtml}
              <div>
                <strong>${esc(sp.name)}</strong>
                <small>Dono: @${esc(sp.ownerUsername || '—')} · ${sp.membersCount} membro(s)</small>
              </div>
            </div>
            <div class="action-group">
              <span class="status-tag ${statusCls}"><i></i>${statusTxt}</span>
              <button type="button" class="btn-ghost-sm" data-manage-space="${esc(sp.id)}" data-space-name="${esc(sp.name)}">Membros</button>
            </div>
          </div>
          ${sp.description ? `<p class="modal-desc">${esc(sp.description)}</p>` : ''}
        </article>`;
      }).join('');
    } catch (err) {
      $('spaces-full-list').innerHTML = `<div class="empty-state">${esc(err.message)}</div>`;
    }
  }

  async function openSpaceMembersModal(spaceId, spaceName) {
    state.modalSpaceId = spaceId;
    state.modalSpaceName = spaceName;
    $('modal-space-title').textContent = `Membros · ${spaceName}`;
    $('input-add-member').value = '';
    $('modal-space-members').classList.remove('hidden');
    await reloadSpaceMembers();
  }

  async function reloadSpaceMembers() {
    const list = $('space-members-list');
    list.innerHTML = '<div class="empty-state">Carregando membros...</div>';
    try {
      const data = await api(`/api/admin/spaces/${state.modalSpaceId}/members`);
      if (!data.members.length) {
        list.innerHTML = '<div class="empty-state">Sem membros nesta sala.</div>';
        return;
      }
      list.innerHTML = data.members.map(m => `
        <div class="room-row">
          <div class="user-row-flex">
            ${userAvatarHtml(m)}
            <div>
              <strong>${esc(m.displayName)} <span class="mono-muted">@${esc(m.username)}</span></strong>
              <small>${m.role === 'owner' ? 'Dono' : m.role === 'moderator' ? 'Moderador' : 'Membro'}</small>
            </div>
          </div>
          ${m.role === 'owner'
            ? '<span class="mono-muted">Dono</span>'
            : `<button type="button" class="btn-ghost-sm is-danger" data-remove-space-member="${esc(m.id)}" data-username="${esc(m.username)}">Remover</button>`}
        </div>
      `).join('');
    } catch (err) {
      list.innerHTML = `<div class="empty-state">${esc(err.message)}</div>`;
    }
  }

  async function loadRankingAndHeatmap() {
    const rLabel = RANGE_NAMES[state.range] || '24h';
    $('ranking-streamers-title').textContent = `Top Streamers (${rLabel})`;
    $('ranking-spaces-title').textContent = `Salas Mais Movimentadas (${rLabel})`;
    $('heatmap-title').textContent = `Mapa de Calor de Horários · Brasília (${rLabel})`;
    try {
      const data = await api(`/api/admin/analytics?range=${state.range}`);
      const sEl = $('top-streamers-list');
      if (!data.topStreamers.length) {
        sEl.innerHTML = `<div class="empty-state">Nenhuma transmissão registrada em ${esc(rLabel)} ainda.</div>`;
      } else {
        sEl.innerHTML = data.topStreamers.map((item, idx) => `
          <div class="rank-row">
            <div class="user-row-flex">
              <span class="rank-num">#${idx + 1}</span>
              ${userAvatarHtml(item)}
              <div>
                <strong>${esc(item.displayName)}</strong>
                <span class="mono-muted">${item.livesCount} live(s)</span>
              </div>
            </div>
            <span class="kpi-chip is-violet">${item.totalHours > 0 ? `${item.totalHours}h` : `${item.totalMinutes} min`}</span>
          </div>
        `).join('');
      }

      const spEl = $('top-spaces-list');
      if (!data.topSpaces.length) {
        spEl.innerHTML = '<div class="empty-state">Nenhuma sala permanente encontrada.</div>';
      } else {
        spEl.innerHTML = data.topSpaces.map((sp, idx) => {
          const initials = esc((sp.name || 'S').trim().slice(0, 2).toUpperCase());
          const avHtml = sp.hasAvatar
            ? `<div class="space-avatar" style="width:34px;height:34px;border-radius:9px"><img src="/api/admin/spaces/${esc(sp.id)}/avatar" alt="" loading="lazy" /></div>`
            : `<div class="space-avatar" style="width:34px;height:34px;border-radius:9px">${initials}</div>`;
          return `<div class="rank-row">
            <div class="user-row-flex">
              <span class="rank-num">#${idx + 1}</span>
              ${avHtml}
              <div>
                <strong>${esc(sp.name)}</strong>
                <span class="mono-muted">${sp.membersCount} membro(s)</span>
              </div>
            </div>
            <span class="kpi-chip">${sp.livesCount} live(s)</span>
          </div>`;
        }).join('');
      }

      // Render 7x24 Heatmap
      const hm = data.heatmap || [];
      let maxVal = 0;
      for (const row of hm) for (const v of row) if (v > maxVal) maxVal = v;
      let html = '<div class="heatmap-grid"><span></span>';
      for (let h = 0; h < 24; h++) html += `<span class="heat-hour">${String(h).padStart(2, '0')}</span>`;
      for (let d = 0; d < 7; d++) {
        html += `<span class="heat-day">${DAYS_PT[d]}</span>`;
        for (let h = 0; h < 24; h++) {
          const v = hm[d]?.[h] || 0;
          const ratio = maxVal > 0 ? v / maxVal : 0;
          const lv = v === 0 ? 0 : ratio > 0.75 ? 4 : ratio > 0.5 ? 3 : ratio > 0.22 ? 2 : 1;
          html += `<span class="heat-cell heat-lv${lv}" title="${DAYS_PT[d]} ${String(h).padStart(2, '0')}h: ${v} evento(s)"></span>`;
        }
      }
      html += '</div>';
      $('activity-heatmap').innerHTML = html;
    } catch (err) {
      $('top-streamers-list').innerHTML = `<div class="empty-state">${esc(err.message)}</div>`;
    }
  }

  async function loadStorageAndAnnouncement() {
    try {
      const [st, ann] = await Promise.all([
        api('/api/admin/storage'),
        api('/api/admin/announcement'),
      ]);

      $('storage-total-chip').textContent = formatBytes(st.totalBytes);
      const tEl = $('storage-tables-list');
      if (!st.tables.length) {
        tEl.innerHTML = '<div class="empty-state">Sem estatísticas de tabelas disponíveis.</div>';
      } else {
        const maxB = Math.max(1, ...st.tables.map(t => t.bytes));
        tEl.innerHTML = st.tables.map(t => {
          const pct = Math.max(3, Math.round((t.bytes / maxB) * 100));
          return `<div class="bar-row">
            <div class="bar-row-head"><span><code>${esc(t.name)}</code> · ${t.rows} reg.</span><span>${formatBytes(t.bytes)}</span></div>
            <div class="meter-track"><div class="meter-fill" style="width:${pct}%"></div></div>
          </div>`;
        }).join('');
      }

      const m = st.media || {};
      const mediaItems = [
        { label: `Avatares de usuários (${m.userAvatarsCount || 0})`, bytes: m.userAvatarsBytes || 0 },
        { label: `Banners de perfil (${m.userBannersCount || 0})`, bytes: m.userBannersBytes || 0 },
        { label: `Ícones de salas (${m.spaceAvatarsCount || 0})`, bytes: m.spaceAvatarsBytes || 0 },
      ];
      const maxM = Math.max(1, ...mediaItems.map(x => x.bytes));
      $('storage-media-list').innerHTML = mediaItems.map(x => {
        const pct = x.bytes > 0 ? Math.max(4, Math.round((x.bytes / maxM) * 100)) : 0;
        return `<div class="bar-row">
          <div class="bar-row-head"><span>${esc(x.label)}</span><span>${formatBytes(x.bytes)}</span></div>
          <div class="meter-track"><div class="meter-fill is-green" style="width:${pct}%"></div></div>
        </div>`;
      }).join('');

      syncAnnouncementUi(ann.announcement, ann.status);
    } catch (_) { /* ok */ }
  }

  function toLocalDatetimeInputValue(date) {
    const d = date instanceof Date ? date : new Date(date);
    if (Number.isNaN(d.getTime())) return '';
    const pad = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function formatLocalShort(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    const sameDay = d.toDateString() === new Date().toDateString();
    return sameDay
      ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      : d.toLocaleString([], { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  }

  function initAnnouncementTimezoneBadge() {
    const el = $('ann-tz-badge');
    if (!el) return;
    try {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Local';
      const offMin = -new Date().getTimezoneOffset();
      const sign = offMin >= 0 ? '+' : '-';
      const absH = String(Math.floor(Math.abs(offMin) / 60)).padStart(2, '0');
      const absM = String(Math.abs(offMin) % 60).padStart(2, '0');
      el.textContent = `Seu fuso: ${tz} (UTC${sign}${absH}:${absM}) · O servidor sincroniza tudo em UTC para disparar e expirar no mesmo instante em qualquer país.`;
    } catch (_) {}
  }

  function updateAnnouncementFormVisibility() {
    const schedMode = $('ann-schedule-mode')?.value || 'now';
    const durMode = $('ann-duration-mode')?.value || '15';
    const startsInput = $('ann-starts-at');
    const expiresInput = $('ann-expires-at');
    if (startsInput) {
      startsInput.classList.toggle('hidden', schedMode !== 'scheduled');
      if (schedMode === 'scheduled' && !startsInput.value) {
        startsInput.value = toLocalDatetimeInputValue(new Date(Date.now() + 5 * 60_000));
      }
    }
    if (expiresInput) {
      expiresInput.classList.toggle('hidden', durMode !== 'custom');
      if (durMode === 'custom' && !expiresInput.value) {
        expiresInput.value = toLocalDatetimeInputValue(new Date(Date.now() + 30 * 60_000));
      }
    }
    const submitBtn = $('btn-ann-submit');
    if (submitBtn) {
      submitBtn.textContent = schedMode === 'scheduled' ? 'Agendar aviso global' : 'Publicar aviso ao vivo';
    }
  }

  function syncAnnouncementUi(ann, statusOverride = null) {
    initAnnouncementTimezoneBadge();
    const pill = $('ann-status-pill');
    const now = Date.now();
    const isExpired = ann?.expiresAt && now >= Date.parse(ann.expiresAt);
    const isScheduled = statusOverride === 'scheduled' || (ann?.startsAt && now < Date.parse(ann.startsAt));
    if (ann && ann.active && !isExpired) {
      if (isScheduled) {
        pill.className = 'status-tag is-live';
        const startTxt = formatLocalShort(ann.startsAt);
        const endTxt = ann.expiresAt ? ` · até ${formatLocalShort(ann.expiresAt)}` : '';
        pill.innerHTML = `<i></i>Agendado (${esc(startTxt)}${esc(endTxt)})`;
      } else {
        pill.className = 'status-tag ' + (ann.level === 'maintenance' ? 'is-suspended' : ann.level === 'warn' ? 'is-live' : 'is-online');
        const endTxt = ann.expiresAt ? ` · expira às ${formatLocalShort(ann.expiresAt)}` : ' · manual';
        pill.innerHTML = `<i></i>Ativo (${esc(ann.level)})${esc(endTxt)}`;
      }
      const focused = document.activeElement;
      const editing = [ $('ann-message'), $('ann-title'), $('ann-starts-at'), $('ann-expires-at') ].includes(focused);
      if (!editing) {
        $('ann-level').value = ann.level || 'info';
        $('ann-title').value = ann.title || '';
        $('ann-message').value = ann.message || '';
      }
    } else {
      pill.className = 'status-tag';
      pill.innerHTML = '<i></i>Nenhum aviso ativo';
    }
  }

  async function loadEvents() {
    try {
      const kind = encodeURIComponent(state.eventKind);
      const data = await api(`/api/admin/events?kind=${kind}&limit=100`);
      renderEventsList($('events-full-list'), data.events);
    } catch (err) {
      $('events-full-list').innerHTML = `<div class="empty-state">${esc(err.message)}</div>`;
    }
  }

  async function refreshCurrent(silent = false) {
    try {
      const overview = await api(`/api/admin/overview?range=${state.range}`);
      renderOverview(overview);
      if (state.tab === 'users') await loadUsers();
      if (state.tab === 'rooms') await loadRoomsAndSpaces();
      if (state.tab === 'ranking') await loadRankingAndHeatmap();
      if (state.tab === 'telemetry') await loadStorageAndAnnouncement();
      if (state.tab === 'events') await loadEvents();
    } catch (err) {
      if (err.status === 401) {
        stopLive();
        showGate('login');
      } else if (!silent) {
        showToast(err.message);
      }
    }
  }

  function startLive() {
    stopLive();
    if (!state.live) return;
    state.timer = setInterval(() => refreshCurrent(true), 5000);
  }
  function stopLive() {
    if (state.timer) { clearInterval(state.timer); state.timer = null; }
  }

  function showGate(which) {
    $('view-setup').classList.toggle('hidden', which !== 'setup');
    $('view-login').classList.toggle('hidden', which !== 'login');
    $('admin-app').classList.toggle('hidden', which !== 'app');
  }

  function switchTab(tab) {
    state.tab = tab;
    $('page-title').textContent = TAB_TITLES[tab] || 'Visão Geral';
    document.querySelectorAll('.nav-item').forEach(b => b.classList.toggle('is-active', b.dataset.tab === tab));
    document.querySelectorAll('.tab-panel').forEach(p => p.classList.toggle('hidden', p.id !== `tab-${tab}`));
    if (tab === 'users') loadUsers();
    if (tab === 'rooms') loadRoomsAndSpaces();
    if (tab === 'ranking') loadRankingAndHeatmap();
    if (tab === 'telemetry') loadStorageAndAnnouncement();
    if (tab === 'events') loadEvents();
  }

  function closeModals() {
    $('modal-token').classList.add('hidden');
    $('modal-reset').classList.add('hidden');
    $('modal-space-members').classList.add('hidden');
    $('drawer-user').classList.add('hidden');
  }

  function openTokenModal(userId, username) {
    state.modalUserId = userId;
    state.modalUsername = username;
    $('token-target-user').textContent = `@${username}`;
    $('token-step-config').classList.remove('hidden');
    $('token-step-result').classList.add('hidden');
    $('modal-token').classList.remove('hidden');
  }

  function openResetModal(userId, username) {
    state.modalUserId = userId;
    state.modalUsername = username;
    $('reset-target-user').textContent = `@${username}`;
    $('reset-new-pass').value = '';
    $('reset-error').classList.add('hidden');
    $('modal-reset').classList.remove('hidden');
    setTimeout(() => $('reset-new-pass').focus(), 40);
  }

  // ---------- Event Wiring ----------
  document.querySelectorAll('.nav-item').forEach(btn => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });
  document.querySelectorAll('[data-jump]').forEach(btn => {
    btn.addEventListener('click', () => switchTab(btn.dataset.jump));
  });
  document.querySelectorAll('.range-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      state.range = btn.dataset.range;
      document.querySelectorAll('.range-btn').forEach(b => b.classList.toggle('is-active', b === btn));
      refreshCurrent();
    });
  });

  $('btn-toggle-live').addEventListener('click', () => {
    state.live = !state.live;
    $('btn-toggle-live').textContent = state.live ? 'Pausar' : 'Retomar';
    $('live-indicator').classList.toggle('is-paused', !state.live);
    if (state.live) { refreshCurrent(); startLive(); } else stopLive();
  });

  $('btn-refresh').addEventListener('click', () => { refreshCurrent(); showToast('Dados atualizados'); });

  let searchDebounce = null;
  $('users-search').addEventListener('input', e => {
    state.userSearch = e.target.value;
    clearTimeout(searchDebounce);
    searchDebounce = setTimeout(loadUsers, 220);
  });

  $('events-filter').addEventListener('click', e => {
    const btn = e.target.closest('.filter-chip');
    if (!btn) return;
    state.eventKind = btn.dataset.kind;
    $('events-filter').querySelectorAll('.filter-chip').forEach(b => b.classList.toggle('is-active', b === btn));
    loadEvents();
  });

  $('ann-schedule-mode')?.addEventListener('change', updateAnnouncementFormVisibility);
  $('ann-duration-mode')?.addEventListener('change', updateAnnouncementFormVisibility);
  $('ann-level')?.addEventListener('change', () => {
    const dur = $('ann-duration-mode');
    if (dur && $('ann-level').value === 'maintenance' && dur.value === '15') {
      dur.value = '5';
    }
  });
  initAnnouncementTimezoneBadge();
  updateAnnouncementFormVisibility();

  $('form-announcement').addEventListener('submit', async e => {
    e.preventDefault();
    const message = $('ann-message').value.trim();
    if (!message) { showToast('Digite a mensagem do aviso.'); return; }
    const schedMode = $('ann-schedule-mode')?.value || 'now';
    const durMode = $('ann-duration-mode')?.value || '15';
    let startsAt = null;
    if (schedMode === 'scheduled') {
      const rawStart = $('ann-starts-at')?.value;
      const parsedStart = rawStart ? new Date(rawStart) : null;
      if (!parsedStart || Number.isNaN(parsedStart.getTime())) {
        showToast('Escolha uma data e hora válida para o agendamento.');
        return;
      }
      startsAt = parsedStart.toISOString();
    }
    let expiresAt = null;
    let durationMinutes = null;
    if (durMode === 'custom') {
      const rawEnd = $('ann-expires-at')?.value;
      const parsedEnd = rawEnd ? new Date(rawEnd) : null;
      if (!parsedEnd || Number.isNaN(parsedEnd.getTime())) {
        showToast('Escolha uma data e hora válida para a expiração.');
        return;
      }
      expiresAt = parsedEnd.toISOString();
    } else if (durMode !== 'manual') {
      durationMinutes = Number(durMode);
    }
    try {
      const res = await api('/api/admin/announcement', {
        method: 'POST',
        body: JSON.stringify({
          active: true,
          level: $('ann-level').value,
          title: $('ann-title').value.trim(),
          message,
          startsAt,
          expiresAt,
          durationMinutes,
        }),
      });
      syncAnnouncementUi(res.announcement, res.status);
      showToast(res.status === 'scheduled'
        ? `Aviso agendado para ${formatLocalShort(res.announcement.startsAt)} (sincronizado em UTC)!`
        : 'Aviso global enviado ao vivo para os usuários!');
    } catch (err) { showToast(err.message); }
  });

  $('btn-ann-clear').addEventListener('click', async () => {
    try {
      await api('/api/admin/announcement', { method: 'POST', body: JSON.stringify({ active: false }) });
      $('ann-title').value = '';
      $('ann-message').value = '';
      syncAnnouncementUi(null, 'none');
      showToast('Aviso global encerrado.');
    } catch (err) { showToast(err.message); }
  });

  $('form-add-space-member').addEventListener('submit', async e => {
    e.preventDefault();
    const username = $('input-add-member').value.trim();
    if (!username) return;
    try {
      await api(`/api/admin/spaces/${state.modalSpaceId}/members`, {
        method: 'POST',
        body: JSON.stringify({ username }),
      });
      $('input-add-member').value = '';
      showToast(`@${username.replace(/^@/, '')} adicionado à sala!`);
      await reloadSpaceMembers();
      loadRoomsAndSpaces();
    } catch (err) { showToast(err.message); }
  });

  document.body.addEventListener('click', async e => {
    if (e.target.closest('[data-close-modal]') || e.target.classList.contains('modal-backdrop') || e.target.classList.contains('drawer-backdrop')) {
      closeModals();
      return;
    }

    const tokBtn = e.target.closest('[data-open-token]');
    if (tokBtn) { openTokenModal(tokBtn.dataset.openToken, tokBtn.dataset.username); return; }

    const rstBtn = e.target.closest('[data-open-reset]');
    if (rstBtn) { openResetModal(rstBtn.dataset.openReset, rstBtn.dataset.username); return; }

    const revBtn = e.target.closest('[data-revoke-user]');
    if (revBtn) {
      if (!confirm(`Desconectar todas as sessões ativas de @${revBtn.dataset.username}?`)) return;
      try {
        await api(`/api/admin/users/${revBtn.dataset.revokeUser}/revoke-sessions`, { method: 'POST' });
        showToast(`Sessões de @${revBtn.dataset.username} revogadas`);
        loadUsers();
      } catch (err) { showToast(err.message); }
      return;
    }

    const suspBtn = e.target.closest('[data-toggle-suspend]');
    if (suspBtn) {
      const currentlySuspended = suspBtn.dataset.suspended === '1';
      let reason = '';
      if (!currentlySuspended) {
        reason = prompt(`Motivo da suspensão de @${suspBtn.dataset.username} (opcional):`, '') ?? '';
        if (reason === null) return;
      }
      try {
        await api(`/api/admin/users/${suspBtn.dataset.toggleSuspend}/suspend`, {
          method: 'POST',
          body: JSON.stringify({ suspended: !currentlySuspended, reason }),
        });
        showToast(!currentlySuspended ? `Conta @${suspBtn.dataset.username} suspensa` : `Conta @${suspBtn.dataset.username} reativada`);
        openUserDrawer(suspBtn.dataset.toggleSuspend);
        loadUsers();
      } catch (err) { showToast(err.message); }
      return;
    }

    const delBtn = e.target.closest('[data-delete-user]');
    if (delBtn) {
      const check = prompt(`ATENÇÃO: Isso apaga permanentemente a conta @${delBtn.dataset.username} e salas criadas por ela.\nDigite "${delBtn.dataset.username}" para confirmar:`);
      if (check !== delBtn.dataset.username) return;
      try {
        await api(`/api/admin/users/${delBtn.dataset.deleteUser}`, { method: 'DELETE' });
        closeModals();
        showToast(`Conta @${delBtn.dataset.username} excluída`);
        loadUsers();
        refreshCurrent(true);
      } catch (err) { showToast(err.message); }
      return;
    }

    const manageSpaceBtn = e.target.closest('[data-manage-space]');
    if (manageSpaceBtn) {
      openSpaceMembersModal(manageSpaceBtn.dataset.manageSpace, manageSpaceBtn.dataset.spaceName);
      return;
    }

    const remMemBtn = e.target.closest('[data-remove-space-member]');
    if (remMemBtn) {
      if (!confirm(`Remover @${remMemBtn.dataset.username} da sala "${state.modalSpaceName}"?`)) return;
      try {
        await api(`/api/admin/spaces/${state.modalSpaceId}/members/${remMemBtn.dataset.removeSpaceMember}`, { method: 'DELETE' });
        showToast(`@${remMemBtn.dataset.username} removido da sala`);
        await reloadSpaceMembers();
        loadRoomsAndSpaces();
      } catch (err) { showToast(err.message); }
      return;
    }

    const closeRoomBtn = e.target.closest('[data-close-room]');
    if (closeRoomBtn) {
      if (!confirm('Encerrar esta sala agora? Todos os participantes serão desconectados.')) return;
      try {
        await api(`/api/admin/rooms/${closeRoomBtn.dataset.closeRoom}/close`, { method: 'POST' });
        showToast('Sala encerrada');
        refreshCurrent();
      } catch (err) { showToast(err.message); }
      return;
    }

    const row = e.target.closest('[data-open-drawer]');
    if (row && !e.target.closest('button')) {
      openUserDrawer(row.dataset.openDrawer);
    }
  });

  $('btn-confirm-token').addEventListener('click', async () => {
    try {
      const ttlMinutes = Number($('token-ttl').value) || 15;
      const res = await api(`/api/admin/users/${state.modalUserId}/recovery-token`, {
        method: 'POST',
        body: JSON.stringify({ ttlMinutes }),
      });
      $('token-res-user').textContent = `@${res.username}`;
      $('token-code-out').textContent = res.token;
      $('token-url-out').value = res.recoveryUrl;
      $('token-expires-out').textContent = `Expira em ${res.ttlMinutes} min (${new Date(res.expiresAt).toLocaleTimeString('pt-BR')}) · Uso único.`;
      $('token-step-config').classList.add('hidden');
      $('token-step-result').classList.remove('hidden');
      showToast(`Token gerado para @${res.username}`);
    } catch (err) { showToast(err.message); }
  });

  $('btn-copy-token').addEventListener('click', async () => {
    await navigator.clipboard.writeText($('token-code-out').textContent);
    showToast('Código copiado!');
  });
  $('btn-copy-url').addEventListener('click', async () => {
    await navigator.clipboard.writeText($('token-url-out').value);
    showToast('Link de recuperação copiado!');
  });

  $('form-direct-reset').addEventListener('submit', async e => {
    e.preventDefault();
    const errEl = $('reset-error');
    errEl.classList.add('hidden');
    try {
      const newPassword = $('reset-new-pass').value;
      await api(`/api/admin/users/${state.modalUserId}/reset-password`, {
        method: 'POST',
        body: JSON.stringify({ newPassword }),
      });
      closeModals();
      showToast(`Senha redefinida para @${state.modalUsername}`);
      loadUsers();
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove('hidden');
    }
  });

  $('admin-login-form').addEventListener('submit', async e => {
    e.preventDefault();
    const errEl = $('login-error');
    errEl.classList.add('hidden');
    try {
      const res = await api('/api/admin/login', {
        method: 'POST',
        body: JSON.stringify({
          username: $('login-user').value.trim(),
          password: $('login-pass').value,
        }),
      });
      $('login-pass').value = '';
      $('admin-user-label').textContent = res.adminUser || 'admin';
      showGate('app');
      await refreshCurrent();
      startLive();
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove('hidden');
    }
  });

  $('btn-logout').addEventListener('click', async () => {
    stopLive();
    await api('/api/admin/logout', { method: 'POST' }).catch(() => {});
    showGate('login');
  });

  $('btn-recheck-setup').addEventListener('click', () => boot());
  document.addEventListener('keydown', e => { if (e.key === 'Escape') closeModals(); });

  async function boot() {
    try {
      const st = await api('/api/admin/status');
      if (!st.configured) { showGate('setup'); return; }
      if (!st.authenticated) { showGate('login'); return; }
      $('admin-user-label').textContent = st.adminUser || 'admin';
      showGate('app');
      await refreshCurrent();
      startLive();
    } catch (_) {
      showGate('login');
    }
  }

  boot();
})();
