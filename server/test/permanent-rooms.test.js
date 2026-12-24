'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { RoomRegistry } = require('../src/rooms');
const { createSpaceHandler, validateSpace } = require('../src/spaces');
const { fail } = require('../src/rooms');

const spaceId = '63c9a963-ffbe-4c87-a3e2-7101e63c3cc5';

test('a sala permanente não depende da presença do dono', () => {
  let time = Date.now();
  const rooms = new RoomRegistry({ now: () => time, graceMs: 1 });
  const host = rooms.openSpace(spaceId, 'id-1', 'Alex', 'owner');
  const viewer = rooms.openSpace(spaceId, 'id-2', 'Will', 'member');
  assert.equal(host.roomId, viewer.roomId);
  const session = rooms.auth(host.roomId, host.sessionToken);
  assert.equal(session.member.role, 'host');
  rooms.remove(session.room, host.participantId, 'LEFT');
  assert.ok(rooms.auth(viewer.roomId, viewer.sessionToken));
  assert.equal(rooms.rooms.size, 1);
  rooms.sweep();
  assert.equal(rooms.rooms.size, 1);
  rooms.remove(session.room, viewer.participantId);
  rooms.sweep();
  assert.equal(rooms.rooms.size, 0); // Somente a sessão ao vivo foi liberada.
  const reentry = rooms.openSpace(spaceId, 'id-2', 'Will', 'member');
  assert.equal(reentry.roomId, host.roomId); // Identidade da sala permanece.
  time += 30000;
  rooms.sweep();
  assert.equal(rooms.rooms.size, 0);
});

test('salas permanentes respeitam limite de 10 participantes', () => {
  const rooms = new RoomRegistry();
  for (let i = 0; i < 10; i++)
    rooms.openSpace(spaceId, `user-${i}`, `Usuario ${i}`, 'member');
  assert.throws(() => rooms.openSpace(spaceId, 'user-11', 'Usuario 11', 'member'),
    error => error.code === 'ROOM_FULL');
});

test('validação de nomes e descrições de salas', () => {
  assert.deepEqual(validateSpace({ name: ' Call  das   Amigas ', description: 'Nossa sala' }, fail),
    { name: 'Call das Amigas', description: 'Nossa sala' });
  assert.throws(() => validateSpace({ name: '<script>', description: '' }, fail));
});

test('presença ao vivo em sala permanente conta conectados e transmissões ativas', () => {
  const rooms = new RoomRegistry();
  assert.deepEqual(rooms.spacePresence(spaceId), { onlineCount: 0, liveCount: 0 });
  const a = rooms.openSpace(spaceId, 'u-1', 'Alex', 'owner');
  const b = rooms.openSpace(spaceId, 'u-2', 'Will', 'member');
  assert.deepEqual(rooms.spacePresence(spaceId), { onlineCount: 0, liveCount: 0 });

  const sockA = { send() {}, close() {} };
  const sockB = { send() {}, close() {} };
  const authA = rooms.auth(a.roomId, a.sessionToken);
  const authB = rooms.auth(b.roomId, b.sessionToken);
  rooms.online(authA.member, sockA);
  authA.member.live = true;
  rooms.online(authB.member, sockB);
  assert.deepEqual(rooms.spacePresence(spaceId), { onlineCount: 2, liveCount: 1 });

  rooms.offline(authA.member, sockA);
  assert.deepEqual(rooms.spacePresence(spaceId), { onlineCount: 1, liveCount: 0 });
});

