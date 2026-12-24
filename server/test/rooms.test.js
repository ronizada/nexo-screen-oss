'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { RoomRegistry } = require('../src/rooms');

test('sala 1 transmissor + 9 espectadores, nunca 11', () => {
  const rooms = new RoomRegistry();
  const host = rooms.create('Roni');
  for (let i = 0; i < 9; i++) rooms.join(host.inviteCode, `Viewer ${i}`);
  assert.equal(rooms.rooms.get(host.roomId).members.size, 10);
  assert.throws(() => rooms.join(host.inviteCode, 'Décimo'), { code: 'ROOM_FULL' });
});
test('convite inválido e revogado', () => {
  const rooms = new RoomRegistry();
  const host = rooms.create('Roni');
  assert.throws(() => rooms.join('nada', 'Viewer'), { code: 'INVALID_INVITE' });
  rooms.close(rooms.rooms.get(host.roomId));
  assert.throws(() => rooms.join(host.inviteCode, 'Viewer'), { code: 'INVALID_INVITE' });
});
test('remoção revoga sessão e libera vaga', () => {
  const rooms = new RoomRegistry();
  const host = rooms.create('Roni');
  const viewer = rooms.join(host.inviteCode, 'Antonio');
  const room = rooms.rooms.get(host.roomId);
  assert.ok(rooms.auth(host.roomId, viewer.sessionToken));
  rooms.remove(room, viewer.participantId);
  assert.equal(rooms.auth(host.roomId, viewer.sessionToken), null);
  assert.equal(room.members.size, 1);
});
test('reserva sem conexão expira e entra outro', () => {
  let clock = 1000;
  const rooms = new RoomRegistry({ now: () => clock });
  const host = rooms.create('Roni');
  rooms.join(host.inviteCode, 'Ana');
  clock += 26000;
  rooms.prune(rooms.rooms.get(host.roomId));
  assert.equal(rooms.rooms.get(host.roomId).members.size, 1);
});
test('nicknames inválidos são rejeitados', () => {
  const rooms = new RoomRegistry();
  assert.throws(() => rooms.create('x'), { code: 'INVALID_NAME' });
  assert.throws(() => rooms.create('<script>'), { code: 'INVALID_NAME' });
});
test('convites são códigos de quatro dígitos e não colidem', () => {
  const rooms = new RoomRegistry();
  const codes = Array.from({ length: 100 }, () => rooms.create('Roni').inviteCode);
  assert.equal(new Set(codes).size, codes.length);
  assert.ok(codes.every(code => /^\d{4}$/.test(code)));
  assert.throws(() => rooms.join('11111', 'Ana'), { code: 'INVALID_INVITE' });
});
