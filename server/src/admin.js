'use strict';

const { randomBytes, randomUUID, randomInt, createHash, timingSafeEqual } = require('node:crypto');
const { hashSecret, validatePassword } = require('./accounts');

const TOKEN_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const ADMIN_SESSION_TTL_MS = 12 * 3600_000;
const COOKIE_NAME = 'nexo_admin_sid';

const sha256 = v => createHash('sha256').update(String(v)).digest('hex');

function constantTimeMatch(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const ha = createHash('sha256').update(a).digest();
  const hb = createHash('sha256').update(b).digest();
  return timingSafeEqual(ha, hb);
}

function generateFriendlyToken() {
  let raw = '';
  for (let i = 0; i < 8; i++) raw += TOKEN_ALPHABET[randomInt(TOKEN_ALPHABET.length)];
  return `NEXO-${raw.slice(0, 4)}-${raw.slice(4, 8)}`;
}

function normalizeFriendlyToken(raw) {
  const cleaned = String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const stripped = cleaned.startsWith('NEXO') ? cleaned.slice(4) : cleaned;
  if (stripped.length !== 8) return null;
  return `NEXO-${stripped.slice(0, 4)}-${stripped.slice(4, 8)}`;
}

function parseCookies(req) {
  const out = {};
  const header = String(req.headers.cookie || '');
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) out[key] = decodeURIComponent(val);
  }
  return out;
}

