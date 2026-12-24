'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createAccountHandler } = require('../src/accounts');
const { fail } = require('../src/rooms');

test('cadastro e login retornam token sem expor hashes; senha errada rejeitada', async () => {
  const users = [];
  const sessions = [];
  const pool = {
    async connect() { return { query: this.query.bind(this), release() {} }; },
    async query(sql, values = []) {
      if (/^(BEGIN|COMMIT|ROLLBACK)$/.test(sql)) return { rows: [] };
      if (sql.includes('INSERT INTO nexo_users')) {
        users.push({ id: values[0], username: values[1], email: values[2],
          display_name: values[3], password_hash: values[4], recovery_question: values[5],
          recovery_answer_hash: values[6], recovery_code_hash: values[7],
          bio: '', accent_color: '#8093ff', avatar_mime: null, created_at: new Date() });
        return { rows: [users.at(-1)] };
      }
      if (sql.includes('INSERT INTO nexo_sessions')) {
        sessions.push({ user_id: values[1], token_hash: values[2] });
        return { rows: [] };
      }
      if (sql.includes('SELECT * FROM nexo_users'))
        return { rows: users.filter(u => u.username === values[0] || u.email === values[0]) };
      throw new Error('SQL não simulado: ' + sql);
    },
  };
  const handler = createAccountHandler({ database: { ready: true, pool }, fail,
    json: (res, status, data) => { res.status = status; res.body = data; },
    bodyJson: async req => req.body, limit: () => {} });
  const call = async (route, body) => {
    const req = { method: 'POST', body, headers: {}, socket: { remoteAddress: '203.0.113.10' } };
    const res = {};
    try { await handler(req, res, route); }
    catch (error) { return { status: error.status, error: error.code }; }
    return res;
  };
  const created = await call('/api/auth/register', { username: 'alex', email: 'alex@example.com',
    displayName: 'Alex', password: '12345678',
    recoveryQuestion: 'favorite_ranger', recoveryAnswer: 'Rosa' });
  assert.equal(created.status, 201);
  assert.ok(created.body.recoveryCode.length >= 40);
  assert.ok(created.body.sessionToken.length >= 40);
  assert.equal(created.body.user.username, 'alex');
  assert.equal('password_hash' in created.body.user, false);
  assert.equal(users[0].password_hash.includes('12345678'), false);
  const wrong = await call('/api/auth/login', { identifier: 'alex', password: 'errada' });
  assert.equal(wrong.status, 401);
  const logged = await call('/api/auth/login', { identifier: 'ALEX@example.com',
    password: '12345678' });
  assert.equal(logged.status, 200);
  assert.ok(sessions.length >= 2);
});

