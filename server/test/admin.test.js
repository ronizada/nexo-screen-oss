'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { RoomRegistry, fail } = require('../src/rooms');
const { createTelemetry } = require('../src/telemetry');
const { createAdminHandler, normalizeFriendlyToken } = require('../src/admin');
const { verifySecret } = require('../src/accounts');

function makeRes() {
  return {
    status: 0,
    headers: {},
    body: null,
    writeHead(s, h) { this.status = s; this.headers = h || {}; },
    end(raw) { this.body = raw ? JSON.parse(raw) : null; },
  };
}

function makeJson() {
  return (res, status, data) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(data));
  };
}

function createMockDb() {
  const users = new Map([
    ['11111111-1111-4111-8111-111111111111', {
      id: '11111111-1111-4111-8111-111111111111',
      username: 'amigo1',
      email: 'amigo1@example.com',
      display_name: 'Amigo Um',
      password_hash: 'old_hash',
      custom_status: '',
      last_app_version: '0.5.0-beta.33',
      last_seen_at: new Date().toISOString(),
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    }],
  ]);
  const tokens = [];
  let revokedSessions = 0;

  async function query(sql, params = []) {
    const q = sql.replace(/\s+/g, ' ').trim();
    if (q === 'BEGIN' || q === 'COMMIT' || q === 'ROLLBACK' || q === 'SELECT 1') return { rows: [{ ok: 1 }], rowCount: 1 };
    if (q.startsWith('SELECT id, username, display_name FROM nexo_users WHERE id = $1')) {
      const u = users.get(params[0]);
      return { rows: u ? [u] : [] };
    }
    if (q.startsWith('UPDATE nexo_admin_recovery_tokens SET revoked_at = NOW()')) {
      for (const t of tokens) if (t.user_id === params[0] && !t.used_at && !t.revoked_at) t.revoked_at = new Date().toISOString();
      return { rows: [], rowCount: 1 };
    }
    if (q.startsWith('INSERT INTO nexo_admin_recovery_tokens')) {
      tokens.push({
        id: params[0], user_id: params[1], token_hash: params[2],
        created_by: params[3], expires_at: params[4], used_at: null, revoked_at: null,
      });
      return { rows: [], rowCount: 1 };
    }
    if (q.includes('FROM nexo_admin_recovery_tokens t')) {
      const hash = params[0];
      const ident = params[1];
      const tok = tokens.find(t => t.token_hash === hash);
      if (!tok) return { rows: [] };
      const u = users.get(tok.user_id);
      if (!u || (u.username !== ident && u.email !== ident)) return { rows: [] };
      return {
        rows: [{
          token_id: tok.id, user_id: u.id, expires_at: tok.expires_at,
          used_at: tok.used_at, revoked_at: tok.revoked_at, username: u.username, email: u.email,
        }],
      };
    }
    if (q.startsWith('UPDATE nexo_users SET password_hash = $1')) {
      const u = users.get(params[1]);
      if (u) u.password_hash = params[0];
      return { rows: [], rowCount: 1 };
    }
    if (q.startsWith('UPDATE nexo_admin_recovery_tokens SET used_at = NOW()')) {
      const tok = tokens.find(t => t.id === params[0]);
      if (tok) tok.used_at = new Date().toISOString();
      return { rows: [], rowCount: 1 };
    }
    if (q.startsWith('UPDATE nexo_sessions SET revoked_at = NOW()')) {
      revokedSessions++;
      return { rows: [], rowCount: 2 };
    }
    return { rows: [], rowCount: 0 };
  }

  return {
    ready: true,
    users,
    tokens,
    get revokedSessions() { return revokedSessions; },
    pool: {
      query,
      async connect() { return { query, release() {} }; },
    },
  };
}

