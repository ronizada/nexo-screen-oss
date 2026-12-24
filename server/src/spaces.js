'use strict';

const { randomBytes, randomUUID } = require('node:crypto');
const { digest, sessionUser, readImage } = require('./accounts');

function validateSpace(input, fail) {
  const name = String(input.name || '').trim().replace(/\s+/g, ' ');
  const description = String(input.description || '').trim();
  if (name.length < 2 || name.length > 60 || /[<>\u0000-\u001f\u007f]/.test(name) ||
      description.length > 300 || /[\u0000-\u001f\u007f]/.test(description))
    throw fail('INVALID_SPACE', 'Nome ou descrição inválidos.', 400);
  return { name, description };
}

function createSpaceHandler({ database, rooms, fail, json, bodyJson, limit }) {
  return async function spacesHandler(req, res, route) {
    const isSpaces = route.startsWith('/api/spaces');
    const isNotifications = route.startsWith('/api/notifications');
    if (!isSpaces && !isNotifications) return false;
    if (!database?.ready) throw fail('DB_UNAVAILABLE', 'Salas permanentes indisponíveis.', 503);
    const pool = database.pool;
    const user = await sessionUser(pool, req, fail);
    rooms?.touchUser?.(user.id);
    if (req.method !== 'GET') limit(req);

    if (route === '/api/notifications' && req.method === 'GET') {
      const { rows } = await pool.query(`SELECT i.id, i.space_id, i.created_at,
        s.name AS space_name, s.description AS space_description,
        (s.avatar_mime IS NOT NULL) AS space_has_avatar,
        u.id AS inviter_id, u.username AS inviter_username, u.display_name AS inviter_display_name
        FROM nexo_space_direct_invites i
        JOIN nexo_spaces s ON s.id = i.space_id
        JOIN nexo_users u ON u.id = i.inviter_id
        WHERE i.invitee_id = $1 AND i.status = 'pending'
        ORDER BY i.created_at DESC LIMIT 50`, [user.id]);
      const notifications = rows.map(row => ({
        id: row.id,
        type: 'space_invite',
        spaceId: row.space_id,
        spaceName: row.space_name,
        spaceDescription: row.space_description || '',
        spaceHasAvatar: Boolean(row.space_has_avatar),
        inviterId: row.inviter_id,
        inviterUsername: row.inviter_username,
        inviterDisplayName: row.inviter_display_name,
        createdAt: row.created_at,
      }));
      return json(res, 200, { notifications });
    }

    const notifRespondMatch = /^\/api\/notifications\/([a-f0-9-]{36})\/respond$/i.exec(route);
    if (notifRespondMatch && req.method === 'POST') {
      const inviteId = notifRespondMatch[1];
      const input = await bodyJson(req);
      const action = String(input.action || '').trim().toLowerCase();
      if (action !== 'accept' && action !== 'decline')
        throw fail('INVALID_ACTION', 'Ação de convite inválida.', 400);
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const { rows } = await client.query(`SELECT id, space_id, status
          FROM nexo_space_direct_invites
          WHERE id=$1 AND invitee_id=$2 FOR UPDATE`, [inviteId, user.id]);
        if (!rows.length) throw fail('NOTIFICATION_NOT_FOUND', 'Convite não encontrado.', 404);
        if (rows[0].status !== 'pending')
          throw fail('ALREADY_RESPONDED', 'Este convite já foi respondido.', 409);
        const spaceId = rows[0].space_id;
        if (action === 'accept') {
          await client.query(`INSERT INTO nexo_space_members (space_id, user_id, role)
            VALUES ($1,$2,'member') ON CONFLICT (space_id, user_id) DO NOTHING`, [spaceId, user.id]);
          await client.query(`UPDATE nexo_space_direct_invites
            SET status='accepted', responded_at=NOW() WHERE id=$1`, [inviteId]);
        } else {
          await client.query(`UPDATE nexo_space_direct_invites
            SET status='declined', responded_at=NOW() WHERE id=$1`, [inviteId]);
        }
        await client.query('COMMIT');
        return json(res, 200, { ok: true, action, spaceId });
      } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; }
      finally { client.release(); }
    }
    if (isNotifications) throw fail('NOT_FOUND', 'Rota não encontrada.', 404);

    if (route === '/api/spaces' && req.method === 'GET') {
      const { rows } = await pool.query(`SELECT s.id, s.name, s.description, s.owner_id,
        (s.avatar_mime IS NOT NULL) AS has_avatar,
        m.role, s.created_at, (SELECT COUNT(*)::int FROM nexo_space_members
          WHERE space_id=s.id) AS member_count
        FROM nexo_spaces s JOIN nexo_space_members m ON m.space_id=s.id
        WHERE m.user_id=$1 ORDER BY m.joined_at DESC`, [user.id]);
      const spaces = rows.map(row => {
        const presence = rooms?.spacePresence ? rooms.spacePresence(row.id) : { onlineCount: 0, liveCount: 0 };
        return { ...row, has_avatar: Boolean(row.has_avatar), online_count: presence.onlineCount, live_count: presence.liveCount };
      });
      return json(res, 200, { spaces });
    }

    if (route === '/api/spaces' && req.method === 'POST') {
      const input = validateSpace(await bodyJson(req), fail);
      const id = randomUUID();
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(`INSERT INTO nexo_spaces (id, name, description, owner_id)
          VALUES ($1,$2,$3,$4)`, [id, input.name, input.description, user.id]);
        await client.query(`INSERT INTO nexo_space_members (space_id, user_id, role)
          VALUES ($1,$2,'owner')`, [id, user.id]);
        await client.query('COMMIT');
        return json(res, 201, { space: { id, ...input, ownerId: user.id, role: 'owner' } });
      } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; }
      finally { client.release(); }
    }

    if (route === '/api/spaces/join' && req.method === 'POST') {
      const input = await bodyJson(req);
      const inviteToken = String(input.inviteToken || '');
      if (!/^[A-Za-z0-9_-]{40,80}$/.test(inviteToken))
        throw fail('INVALID_INVITE', 'Convite inválido ou revogado.', 404);
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const { rows } = await client.query(`SELECT space_id FROM nexo_space_invites
          WHERE token_hash=$1 AND revoked_at IS NULL
          AND (expires_at IS NULL OR expires_at > NOW()) FOR UPDATE`, [digest(inviteToken)]);
        if (!rows.length) throw fail('INVALID_INVITE', 'Convite inválido ou revogado.', 404);
        await client.query(`INSERT INTO nexo_space_members (space_id, user_id, role)
          VALUES ($1,$2,'member') ON CONFLICT (space_id, user_id) DO NOTHING`,
        [rows[0].space_id, user.id]);
        await client.query('COMMIT');
        return json(res, 200, { ok: true, spaceId: rows[0].space_id });
      } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; }
      finally { client.release(); }
    }

    const match = /^\/api\/spaces\/([a-f0-9-]{36})(?:\/(invite|invite-user|connect|leave|avatar|members)(?:\/([a-f0-9-]{36}))?)?$/i.exec(route);
    if (!match) throw fail('NOT_FOUND', 'Rota não encontrada.', 404);
    const [, spaceId, operation, targetUserId] = match;
    if (targetUserId && operation !== 'members') throw fail('NOT_FOUND', 'Rota não encontrada.', 404);
    const { rows } = await pool.query(`SELECT s.id, s.name, s.description, s.owner_id,
      (s.avatar_mime IS NOT NULL) AS has_avatar,
      m.role FROM nexo_spaces s JOIN nexo_space_members m ON m.space_id=s.id
      WHERE s.id=$1 AND m.user_id=$2`, [spaceId, user.id]);
    const space = rows[0];
    if (!space) throw fail('NOT_MEMBER', 'Sala não encontrada ou acesso não autorizado.', 404);

    if (operation === 'invite-user' && req.method === 'POST') {
      if (space.role !== 'owner' && space.role !== 'moderator')
        throw fail('FORBIDDEN', 'Sem permissão para convidar usuários.', 403);
      const input = await bodyJson(req);
      const cleanHandle = String(input.username || '').trim().replace(/^@+/, '').toLowerCase();
      if (!/^[a-z0-9_]{3,24}$/.test(cleanHandle))
        throw fail('INVALID_USERNAME', 'Informe um @usuário válido (3 a 24 caracteres).', 400);
      const found = await pool.query(
        `SELECT id, username, display_name FROM nexo_users WHERE LOWER(username)=$1`, [cleanHandle]);
      const invitee = found.rows[0];
      if (!invitee)
        throw fail('USER_NOT_FOUND', `Usuário @${cleanHandle} não encontrado.`, 404);
      if (invitee.id === user.id)
        throw fail('CANNOT_INVITE_SELF', 'Você já é membro desta sala.', 400);
      const existingMember = await pool.query(
        `SELECT 1 FROM nexo_space_members WHERE space_id=$1 AND user_id=$2`, [spaceId, invitee.id]);
      if (existingMember.rows.length)
        throw fail('ALREADY_MEMBER', `@${invitee.username} já faz parte desta sala.`, 409);
      const pending = await pool.query(
        `SELECT id FROM nexo_space_direct_invites WHERE space_id=$1 AND invitee_id=$2 AND status='pending'`,
        [spaceId, invitee.id]);
      if (pending.rows.length) {
        return json(res, 200, {
          ok: true,
          alreadyPending: true,
          invitee: { id: invitee.id, username: invitee.username, displayName: invitee.display_name },
        });
      }
      const inviteId = randomUUID();
      await pool.query(
        `INSERT INTO nexo_space_direct_invites (id, space_id, inviter_id, invitee_id, status)
         VALUES ($1,$2,$3,$4,'pending')`,
        [inviteId, spaceId, user.id, invitee.id]);
      return json(res, 201, {
        ok: true,
        alreadyPending: false,
        invite: {
          id: inviteId,
          spaceId,
          invitee: { id: invitee.id, username: invitee.username, displayName: invitee.display_name },
        },
      });
    }

    if (operation === 'members' && targetUserId && req.method === 'DELETE') {
      if (space.role !== 'owner')
        throw fail('FORBIDDEN', 'Apenas o criador pode remover membros da sala.', 403);
      if (targetUserId === space.owner_id)
        throw fail('CANNOT_REMOVE_OWNER', 'O criador não pode ser removido da sala.', 409);
      const removed = await pool.query(
        `DELETE FROM nexo_space_members WHERE space_id=$1 AND user_id=$2 RETURNING user_id`,
        [spaceId, targetUserId]);
      if (!removed.rows.length)
        throw fail('MEMBER_NOT_FOUND', 'Membro não encontrado nesta sala.', 404);
      const runtimeId = 'r_sp_' + spaceId.replace(/-/g, '');
      const runtime = rooms.rooms.get(runtimeId);
      if (runtime) for (const member of [...runtime.members.values()])
        if (member.userId === targetUserId) rooms.remove(runtime, member.id, 'KICKED');
      return json(res, 200, { ok: true });
    }

    if (operation === 'avatar' && req.method === 'GET') {
      const avatar = await pool.query(`SELECT avatar_data, avatar_mime FROM nexo_spaces WHERE id=$1`, [spaceId]);
      if (!avatar.rows[0]?.avatar_data) throw fail('NOT_FOUND', 'Foto da sala não encontrada.', 404);
      res.writeHead(200, {
        'content-type': avatar.rows[0].avatar_mime,
        'content-length': avatar.rows[0].avatar_data.length,
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        'access-control-allow-origin': '*',
      });
      res.end(avatar.rows[0].avatar_data);
      return;
    }

    if (operation === 'avatar' && req.method === 'POST') {
      if (space.role !== 'owner' && space.role !== 'moderator')
        throw fail('FORBIDDEN', 'Sem permissão para alterar a foto da sala.', 403);
      const { data, mime } = await readImage(req, fail);
      await pool.query(`UPDATE nexo_spaces SET avatar_mime=$1, avatar_data=$2, updated_at=NOW()
        WHERE id=$3`, [mime, data, spaceId]);
      return json(res, 200, { ok: true, hasAvatar: true });
    }

    if (!operation && req.method === 'GET') {
      const members = await pool.query(`SELECT u.id, u.username, u.display_name, u.bio,
        u.custom_status, u.accent_color, u.profile_bg_primary, u.profile_bg_secondary,
        (u.avatar_mime IS NOT NULL) AS has_avatar,
        (u.banner_mime IS NOT NULL) AS has_banner, u.created_at, u.updated_at, m.role
        FROM nexo_space_members m JOIN nexo_users u ON u.id=m.user_id
        WHERE m.space_id=$1 ORDER BY m.joined_at ASC`, [spaceId]);
      const enriched = members.rows.map(member => {
        const status = rooms?.spaceMemberStatus ? rooms.spaceMemberStatus(spaceId, member.id) : 'offline';
        return {
          ...member,
          bio: member.bio || '',
          custom_status: member.custom_status || '',
          accent_color: member.accent_color || '#8093ff',
          profile_bg_primary: member.profile_bg_primary || '',
          profile_bg_secondary: member.profile_bg_secondary || '',
          updated_at: member.updated_at || member.created_at || null,
          has_avatar: Boolean(member.has_avatar),
          has_banner: Boolean(member.has_banner),
          status,
          online: status !== 'offline',
        };
      });
      return json(res, 200, { space, members: enriched });
    }

    if (!operation && req.method === 'PATCH') {
      if (space.role !== 'owner' && space.role !== 'moderator')
        throw fail('FORBIDDEN', 'Sem permissão para editar a sala.', 403);
      const input = validateSpace(await bodyJson(req), fail);
      await pool.query(`UPDATE nexo_spaces SET name=$1, description=$2, updated_at=NOW()
        WHERE id=$3`, [input.name, input.description, spaceId]);
      return json(res, 200, { ok: true });
    }

    if (!operation && req.method === 'DELETE') {
      if (space.role !== 'owner')
        throw fail('FORBIDDEN', 'Apenas o criador pode excluir esta sala.', 403);
      await pool.query(`DELETE FROM nexo_spaces WHERE id=$1 AND owner_id=$2`, [spaceId, user.id]);
      const runtimeId = 'r_sp_' + spaceId.replace(/-/g, '');
      const runtime = rooms.rooms.get(runtimeId);
      if (runtime) rooms.close(runtime, 'ROOM_CLOSED');
      return json(res, 200, { ok: true });
    }

    if (operation === 'invite' && req.method === 'POST') {
      if (space.role !== 'owner' && space.role !== 'moderator')
        throw fail('FORBIDDEN', 'Sem permissão para criar convites.', 403);
      const token = randomBytes(32).toString('base64url');
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(`UPDATE nexo_space_invites SET revoked_at=NOW()
          WHERE space_id=$1 AND revoked_at IS NULL`, [spaceId]);
        await client.query(`INSERT INTO nexo_space_invites
          (id, space_id, token_hash, created_by) VALUES ($1,$2,$3,$4)`,
        [randomUUID(), spaceId, digest(token), user.id]);
        await client.query('COMMIT');
        return json(res, 201, { inviteToken: token });
      } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; }
      finally { client.release(); }
    }

    if (operation === 'connect' && req.method === 'POST') {
      // Verificou associação no banco antes de liberar acesso à sinalização WS.
      return json(res, 200, rooms.openSpace(spaceId, user.id,
        user.display_name.slice(0, 32), space.role));
    }

    if (operation === 'leave' && req.method === 'POST') {
      if (space.role === 'owner') throw fail('OWNER_CANNOT_LEAVE',
        'Transfira a propriedade antes de sair da sala.', 409);
      await pool.query(`DELETE FROM nexo_space_members WHERE space_id=$1 AND user_id=$2`,
        [spaceId, user.id]);
      const runtimeId = 'r_sp_' + spaceId.replace(/-/g, '');
      const runtime = rooms.rooms.get(runtimeId);
      if (runtime) for (const member of [...runtime.members.values()])
        if (member.userId === user.id) rooms.remove(runtime, member.id);
      return json(res, 200, { ok: true });
    }

    throw fail('METHOD', 'Método não permitido.', 405);
  };
}

module.exports = { createSpaceHandler, validateSpace };