test('perfil completo: customStatus, banner (upload/get/delete) e GET /api/profiles/:id', async () => {
  const { Readable } = require('node:stream');
  const { RoomRegistry } = require('../src/rooms');
  const rooms = new RoomRegistry();
  const u1 = '11111111-1111-4111-8111-111111111111';
  const u2 = '22222222-2222-4222-8222-222222222222';
  const dbUsers = new Map([
    [u1, {
      id: u1, username: 'alex', email: 'alex@example.com', display_name: 'alex',
      bio: 'Transmitindo em 1440p 60 FPS', custom_status: '', accent_color: '#8093ff',
      profile_bg_primary: '', profile_bg_secondary: '',
      avatar_mime: null, banner_mime: null, banner_data: null, created_at: '2026-06-01T12:00:00Z',
    }],
    [u2, {
      id: u2, username: 'willsxn', email: 'will@example.com', display_name: 'Will',
      bio: 'Bora jogar', custom_status: 'No lobby', accent_color: '#10b981',
      profile_bg_primary: '#f5f6f8', profile_bg_secondary: '#cfd4dc',
      avatar_mime: 'image/jpeg', banner_mime: null, banner_data: null, created_at: '2026-07-10T12:00:00Z',
    }],
  ]);
  rooms.touchUser(u2);

  const pool = {
    async query(sql, params = []) {
      if (sql.includes('FROM nexo_sessions')) return { rows: [dbUsers.get(u1)] };
      if (sql.startsWith('UPDATE nexo_users SET display_name=$1, bio=$2')) {
        const u = dbUsers.get(params[6]);
        u.display_name = params[0];
        u.bio = params[1];
        u.custom_status = params[2];
        u.accent_color = params[3];
        u.profile_bg_primary = params[4];
        u.profile_bg_secondary = params[5];
        return { rows: [u] };
      }
      if (sql.startsWith('UPDATE nexo_users SET banner_mime=$1')) {
        const u = dbUsers.get(params[2]);
        u.banner_mime = params[0];
        u.banner_data = params[1];
        return { rows: [] };
      }
      if (sql.startsWith('UPDATE nexo_users SET banner_mime=NULL')) {
        const u = dbUsers.get(params[0]);
        u.banner_mime = null;
        u.banner_data = null;
        return { rows: [] };
      }
      if (sql.startsWith('UPDATE nexo_users SET avatar_mime=NULL')) {
        const u = dbUsers.get(params[0]);
        u.avatar_mime = null;
        return { rows: [] };
      }
      if (sql.includes('SELECT banner_data, banner_mime FROM nexo_users')) {
        const u = dbUsers.get(params[0]);
        return { rows: u ? [{ banner_data: u.banner_data, banner_mime: u.banner_mime }] : [] };
      }
      if (sql.includes('SELECT id, username, display_name, bio, custom_status')) {
        const u = dbUsers.get(params[0]);
        return { rows: u ? [u] : [] };
      }
      if (sql.includes('FROM nexo_space_members a JOIN nexo_space_members b')) {
        return { rows: [{ total: 2 }] };
      }
      throw new Error('SQL não simulado: ' + sql);
    },
  };

  let status = null;
  let payload = null;
  let nextBody = {};
  const handler = createAccountHandler({
    database: { ready: true, pool },
    rooms,
    fail,
    json: (_res, code, body) => { status = code; payload = body; return true; },
    bodyJson: async () => nextBody,
    limit: () => {},
  });
  const headers = { authorization: 'Bearer ' + 't'.repeat(43) };

  // 1. Atualiza displayName, bio, customStatus, accentColor e tema de fundo do perfil
  nextBody = {
    displayName: 'alex', bio: 'Transmitindo em 1440p 60 FPS', customStatus: 'Jogando Valorant',
    accentColor: '#8b5cf6', profileBgPrimary: '#f5f6f8', profileBgSecondary: '#cfd4dc',
  };
  await handler({ method: 'PATCH', headers }, {}, '/api/profile/me');
  assert.equal(status, 200);
  assert.equal(payload.user.customStatus, 'Jogando Valorant');
  assert.equal(payload.user.accentColor, '#8b5cf6');
  assert.equal(payload.user.profileBgPrimary, '#f5f6f8');
  assert.equal(payload.user.profileBgSecondary, '#cfd4dc');
  assert.equal(payload.user.bio, 'Transmitindo em 1440p 60 FPS');

  // 2. Faz upload e baixa o banner
  const pngBytes = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(pngBytes, 0);
  pngBytes.writeUInt32BE(13, 8);
  pngBytes.write('IHDR', 12, 'ascii');
  pngBytes.writeUInt32BE(640, 16);
  pngBytes.writeUInt32BE(240, 20);
  const uploadReq = Object.assign(Readable.from([pngBytes]), { method: 'POST', headers: { ...headers, 'content-type': 'image/png' } });
  await handler(uploadReq, {}, '/api/profile/banner');
  assert.equal(status, 200);
  assert.equal(payload.hasBanner, true);

  let downloaded = null;
  const res = { writeHead() {}, end(buf) { downloaded = buf; } };
  await handler({ method: 'GET', headers }, res, `/api/profiles/${u1}/banner`);
  assert.deepEqual(downloaded, pngBytes);

  // 3. Consulta perfil de outro usuário (sem expor email, com status online e salas em comum)
  await handler({ method: 'GET', headers }, {}, `/api/profiles/${u2}`);
  assert.equal(status, 200);
  assert.equal(payload.profile.username, 'willsxn');
  assert.equal(payload.profile.bio, 'Bora jogar');
  assert.equal(payload.profile.customStatus, 'No lobby');
  assert.equal(payload.profile.status, 'online');
  assert.equal(payload.profile.sharedSpacesCount, 2);
  assert.equal('email' in payload.profile, false);

  // 4. Remove banner e avatar
  await handler({ method: 'DELETE', headers }, {}, '/api/profile/banner');
  assert.equal(status, 200);
  assert.equal(payload.hasBanner, false);

  await handler({ method: 'DELETE', headers }, {}, '/api/profile/avatar');
  assert.equal(status, 200);
  assert.equal(payload.hasAvatar, false);
});