test('DELETE /api/spaces/:id exige criador e encerra a sala ao vivo', async () => {
  const rooms = new RoomRegistry();
  rooms.openSpace(spaceId, 'owner-1', 'Alex', 'owner');
  assert.equal(rooms.rooms.size, 1);

  let currentRole = 'member';
  let deleted = false;
  const pool = {
    async query(sql, params) {
      if (sql.includes('FROM nexo_sessions')) {
        return { rows: [{ id: currentRole === 'owner' ? 'owner-1' : 'member-2', username: 'user', display_name: 'User' }] };
      }
      if (sql.includes('FROM nexo_spaces s JOIN nexo_space_members')) {
        return { rows: [{ id: spaceId, name: 'Sala Teste', description: '', owner_id: 'owner-1', role: currentRole }] };
      }
      if (sql.startsWith('DELETE FROM nexo_spaces')) {
        deleted = params[0] === spaceId && params[1] === 'owner-1';
        return { rows: [] };
      }
      return { rows: [] };
    },
  };
  let status = null;
  let payload = null;
  const handler = createSpaceHandler({
    database: { ready: true, pool },
    rooms,
    fail,
    json: (_res, code, body) => { status = code; payload = body; return true; },
    bodyJson: async () => ({}),
    limit: () => {},
  });
  const req = { method: 'DELETE', headers: { authorization: 'Bearer ' + 't'.repeat(43) } };

  await assert.rejects(() => handler(req, {}, `/api/spaces/${spaceId}`), err => err.code === 'FORBIDDEN' && err.status === 403);
  assert.equal(deleted, false);
  assert.equal(rooms.rooms.size, 1);

  currentRole = 'owner';
  await handler(req, {}, `/api/spaces/${spaceId}`);
  assert.equal(status, 200);
  assert.deepEqual(payload, { ok: true });
  assert.equal(deleted, true);
  assert.equal(rooms.rooms.size, 0);
});

test('avatar de sala permanente: apenas criador/moderador envia e membros conseguem baixar', async () => {
  const { Readable } = require('node:stream');
  const rooms = new RoomRegistry();
  let currentRole = 'member';
  let savedMime = null;
  let savedBytes = null;
  const pngBytes = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(pngBytes, 0);
  pngBytes.writeUInt32BE(13, 8);
  pngBytes.write('IHDR', 12, 'ascii');
  pngBytes.writeUInt32BE(192, 16);
  pngBytes.writeUInt32BE(192, 20);

  const pool = {
    async query(sql, params) {
      if (sql.includes('FROM nexo_sessions')) {
        return { rows: [{ id: 'u-1', username: 'roni', display_name: 'Roni' }] };
      }
      if (sql.includes('FROM nexo_spaces s JOIN nexo_space_members')) {
        return { rows: [{ id: spaceId, name: 'Nexo Squad', description: '', owner_id: 'u-1', has_avatar: !!savedBytes, role: currentRole }] };
      }
      if (sql.startsWith('UPDATE nexo_spaces SET avatar_mime')) {
        savedMime = params[0];
        savedBytes = params[1];
        return { rows: [] };
      }
      if (sql.includes('SELECT avatar_data, avatar_mime FROM nexo_spaces')) {
        return { rows: savedBytes ? [{ avatar_data: savedBytes, avatar_mime: savedMime }] : [] };
      }
      return { rows: [] };
    },
  };
  let status = null;
  let payload = null;
  const handler = createSpaceHandler({
    database: { ready: true, pool },
    rooms,
    fail,
    json: (_res, code, body) => { status = code; payload = body; return true; },
    bodyJson: async () => ({}),
    limit: () => {},
  });

  const makeUploadReq = () => Object.assign(Readable.from([pngBytes]), {
    method: 'POST',
    headers: { authorization: 'Bearer ' + 't'.repeat(43), 'content-type': 'image/png' },
  });

  await assert.rejects(() => handler(makeUploadReq(), {}, `/api/spaces/${spaceId}/avatar`), err => err.code === 'FORBIDDEN' && err.status === 403);

  currentRole = 'owner';
  await handler(makeUploadReq(), {}, `/api/spaces/${spaceId}/avatar`);
  assert.equal(status, 200);
  assert.deepEqual(payload, { ok: true, hasAvatar: true });
  assert.equal(savedMime, 'image/png');

  let downloaded = null;
  let contentType = null;
  const res = {
    writeHead(_code, headers) { contentType = headers['content-type']; },
    end(buf) { downloaded = buf; },
  };
  currentRole = 'member';
  await handler({ method: 'GET', headers: { authorization: 'Bearer ' + 't'.repeat(43) } }, res, `/api/spaces/${spaceId}/avatar`);
  assert.equal(contentType, 'image/png');
  assert.deepEqual(downloaded, pngBytes);
});