function createAdminHandler({ database, rooms, telemetry, fail, json, bodyJson, env = process.env }) {
  const adminSessions = new Map(); // tokenHash -> { user, expiresAt, createdAt }
  const loginAttempts = new Map(); // ip -> { count, until }
  const redeemAttempts = new Map(); // ip -> { count, until }
  let activeAnnouncement = null; // { active, level, title, message, startsAt, expiresAt, updatedAt, updatedBy }
  let annStartTimer = null;
  let annExpireTimer = null;
  const MAX_TIMEOUT_MS = 2_147_483_647;

  function parseIsoUtc(raw) {
    if (raw === null || raw === undefined || raw === '') return null;
    const ms = Date.parse(String(raw));
    if (!Number.isFinite(ms)) return null;
    return new Date(ms).toISOString();
  }

  function clearAnnouncementTimers() {
    if (annStartTimer) { clearTimeout(annStartTimer); annStartTimer = null; }
    if (annExpireTimer) { clearTimeout(annExpireTimer); annExpireTimer = null; }
  }

  function sanitizeAnnouncement(raw, nowMs = Date.now()) {
    if (!raw || !raw.active || !String(raw.message || '').trim()) return null;
    const level = ['info', 'warn', 'maintenance'].includes(raw.level) ? raw.level : 'info';
    const startsAt = parseIsoUtc(raw.startsAt);
    const startBaseMs = startsAt ? Date.parse(startsAt) : nowMs;
    let expiresAt = parseIsoUtc(raw.expiresAt);
    const durationMin = Number(raw.durationMinutes);
    if (!expiresAt && Number.isFinite(durationMin) && durationMin > 0) {
      const clampedMin = Math.min(durationMin, 60 * 24 * 30); // max 30 dias
      expiresAt = new Date(startBaseMs + Math.round(clampedMin * 60_000)).toISOString();
    }
    if (expiresAt && Date.parse(expiresAt) <= startBaseMs) {
      return null;
    }
    return {
      active: true,
      level,
      title: String(raw.title || '').trim().slice(0, 80),
      message: String(raw.message || '').trim().slice(0, 260),
      startsAt,
      expiresAt,
      updatedAt: raw.updatedAt || new Date(nowMs).toISOString(),
      updatedBy: String(raw.updatedBy || 'admin').slice(0, 40),
    };
  }

  function persistAnnouncementSetting(value) {
    if (!database?.ready || !database.pool) return Promise.resolve();
    return database.pool.query(
      `INSERT INTO nexo_server_settings (key, value, updated_at)
       VALUES ('announcement', $1::jsonb, NOW())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
      [JSON.stringify(value || { active: false })]
    ).catch(() => {});
  }

  function getAnnouncementStatus(ann, nowMs = Date.now()) {
    if (!ann || !ann.active) return 'none';
    if (ann.expiresAt && nowMs >= Date.parse(ann.expiresAt)) return 'expired';
    if (ann.startsAt && nowMs < Date.parse(ann.startsAt)) return 'scheduled';
    return 'active';
  }

  function expireAnnouncementNow() {
    if (!activeAnnouncement) return;
    activeAnnouncement = null;
    clearAnnouncementTimers();
    persistAnnouncementSetting(null);
    rooms?.broadcastGlobal?.({ type: 'server-announcement', announcement: null });
    telemetry?.recordEvent('admin_announcement', 'info', 'sistema', 'Aviso global encerrado automaticamente (expirou)', { reason: 'expired' });
  }

  function getEffectiveAnnouncement(nowMs = Date.now()) {
    if (!activeAnnouncement) return null;
    const status = getAnnouncementStatus(activeAnnouncement, nowMs);
    if (status === 'expired') {
      expireAnnouncementNow();
      return null;
    }
    if (status === 'scheduled') return null;
    return { ...activeAnnouncement, serverNow: new Date(nowMs).toISOString() };
  }

  function scheduleAnnouncementTimers() {
    clearAnnouncementTimers();
    if (!activeAnnouncement) return;
    const nowMs = Date.now();
    const status = getAnnouncementStatus(activeAnnouncement, nowMs);
    if (status === 'expired') {
      expireAnnouncementNow();
      return;
    }
    if (status === 'scheduled' && activeAnnouncement.startsAt) {
      const delay = Math.max(10, Date.parse(activeAnnouncement.startsAt) - nowMs);
      annStartTimer = setTimeout(() => {
        annStartTimer = null;
        const effective = getEffectiveAnnouncement();
        if (effective) {
          rooms?.broadcastGlobal?.({ type: 'server-announcement', announcement: effective });
          telemetry?.recordEvent('admin_announcement', 'info', activeAnnouncement?.updatedBy || 'sistema',
            `Aviso agendado iniciado agora: ${effective.message.slice(0, 80)}`, { level: effective.level });
        }
        scheduleAnnouncementTimers();
      }, Math.min(delay, MAX_TIMEOUT_MS));
      if (typeof annStartTimer.unref === 'function') annStartTimer.unref();
    }
    if (activeAnnouncement.expiresAt) {
      const delay = Math.max(10, Date.parse(activeAnnouncement.expiresAt) - nowMs);
      annExpireTimer = setTimeout(() => {
        annExpireTimer = null;
        if (activeAnnouncement && activeAnnouncement.expiresAt && Date.now() >= Date.parse(activeAnnouncement.expiresAt)) {
          expireAnnouncementNow();
        } else {
          scheduleAnnouncementTimers();
        }
      }, Math.min(delay, MAX_TIMEOUT_MS));
      if (typeof annExpireTimer.unref === 'function') annExpireTimer.unref();
    }
  }

  async function loadPersistedSettings() {
    if (!database?.ready || !database.pool) return;
    try {
      const { rows } = await database.pool.query(
        `SELECT value FROM nexo_server_settings WHERE key = 'announcement'`
      );
      const parsed = rows[0]?.value ? sanitizeAnnouncement(rows[0].value) : null;
      if (parsed && (!parsed.expiresAt || getAnnouncementStatus(parsed) === 'expired')) {
        activeAnnouncement = null;
        await persistAnnouncementSetting(null);
      } else {
        activeAnnouncement = parsed;
        scheduleAnnouncementTimers();
      }
    } catch (_) { /* ok */ }
  }

  function adminCredentials() {
    const password = String(env.ADMIN_PASSWORD || '').trim();
    const user = String(env.ADMIN_USER || 'admin').trim() || 'admin';
    return { configured: password.length >= 6, user, password };
  }

  function throttleIp(map, ip, max, windowMs) {
    const now = Date.now();
    let rec = map.get(ip);
    if (!rec || rec.until < now) rec = { count: 0, until: now + windowMs };
    rec.count++;
    map.set(ip, rec);
    if (rec.count > max) {
      throw fail('TOO_MANY_ATTEMPTS', 'Muitas tentativas. Aguarde 15 minutos.', 429);
    }
    if (map.size > 5000) {
      for (const [k, v] of map) if (v.until < now) map.delete(k);
    }
  }

  function extractAdminToken(req) {
    const auth = String(req.headers.authorization || '');
    const match = /^Bearer ([A-Za-z0-9_-]{40,80})$/.exec(auth);
    if (match) return match[1];
    const cookies = parseCookies(req);
    return cookies[COOKIE_NAME] || null;
  }

  function currentAdmin(req) {
    const creds = adminCredentials();
    if (!creds.configured) return null;
    const token = extractAdminToken(req);
    if (!token) return null;
    const rec = adminSessions.get(sha256(token));
    if (!rec || rec.expiresAt < Date.now()) {
      if (rec) adminSessions.delete(sha256(token));
      return null;
    }
    return rec;
  }

  function requireAdmin(req) {
    const creds = adminCredentials();
    if (!creds.configured) {
      throw fail('ADMIN_UNCONFIGURED', 'Configure a variável ADMIN_PASSWORD na Discloud para ativar o painel.', 503);
    }
    const session = currentAdmin(req);
    if (!session) throw fail('ADMIN_UNAUTHORIZED', 'Faça login no painel administrativo.', 401);
    return session;
  }

  function buildCookieHeader(req, value, maxAgeSec) {
    const proto = String(req.headers['x-forwarded-proto'] || '');
    const secure = proto === 'https' ? '; Secure' : '';
    return `${COOKIE_NAME}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSec}${secure}`;
  }

  function jsonWithCookie(res, status, data, cookie) {
    const body = JSON.stringify(data);
    const headers = {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'content-length': Buffer.byteLength(body),
    };
    if (cookie) headers['set-cookie'] = cookie;
    res.writeHead(status, headers);
    res.end(body);
  }

  function listLiveRooms() {
    const out = [];
    if (!rooms?.rooms) return out;
    for (const room of rooms.rooms.values()) {
      rooms.prune(room);
      const participants = [...room.members.values()].map(m => ({
        id: m.id,
        userId: m.userId || null,
        name: m.name,
        role: m.role,
        connected: Boolean(m.socket),
        live: Boolean(m.live),
        joinedAt: new Date(m.joined).toISOString(),
      }));
      const connectedCount = participants.filter(p => p.connected).length;
      const liveCount = participants.filter(p => p.connected && p.live).length;
      out.push({
        roomId: room.id,
        spaceId: room.persistent && room.id.startsWith('r_sp_')
          ? room.id.slice(5).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5')
          : null,
        persistent: Boolean(room.persistent),
        inviteCode: room.persistent ? null : room.invite,
        createdAt: new Date(room.created).toISOString(),
        connectedCount,
        liveCount,
        totalMembers: participants.length,
        participants,
      });
    }
    return out.sort((a, b) => b.liveCount - a.liveCount || b.connectedCount - a.connectedCount);
  }

  const adminHandler = async function adminHandler(req, res, route) {
    // 1. Rota pública para amigos trocarem a senha usando token gerado pelo Admin
    if (route === '/api/auth/recovery/token-reset') {
      if (req.method !== 'POST') throw fail('METHOD', 'Método não permitido.', 405);
      if (!database?.ready) throw fail('DB_UNAVAILABLE', 'Banco de dados indisponível.', 503);
      const ip = String(req.socket.remoteAddress || 'unknown');
      throttleIp(redeemAttempts, ip, 8, 15 * 60_000);

      const input = await bodyJson(req);
      const identifier = String(input.identifier || '').trim().toLowerCase();
      const normalizedToken = normalizeFriendlyToken(input.token);
      validatePassword(input.newPassword, fail);
      if (!identifier || !normalizedToken) {
        throw fail('TOKEN_INVALID', 'Informe seu usuário/e-mail e um token válido (ex.: NEXO-XXXX-XXXX).', 400);
      }

      const client = await database.pool.connect();
      try {
        await client.query('BEGIN');
        const { rows } = await client.query(
          `SELECT t.id AS token_id, t.user_id, t.expires_at, t.used_at, t.revoked_at, u.username, u.email
           FROM nexo_admin_recovery_tokens t
           JOIN nexo_users u ON u.id = t.user_id
           WHERE t.token_hash = $1 AND (u.username = $2 OR u.email = $2)
           FOR UPDATE`,
          [sha256(normalizedToken), identifier]
        );
        const rec = rows[0];
        if (!rec || rec.used_at || rec.revoked_at || new Date(rec.expires_at).getTime() < Date.now()) {
          throw fail('TOKEN_INVALID', 'Token inválido, já utilizado ou expirado. Peça um novo ao administrador.', 401);
        }
        const newHash = await hashSecret(input.newPassword);
        await client.query(
          `UPDATE nexo_users SET password_hash = $1, updated_at = NOW() WHERE id = $2`,
          [newHash, rec.user_id]
        );
        await client.query(
          `UPDATE nexo_admin_recovery_tokens SET used_at = NOW() WHERE id = $1`,
          [rec.token_id]
        );
        await client.query(
          `UPDATE nexo_sessions SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL`,
          [rec.user_id]
        );
        await client.query('COMMIT');
        telemetry?.recordEvent('token_password_reset', 'success', rec.username,
          `@${rec.username} redefiniu a senha com token temporário`, {});
        return json(res, 200, { ok: true, username: rec.username });
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    }

    if (!route.startsWith('/api/admin')) return false;

    // 2. Status / Login / Logout do Admin
    if (route === '/api/admin/status') {
      if (req.method !== 'GET') throw fail('METHOD', 'Método não permitido.', 405);
      const creds = adminCredentials();
      const session = currentAdmin(req);
      return json(res, 200, {
        configured: creds.configured,
        authenticated: Boolean(session),
        adminUser: session?.user || null,
      });
    }

    if (route === '/api/admin/login') {
      if (req.method !== 'POST') throw fail('METHOD', 'Método não permitido.', 405);
      const creds = adminCredentials();
      if (!creds.configured) {
        throw fail('ADMIN_UNCONFIGURED', 'Configure a variável ADMIN_PASSWORD na Discloud (mínimo 6 caracteres).', 503);
      }
      const ip = String(req.socket.remoteAddress || 'unknown');
      throttleIp(loginAttempts, ip, 5, 15 * 60_000);
      const input = await bodyJson(req);
      const user = String(input.username || 'admin').trim();
      const pass = String(input.password || '');
      if (!constantTimeMatch(user.toLowerCase(), creds.user.toLowerCase()) || !constantTimeMatch(pass, creds.password)) {
        telemetry?.recordEvent('login_failed', 'warn', user || 'admin', 'Tentativa de login inválido no painel Admin', {});
        throw fail('ADMIN_INVALID', 'Usuário ou senha de administrador incorretos.', 401);
      }
      loginAttempts.delete(ip);
      const token = randomBytes(32).toString('base64url');
      adminSessions.set(sha256(token), {
        user: creds.user,
        createdAt: Date.now(),
        expiresAt: Date.now() + ADMIN_SESSION_TTL_MS,
      });
      telemetry?.recordEvent('admin_login', 'info', creds.user, `Administrador ${creds.user} entrou no painel`, {});
      return jsonWithCookie(
        res, 200,
        { ok: true, adminUser: creds.user, token },
        buildCookieHeader(req, token, Math.round(ADMIN_SESSION_TTL_MS / 1000))
      );
    }

    if (route === '/api/admin/logout') {
      if (req.method !== 'POST') throw fail('METHOD', 'Método não permitido.', 405);
      const token = extractAdminToken(req);
      if (token) adminSessions.delete(sha256(token));
      return jsonWithCookie(res, 200, { ok: true }, buildCookieHeader(req, '', 0));
    }

    // Todas as rotas abaixo exigem sessão de admin autenticada
    const admin = requireAdmin(req);

    // 3. Visão geral (saúde + séries históricas + contas + downloads + WebRTC + eventos)
    if (route === '/api/admin/overview') {
      if (req.method !== 'GET') throw fail('METHOD', 'Método não permitido.', 405);
      const parsed = new URL(req.url, 'http://localhost');
      const rawRange = parsed.searchParams.get('range');
      const range = ['24h', '7d', '30d', 'all'].includes(rawRange) ? rawRange : '24h';
      const rangeWhere = {
        '24h': `>= NOW() - INTERVAL '24 hours'`,
        '7d': `>= NOW() - INTERVAL '7 days'`,
        '30d': `>= NOW() - INTERVAL '30 days'`,
        'all': null,
      }[range];

      await telemetry?.measureDbLatency?.();
      const server = telemetry ? telemetry.snapshotNow() : null;
      const liveRooms = listLiveRooms();

      let dbStats = {
        available: Boolean(database?.ready),
        totalUsers: 0,
        newUsers24h: 0,
        newUsers7d: 0,
        newUsersRange: 0,
        activeSessions: 0,
        totalSpaces: 0,
        downloads24h: { web: 0, full: 0 },
        downloads7d: { web: 0, full: 0 },
        downloadsRange: { web: 0, full: 0 },
        liveHours7d: 0,
        liveHoursRange: 0,
        livesStartedRange: 0,
        versions: telemetry ? telemetry.getMemoryVersions() : [],
        signupsByDay: [],
      };
      let samples = telemetry ? telemetry.getMemorySamples() : [];
      let events = telemetry ? telemetry.getMemoryEvents().slice(0, 40) : [];

      if (database?.ready && database.pool) {
        try {
          const seriesQuery = range === '24h'
            ? database.pool.query(`
                SELECT bucket, rss_mb, heap_mb, cpu_pct, event_loop_lag_ms, db_latency_ms,
                  active_ws, active_rooms, active_lives, online_users, req_count, err_4xx, err_5xx
                FROM nexo_metrics_samples
                WHERE bucket >= NOW() - INTERVAL '24 hours'
                ORDER BY bucket ASC
              `)
            : database.pool.query(`
                SELECT date_trunc('${range === '7d' ? 'hour' : 'day'}', bucket) AS bucket,
                  ROUND(AVG(rss_mb)::numeric, 1)::float AS rss_mb,
                  ROUND(AVG(heap_mb)::numeric, 1)::float AS heap_mb,
                  ROUND(AVG(cpu_pct)::numeric, 1)::float AS cpu_pct,
                  ROUND(MAX(event_loop_lag_ms)::numeric, 1)::float AS event_loop_lag_ms,
                  ROUND(AVG(db_latency_ms)::numeric, 1)::float AS db_latency_ms,
                  MAX(active_ws)::int AS active_ws,
                  MAX(active_rooms)::int AS active_rooms,
                  MAX(active_lives)::int AS active_lives,
                  MAX(online_users)::int AS online_users,
                  SUM(req_count)::int AS req_count,
                  SUM(err_4xx)::int AS err_4xx,
                  SUM(err_5xx)::int AS err_5xx
                FROM nexo_metrics_samples
                ${rangeWhere ? `WHERE bucket ${rangeWhere}` : ''}
                GROUP BY 1
                ORDER BY 1 ASC
              `);

          const signupQuery = range === 'all'
            ? database.pool.query(`
                SELECT to_char(date_trunc('day', created_at), 'DD/MM/YY') AS day, COUNT(*)::int AS count
                FROM nexo_users
                GROUP BY date_trunc('day', created_at)
                ORDER BY date_trunc('day', created_at) ASC
              `)
            : database.pool.query(`
                SELECT to_char(date_trunc('day', created_at), 'DD/MM') AS day, COUNT(*)::int AS count
                FROM nexo_users
                WHERE created_at ${rangeWhere}
                GROUP BY date_trunc('day', created_at)
                ORDER BY date_trunc('day', created_at) ASC
              `);

          const [countsRes, dlRes, verRes, seriesRes, eventsRes, signupRes, liveHoursRes] = await Promise.all([
            database.pool.query(`
              SELECT
                (SELECT COUNT(*)::int FROM nexo_users) AS total_users,
                (SELECT COUNT(*)::int FROM nexo_users WHERE created_at >= NOW() - INTERVAL '24 hours') AS new_24h,
                (SELECT COUNT(*)::int FROM nexo_users WHERE created_at >= NOW() - INTERVAL '7 days') AS new_7d,
                (SELECT COUNT(*)::int FROM nexo_users ${rangeWhere ? `WHERE created_at ${rangeWhere}` : ''}) AS new_range,
                (SELECT COUNT(*)::int FROM nexo_sessions WHERE revoked_at IS NULL AND expires_at > NOW()) AS active_sessions,
                (SELECT COUNT(*)::int FROM nexo_spaces) AS total_spaces
            `),
            database.pool.query(`
              SELECT kind,
                COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '24 hours')::int AS c24,
                COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '7 days')::int AS c7d,
                COUNT(*) ${rangeWhere ? `FILTER (WHERE created_at ${rangeWhere})` : ''}::int AS crange
              FROM nexo_analytics_events
              WHERE kind IN ('download_web', 'download_full')
              GROUP BY kind
            `),
            database.pool.query(`
              SELECT last_app_version AS version, COUNT(*)::int AS count
              FROM nexo_users
              WHERE last_app_version <> ''
              GROUP BY last_app_version
              ORDER BY count DESC
            `),
            seriesQuery,
            database.pool.query(`
              SELECT id, kind, severity, actor, summary, meta, created_at
              FROM nexo_analytics_events
              ORDER BY created_at DESC
              LIMIT 40
            `),
            signupQuery,
            database.pool.query(`
              SELECT
                COALESCE(SUM((meta->>'durationSec')::int) FILTER (WHERE kind = 'live_end' AND created_at >= NOW() - INTERVAL '7 days'), 0)::int AS sec_7d,
                COALESCE(SUM((meta->>'durationSec')::int) FILTER (WHERE kind = 'live_end' ${rangeWhere ? `AND created_at ${rangeWhere}` : ''}), 0)::int AS sec_range,
                COUNT(*) FILTER (WHERE kind = 'live_start' ${rangeWhere ? `AND created_at ${rangeWhere}` : ''})::int AS lives_range
              FROM nexo_analytics_events
              WHERE kind IN ('live_end', 'live_start')
            `),
          ]);

          const c = countsRes.rows[0] || {};
          dbStats.totalUsers = c.total_users || 0;
          dbStats.newUsers24h = c.new_24h || 0;
          dbStats.newUsers7d = c.new_7d || 0;
          dbStats.newUsersRange = c.new_range || 0;
          dbStats.activeSessions = c.active_sessions || 0;
          dbStats.totalSpaces = c.total_spaces || 0;
          for (const row of dlRes.rows) {
            if (row.kind === 'download_web') {
              dbStats.downloads24h.web = row.c24;
              dbStats.downloads7d.web = row.c7d;
              dbStats.downloadsRange.web = row.crange;
            }
            if (row.kind === 'download_full') {
              dbStats.downloads24h.full = row.c24;
              dbStats.downloads7d.full = row.c7d;
              dbStats.downloadsRange.full = row.crange;
            }
          }
          if (verRes.rows.length) dbStats.versions = verRes.rows;
          dbStats.signupsByDay = signupRes.rows;
          const lh = liveHoursRes.rows[0] || {};
          dbStats.liveHours7d = Number(((lh.sec_7d || 0) / 3600).toFixed(1));
          dbStats.liveHoursRange = Number(((lh.sec_range || 0) / 3600).toFixed(1));
          dbStats.livesStartedRange = lh.lives_range || 0;

          if (seriesRes.rows.length) {
            samples = seriesRes.rows.map(r => ({
              bucket: r.bucket,
              rssMb: Number(r.rss_mb) || 0,
              heapMb: Number(r.heap_mb) || 0,
              cpuPct: Number(r.cpu_pct) || 0,
              eventLoopLagMs: Number(r.event_loop_lag_ms) || 0,
              dbLatencyMs: Number(r.db_latency_ms) || 0,
              activeWs: r.active_ws || 0,
              activeRooms: r.active_rooms || 0,
              activeLives: r.active_lives || 0,
              onlineUsers: r.online_users || 0,
              reqCount: r.req_count || 0,
              err4xx: r.err_4xx || 0,
              err5xx: r.err_5xx || 0,
            }));
          }
          if (eventsRes.rows.length) {
            events = eventsRes.rows.map(r => ({
              id: r.id, kind: r.kind, severity: r.severity, actor: r.actor,
              summary: r.summary, meta: r.meta || {}, createdAt: r.created_at,
            }));
          }
        } catch (_) {
          // Mantém fallback em memória se uma consulta falhar
        }
      }

      // Se houver poucos pontos históricos, anexa o ponto atual para o gráfico já desenhar imediatamente
      if (server) {
        samples = [
          ...samples,
          {
            bucket: server.timestamp,
            rssMb: server.rssMb,
            heapMb: server.heapMb,
            cpuPct: server.cpuPct,
            eventLoopLagMs: server.eventLoopLagMs,
            dbLatencyMs: server.dbLatencyMs ?? 0,
            activeWs: server.activeWs,
            activeRooms: server.activeRooms,
            activeLives: server.activeLives,
            onlineUsers: server.onlineUsers,
            reqCount: server.reqLastWindow,
            err4xx: server.err4xxLastWindow,
            err5xx: server.err5xxLastWindow,
          },
        ];
      }

      // Enriquecer salas permanentes com o nome real do banco
      if (database?.ready && liveRooms.some(r => r.spaceId)) {
        const spaceIds = liveRooms.map(r => r.spaceId).filter(Boolean);
        try {
          const { rows } = await database.pool.query(
            `SELECT id, name FROM nexo_spaces WHERE id = ANY($1::uuid[])`,
            [spaceIds]
          );
          const names = new Map(rows.map(r => [r.id, r.name]));
          for (const lr of liveRooms) {
            if (lr.spaceId && names.has(lr.spaceId)) lr.spaceName = names.get(lr.spaceId);
          }
        } catch (_) { /* ok */ }
      }

      return json(res, 200, {
        range,
        server,
        stats: dbStats,
        downloadsSession: telemetry ? telemetry.getDownloads() : { web: 0, full: 0 },
        webrtc: telemetry ? telemetry.getWebrtcSummary() : null,
        rooms: liveRooms,
        samples,
        events,
      });
    }

    // 4. Lista de contas registradas (com busca, status ao vivo e sessões)
    if (route === '/api/admin/users') {
      if (req.method !== 'GET') throw fail('METHOD', 'Método não permitido.', 405);
      if (!database?.ready) throw fail('DB_UNAVAILABLE', 'PostgreSQL indisponível.', 503);
      const parsed = new URL(req.url, 'http://localhost');
      const q = String(parsed.searchParams.get('q') || '').trim().toLowerCase().slice(0, 60);
      const limitNum = Math.min(100, Math.max(10, Number(parsed.searchParams.get('limit')) || 60));

      const { rows } = await database.pool.query(
        `SELECT u.id, u.username, u.email, u.display_name, u.custom_status,
                u.accent_color, u.avatar_mime, u.suspended_at, u.suspended_reason,
                u.last_app_version, u.last_seen_at, u.created_at, u.updated_at,
                (SELECT COUNT(*)::int FROM nexo_sessions s
                  WHERE s.user_id = u.id AND s.revoked_at IS NULL AND s.expires_at > NOW()) AS active_sessions,
                (SELECT COUNT(*)::int FROM nexo_space_members m WHERE m.user_id = u.id) AS spaces_count,
                (SELECT COUNT(*)::int FROM nexo_admin_recovery_tokens t
                  WHERE t.user_id = u.id AND t.used_at IS NULL AND t.revoked_at IS NULL AND t.expires_at > NOW()) AS active_tokens
         FROM nexo_users u
         WHERE ($1 = '' OR LOWER(u.username) LIKE $2 OR LOWER(u.display_name) LIKE $2 OR LOWER(u.email) LIKE $2)
         ORDER BY COALESCE(u.last_seen_at, u.created_at) DESC
         LIMIT $3`,
        [q, `%${q}%`, limitNum]
      );

      const users = rows.map(r => ({
        id: r.id,
        username: r.username,
        email: r.email,
        displayName: r.display_name,
        customStatus: r.custom_status || '',
        accentColor: r.accent_color || '#927ce7',
        hasAvatar: Boolean(r.avatar_mime),
        suspended: Boolean(r.suspended_at),
        suspendedAt: r.suspended_at || null,
        suspendedReason: r.suspended_reason || '',
        appVersion: r.last_app_version || '',
        lastSeenAt: r.last_seen_at || null,
        createdAt: r.created_at,
        activeSessions: r.active_sessions || 0,
        spacesCount: r.spaces_count || 0,
        activeTokens: r.active_tokens || 0,
        status: rooms ? rooms.userGlobalStatus(r.id) : 'offline',
      }));
      return json(res, 200, { users });
    }

    // 4b. Fotos de avatar (usuários e salas permanentes) protegidas por sessão Admin
    const userAvatarMatch = /^\/api\/admin\/users\/([a-f0-9-]{36})\/avatar$/i.exec(route);
    if (userAvatarMatch) {
      if (req.method !== 'GET') throw fail('METHOD', 'Método não permitido.', 405);
      if (!database?.ready) throw fail('DB_UNAVAILABLE', 'PostgreSQL indisponível.', 503);
      const { rows } = await database.pool.query(
        `SELECT avatar_data, avatar_mime FROM nexo_users WHERE id = $1`,
        [userAvatarMatch[1]]
      );
      if (!rows[0]?.avatar_data) throw fail('NOT_FOUND', 'Foto não encontrada.', 404);
      res.writeHead(200, {
        'content-type': rows[0].avatar_mime,
        'content-length': rows[0].avatar_data.length,
        'cache-control': 'private, max-age=300',
        'x-content-type-options': 'nosniff',
      });
      res.end(rows[0].avatar_data);
      return;
    }

    const spaceAvatarMatch = /^\/api\/admin\/spaces\/([a-f0-9-]{36})\/avatar$/i.exec(route);
    if (spaceAvatarMatch) {
      if (req.method !== 'GET') throw fail('METHOD', 'Método não permitido.', 405);
      if (!database?.ready) throw fail('DB_UNAVAILABLE', 'PostgreSQL indisponível.', 503);
      const { rows } = await database.pool.query(
        `SELECT avatar_data, avatar_mime FROM nexo_spaces WHERE id = $1`,
        [spaceAvatarMatch[1]]
      );
      if (!rows[0]?.avatar_data) throw fail('NOT_FOUND', 'Foto da sala não encontrada.', 404);
      res.writeHead(200, {
        'content-type': rows[0].avatar_mime,
        'content-length': rows[0].avatar_data.length,
        'cache-control': 'private, max-age=300',
        'x-content-type-options': 'nosniff',
      });
      res.end(rows[0].avatar_data);
      return;
    }

    // 5. Salas ao vivo + todas as salas permanentes cadastradas
    if (route === '/api/admin/rooms') {
      if (req.method !== 'GET') throw fail('METHOD', 'Método não permitido.', 405);
      const liveRooms = listLiveRooms();
      let spaces = [];
      if (database?.ready && database.pool) {
        try {
          const { rows } = await database.pool.query(`
            SELECT s.id, s.name, s.description, s.avatar_mime, s.created_at,
                   u.username AS owner_username, u.display_name AS owner_name,
                   (SELECT COUNT(*)::int FROM nexo_space_members m WHERE m.space_id = s.id) AS members_count
            FROM nexo_spaces s
            LEFT JOIN nexo_users u ON u.id = s.owner_id
            ORDER BY s.created_at DESC
          `);
          const names = new Map(rows.map(r => [r.id, r.name]));
          for (const lr of liveRooms) {
            if (lr.spaceId && names.has(lr.spaceId)) lr.spaceName = names.get(lr.spaceId);
          }
          spaces = rows.map(r => {
            const pres = rooms ? rooms.spacePresence(r.id) : { onlineCount: 0, liveCount: 0 };
            return {
              id: r.id,
              name: r.name,
              description: r.description || '',
              hasAvatar: Boolean(r.avatar_mime),
              ownerUsername: r.owner_username || '',
              ownerName: r.owner_name || '',
              membersCount: r.members_count || 0,
              onlineCount: pres.onlineCount,
              liveCount: pres.liveCount,
              createdAt: r.created_at,
            };
          });
        } catch (_) { /* ok */ }
      }
      return json(res, 200, { rooms: liveRooms, spaces });
    }

    // 6. Eventos / Auditoria filtrável
    if (route === '/api/admin/events') {
      if (req.method !== 'GET') throw fail('METHOD', 'Método não permitido.', 405);
      const parsed = new URL(req.url, 'http://localhost');
      const kind = String(parsed.searchParams.get('kind') || '').trim().slice(0, 40);
      const limitNum = Math.min(200, Math.max(20, Number(parsed.searchParams.get('limit')) || 80));

      if (database?.ready && database.pool) {
        const { rows } = await database.pool.query(
          `SELECT id, kind, severity, actor, summary, meta, created_at
           FROM nexo_analytics_events
           WHERE ($1 = '' OR kind = $1)
           ORDER BY created_at DESC
           LIMIT $2`,
          [kind, limitNum]
        );
        return json(res, 200, {
          events: rows.map(r => ({
            id: r.id, kind: r.kind, severity: r.severity, actor: r.actor,
            summary: r.summary, meta: r.meta || {}, createdAt: r.created_at,
          })),
        });
      }
      const mem = (telemetry ? telemetry.getMemoryEvents() : [])
        .filter(e => !kind || e.kind === kind)
        .slice(0, limitNum);
      return json(res, 200, { events: mem });
    }

    // 7. Gerar token temporário de recuperação de senha para um amigo
    const tokenMatch = /^\/api\/admin\/users\/([a-f0-9-]{36})\/recovery-token$/i.exec(route);
    if (tokenMatch) {
      if (req.method !== 'POST') throw fail('METHOD', 'Método não permitido.', 405);
      if (!database?.ready) throw fail('DB_UNAVAILABLE', 'PostgreSQL indisponível.', 503);
      const userId = tokenMatch[1];
      const input = await bodyJson(req).catch(() => ({}));
      const ttlMin = Math.min(60, Math.max(5, Number(input.ttlMinutes) || 15));

      const { rows } = await database.pool.query(
        `SELECT id, username, display_name FROM nexo_users WHERE id = $1`,
        [userId]
      );
      if (!rows[0]) throw fail('NOT_FOUND', 'Usuário não encontrado.', 404);

      const token = generateFriendlyToken();
      const expiresAt = new Date(Date.now() + ttlMin * 60_000).toISOString();
      await database.pool.query(
        `UPDATE nexo_admin_recovery_tokens SET revoked_at = NOW()
         WHERE user_id = $1 AND used_at IS NULL AND revoked_at IS NULL`,
        [userId]
      );
      await database.pool.query(
        `INSERT INTO nexo_admin_recovery_tokens (id, user_id, token_hash, created_by, expires_at)
         VALUES ($1, $2, $3, $4, $5)`,
        [randomUUID(), userId, sha256(token), admin.user, expiresAt]
      );

      const host = req.headers.host || 'localhost:8080';
      const proto = req.headers['x-forwarded-proto'] || (/^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(host) ? 'http' : 'https');
      const recoveryUrl = `${proto}://${host}/recuperar?user=${encodeURIComponent(rows[0].username)}&token=${encodeURIComponent(token)}`;

      telemetry?.recordEvent('admin_token_created', 'warn', admin.user,
        `Token de recuperação (${ttlMin} min) gerado para @${rows[0].username}`, { target: rows[0].username, ttlMin });

      return json(res, 201, {
        ok: true,
        username: rows[0].username,
        displayName: rows[0].display_name,
        token,
        expiresAt,
        ttlMinutes: ttlMin,
        recoveryUrl,
      });
    }

    // 8. Reset direto de senha assistido pelo admin
    const resetMatch = /^\/api\/admin\/users\/([a-f0-9-]{36})\/reset-password$/i.exec(route);
    if (resetMatch) {
      if (req.method !== 'POST') throw fail('METHOD', 'Método não permitido.', 405);
      if (!database?.ready) throw fail('DB_UNAVAILABLE', 'PostgreSQL indisponível.', 503);
      const userId = resetMatch[1];
      const input = await bodyJson(req);
      validatePassword(input.newPassword, fail);

      const { rows } = await database.pool.query(
        `SELECT id, username FROM nexo_users WHERE id = $1`,
        [userId]
      );
      if (!rows[0]) throw fail('NOT_FOUND', 'Usuário não encontrado.', 404);

      const hash = await hashSecret(input.newPassword);
      await database.pool.query(
        `UPDATE nexo_users SET password_hash = $1, updated_at = NOW() WHERE id = $2`,
        [hash, userId]
      );
      await database.pool.query(
        `UPDATE nexo_sessions SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL`,
        [userId]
      );
      telemetry?.recordEvent('admin_password_reset', 'warn', admin.user,
        `Senha redefinida diretamente pelo admin para @${rows[0].username}`, { target: rows[0].username });
      return json(res, 200, { ok: true, username: rows[0].username });
    }

    // 9. Revogar todas as sessões de um usuário
    const revokeMatch = /^\/api\/admin\/users\/([a-f0-9-]{36})\/revoke-sessions$/i.exec(route);
    if (revokeMatch) {
      if (req.method !== 'POST') throw fail('METHOD', 'Método não permitido.', 405);
      if (!database?.ready) throw fail('DB_UNAVAILABLE', 'PostgreSQL indisponível.', 503);
      const userId = revokeMatch[1];
      const { rows } = await database.pool.query(`SELECT id, username FROM nexo_users WHERE id = $1`, [userId]);
      if (!rows[0]) throw fail('NOT_FOUND', 'Usuário não encontrado.', 404);

      const result = await database.pool.query(
        `UPDATE nexo_sessions SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL`,
        [userId]
      );
      rooms?.clearUserPresence?.(userId);
      telemetry?.recordEvent('admin_session_revoked', 'warn', admin.user,
        `Sessões revogadas para @${rows[0].username} (${result.rowCount || 0})`, { target: rows[0].username });
      return json(res, 200, { ok: true, revokedCount: result.rowCount || 0 });
    }

    // 10. Encerrar sala ao vivo (emergência)
    const closeRoomMatch = /^\/api\/admin\/rooms\/(r_[\w-]+)\/close$/i.exec(route);
    if (closeRoomMatch) {
      if (req.method !== 'POST') throw fail('METHOD', 'Método não permitido.', 405);
      const roomId = closeRoomMatch[1];
      const room = rooms?.rooms?.get(roomId);
      if (!room) throw fail('NOT_FOUND', 'Sala não está ativa.', 404);
      rooms.close(room, 'ADMIN_CLOSED');
      telemetry?.recordEvent('admin_room_closed', 'warn', admin.user, `Sala ${roomId} encerrada pelo administrador`, { roomId });
      return json(res, 200, { ok: true, roomId });
    }

    // 11. Detalhes completos de um usuário (Drawer lateral)
    const userDetailMatch = /^\/api\/admin\/users\/([a-f0-9-]{36})\/detail$/i.exec(route);
    if (userDetailMatch) {
      if (req.method !== 'GET') throw fail('METHOD', 'Método não permitido.', 405);
      if (!database?.ready) throw fail('DB_UNAVAILABLE', 'PostgreSQL indisponível.', 503);
      const userId = userDetailMatch[1];
      const { rows } = await database.pool.query(
        `SELECT id, username, email, display_name, bio, custom_status, accent_color,
                avatar_mime, banner_mime, suspended_at, suspended_reason,
                last_app_version, last_seen_at, created_at, updated_at
         FROM nexo_users WHERE id = $1`,
        [userId]
      );
      if (!rows[0]) throw fail('NOT_FOUND', 'Usuário não encontrado.', 404);
      const u = rows[0];

      const [spacesRes, sessionsRes, eventsRes, liveStatsRes] = await Promise.all([
        database.pool.query(
          `SELECT s.id, s.name, s.avatar_mime, m.role, m.joined_at
           FROM nexo_space_members m JOIN nexo_spaces s ON s.id = m.space_id
           WHERE m.user_id = $1 ORDER BY m.joined_at ASC`,
          [userId]
        ),
        database.pool.query(
          `SELECT COUNT(*)::int AS active_sessions, MAX(created_at) AS last_login
           FROM nexo_sessions WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > NOW()`,
          [userId]
        ),
        database.pool.query(
          `SELECT id, kind, severity, summary, created_at
           FROM nexo_analytics_events
           WHERE actor = $1 OR actor = $2 OR meta->>'userId' = $3 OR meta->>'target' = $1
           ORDER BY created_at DESC LIMIT 25`,
          [u.username, u.display_name, userId]
        ),
        database.pool.query(
          `SELECT
             COUNT(*) FILTER (WHERE kind = 'live_start')::int AS total_lives,
             COALESCE(SUM((meta->>'durationSec')::int) FILTER (WHERE kind = 'live_end'), 0)::int AS total_sec
           FROM nexo_analytics_events
           WHERE (meta->>'userId' = $1 OR actor = $2 OR actor = $3) AND kind IN ('live_start', 'live_end')`,
          [userId, u.display_name, u.username]
        ),
      ]);

      return json(res, 200, {
        user: {
          id: u.id,
          username: u.username,
          email: u.email,
          displayName: u.display_name,
          bio: u.bio || '',
          customStatus: u.custom_status || '',
          accentColor: u.accent_color || '#927ce7',
          hasAvatar: Boolean(u.avatar_mime),
          hasBanner: Boolean(u.banner_mime),
          suspended: Boolean(u.suspended_at),
          suspendedAt: u.suspended_at || null,
          suspendedReason: u.suspended_reason || '',
          appVersion: u.last_app_version || '',
          lastSeenAt: u.last_seen_at || null,
          createdAt: u.created_at,
          status: rooms ? rooms.userGlobalStatus(u.id) : 'offline',
          activeSessions: sessionsRes.rows[0]?.active_sessions || 0,
          lastLoginAt: sessionsRes.rows[0]?.last_login || null,
          totalLives: liveStatsRes.rows[0]?.total_lives || 0,
          totalLiveHours: Number(((liveStatsRes.rows[0]?.total_sec || 0) / 3600).toFixed(1)),
        },
        spaces: spacesRes.rows.map(s => ({
          id: s.id, name: s.name, role: s.role, hasAvatar: Boolean(s.avatar_mime), joinedAt: s.joined_at,
        })),
        events: eventsRes.rows.map(e => ({
          id: e.id, kind: e.kind, severity: e.severity, summary: e.summary, createdAt: e.created_at,
        })),
      });
    }

    // 12. Suspender ou reativar conta
    const suspendMatch = /^\/api\/admin\/users\/([a-f0-9-]{36})\/suspend$/i.exec(route);
    if (suspendMatch) {
      if (req.method !== 'POST') throw fail('METHOD', 'Método não permitido.', 405);
      if (!database?.ready) throw fail('DB_UNAVAILABLE', 'PostgreSQL indisponível.', 503);
      const userId = suspendMatch[1];
      const input = await bodyJson(req).catch(() => ({}));
      const suspend = Boolean(input.suspended);
      const reason = String(input.reason || '').trim().slice(0, 160);
      const { rows } = await database.pool.query(`SELECT id, username FROM nexo_users WHERE id = $1`, [userId]);
      if (!rows[0]) throw fail('NOT_FOUND', 'Usuário não encontrado.', 404);

      if (suspend) {
        await database.pool.query(
          `UPDATE nexo_users SET suspended_at = NOW(), suspended_reason = $2, updated_at = NOW() WHERE id = $1`,
          [userId, reason]
        );
        await database.pool.query(
          `UPDATE nexo_sessions SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL`,
          [userId]
        );
        rooms?.disconnectUser?.(userId, 'ACCOUNT_SUSPENDED');
        telemetry?.recordEvent('admin_user_suspended', 'warn', admin.user,
          `Conta @${rows[0].username} suspensa${reason ? `: ${reason}` : ''}`, { target: rows[0].username });
      } else {
        await database.pool.query(
          `UPDATE nexo_users SET suspended_at = NULL, suspended_reason = '', updated_at = NOW() WHERE id = $1`,
          [userId]
        );
        telemetry?.recordEvent('admin_user_unsuspended', 'success', admin.user,
          `Conta @${rows[0].username} reativada pelo administrador`, { target: rows[0].username });
      }
      return json(res, 200, { ok: true, username: rows[0].username, suspended: suspend });
    }

    // 13. Excluir conta (ex.: contas de teste)
    const deleteUserMatch = /^\/api\/admin\/users\/([a-f0-9-]{36})$/i.exec(route);
    if (deleteUserMatch) {
      if (req.method !== 'DELETE') throw fail('METHOD', 'Método não permitido.', 405);
      if (!database?.ready) throw fail('DB_UNAVAILABLE', 'PostgreSQL indisponível.', 503);
      const userId = deleteUserMatch[1];
      const client = await database.pool.connect();
      let deletedUsername = '';
      try {
        await client.query('BEGIN');
        const { rows } = await client.query(`SELECT id, username FROM nexo_users WHERE id = $1 FOR UPDATE`, [userId]);
        if (!rows[0]) throw fail('NOT_FOUND', 'Usuário não encontrado.', 404);
        deletedUsername = rows[0].username;
        // Encerra salas permanentes das quais este usuário é dono antes de remover
        const ownedSpaces = await client.query(`SELECT id FROM nexo_spaces WHERE owner_id = $1`, [userId]);
        for (const sp of ownedSpaces.rows) {
          const activeRoom = rooms?.rooms?.get('r_sp_' + sp.id.replace(/-/g, ''));
          if (activeRoom) rooms.close(activeRoom, 'SPACE_DELETED');
        }
        await client.query(`DELETE FROM nexo_space_invites WHERE created_by = $1`, [userId]);
        await client.query(`DELETE FROM nexo_spaces WHERE owner_id = $1`, [userId]);
        await client.query(`DELETE FROM nexo_users WHERE id = $1`, [userId]);
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        client.release();
      }
      rooms?.disconnectUser?.(userId, 'ACCOUNT_DELETED');
      telemetry?.recordEvent('admin_user_deleted', 'warn', admin.user,
        `Conta @${deletedUsername} excluída pelo administrador`, { target: deletedUsername });
      return json(res, 200, { ok: true, username: deletedUsername });
    }

    // 14. Gestão de membros de uma sala permanente direto pelo Admin
    const spaceMembersMatch = /^\/api\/admin\/spaces\/([a-f0-9-]{36})\/members$/i.exec(route);
    if (spaceMembersMatch) {
      if (!database?.ready) throw fail('DB_UNAVAILABLE', 'PostgreSQL indisponível.', 503);
      const spaceId = spaceMembersMatch[1];
      if (req.method === 'GET') {
        const { rows } = await database.pool.query(
          `SELECT u.id, u.username, u.display_name, u.avatar_mime, u.accent_color, m.role, m.joined_at
           FROM nexo_space_members m JOIN nexo_users u ON u.id = m.user_id
           WHERE m.space_id = $1
           ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'moderator' THEN 1 ELSE 2 END, m.joined_at ASC`,
          [spaceId]
        );
        return json(res, 200, {
          members: rows.map(r => ({
            id: r.id,
            username: r.username,
            displayName: r.display_name,
            hasAvatar: Boolean(r.avatar_mime),
            accentColor: r.accent_color || '#927ce7',
            role: r.role,
            joinedAt: r.joined_at,
            status: rooms ? rooms.spaceMemberStatus(spaceId, r.id) : 'offline',
          })),
        });
      }
      if (req.method === 'POST') {
        const input = await bodyJson(req);
        const username = String(input.username || '').trim().replace(/^@/, '').toLowerCase();
        const role = input.role === 'moderator' ? 'moderator' : 'member';
        if (!username) throw fail('INVALID_USERNAME', 'Informe o @usuário.', 400);
        const [spRes, uRes] = await Promise.all([
          database.pool.query(`SELECT id, name FROM nexo_spaces WHERE id = $1`, [spaceId]),
          database.pool.query(`SELECT id, username, display_name FROM nexo_users WHERE username = $1`, [username]),
        ]);
        if (!spRes.rows[0]) throw fail('NOT_FOUND', 'Sala permanente não encontrada.', 404);
        if (!uRes.rows[0]) throw fail('NOT_FOUND', `Usuário @${username} não encontrado.`, 404);
        await database.pool.query(
          `INSERT INTO nexo_space_members (space_id, user_id, role)
           VALUES ($1, $2, $3)
           ON CONFLICT (space_id, user_id) DO UPDATE SET role = CASE WHEN nexo_space_members.role = 'owner' THEN 'owner' ELSE EXCLUDED.role END`,
          [spaceId, uRes.rows[0].id, role]
        );
        telemetry?.recordEvent('admin_space_member_added', 'info', admin.user,
          `@${uRes.rows[0].username} adicionado à sala "${spRes.rows[0].name}"`, { target: uRes.rows[0].username });
        return json(res, 201, { ok: true, username: uRes.rows[0].username });
      }
      throw fail('METHOD', 'Método não permitido.', 405);
    }

    const spaceMemberDelMatch = /^\/api\/admin\/spaces\/([a-f0-9-]{36})\/members\/([a-f0-9-]{36})$/i.exec(route);
    if (spaceMemberDelMatch) {
      if (req.method !== 'DELETE') throw fail('METHOD', 'Método não permitido.', 405);
      if (!database?.ready) throw fail('DB_UNAVAILABLE', 'PostgreSQL indisponível.', 503);
      const [, spaceId, targetUserId] = spaceMemberDelMatch;
      const { rows } = await database.pool.query(
        `SELECT m.role, u.username, s.name AS space_name
         FROM nexo_space_members m
         JOIN nexo_users u ON u.id = m.user_id
         JOIN nexo_spaces s ON s.id = m.space_id
         WHERE m.space_id = $1 AND m.user_id = $2`,
        [spaceId, targetUserId]
      );
      if (!rows[0]) throw fail('NOT_FOUND', 'Membro não encontrado nesta sala.', 404);
      if (rows[0].role === 'owner') throw fail('FORBIDDEN', 'Não é possível remover o dono da sala.', 400);
      await database.pool.query(`DELETE FROM nexo_space_members WHERE space_id = $1 AND user_id = $2`, [spaceId, targetUserId]);
      const activeRoom = rooms?.rooms?.get('r_sp_' + spaceId.replace(/-/g, ''));
      if (activeRoom) {
        const mem = [...activeRoom.members.values()].find(m => m.userId === targetUserId);
        if (mem) rooms.remove(activeRoom, mem.id, 'REMOVED');
      }
      telemetry?.recordEvent('admin_space_member_removed', 'warn', admin.user,
        `@${rows[0].username} removido da sala "${rows[0].space_name}"`, { target: rows[0].username });
      return json(res, 200, { ok: true });
    }

    // 15. Ranking de Streamers + Heatmap 7x24 (BRT) + Top Salas
    if (route === '/api/admin/analytics') {
      if (req.method !== 'GET') throw fail('METHOD', 'Método não permitido.', 405);
      const parsed = new URL(req.url, 'http://localhost');
      const rawRange = parsed.searchParams.get('range');
      const range = ['24h', '7d', '30d', 'all'].includes(rawRange) ? rawRange : 'all';
      const rangeWhere = {
        '24h': `>= NOW() - INTERVAL '24 hours'`,
        '7d': `>= NOW() - INTERVAL '7 days'`,
        '30d': `>= NOW() - INTERVAL '30 days'`,
        'all': null,
      }[range];

      const heatmap = Array.from({ length: 7 }, () => Array(24).fill(0));
      let topStreamers = [];
      let topSpaces = [];

      if (database?.ready && database.pool) {
        const [streamRes, heatRes, spaceRes, usersRes] = await Promise.all([
          database.pool.query(`
            SELECT actor,
              MAX(meta->>'userId') AS user_id,
              COUNT(*) FILTER (WHERE kind = 'live_start')::int AS lives_count,
              COALESCE(SUM((meta->>'durationSec')::int) FILTER (WHERE kind = 'live_end'), 0)::int AS total_sec
            FROM nexo_analytics_events
            WHERE kind IN ('live_start', 'live_end') AND actor <> ''
              ${rangeWhere ? `AND created_at ${rangeWhere}` : ''}
            GROUP BY actor
            ORDER BY total_sec DESC, lives_count DESC
            LIMIT 12
          `),
          database.pool.query(`
            SELECT
              EXTRACT(DOW FROM (created_at AT TIME ZONE 'America/Sao_Paulo'))::int AS dow,
              EXTRACT(HOUR FROM (created_at AT TIME ZONE 'America/Sao_Paulo'))::int AS hr,
              COUNT(*)::int AS cnt
            FROM nexo_analytics_events
            WHERE kind IN ('login', 'live_start', 'live_end', 'register', 'download_web')
              ${rangeWhere ? `AND created_at ${rangeWhere}` : ''}
            GROUP BY 1, 2
          `),
          database.pool.query(`
            SELECT s.id, s.name, s.avatar_mime,
              (SELECT COUNT(*)::int FROM nexo_space_members m WHERE m.space_id = s.id) AS members_count,
              (SELECT COUNT(*)::int FROM nexo_analytics_events e
                WHERE e.kind = 'live_start' AND e.meta->>'spaceId' = s.id::text
                ${rangeWhere ? `AND e.created_at ${rangeWhere}` : ''}) AS lives_count
            FROM nexo_spaces s
            ORDER BY lives_count DESC, members_count DESC
            LIMIT 10
          `),
          database.pool.query(`SELECT id, username, display_name, avatar_mime, accent_color FROM nexo_users`),
        ]);

        const byId = new Map(usersRes.rows.map(u => [u.id, u]));
        const byName = new Map();
        for (const u of usersRes.rows) {
          byName.set(u.username.toLowerCase(), u);
          byName.set(u.display_name.toLowerCase(), u);
        }

        topStreamers = streamRes.rows.map(r => {
          const match = (r.user_id && byId.get(r.user_id)) || byName.get(String(r.actor || '').toLowerCase()) || null;
          return {
            actor: r.actor,
            userId: match?.id || null,
            username: match?.username || '',
            displayName: match?.display_name || r.actor,
            hasAvatar: Boolean(match?.avatar_mime),
            accentColor: match?.accent_color || '#927ce7',
            livesCount: r.lives_count || 0,
            totalMinutes: Math.round((r.total_sec || 0) / 60),
            totalHours: Number(((r.total_sec || 0) / 3600).toFixed(1)),
          };
        });

        for (const row of heatRes.rows) {
          if (row.dow >= 0 && row.dow < 7 && row.hr >= 0 && row.hr < 24) {
            heatmap[row.dow][row.hr] = row.cnt;
          }
        }

        topSpaces = spaceRes.rows.map(s => ({
          id: s.id,
          name: s.name,
          hasAvatar: Boolean(s.avatar_mime),
          membersCount: s.members_count || 0,
          livesCount: s.lives_count || 0,
        }));
      }

      return json(res, 200, { range, topStreamers, heatmap, topSpaces });
    }

    // 16. Uso de Armazenamento do PostgreSQL (tamanho total, tabelas e mídias BYTEA)
    if (route === '/api/admin/storage') {
      if (req.method !== 'GET') throw fail('METHOD', 'Método não permitido.', 405);
      if (!database?.ready) throw fail('DB_UNAVAILABLE', 'PostgreSQL indisponível.', 503);

      const [dbSizeRes, tablesRes, mediaRes] = await Promise.all([
        database.pool.query(`SELECT pg_database_size(current_database())::bigint AS total_bytes`),
        database.pool.query(`
          SELECT relname AS table_name,
                 pg_total_relation_size(relid)::bigint AS bytes,
                 COALESCE(n_live_tup, 0)::bigint AS est_rows
          FROM pg_stat_user_tables
          WHERE relname LIKE 'nexo_%'
          ORDER BY pg_total_relation_size(relid) DESC
        `),
        database.pool.query(`
          SELECT
            (SELECT COALESCE(SUM(octet_length(avatar_data)), 0)::bigint FROM nexo_users) AS user_avatars_bytes,
            (SELECT COUNT(*)::int FROM nexo_users WHERE avatar_data IS NOT NULL) AS user_avatars_count,
            (SELECT COALESCE(SUM(octet_length(banner_data)), 0)::bigint FROM nexo_users) AS user_banners_bytes,
            (SELECT COUNT(*)::int FROM nexo_users WHERE banner_data IS NOT NULL) AS user_banners_count,
            (SELECT COALESCE(SUM(octet_length(avatar_data)), 0)::bigint FROM nexo_spaces) AS space_avatars_bytes,
            (SELECT COUNT(*)::int FROM nexo_spaces WHERE avatar_data IS NOT NULL) AS space_avatars_count
        `),
      ]);

      const m = mediaRes.rows[0] || {};
      return json(res, 200, {
        totalBytes: Number(dbSizeRes.rows[0]?.total_bytes || 0),
        tables: tablesRes.rows.map(t => ({
          name: t.table_name,
          bytes: Number(t.bytes || 0),
          rows: Number(t.est_rows || 0),
        })),
        media: {
          userAvatarsBytes: Number(m.user_avatars_bytes || 0),
          userAvatarsCount: m.user_avatars_count || 0,
          userBannersBytes: Number(m.user_banners_bytes || 0),
          userBannersCount: m.user_banners_count || 0,
          spaceAvatarsBytes: Number(m.space_avatars_bytes || 0),
          spaceAvatarsCount: m.space_avatars_count || 0,
        },
      });
    }

    // 17. Aviso Global / Modo Manutenção em tempo real (com agendamento e expiração UTC)
    if (route === '/api/admin/announcement') {
      if (req.method === 'GET') {
        const nowMs = Date.now();
        if (activeAnnouncement && getAnnouncementStatus(activeAnnouncement, nowMs) === 'expired') {
          expireAnnouncementNow();
        }
        return json(res, 200, {
          announcement: activeAnnouncement,
          status: getAnnouncementStatus(activeAnnouncement, nowMs),
          serverNow: new Date(nowMs).toISOString(),
        });
      }
      if (req.method === 'POST') {
        const input = await bodyJson(req);
        const nowMs = Date.now();
        const next = input.active
          ? sanitizeAnnouncement({
              active: true,
              level: input.level,
              title: input.title,
              message: input.message,
              startsAt: input.startsAt || null,
              expiresAt: input.expiresAt || null,
              durationMinutes: input.durationMinutes,
              updatedAt: new Date(nowMs).toISOString(),
              updatedBy: admin.user,
            }, nowMs)
          : null;
        if (input.active && !next) {
          throw fail('INVALID_ANNOUNCEMENT', 'Verifique a mensagem e certifique-se de que a expiração é depois do início.', 400);
        }
        if (next && getAnnouncementStatus(next, nowMs) === 'expired') {
          throw fail('ANNOUNCEMENT_ALREADY_EXPIRED', 'O horário de expiração informado já passou. Escolha um horário futuro.', 400);
        }
        activeAnnouncement = next;
        await persistAnnouncementSetting(activeAnnouncement);
        scheduleAnnouncementTimers();
        const status = getAnnouncementStatus(activeAnnouncement, nowMs);
        const effective = status === 'active' ? { ...activeAnnouncement, serverNow: new Date(nowMs).toISOString() } : null;
        rooms?.broadcastGlobal?.({ type: 'server-announcement', announcement: effective });
        telemetry?.recordEvent('admin_announcement', activeAnnouncement ? 'warn' : 'info', admin.user,
          activeAnnouncement
            ? (status === 'scheduled'
                ? `Aviso global agendado (${activeAnnouncement.level}): ${activeAnnouncement.message.slice(0, 80)}`
                : `Aviso global publicado (${activeAnnouncement.level}): ${activeAnnouncement.message.slice(0, 80)}`)
            : 'Aviso global encerrado pelo administrador',
          { level: activeAnnouncement?.level || 'none', status, startsAt: activeAnnouncement?.startsAt || null, expiresAt: activeAnnouncement?.expiresAt || null });
        return json(res, 200, {
          ok: true,
          announcement: activeAnnouncement,
          status,
          serverNow: new Date(nowMs).toISOString(),
        });
      }
      throw fail('METHOD', 'Método não permitido.', 405);
    }

    throw fail('NOT_FOUND', 'Rota administrativa não encontrada.', 404);
  };

  adminHandler.getAnnouncement = () => getEffectiveAnnouncement();
  adminHandler.loadPersistedSettings = loadPersistedSettings;
  adminHandler.stopTimers = clearAnnouncementTimers;
  return adminHandler;
}

module.exports = { createAdminHandler, generateFriendlyToken, normalizeFriendlyToken };
