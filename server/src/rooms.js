'use strict';

const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const random = (n = 20) => crypto.randomBytes(n).toString('base64url');
const hash = value => crypto.createHash('sha256').update(String(value)).digest('hex');
const fail = (code, message, status = 400) => Object.assign(new Error(message), { code, status });

function cleanName(value) {
  const name = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
  if (name.length < 2 || name.length > 32 || /[<>\u0000-\u001f\u007f]/.test(name)) {
    throw fail('INVALID_NAME', 'Apelido deve ter de 2 a 32 caracteres.');
  }
  return name;
}

class RoomRegistry extends EventEmitter {
  constructor({ now = () => Date.now(), max = 10, graceMs = 30000, presenceTtlMs = 65000 } = {}) {
    super();
    this.now = now;
    this.max = max;
    this.graceMs = graceMs;
    this.presenceTtlMs = presenceTtlMs;
    this.rooms = new Map();
    this.invites = new Map();
    this.tokens = new Map();
    this.userLastSeen = new Map();
  }
  touchUser(userId) {
    if (!userId) return;
    this.userLastSeen.set(String(userId), this.now());
  }
  clearUserPresence(userId) {
    if (!userId) return;
    this.userLastSeen.delete(String(userId));
  }
  broadcastGlobal(message) {
    const payload = JSON.stringify(message);
    for (const room of this.rooms.values()) {
      for (const member of room.members.values()) {
        if (!member.socket || member.socket.readyState !== 1) continue;
        try { member.socket.send(payload); } catch (_) { /* ok */ }
      }
    }
  }
  disconnectUser(userId, reason = 'ADMIN_ACTION') {
    if (!userId) return;
    const key = String(userId);
    for (const room of [...this.rooms.values()]) {
      for (const member of [...room.members.values()]) {
        if (member.userId === key) this.remove(room, member.id, reason);
      }
    }
    this.clearUserPresence(key);
  }
  broadcastProfileUpdated(userId, updatedAt = new Date().toISOString()) {
    if (!userId) return;
    const key = String(userId);
    const payload = JSON.stringify({ type: 'profile-updated', userId: key, updatedAt });
    for (const room of this.rooms.values()) {
      let hasUser = false;
      for (const member of room.members.values()) {
        if (member.userId === key && member.socket) { hasUser = true; break; }
      }
      if (!hasUser) continue;
      for (const member of room.members.values()) {
        if (!member.socket || member.socket.readyState !== 1) continue;
        try { member.socket.send(payload); } catch (_) { /* ok */ }
      }
    }
  }
  isUserOnline(userId) {
    if (!userId) return false;
    const key = String(userId);
    for (const room of this.rooms.values()) {
      for (const member of room.members.values()) {
        if (member.userId === key && member.socket) return true;
      }
    }
    const seenAt = this.userLastSeen.get(key);
    return seenAt !== undefined && (this.now() - seenAt) <= this.presenceTtlMs;
  }
  spaceMemberStatus(spaceId, userId) {
    if (!userId) return 'offline';
    const key = String(userId);
    if (/^[a-f0-9-]{36}$/i.test(String(spaceId || ''))) {
      const room = this.rooms.get('r_sp_' + spaceId.replace(/-/g, ''));
      if (room) {
        this.prune(room);
        for (const member of room.members.values()) {
          if (member.userId === key && member.socket) {
            return member.live ? 'live' : 'in_room';
          }
        }
      }
    }
    return this.isUserOnline(key) ? 'online' : 'offline';
  }
  userGlobalStatus(userId) {
    if (!userId) return 'offline';
    const key = String(userId);
    let inRoom = false;
    for (const room of this.rooms.values()) {
      for (const member of room.members.values()) {
        if (member.userId === key && member.socket) {
          if (member.live) return 'live';
          inRoom = true;
        }
      }
    }
    if (inRoom) return 'in_room';
    return this.isUserOnline(key) ? 'online' : 'offline';
  }
  member(name, role, roomId) {
    return { id: 'p_' + random(9), name: cleanName(name), role, roomId,
      token: random(32), socket: null, joined: this.now(), offlineAt: null, live: false };
  }
  create(name) {
    const id = 'r_' + random(9);
    if (this.invites.size >= 10000) throw fail('CAPACITY', 'Não há códigos livres no momento.', 503);
    let invite;
    do { invite = String(crypto.randomInt(10000)).padStart(4, '0'); }
    while (this.invites.has(hash(invite)));
    const host = this.member(name, 'host', id);
    const room = { id, invite, created: this.now(), members: new Map([[host.id, host]]), hostId: host.id };
    this.rooms.set(id, room);
    this.invites.set(hash(invite), id);
    this.tokens.set(hash(host.token), host);
    return this.response(room, host, true);
  }
  response(room, member, includeInvite = false) {
    return { roomId: room.id, participantId: member.id, role: member.role,
      sessionToken: member.token, maxParticipants: this.max,
      ...(includeInvite ? { inviteCode: room.invite } : {}) };
  }
  join(invite, name) {
    const code = String(invite || '').trim();
    if (!/^\d{4}$/.test(code)) throw fail('INVALID_INVITE', 'Código inválido ou expirado.', 404);
    const id = this.invites.get(hash(code));
    const room = id && this.rooms.get(id);
    if (!room || this.now() - room.created >= 8 * 3600_000) throw fail('INVALID_INVITE', 'Convite inválido ou expirado.', 404);
    this.prune(room);
    if (room.members.size >= this.max) throw fail('ROOM_FULL', 'Sala cheia (10/10).', 409);
    const member = this.member(name, 'viewer', room.id);
    room.members.set(member.id, member);
    this.tokens.set(hash(member.token), member);
    return this.response(room, member, true);
  }
  // Uma sala permanente tem identidade salva no PostgreSQL, mas sua sessão
  // WebRTC existe apenas na memória, enquanto há participantes conectados.
  openSpace(spaceId, userId, name, role) {
    if (!/^[a-f0-9-]{36}$/i.test(spaceId) || !userId) throw fail('INVALID_SPACE', 'Sala inválida.', 400);
    const id = 'r_sp_' + spaceId.replace(/-/g, '');
    let room = this.rooms.get(id);
    if (!room) {
      room = { id, invite: null, created: this.now(), members: new Map(),
        hostId: null, persistent: true };
      this.rooms.set(id, room);
    }
    this.prune(room);
    const old = [...room.members.values()].find(m => m.userId === userId);
    if (old) this.remove(room, old.id, 'REPLACED');
    if (room.members.size >= this.max) throw fail('ROOM_FULL', 'Sala cheia (10/10).', 409);
    const member = this.member(name, role === 'owner' ? 'host' : 'viewer', id);
    member.userId = userId;
    room.members.set(member.id, member);
    if (role === 'owner') room.hostId = member.id;
    this.tokens.set(hash(member.token), member);
    this.touchUser(userId);
    return this.response(room, member);
  }
  spacePresence(spaceId) {
    if (!/^[a-f0-9-]{36}$/i.test(String(spaceId || ''))) return { onlineCount: 0, liveCount: 0 };
    const room = this.rooms.get('r_sp_' + spaceId.replace(/-/g, ''));
    if (!room) return { onlineCount: 0, liveCount: 0 };
    this.prune(room);
    let onlineCount = 0;
    let liveCount = 0;
    for (const member of room.members.values()) {
      if (!member.socket) continue;
      onlineCount++;
      if (member.live) liveCount++;
    }
    return { onlineCount, liveCount };
  }
  auth(roomId, token) {
    if (typeof token !== 'string' || token.length > 128) return null;
    const member = this.tokens.get(hash(token));
    const room = this.rooms.get(roomId);
    return member && room?.members.get(member.id) === member ? { room, member } : null;
  }
  snapshot(room) {
    return { roomId: room.id, live: [...room.members.values()].some(m => m.live), count: room.members.size,
      maxParticipants: this.max,
      participants: [...room.members.values()].map(m => ({ id: m.id, name: m.name,
        userId: m.userId || null, role: m.role, connected: !!m.socket, live: m.live })) };
  }
  online(member, socket) {
    if (member.socket && member.socket !== socket) member.socket.close(4001, 'Nova conexão');
    member.socket = socket;
    member.offlineAt = null;
    if (member.userId) this.touchUser(member.userId);
  }
  offline(member, socket) {
    if (member.socket !== socket) return false;
    member.socket = null;
    member.offlineAt = this.now();
    if (member.userId) this.touchUser(member.userId);
    return true;
  }
  remove(room, id, reason = 'LEFT') {
    const member = room.members.get(id);
    if (!member) return false;
    if (member.role === 'host' && !room.persistent) { this.close(room, reason); return true; }
    room.members.delete(id);
    if (room.persistent && room.hostId === id) room.hostId = null;
    member.live = false;
    this.tokens.delete(hash(member.token));
    try {
      member.socket?.send(JSON.stringify({ type: 'session-ended', reason }));
      member.socket?.close(4002, reason);
    } catch (_) { /* socket já desconectado */ }
    this.emit('left', room, id);
    return true;
  }
  close(room, reason = 'ROOM_CLOSED') {
    if (!this.rooms.has(room.id)) return;
    this.rooms.delete(room.id);
    if (!room.persistent) this.invites.delete(hash(room.invite));
    for (const member of room.members.values()) {
      this.tokens.delete(hash(member.token));
      try {
        member.socket?.send(JSON.stringify({ type: 'session-ended', reason }));
        member.socket?.close(4002, reason);
      } catch (_) { /* encerrar */ }
    }
    room.members.clear();
    this.emit('closed', room.id);
  }
  prune(room) {
    for (const member of [...room.members.values()]) {
      if ((!room.persistent && member.role === 'host') || member.socket) continue;
      const deadline = (member.offlineAt ?? member.joined) + (member.offlineAt === null ? 25000 : this.graceMs);
      if (this.now() > deadline) this.remove(room, member.id, 'TIMEOUT');
    }
  }
  sweep() {
    for (const room of [...this.rooms.values()]) {
      this.prune(room);
      if (room.persistent) {
        if (!room.members.size) this.rooms.delete(room.id);
        continue;
      }
      const host = room.members.get(room.hostId);
      if (this.now() - room.created > 8 * 3600_000 ||
        (host?.offlineAt !== null && host?.offlineAt !== undefined && this.now() - host.offlineAt > this.graceMs) ||
        (host && !host.socket && host.offlineAt === null && this.now() - host.joined > 25000)) {
        this.close(room, 'ROOM_EXPIRED');
      }
    }
    const maxAge = this.presenceTtlMs * 2;
    for (const [uid, seenAt] of this.userLastSeen) {
      if (this.now() - seenAt > maxAge) this.userLastSeen.delete(uid);
    }
  }
}

module.exports = { RoomRegistry, fail, cleanName };
