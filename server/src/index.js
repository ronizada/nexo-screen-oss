'use strict';

const fsSync = require('node:fs');
const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');

// Carrega server/.env automaticamente se existir (sem sobrescrever variáveis já definidas no ambiente).
(() => {
  const envPath = path.join(__dirname, '..', '.env');
  if (!fsSync.existsSync(envPath)) return;
  for (const rawLine of fsSync.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    if (!/^[A-Z0-9_]+$/i.test(key) || process.env[key] !== undefined) continue;
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    process.env[key] = value;
  }
})();
const { URL } = require('node:url');
const { randomBytes, createHmac } = require('node:crypto');
const { WebSocketServer, WebSocket } = require('ws');
const { RoomRegistry, fail } = require('./rooms');
const { createDatabase } = require('./database');
const { createAccountHandler, sessionUser } = require('./accounts');
const { createSpaceHandler } = require('./spaces');
const { createUpdatesHandler } = require('./updates');
const { createTelemetry } = require('./telemetry');
const { createAdminHandler } = require('./admin');

const rooms = new RoomRegistry();
const database = createDatabase();
const telemetry = createTelemetry({ rooms, database });
const maxPayload = 120_000;
const clientsByIp = new Map();
const failedJoins = new Map();
const diagnosticSalt = randomBytes(16);
const DIAGNOSTICS_ENABLED = process.env.NEXO_DIAGNOSTICS !== '0';
const SAFE_DIAG_TEXT = new Set(['peer', 'direction', 'offer', 'phase', 'ice', 'connection',
  'signaling', 'gathering', 'candidateType', 'localType', 'remoteType', 'transport',
  'kind', 'result', 'state', 'reason', 'event']);
const SAFE_DIAG_NUMBER = new Set(['attempt', 'delayMs', 'queued', 'errorCode', 'count',
  'rttMs', 'fps', 'packetsLost', 'bytesSent', 'bytesReceived', 'stunCount', 'turnCount', 'attempts']);

function alias(id) {
  return createHmac('sha256', diagnosticSalt).update(String(id)).digest('hex').slice(0, 9);
}

function logSignal(event, fields = {}) {
  if (!DIAGNOSTICS_ENABLED) return;
  console.log(JSON.stringify({ time: new Date().toISOString(), app: 'nexo-signaling', event, ...fields }));
}

// Só inclui campos expressamente conhecidos: nunca imprimir strings de SDP,
// candidatos ICE, IPs, apelidos ou tokens recebidos via WebSocket.
function safeDiagFields(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {};
  const filtered = {};
  for (const [key, value] of Object.entries(input)) {
    if (SAFE_DIAG_TEXT.has(key) && typeof value === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(value))
      filtered[key] = value;
    else if (SAFE_DIAG_NUMBER.has(key) && typeof value === 'number' && Number.isFinite(value))
      filtered[key] = Math.max(0, Math.round(value));
  }
  return filtered;
}

function typeOfCandidate(raw) {
  const value = /\btyp\s+(host|srflx|prflx|relay)\b/i.exec(raw?.candidate || '')?.[1];
  return value || 'unknown';
}

function json(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET, POST, PATCH, DELETE, OPTIONS',
    'access-control-allow-headers': 'Content-Type, Authorization, X-Nexo-Version' });
  res.end(JSON.stringify(body));
}

function bodyJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > 4096) { reject(fail('TOO_LARGE', 'Requisição grande demais.', 413)); req.destroy(); }
      else chunks.push(chunk);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString() || '{}')); }
      catch (_) { reject(fail('BAD_JSON', 'JSON inválido.', 400)); }
    });
    req.on('error', reject);
  });
}

const accountHandler = createAccountHandler({ database, rooms, telemetry, fail, json, bodyJson, limit, clientIp });
const spacesHandler = createSpaceHandler({ database, rooms, fail, json, bodyJson, limit });
const updatesHandler = createUpdatesHandler({ fail, json, limit, telemetry });
const adminHandler = createAdminHandler({ database, rooms, telemetry, fail, json, bodyJson });