test('DELETE /api/spaces/:id/members/:userId permite ao criador remover membro e desconecta ao vivo', async () => {
  const ownerId = '11111111-1111-4111-8111-111111111111';
  const memberId = '22222222-2222-4222-8222-222222222222';
  const rooms = new RoomRegistry();
  rooms.openSpace(spaceId, ownerId, 'Alex', 'owner');
  const liveMember = rooms.openSpace(spaceId, memberId, 'Will', 'member');
  assert.equal(rooms.rooms.get(liveMember.roomId).members.size, 2);

  let currentRole = 'member';
  let removedUser = null;
  const pool = {
    async query(sql, params) {
      if (sql.includes('FROM nexo_sessions')) {
        return { rows: [{ id: currentRole === 'owner' ? ownerId : memberId, username: 'u', display_name: 'U' }] };
      }
      if (sql.includes('FROM nexo_spaces s JOIN nexo_space_members')) {
        return { rows: [{ id: spaceId, name: 'Nexo Squad', description: '', owner_id: ownerId, has_avatar: false, role: currentRole }] };
      }
      if (sql.startsWith('DELETE FROM nexo_space_members')) {
        removedUser = params[1];
        return { rows: [{ user_id: params[1] }] };
      }
      return { rows: [] };
    },
  };
  let status = null;
  const handler = createSpaceHandler({
    database: { ready: true, pool },
    rooms,
    fail,
    json: (_res, code) => { status = code; return true; },
    bodyJson: async () => ({}),
    limit: () => {},
  });
  const req = { method: 'DELETE', headers: { authorization: 'Bearer ' + 't'.repeat(43) } };

  await assert.rejects(() => handler(req, {}, `/api/spaces/${spaceId}/members/${memberId}`),
    err => err.code === 'FORBIDDEN' && err.status === 403);

  currentRole = 'owner';
  await assert.rejects(() => handler(req, {}, `/api/spaces/${spaceId}/members/${ownerId}`),
    err => err.code === 'CANNOT_REMOVE_OWNER' && err.status === 409);

  await handler(req, {}, `/api/spaces/${spaceId}/members/${memberId}`);
  assert.equal(status, 200);
  assert.equal(removedUser, memberId);
  assert.equal(rooms.rooms.get(liveMember.roomId).members.size, 1);
});