test('admin login exige ADMIN_PASSWORD, rejeita senha errada e libera overview + fechamento de sala', async () => {
  const rooms = new RoomRegistry();
  const created = rooms.create('Will');
  const telemetry = createTelemetry({ rooms, database: null });
  telemetry.recordIceCandidate('srflx');
  telemetry.recordIceCandidate('relay');
  telemetry.recordDownload('web', '0.5.0-beta.33');
  const json = makeJson();

  const handler = createAdminHandler({
    database: null,
    rooms,
    telemetry,
    fail,
    json,
    bodyJson: async req => req._body || {},
    env: { ADMIN_USER: 'alex', ADMIN_PASSWORD: 'super-secret-password' },
  });

  // Status inicial: configurado mas não autenticado
  const resSt = makeRes();
  await handler({ method: 'GET', url: '/api/admin/status', headers: {}, socket: { remoteAddress: '127.0.0.1' } }, resSt, '/api/admin/status');
  assert.equal(resSt.body.configured, true);
  assert.equal(resSt.body.authenticated, false);

  // Senha errada bloqueada
  await assert.rejects(
    handler({ method: 'POST', url: '/api/admin/login', headers: {}, socket: { remoteAddress: '127.0.0.1' }, _body: { username: 'alex', password: 'wrong' } }, makeRes(), '/api/admin/login'),
    err => err.code === 'ADMIN_INVALID' && err.status === 401
  );

  // Login válido retorna cookie HttpOnly e token Bearer
  const resLogin = makeRes();
  await handler({ method: 'POST', url: '/api/admin/login', headers: { 'x-forwarded-proto': 'https' }, socket: { remoteAddress: '127.0.0.1' }, _body: { username: 'alex', password: 'super-secret-password' } }, resLogin, '/api/admin/login');
  assert.equal(resLogin.status, 200);
  assert.ok(resLogin.body.token);
  assert.match(String(resLogin.headers['set-cookie']), /HttpOnly/);
  assert.match(String(resLogin.headers['set-cookie']), /SameSite=Strict/);

  // Overview autenticado retorna telemetria + salas + WebRTC
  const resOv = makeRes();
  await handler({
    method: 'GET',
    url: '/api/admin/overview?range=24h',
    headers: { authorization: `Bearer ${resLogin.body.token}` },
    socket: { remoteAddress: '127.0.0.1' },
  }, resOv, '/api/admin/overview');
  assert.equal(resOv.status, 200);
  assert.ok(resOv.body.server.rssMb > 0);
  assert.equal(resOv.body.webrtc.p2pCandidates, 1);
  assert.equal(resOv.body.webrtc.turnCandidates, 1);
  assert.equal(resOv.body.downloadsSession.web, 1);
  assert.equal(resOv.body.rooms.length, 1);

  // Encerrar sala via admin
  const resClose = makeRes();
  await handler({
    method: 'POST',
    url: `/api/admin/rooms/${created.roomId}/close`,
    headers: { authorization: `Bearer ${resLogin.body.token}` },
    socket: { remoteAddress: '127.0.0.1' },
  }, resClose, `/api/admin/rooms/${created.roomId}/close`);
  assert.equal(resClose.status, 200);
  assert.equal(rooms.rooms.size, 0);

  telemetry.stop();
});

test('recuperação assistida: admin gera token NEXO-XXXX-XXXX e amigo redefine senha uma única vez', async () => {
  const db = createMockDb();
  const rooms = new RoomRegistry();
  const telemetry = createTelemetry({ rooms, database: db });
  const json = makeJson();

  const handler = createAdminHandler({
    database: db,
    rooms,
    telemetry,
    fail,
    json,
    bodyJson: async req => req._body || {},
    env: { ADMIN_PASSWORD: 'admin-password-123' },
  });

  const resLogin = makeRes();
  await handler({ method: 'POST', url: '/api/admin/login', headers: {}, socket: { remoteAddress: '10.0.0.1' }, _body: { username: 'admin', password: 'admin-password-123' } }, resLogin, '/api/admin/login');
  const authHeader = { authorization: `Bearer ${resLogin.body.token}`, host: 'nexo.example.com', 'x-forwarded-proto': 'https' };

  // Admin gera token para amigo1
  const resTok = makeRes();
  const uid = '11111111-1111-4111-8111-111111111111';
  await handler({
    method: 'POST',
    url: `/api/admin/users/${uid}/recovery-token`,
    headers: authHeader,
    socket: { remoteAddress: '10.0.0.1' },
    _body: { ttlMinutes: 15 },
  }, resTok, `/api/admin/users/${uid}/recovery-token`);
  assert.equal(resTok.status, 201);
  assert.match(resTok.body.token, /^NEXO-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  assert.equal(normalizeFriendlyToken(resTok.body.token.toLowerCase()), resTok.body.token);
  assert.match(resTok.body.recoveryUrl, /^https:\/\/nexo\.example\.com\/recuperar\?user=amigo1&token=NEXO-/);

  // Amigo usa o token para redefinir a senha
  const resRedeem = makeRes();
  await handler({
    method: 'POST',
    url: '/api/auth/recovery/token-reset',
    headers: {},
    socket: { remoteAddress: '10.0.0.2' },
    _body: { identifier: 'amigo1', token: resTok.body.token, newPassword: 'NovaSenhaSuperSegura99' },
  }, resRedeem, '/api/auth/recovery/token-reset');
  assert.equal(resRedeem.status, 200);
  assert.equal(resRedeem.body.username, 'amigo1');
  assert.equal(await verifySecret('NovaSenhaSuperSegura99', db.users.get(uid).password_hash), true);
  assert.equal(db.revokedSessions, 1);

  // Segunda tentativa com o mesmo token deve falhar (uso único!)
  await assert.rejects(
    handler({
      method: 'POST',
      url: '/api/auth/recovery/token-reset',
      headers: {},
      socket: { remoteAddress: '10.0.0.2' },
      _body: { identifier: 'amigo1', token: resTok.body.token, newPassword: 'OutraSenhaQualquer99' },
    }, makeRes(), '/api/auth/recovery/token-reset'),
    err => err.code === 'TOKEN_INVALID' && err.status === 401
  );

  telemetry.stop();
});

test('aviso global persiste, faz broadcast ao vivo e pode ser encerrado', async () => {
  const rooms = new RoomRegistry();
  const created = rooms.create('Will');
  const sent = [];
  const auth = rooms.auth(created.roomId, created.sessionToken);
  rooms.online(auth.member, { readyState: 1, send: payload => sent.push(JSON.parse(payload)), close() {} });

  const telemetry = createTelemetry({ rooms, database: null });
  const handler = createAdminHandler({
    database: null,
    rooms,
    telemetry,
    fail,
    json: makeJson(),
    bodyJson: async req => req._body || {},
    env: { ADMIN_PASSWORD: 'admin-password-123' },
  });

  const resLogin = makeRes();
  await handler({ method: 'POST', url: '/api/admin/login', headers: {}, socket: { remoteAddress: '10.0.0.5' }, _body: { username: 'admin', password: 'admin-password-123' } }, resLogin, '/api/admin/login');
  const headers = { authorization: `Bearer ${resLogin.body.token}` };

  const resPub = makeRes();
  await handler({
    method: 'POST', url: '/api/admin/announcement', headers, socket: { remoteAddress: '10.0.0.5' },
    _body: { active: true, level: 'maintenance', title: 'Manutenção', message: 'Reiniciando em 2 minutos.' },
  }, resPub, '/api/admin/announcement');
  assert.equal(resPub.status, 200);
  assert.equal(handler.getAnnouncement().level, 'maintenance');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].type, 'server-announcement');
  assert.equal(sent[0].announcement.message, 'Reiniciando em 2 minutos.');

  const resClear = makeRes();
  await handler({
    method: 'POST', url: '/api/admin/announcement', headers, socket: { remoteAddress: '10.0.0.5' },
    _body: { active: false },
  }, resClear, '/api/admin/announcement');
  assert.equal(resClear.status, 200);
  assert.equal(handler.getAnnouncement(), null);
  assert.equal(sent.length, 2);
  assert.equal(sent[1].announcement, null);

  handler.stopTimers?.();
  telemetry.stop();
});