const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');
const STATIC_FILES = new Map([
  ['/', { file: 'index.html', mime: 'text/html; charset=utf-8', cache: 'no-cache' }],
  ['/index.html', { file: 'index.html', mime: 'text/html; charset=utf-8', cache: 'no-cache' }],
  ['/admin', { file: 'admin.html', mime: 'text/html; charset=utf-8', cache: 'no-cache' }],
  ['/admin/', { file: 'admin.html', mime: 'text/html; charset=utf-8', cache: 'no-cache' }],
  ['/admin.css', { file: 'admin.css', mime: 'text/css; charset=utf-8', cache: 'public, max-age=300' }],
  ['/admin.js', { file: 'admin.js', mime: 'application/javascript; charset=utf-8', cache: 'public, max-age=300' }],
  ['/recuperar', { file: 'recuperar.html', mime: 'text/html; charset=utf-8', cache: 'no-cache' }],
  ['/recuperar/', { file: 'recuperar.html', mime: 'text/html; charset=utf-8', cache: 'no-cache' }],
  ['/styles.css', { file: 'styles.css', mime: 'text/css; charset=utf-8', cache: 'public, max-age=300' }],
  ['/app.js', { file: 'app.js', mime: 'application/javascript; charset=utf-8', cache: 'public, max-age=300' }],
  ['/nexo.svg', { file: 'nexo.svg', mime: 'image/svg+xml', cache: 'public, max-age=3600' }],
  ['/nexo.png', { file: 'nexo.png', mime: 'image/png', cache: 'public, max-age=3600' }],
  ['/og-banner.png', { file: 'og-banner.png', mime: 'image/png', cache: 'public, max-age=3600' }],
  ['/favicon.ico', { file: 'nexo.ico', mime: 'image/x-icon', cache: 'public, max-age=3600' }],
]);

async function serveStaticSite(req, res, route) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  const entry = STATIC_FILES.get(route);
  if (!entry) return false;
  const target = path.resolve(PUBLIC_DIR, entry.file);
  if (!target.startsWith(PUBLIC_DIR + path.sep)) return false;
  try {
    const data = await fs.readFile(target);
    res.writeHead(200, {
      'content-type': entry.mime,
      'content-length': data.length,
      'cache-control': entry.cache,
      'x-content-type-options': 'nosniff',
    });
    res.end(req.method === 'HEAD' ? undefined : data);
    return true;
  } catch (_) {
    return false;
  }
}

function clientIp(req) {
  const cfIp = String(req.headers?.['cf-connecting-ip'] || '').trim();
  if (cfIp) return cfIp;
  const xff = String(req.headers?.['x-forwarded-for'] || '').split(',')[0].trim();
  if (xff) return xff;
  return String(req.socket?.remoteAddress || 'unknown');
}

function limit(req) {
  const ip = clientIp(req);
  let item = clientsByIp.get(ip);
  if (!item || item.until < Date.now()) item = { count: 0, until: Date.now() + 60_000 };
  item.count++;
  clientsByIp.set(ip, item);
  if (item.count > 120) throw fail('RATE_LIMIT', 'Muitas tentativas. Aguarde um minuto.', 429);
}

function iceServers() {
  try {
    const value = JSON.parse(process.env.ICE_SERVERS_JSON || '[{"urls":"stun:stun.l.google.com:19302"},{"urls":"stun:stun.cloudflare.com:3478"}]');
    return Array.isArray(value) ? value : [];
  } catch (_) { return []; }
}