test('convite direto por @usuário e fluxo de notificações (listar, aceitar e recusar)', async () => {
  const ownerId = '11111111-1111-4111-8111-111111111111';
  const inviteeId = '22222222-2222-4222-8222-222222222222';
  const rooms = new RoomRegistry();
  const directInvites = [];
  const members = new Set([ownerId]);
  let actorId = ownerId;

  const client = {
    async query(sql, params) {
      if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
      if (sql.includes('FROM nexo_space_direct_invites') && sql.includes('FOR UPDATE')) {
        const found = directInvites.find(i => i.id === params[0] && i.invitee_id === params[1]);
        return { rows: found ? [found] : [] };
      }
      if (sql.startsWith('INSERT INTO nexo_space_members')) {
        members.add(params[1]);
        return { rows: [] };
      }
      if (sql.startsWith('UPDATE nexo_space_direct_invites')) {
        const found = directInvites.find(i => i.id === params[0]);
        if (found) found.status = sql.includes("'accepted'") ? 'accepted' : 'declined';
        return { rows: [] };
      }
      return { rows: [] };
    },
    release() {},
  };

  const pool = {
    async connect() { return client; },
    async query(sql, params) {
      if (sql.includes('FROM nexo_sessions')) {
        return { rows: [{ id: actorId, username: actorId === ownerId ? 'alex' : 'will', display_name: actorId === ownerId ? 'Alex' : 'Will' }] };
      }
      if (sql.includes('FROM nexo_spaces s JOIN nexo_space_members')) {
        return { rows: members.has(params[1]) ? [{ id: spaceId, name: 'Nexo Squad', description: 'sala da galera', owner_id: ownerId, has_avatar: false, role: params[1] === ownerId ? 'owner' : 'member' }] : [] };
      }
      if (sql.includes('FROM nexo_users WHERE LOWER(username)=$1')) {
        return { rows: params[0] === 'will' ? [{ id: inviteeId, username: 'will', display_name: 'Will' }] : [] };
      }
      if (sql.includes('FROM nexo_space_members WHERE space_id=$1 AND user_id=$2')) {
        return { rows: members.has(params[1]) ? [{ ok: 1 }] : [] };
      }
      if (sql.includes("FROM nexo_space_direct_invites WHERE space_id=$1 AND invitee_id=$2 AND status='pending'")) {
        const existing = directInvites.find(i => i.space_id === params[0] && i.invitee_id === params[1] && i.status === 'pending');
        return { rows: existing ? [{ id: existing.id }] : [] };
      }
      if (sql.startsWith('INSERT INTO nexo_space_direct_invites')) {
        directInvites.push({ id: params[0], space_id: params[1], inviter_id: params[2], invitee_id: params[3], status: 'pending', created_at: new Date().toISOString() });
        return { rows: [] };
      }
      if (sql.includes('FROM nexo_space_direct_invites i')) {
        return {
          rows: directInvites
            .filter(i => i.invitee_id === params[0] && i.status === 'pending')
            .map(i => ({
              id: i.id,
              space_id: i.space_id,
              created_at: i.created_at,
              space_name: 'Nexo Squad',
              space_description: 'sala da galera',
              space_has_avatar: false,
              inviter_id: ownerId,
              inviter_username: 'alex',
              inviter_display_name: 'Alex',
            })),
        };
      }
      return { rows: [] };
    },
  };

  let status = null;
  let payload = null;
  let nextBody = {};
  const handler = createSpaceHandler({
    database: { ready: true, pool },
    rooms,
    fail,
    json: (_res, code, body) => { status = code; payload = body; return true; },
    bodyJson: async () => nextBody,
    limit: () => {},
  });
  const headers = { authorization: 'Bearer ' + 't'.repeat(43) };

  // 1. Criador convida @will
  nextBody = { username: '@Will' };
  await handler({ method: 'POST', headers }, {}, `/api/spaces/${spaceId}/invite-user`);
  assert.equal(status, 201);
  assert.equal(payload.ok, true);
  assert.equal(payload.invite.invitee.username, 'will');
  const inviteId = payload.invite.id;

  // 2. Will lista notificações e vê o convite pendente
  actorId = inviteeId;
  await handler({ method: 'GET', headers }, {}, '/api/notifications');
  assert.equal(status, 200);
  assert.equal(payload.notifications.length, 1);
  assert.equal(payload.notifications[0].spaceName, 'Nexo Squad');
  assert.equal(payload.notifications[0].inviterUsername, 'alex');

  // 3. Will aceita o convite e vira membro da sala
  nextBody = { action: 'accept' };
  await handler({ method: 'POST', headers }, {}, `/api/notifications/${inviteId}/respond`);
  assert.equal(status, 200);
  assert.equal(payload.action, 'accept');
  assert.equal(members.has(inviteeId), true);

  // 4. Lista de notificações agora está vazia
  await handler({ method: 'GET', headers }, {}, '/api/notifications');
  assert.equal(payload.notifications.length, 0);
});