test('aviso global respeita agendamento futuro UTC e expira automaticamente', async () => {
  const rooms = new RoomRegistry();
  const created = rooms.create('Roni');
  const sent = [];
  const auth = rooms.auth(created.roomId, created.sessionToken);
  rooms.online(auth.member, { readyState: 1, send: payload => sent.push(JSON.parse(payload)), close() {} });

  const telemetry = createTelemetry({ rooms, database: null });
  const handler = createAdminHandler({
    database: null,
    rooms,
    telemetry,
    fail,
    json: makeJson(),
    bodyJson: async req => req._body || {},
    env: { ADMIN_PASSWORD: 'admin-password-123' },
  });

  const resLogin = makeRes();
  await handler({ method: 'POST', url: '/api/admin/login', headers: {}, socket: { remoteAddress: '10.0.0.6' }, _body: { username: 'admin', password: 'admin-password-123' } }, resLogin, '/api/admin/login');
  const headers = { authorization: `Bearer ${resLogin.body.token}` };

  // 1) Aviso agendado para 60ms no futuro e expirando 120ms depois
  const startIso = new Date(Date.now() + 70).toISOString();
  const endIso = new Date(Date.now() + 210).toISOString();
  const resSched = makeRes();
  await handler({
    method: 'POST', url: '/api/admin/announcement', headers, socket: { remoteAddress: '10.0.0.6' },
    _body: { active: true, level: 'maintenance', title: 'Reinício', message: 'Reinício agendado.', startsAt: startIso, expiresAt: endIso },
  }, resSched, '/api/admin/announcement');
  assert.equal(resSched.status, 200);
  assert.equal(resSched.body.status, 'scheduled');
  assert.equal(handler.getAnnouncement(), null, 'não deve aparecer antes do horário agendado UTC');

  // 2) Após startsAt, deve ativar e fazer broadcast automático
  await new Promise(r => setTimeout(r, 110));
  const activeNow = handler.getAnnouncement();
  assert.ok(activeNow, 'deve ficar ativo exatamente após startsAt');
  assert.equal(activeNow.message, 'Reinício agendado.');
  assert.ok(sent.some(m => m.type === 'server-announcement' && m.announcement?.message === 'Reinício agendado.'));

  // 3) Após expiresAt, deve encerrar automaticamente e limpar para todo mundo
  await new Promise(r => setTimeout(r, 150));
  assert.equal(handler.getAnnouncement(), null, 'deve expirar automaticamente após expiresAt');
  assert.equal(sent.at(-1).announcement, null, 'deve enviar broadcast limpando o banner ao expirar');

  handler.stopTimers?.();
  telemetry.stop();
});