const httpServer = http.createServer(async (req, res) => {
  const reqStart = process.hrtime.bigint();
  let reqRoute = '/';
  res.on('finish', () => {
    const durationMs = Number(process.hrtime.bigint() - reqStart) / 1e6;
    telemetry.recordRequest({ method: req.method, route: reqRoute, status: res.statusCode, durationMs });
  });
  try {
    const route = new URL(req.url, 'http://localhost').pathname;
    reqRoute = route;
    if (req.method === 'OPTIONS') return json(res, 204, {});
    if (req.method === 'GET' && route === '/healthz') return json(res, 200,
      { ok: true, service: 'nexo-signaling', database: !database ? 'unconfigured' :
        database.ready ? 'ready' : 'unavailable' });
    if (req.method === 'GET' && route === '/api/config') return json(res, 200, {
      maxParticipants: rooms.max,
      iceServers: iceServers(),
      announcement: adminHandler.getAnnouncement ? adminHandler.getAnnouncement() : null,
    });
    if (await adminHandler(req, res, route) !== false) return;
    if (await updatesHandler(req, res, route) !== false) return;
    if (await accountHandler(req, res, route) !== false) return;
    if (await spacesHandler(req, res, route) !== false) return;
    if (await serveStaticSite(req, res, route)) return;
    if (req.method !== 'POST') throw fail('NOT_FOUND', 'Rota não encontrada.', 404);
    limit(req);
    const input = await bodyJson(req);
    // Só ativar depois de distribuir o cliente com login obrigatório.
    // Enquanto isso, as instalações 0.4.4 continuam compatíveis.
    let loggedIn = null;
    if (route === '/api/rooms' || route === '/api/rooms/join') {
      const required = process.env.NEXO_REQUIRE_LOGIN === '1';
      if (required && !database?.ready)
        throw fail('DB_UNAVAILABLE', 'Login temporariamente indisponível.', 503);
      if (required || (database?.ready && req.headers.authorization)) {
        loggedIn = await sessionUser(database.pool, req, fail);
      }
    }
    const displayName = loggedIn?.display_name || input.displayName;
    if (route === '/api/rooms') {
      const created = rooms.create(displayName);
      if (loggedIn) rooms.auth(created.roomId, created.sessionToken).member.userId = loggedIn.id;
      return json(res, 201, created);
    }
    if (route === '/api/rooms/join') {
      // Convites curtos são fáceis de adivinhar: 10 erros bloqueiam novas tentativas por 15 min.
      const ip = clientIp(req);
      let entry = failedJoins.get(ip);
      if (!entry || entry.until < Date.now()) entry = { count: 0, until: Date.now() + 15 * 60_000 };
      if (entry.count >= 10) throw fail('JOIN_LIMIT', 'Muitas tentativas de código. Aguarde 15 minutos.', 429);
      try {
        const joined = rooms.join(input.inviteCode, displayName);
        if (loggedIn) rooms.auth(joined.roomId, joined.sessionToken).member.userId = loggedIn.id;
        failedJoins.delete(ip);
        return json(res, 200, joined);
      } catch (error) {
        if (error.code === 'INVALID_INVITE') {
          entry.count++; failedJoins.set(ip, entry);
        }
        throw error;
      }
    }
    const close = /^\/api\/rooms\/(r_[\w-]+)\/close$/.exec(route);
    if (close) {
      const token = String(req.headers.authorization || '').replace(/^Bearer /, '');
      const auth = rooms.auth(close[1], token);
      if (!auth) throw fail('UNAUTHORIZED', 'Sessão inválida.', 401);
      if (auth.member.role !== 'host') throw fail('FORBIDDEN', 'Apenas o dono pode encerrar.', 403);
      rooms.close(auth.room);
      return json(res, 200, { ok: true });
    }
    throw fail('NOT_FOUND', 'Rota não encontrada.', 404);
  } catch (error) {
    const status = error.status || 500;
    if (status === 500) {
      console.error(JSON.stringify({
        time: new Date().toISOString(), app: 'nexo-signaling', event: 'http-error',
        route: reqRoute, code: error.code || 'INTERNAL',
      }));
    } else if (reqRoute.startsWith('/api/auth/')) {
      logSignal('auth-rejected', { route: reqRoute, status, code: error.code || 'AUTH_ERROR' });
    }
    if (!res.destroyed && !res.writableEnded) json(res, status,
      { error: { code: error.code || 'INTERNAL', message: error.status ? error.message : 'Erro interno.' } });
  }
});

const wsServer = new WebSocketServer({ noServer: true, maxPayload });
httpServer.on('upgrade', (req, socket, head) => {
  if (new URL(req.url, 'http://localhost').pathname !== '/signal') return socket.destroy();
  wsServer.handleUpgrade(req, socket, head, ws => wsServer.emit('connection', ws));
});

function send(ws, msg) {
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
}
function broadcast(room, msg, except) {
  for (const member of room.members.values()) if (member.id !== except) send(member.socket, msg);
}
rooms.on('left', (room, id) => {
  logSignal('participant-left', { room: alias(room.id), peer: alias(id) });
  broadcast(room, { type: 'participant-left', participantId: id });
});

