'use strict';

const { randomUUID } = require('node:crypto');
const { monitorEventLoopDelay } = require('node:perf_hooks');

function createTelemetry({ rooms, database, ramLimitMb = Number(process.env.DISCLOUD_RAM_MB) || 1024 } = {}) {
  const startedAt = Date.now();
  const loopMonitor = monitorEventLoopDelay({ resolution: 20 });
  loopMonitor.enable();

  let lastCpu = process.cpuUsage();
  let lastCpuWall = process.hrtime.bigint();
  let lastCpuPct = 0;

  let totalRequests = 0;
  let totalErrors4xx = 0;
  let totalErrors5xx = 0;
  let windowRequests = 0;
  let window4xx = 0;
  let window5xx = 0;
  let windowLatencies = [];
  let recent5xxTimestamps = [];

  let peakOnlineUsers = 0;
  let peakActiveLives = 0;
  let peakActiveWs = 0;

  const liveStartTimes = new Map(); // memberId -> startedMs
  const versionsSeen = new Map(); // version -> { count, lastSeen }
  const downloads = { web: 0, full: 0 };
  const webrtc = {
    p2pCandidates: 0,
    turnCandidates: 0,
    retries: 0,
    rttSum: 0,
    rttCount: 0,
    fpsSum: 0,
    fpsCount: 0,
    packetLossSum: 0,
    packetLossCount: 0,
    diagReports: 0,
  };

  const memorySamples = []; // ring buffer up to 180 points
  const memoryEvents = []; // ring buffer up to 250 events
  let dbLatencyMs = null;

  function sampleCpuPct() {
    const nowWall = process.hrtime.bigint();
    const elapsedUs = Number(nowWall - lastCpuWall) / 1000;
    const diff = process.cpuUsage(lastCpu);
    lastCpu = process.cpuUsage();
    lastCpuWall = nowWall;
    if (elapsedUs <= 0) return lastCpuPct;
    const usedUs = diff.user + diff.system;
    lastCpuPct = Math.min(100, Math.max(0, Number(((usedUs / elapsedUs) * 100).toFixed(1))));
    return lastCpuPct;
  }

  function liveCounts() {
    let activeWs = 0;
    let activeRooms = 0;
    let activeLives = 0;
    const onlineSet = new Set();

    if (rooms?.rooms) {
      for (const room of rooms.rooms.values()) {
        let connectedInRoom = 0;
        for (const member of room.members.values()) {
          if (member.socket) {
            activeWs++;
            connectedInRoom++;
            if (member.userId) onlineSet.add(String(member.userId));
            else onlineSet.add(member.id);
            if (member.live) activeLives++;
          }
        }
        if (connectedInRoom > 0) activeRooms++;
      }
    }
    if (rooms?.userLastSeen) {
      const now = rooms.now ? rooms.now() : Date.now();
      const ttl = rooms.presenceTtlMs || 65000;
      for (const [uid, ts] of rooms.userLastSeen.entries()) {
        if (now - ts <= ttl) onlineSet.add(String(uid));
      }
    }

    const onlineUsers = onlineSet.size;
    if (onlineUsers > peakOnlineUsers) peakOnlineUsers = onlineUsers;
    if (activeLives > peakActiveLives) peakActiveLives = activeLives;
    if (activeWs > peakActiveWs) peakActiveWs = activeWs;

    return { activeWs, activeRooms, activeLives, onlineUsers };
  }

  function percentile(values, p) {
    if (!values.length) return 0;
    const sorted = [...values].sort((a, b) => a - b);
    const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
    return Number(sorted[idx].toFixed(1));
  }

  function recordRequest({ method, route, status, durationMs }) {
    if (route === '/healthz' || route.startsWith('/api/admin/')) return;
    totalRequests++;
    windowRequests++;
    if (status >= 400 && status < 500) {
      totalErrors4xx++;
      window4xx++;
    } else if (status >= 500) {
      totalErrors5xx++;
      window5xx++;
      const now = Date.now();
      recent5xxTimestamps.push(now);
      if (recent5xxTimestamps.length > 200) recent5xxTimestamps.shift();
      recordEvent('server_error', 'error', 'system', `Erro HTTP ${status} em ${method} ${route}`, {
        status, method, route, durationMs: Math.round(durationMs),
      });
    }
    if (windowLatencies.length < 500) windowLatencies.push(durationMs);
  }

  function recordEvent(kind, severity, actor, summary, meta = {}) {
    const evt = {
      id: randomUUID(),
      kind: String(kind || 'info').slice(0, 40),
      severity: ['info', 'warn', 'error', 'success'].includes(severity) ? severity : 'info',
      actor: String(actor || '').slice(0, 60),
      summary: String(summary || '').slice(0, 220),
      meta: meta && typeof meta === 'object' ? meta : {},
      createdAt: new Date().toISOString(),
    };
    memoryEvents.unshift(evt);
    if (memoryEvents.length > 250) memoryEvents.length = 250;

    if (database?.ready && database.pool) {
      database.pool.query(
        `INSERT INTO nexo_analytics_events (id, kind, severity, actor, summary, meta, created_at)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)`,
        [evt.id, evt.kind, evt.severity, evt.actor, evt.summary, JSON.stringify(evt.meta), evt.createdAt]
      ).catch(() => {});
    }
    return evt;
  }

  function recordVersion(version) {
    const clean = String(version || '').trim().slice(0, 40);
    if (!clean) return;
    const prev = versionsSeen.get(clean) || { count: 0, lastSeen: null };
    prev.count++;
    prev.lastSeen = new Date().toISOString();
    versionsSeen.set(clean, prev);
  }

  function recordDownload(kind, version = '') {
    if (kind === 'web') {
      downloads.web++;
      recordEvent('download_web', 'success', 'visitor', 'Download do NexoScreenSetup.exe (instalador online)', { version });
    } else {
      downloads.full++;
      recordEvent('download_full', 'info', 'visitor', 'Download do instalador completo offline', { version });
    }
  }

  function recordLiveStatus(member, room, isLive) {
    const key = member?.id || 'unknown';
    const actor = member?.name || 'participante';
    const spaceId = room?.persistent && room.id?.startsWith('r_sp_')
      ? room.id.slice(5).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5')
      : null;
    const baseMeta = {
      roomType: room?.persistent ? 'permanent' : 'temp',
      ...(member?.userId ? { userId: String(member.userId) } : {}),
      ...(spaceId ? { spaceId } : {}),
    };
    if (isLive) {
      liveStartTimes.set(key, Date.now());
      recordEvent('live_start', 'success', actor, `${actor} iniciou transmissão de tela`, baseMeta);
    } else {
      const started = liveStartTimes.get(key);
      liveStartTimes.delete(key);
      const durationSec = started ? Math.max(1, Math.round((Date.now() - started) / 1000)) : 0;
      if (durationSec > 0) {
        recordEvent('live_end', 'info', actor, `${actor} encerrou transmissão (${Math.max(1, Math.round(durationSec / 60))} min)`, {
          ...baseMeta,
          durationSec,
        });
      }
    }
  }

  function recordIceCandidate(candidateType) {
    if (candidateType === 'relay') webrtc.turnCandidates++;
    else if (candidateType === 'host' || candidateType === 'srflx' || candidateType === 'prflx') {
      webrtc.p2pCandidates++;
    }
  }

  function recordWebrtcRetry() {
    webrtc.retries++;
  }

  function recordDiagnosticReport(peers = []) {
    webrtc.diagReports++;
    for (const peer of peers) {
      if (typeof peer.rttMs === 'number' && peer.rttMs > 0 && peer.rttMs < 10000) {
        webrtc.rttSum += peer.rttMs;
        webrtc.rttCount++;
      }
      if (typeof peer.fps === 'number' && peer.fps > 0 && peer.fps <= 240) {
        webrtc.fpsSum += peer.fps;
        webrtc.fpsCount++;
      }
      if (typeof peer.packetsLost === 'number' && peer.packetsLost >= 0) {
        webrtc.packetLossSum += peer.packetsLost;
        webrtc.packetLossCount++;
      }
    }
  }

  async function measureDbLatency() {
    if (!database?.ready || !database.pool) {
      dbLatencyMs = null;
      return null;
    }
    const t0 = process.hrtime.bigint();
    try {
      await database.pool.query('SELECT 1');
      dbLatencyMs = Number((Number(process.hrtime.bigint() - t0) / 1e6).toFixed(1));
      return dbLatencyMs;
    } catch (_) {
      dbLatencyMs = null;
      return null;
    }
  }

  function computeAlerts(current) {
    const alerts = [];
    const ramPct = ramLimitMb > 0 ? (current.rssMb / ramLimitMb) * 100 : 0;
    if (ramPct >= 88) {
      alerts.push({ level: 'critical', code: 'RAM_CRITICAL', message: `Memória RAM crítica: ${current.rssMb} MB de ${ramLimitMb} MB (${Math.round(ramPct)}%).` });
    } else if (ramPct >= 75) {
      alerts.push({ level: 'warn', code: 'RAM_HIGH', message: `Uso elevado de RAM: ${current.rssMb} MB de ${ramLimitMb} MB (${Math.round(ramPct)}%).` });
    }
    if (current.eventLoopLagMs >= 180) {
      alerts.push({ level: 'critical', code: 'LOOP_CRITICAL', message: `Event Loop travando (${current.eventLoopLagMs} ms) — servidor sob sobrecarga.` });
    } else if (current.eventLoopLagMs >= 80) {
      alerts.push({ level: 'warn', code: 'LOOP_HIGH', message: `Latência do Event Loop elevada (${current.eventLoopLagMs} ms).` });
    }
    if (current.cpuPct >= 90) {
      alerts.push({ level: 'critical', code: 'CPU_CRITICAL', message: `CPU em ${current.cpuPct}% — risco de lentidão nas salas.` });
    } else if (current.cpuPct >= 75) {
      alerts.push({ level: 'warn', code: 'CPU_HIGH', message: `Uso elevado de CPU (${current.cpuPct}%).` });
    }
    const fiveMinAgo = Date.now() - 5 * 60_000;
    recent5xxTimestamps = recent5xxTimestamps.filter(t => t >= fiveMinAgo);
    if (recent5xxTimestamps.length >= 3) {
      alerts.push({ level: 'critical', code: 'HTTP_5XX', message: `${recent5xxTimestamps.length} erros internos (HTTP 5xx) nos últimos 5 minutos.` });
    } else if (recent5xxTimestamps.length > 0) {
      alerts.push({ level: 'warn', code: 'HTTP_5XX', message: `${recent5xxTimestamps.length} erro(s) HTTP 5xx nos últimos 5 minutos.` });
    }
    if (database && !database.ready) {
      alerts.push({ level: 'critical', code: 'DB_DOWN', message: 'PostgreSQL desconectado — contas e salas permanentes indisponíveis.' });
    } else if (typeof current.dbLatencyMs === 'number' && current.dbLatencyMs >= 250) {
      alerts.push({ level: 'warn', code: 'DB_SLOW', message: `PostgreSQL respondendo lento (${current.dbLatencyMs} ms).` });
    }
    return alerts;
  }

  function snapshotNow() {
    const mem = process.memoryUsage();
    const rssMb = Number((mem.rss / (1024 * 1024)).toFixed(1));
    const heapMb = Number((mem.heapUsed / (1024 * 1024)).toFixed(1));
    const eventLoopLagMs = Number((loopMonitor.percentile(95) / 1e6).toFixed(1));
    const cpuPct = sampleCpuPct();
    const counts = liveCounts();
    const latencyP95Ms = percentile(windowLatencies, 95);

    const current = {
      timestamp: new Date().toISOString(),
      uptimeSec: Math.round((Date.now() - startedAt) / 1000),
      ramLimitMb,
      rssMb,
      heapMb,
      ramPct: Number(((rssMb / ramLimitMb) * 100).toFixed(1)),
      cpuPct,
      eventLoopLagMs: Number.isFinite(eventLoopLagMs) ? eventLoopLagMs : 0,
      dbLatencyMs,
      dbReady: database ? Boolean(database.ready) : null,
      ...counts,
      peakOnlineUsers,
      peakActiveLives,
      peakActiveWs,
      reqLastWindow: windowRequests,
      err4xxLastWindow: window4xx,
      err5xxLastWindow: window5xx,
      latencyP95Ms,
      totalRequests,
      totalErrors4xx,
      totalErrors5xx,
    };
    const alerts = computeAlerts(current);
    const status = alerts.some(a => a.level === 'critical')
      ? 'critical'
      : alerts.some(a => a.level === 'warn')
        ? 'degraded'
        : 'healthy';
    return { ...current, status, alerts };
  }

  async function flushMinuteSample() {
    await measureDbLatency();
    const snap = snapshotNow();
    const bucket = new Date(Math.floor(Date.now() / 60_000) * 60_000).toISOString();
    const sample = {
      bucket,
      rssMb: snap.rssMb,
      heapMb: snap.heapMb,
      cpuPct: snap.cpuPct,
      eventLoopLagMs: snap.eventLoopLagMs,
      dbLatencyMs: snap.dbLatencyMs ?? 0,
      activeWs: snap.activeWs,
      activeRooms: snap.activeRooms,
      activeLives: snap.activeLives,
      onlineUsers: snap.onlineUsers,
      reqCount: windowRequests,
      err4xx: window4xx,
      err5xx: window5xx,
    };

    windowRequests = 0;
    window4xx = 0;
    window5xx = 0;
    windowLatencies = [];
    loopMonitor.reset();

    memorySamples.push(sample);
    if (memorySamples.length > 180) memorySamples.shift();

    if (database?.ready && database.pool) {
      database.pool.query(
        `INSERT INTO nexo_metrics_samples
         (bucket, rss_mb, heap_mb, cpu_pct, event_loop_lag_ms, db_latency_ms,
          active_ws, active_rooms, active_lives, online_users, req_count, err_4xx, err_5xx)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
         ON CONFLICT (bucket) DO UPDATE SET
          rss_mb=EXCLUDED.rss_mb, heap_mb=EXCLUDED.heap_mb, cpu_pct=EXCLUDED.cpu_pct,
          event_loop_lag_ms=EXCLUDED.event_loop_lag_ms, db_latency_ms=EXCLUDED.db_latency_ms,
          active_ws=EXCLUDED.active_ws, active_rooms=EXCLUDED.active_rooms,
          active_lives=EXCLUDED.active_lives, online_users=EXCLUDED.online_users,
          req_count=nexo_metrics_samples.req_count + EXCLUDED.req_count,
          err_4xx=nexo_metrics_samples.err_4xx + EXCLUDED.err_4xx,
          err_5xx=nexo_metrics_samples.err_5xx + EXCLUDED.err_5xx`,
        [
          sample.bucket, sample.rssMb, sample.heapMb, sample.cpuPct, sample.eventLoopLagMs,
          sample.dbLatencyMs, sample.activeWs, sample.activeRooms, sample.activeLives,
          sample.onlineUsers, sample.reqCount, sample.err4xx, sample.err5xx,
        ]
      ).catch(() => {});
    }
  }

  let sampleTimer = null;
  let pruneTimer = null;

  function start() {
    if (sampleTimer) return;
    sampleTimer = setInterval(() => {
      flushMinuteSample().catch(() => {});
    }, 60_000);
    sampleTimer.unref();

    pruneTimer = setInterval(() => {
      if (!database?.ready || !database.pool) return;
      database.pool.query(`DELETE FROM nexo_metrics_samples WHERE bucket < NOW() - INTERVAL '365 days'`).catch(() => {});
      database.pool.query(`DELETE FROM nexo_admin_recovery_tokens WHERE expires_at < NOW() - INTERVAL '30 days'`).catch(() => {});
    }, 6 * 3600_000);
    pruneTimer.unref();
  }

  function stop() {
    if (sampleTimer) { clearInterval(sampleTimer); sampleTimer = null; }
    if (pruneTimer) { clearInterval(pruneTimer); pruneTimer = null; }
    loopMonitor.disable();
  }

  function getWebrtcSummary() {
    const totalCand = webrtc.p2pCandidates + webrtc.turnCandidates;
    return {
      p2pCandidates: webrtc.p2pCandidates,
      turnCandidates: webrtc.turnCandidates,
      p2pPct: totalCand > 0 ? Number(((webrtc.p2pCandidates / totalCand) * 100).toFixed(1)) : 100,
      turnPct: totalCand > 0 ? Number(((webrtc.turnCandidates / totalCand) * 100).toFixed(1)) : 0,
      retries: webrtc.retries,
      diagReports: webrtc.diagReports,
      avgRttMs: webrtc.rttCount > 0 ? Number((webrtc.rttSum / webrtc.rttCount).toFixed(1)) : null,
      avgFps: webrtc.fpsCount > 0 ? Number((webrtc.fpsSum / webrtc.fpsCount).toFixed(1)) : null,
      avgPacketsLost: webrtc.packetLossCount > 0 ? Number((webrtc.packetLossSum / webrtc.packetLossCount).toFixed(1)) : null,
    };
  }

  function getMemoryVersions() {
    return [...versionsSeen.entries()]
      .map(([version, info]) => ({ version, count: info.count, lastSeen: info.lastSeen }))
      .sort((a, b) => b.count - a.count);
  }

  return {
    start,
    stop,
    recordRequest,
    recordEvent,
    recordVersion,
    recordDownload,
    recordLiveStatus,
    recordIceCandidate,
    recordWebrtcRetry,
    recordDiagnosticReport,
    measureDbLatency,
    snapshotNow,
    flushMinuteSample,
    getWebrtcSummary,
    getMemoryVersions,
    getMemorySamples: () => [...memorySamples],
    getMemoryEvents: () => [...memoryEvents],
    getDownloads: () => ({ ...downloads }),
  };
}

module.exports = { createTelemetry };