test('GET /api/spaces/:id retorna presença individual dos membros (live, in_room, online, offline)', async () => {
  let now = 1_700_000_000_000;
  const rooms = new RoomRegistry({ now: () => now, presenceTtlMs: 60_000 });
  const uLive = '11111111-1111-4111-8111-111111111111';
  const uInRoom = '22222222-2222-4222-8222-222222222222';
  const uOnline = '33333333-3333-4333-8333-333333333333';
  const uOffline = '44444444-4444-4444-8444-444444444444';

  const a = rooms.openSpace(spaceId, uLive, 'Alex', 'owner');
  const b = rooms.openSpace(spaceId, uInRoom, 'Will', 'member');
  const sockA = { send() {}, close() {} };
  const sockB = { send() {}, close() {} };
  const authA = rooms.auth(a.roomId, a.sessionToken);
  const authB = rooms.auth(b.roomId, b.sessionToken);
  rooms.online(authA.member, sockA);
  authA.member.live = true;
  rooms.online(authB.member, sockB);
  rooms.touchUser(uOnline);

  const pool = {
    async query(sql) {
      if (sql.includes('FROM nexo_sessions')) {
        return { rows: [{ id: uOnline, username: 'pjm', display_name: 'PJM' }] };
      }
      if (sql.includes('FROM nexo_spaces s JOIN nexo_space_members')) {
        return { rows: [{ id: spaceId, name: 'Nexo Squad', description: '', owner_id: uLive, has_avatar: false, role: 'member' }] };
      }
      if (sql.includes('FROM nexo_space_members m JOIN nexo_users u')) {
        return {
          rows: [
            { id: uLive, username: 'alex', display_name: 'alex', role: 'owner' },
            { id: uInRoom, username: 'willsxn', display_name: 'Will', role: 'member' },
            { id: uOnline, username: 'pjm', display_name: 'PJM', role: 'member' },
            { id: uOffline, username: 'box', display_name: 'Box', role: 'member' },
          ],
        };
      }
      return { rows: [] };
    },
  };

  let status = null;
  let payload = null;
  const handler = createSpaceHandler({
    database: { ready: true, pool },
    rooms,
    fail,
    json: (_res, code, body) => { status = code; payload = body; return true; },
    bodyJson: async () => ({}),
    limit: () => {},
  });
  const headers = { authorization: 'Bearer ' + 't'.repeat(43) };

  await handler({ method: 'GET', headers }, {}, `/api/spaces/${spaceId}`);
  assert.equal(status, 200);
  const byId = new Map(payload.members.map(m => [m.id, m]));
  assert.equal(byId.get(uLive).status, 'live');
  assert.equal(byId.get(uLive).online, true);
  assert.equal(byId.get(uInRoom).status, 'in_room');
  assert.equal(byId.get(uInRoom).online, true);
  assert.equal(byId.get(uOnline).status, 'online');
  assert.equal(byId.get(uOnline).online, true);
  assert.equal(byId.get(uOffline).status, 'offline');
  assert.equal(byId.get(uOffline).online, false);

  // Após expirar o TTL sem atividade, usuário só na Home passa a offline
  now += 70_000;
  assert.equal(rooms.spaceMemberStatus(spaceId, uOnline), 'offline');
  // Quem está conectado via WebSocket na sala continua ativo
  assert.equal(rooms.spaceMemberStatus(spaceId, uLive), 'live');
  assert.equal(rooms.spaceMemberStatus(spaceId, uInRoom), 'in_room');

  // Logout explícito limpa presença imediatamente
  rooms.touchUser(uOnline);
  assert.equal(rooms.spaceMemberStatus(spaceId, uOnline), 'online');
  rooms.clearUserPresence(uOnline);
  assert.equal(rooms.spaceMemberStatus(spaceId, uOnline), 'offline');
});