wsServer.on('connection', ws => {
  let session = null;
  let lastPong = Date.now();
  let lastDiagnosticReport = 0;
  const peerRetryTimes = new Map();
  const authTimeout = setTimeout(() => { if (!session) ws.close(4401, 'Autenticação necessária'); }, 8000);
  ws.on('pong', () => { lastPong = Date.now(); });
  const ping = setInterval(() => {
    if (Date.now() - lastPong > 60_000) ws.terminate();
    else if (ws.readyState === WebSocket.OPEN) ws.ping();
  }, 25000);
  ws.on('message', raw => {
    try {
      const msg = JSON.parse(raw.toString());
      if (!msg || typeof msg.type !== 'string') throw fail('BAD_MESSAGE', 'Mensagem inválida.');
      if (!session) {
        if (msg.type !== 'auth') throw fail('UNAUTHORIZED', 'Identifique-se primeiro.', 401);
        session = rooms.auth(msg.roomId, msg.token);
        if (!session) throw fail('UNAUTHORIZED', 'Sessão inválida.', 401);
        clearTimeout(authTimeout);
        rooms.online(session.member, ws);
        logSignal('participant-connected', { room: alias(session.room.id), peer: alias(session.member.id) });
        // Ao reconectar, somente a captura efetivamente retomada pode marcar live.
        session.member.live = false;
        send(ws, { type: 'welcome', selfId: session.member.id, role: session.member.role,
          ...rooms.snapshot(session.room) });
        broadcast(session.room, { type: 'participant-joined', participant: {
          id: session.member.id, name: session.member.name, role: session.member.role,
          userId: session.member.userId || null, connected: true, live: false } }, session.member.id);
        return;
      }
      const { room, member } = session;
      if (room.members.get(member.id) !== member || member.socket !== ws) return;
      if (msg.type === 'stream-status') {
        if (typeof msg.live !== 'boolean') throw fail('BAD_MESSAGE', 'Estado da transmissão inválido.');
        const wasLive = member.live;
        member.live = msg.live;
        if (wasLive !== member.live) telemetry.recordLiveStatus(member, room, member.live);
        logSignal('stream-status', { room: alias(room.id), peer: alias(member.id), live: member.live });
        broadcast(room, { type: 'stream-status', participantId: member.id, live: member.live });
      } else if (msg.type === 'kick') {
        if (member.role !== 'host') throw fail('FORBIDDEN', 'Ação não autorizada.', 403);
        if (!room.members.get(msg.targetId) || msg.targetId === room.hostId) throw fail('BAD_TARGET', 'Participante inválido.');
        rooms.remove(room, msg.targetId, 'KICKED');
      } else if (msg.type === 'leave') {
        if (member.role === 'host' && !room.persistent) rooms.close(room);
        else rooms.remove(room, member.id);
      } else if (msg.type === 'webrtc-retry') {
        const owner = room.members.get(msg.to);
        if (!owner || !owner.socket || !owner.live || owner.id === member.id || msg.streamId !== owner.id) {
          logSignal('retry-rejected', { room: alias(room.id), from: alias(member.id), reason: 'not-live-or-offline' }); return;
        }
        const last = peerRetryTimes.get(owner.id) || 0;
        if (Date.now() - last < 2500) {
          logSignal('retry-rejected', { room: alias(room.id), from: alias(member.id), to: alias(owner.id), reason: 'rate-limit' }); return;
        }
        peerRetryTimes.set(owner.id, Date.now());
        send(owner.socket, { type: 'webrtc-retry', from: member.id, streamId: owner.id });
        telemetry.recordWebrtcRetry();
        logSignal('retry-forwarded', { room: alias(room.id), from: alias(member.id), to: alias(owner.id) });
      } else if (msg.type === 'diagnostic-report') {
        if (Date.now() - lastDiagnosticReport < 15_000) {
          send(ws, { type: 'error', code: 'DIAGNOSTIC_LIMIT', message: 'Aguarde antes de enviar outro relatório.' });
          return;
        }
        if (msg.version !== '0.4.3' || !Array.isArray(msg.entries) || msg.entries.length > 35 ||
          !Array.isArray(msg.peers) || msg.peers.length > 20) throw fail('BAD_DIAGNOSTIC', 'Relatório inválido.');
        lastDiagnosticReport = Date.now();
        const safePeers = msg.peers.map(safeDiagFields);
        telemetry.recordDiagnosticReport(safePeers);
        const report = { room: alias(room.id), sender: alias(member.id), version: '0.4.3',
          peers: safePeers, count: msg.entries.length };
        logSignal('client-diagnostic-report', report);
        for (const entry of msg.entries) {
          const fields = safeDiagFields(entry);
          if (fields.event) {
            const reportedEvent = fields.event;
            delete fields.event;
            logSignal('client-diagnostic-entry', { room: alias(room.id),
              sender: alias(member.id), reportedEvent, ...fields });
          }
        }
        send(ws, { type: 'diagnostic-ack' });
      } else if (['webrtc-offer', 'webrtc-answer', 'webrtc-ice'].includes(msg.type)) {
        const other = room.members.get(msg.to);
        if (!other || !other.socket || other.id === member.id) {
          logSignal('signal-rejected', { room: alias(room.id), kind: msg.type, from: alias(member.id),
            reason: 'target-offline' }); return;
        }
        // streamId identifica quem é dono da faixa: admite transmissão em ambos os sentidos.
        if (typeof msg.streamId !== 'string' ||
          (msg.type === 'webrtc-offer' && msg.streamId !== member.id) ||
          (msg.type === 'webrtc-answer' && msg.streamId !== other.id) ||
          (msg.type === 'webrtc-ice' && msg.streamId !== member.id && msg.streamId !== other.id)) {
          logSignal('signal-rejected', { room: alias(room.id), kind: msg.type,
            from: alias(member.id), to: alias(other.id), reason: 'stream-mismatch' }); return;
        }
        if (msg.offerId !== undefined &&
          (typeof msg.offerId !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(msg.offerId))) return;
        if (msg.type === 'webrtc-ice') {
          if (typeof msg.candidate?.candidate !== 'string' || msg.candidate.candidate.length > 10000) return;
        } else if (typeof msg.sdp !== 'string' || msg.sdp.length > 100000) return;
        send(other.socket, { type: msg.type, streamId: msg.streamId, offerId: msg.offerId, from: member.id,
          sdp: msg.sdp, candidate: msg.candidate });
        const fields = { room: alias(room.id), kind: msg.type, from: alias(member.id), to: alias(other.id),
          offer: msg.offerId || 'legacy' };
        // Nunca imprimir o corpo de um candidato ICE; só o tipo de rede inferido.
        if (msg.type === 'webrtc-ice') {
          fields.candidateType = typeOfCandidate(msg.candidate);
          telemetry.recordIceCandidate(fields.candidateType);
        }
        logSignal('signal-forwarded', fields);
      } else if (msg.type !== 'heartbeat') throw fail('BAD_MESSAGE', 'Evento desconhecido.');
    } catch (error) {
      logSignal('signal-error', { room: session ? alias(session.room.id) : 'unauthenticated',
        code: error.code || 'BAD_MESSAGE' });
      send(ws, { type: 'error', code: error.code || 'BAD_MESSAGE', message: error.message || 'Erro de mensagem.' });
      if (error.code === 'UNAUTHORIZED') ws.close(4401, 'Não autorizado');
    }
  });
  ws.on('close', () => {
    clearTimeout(authTimeout);
    clearInterval(ping);
    if (session && rooms.offline(session.member, ws)) {
      logSignal('participant-disconnected', { room: alias(session.room.id), peer: alias(session.member.id) });
      if (session.member.live) {
        session.member.live = false;
        telemetry.recordLiveStatus(session.member, session.room, false);
        broadcast(session.room, { type: 'stream-status', participantId: session.member.id, live: false });
      }
      broadcast(session.room, { type: 'participant-offline', participantId: session.member.id });
    }
  });
});

setInterval(() => {
  rooms.sweep();
  for (const [ip, bucket] of clientsByIp) if (Date.now() - bucket.until > 60_000) clientsByIp.delete(ip);
  for (const [ip, entry] of failedJoins) if (Date.now() > entry.until) failedJoins.delete(ip);
}, 5000).unref();

async function start() {
  telemetry.start();
  if (database) {
    // A API antiga continua atendendo enquanto o banco estiver indisponível.
    await database.initialize().then(() => adminHandler.loadPersistedSettings?.()).catch(() => {});
    setInterval(() => {
      if (!database.ready) database.initialize().then(() => adminHandler.loadPersistedSettings?.()).catch(() => {});
    }, 30000).unref();
  }
  httpServer.listen(Number(process.env.PORT || 8080),
    process.env.HOST || '0.0.0.0', () => console.log('Nexo Screen sinalização disponível'));
}

if (require.main === module) start().catch(error => {
  console.error(JSON.stringify({ app: 'nexo-signaling', event: 'startup-error', code: error.code || 'INTERNAL' }));
  process.exitCode = 1;
});
module.exports = { httpServer, rooms, safeDiagFields, start, database, telemetry };
