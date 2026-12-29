'use strict';

const { randomBytes, randomUUID, createHash, scrypt: scryptCb, timingSafeEqual } = require('node:crypto');
const { promisify } = require('node:util');
const scrypt = promisify(scryptCb);

const QUESTIONS = Object.freeze([
  'favorite_ranger', 'first_videogame', 'childhood_hero', 'favorite_cartoon', 'favorite_character'
]);
const SESSION_DAYS = 30;
const attempts = new Map();

const digest = value => createHash('sha256').update(value).digest('hex');
const normalizedAnswer = value => value.normalize('NFKC').trim().toLocaleLowerCase('pt-BR');

async function hashSecret(secret) {
  const salt = randomBytes(16);
  const derived = await scrypt(secret, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString('hex')}$${derived.toString('hex')}`;
}

async function verifySecret(secret, value) {
  const match = /^scrypt\$([a-f0-9]{32})\$([a-f0-9]{128})$/.exec(value || '');
  if (!match) return false;
  const expected = Buffer.from(match[2], 'hex');
  const actual = await scrypt(secret, Buffer.from(match[1], 'hex'), expected.length,
    { N: 16384, r: 8, p: 1 });
  return timingSafeEqual(actual, expected);
}

function validateRegistration(input, fail) {
  const username = String(input.username || '').trim().replace(/^@+/, '').toLowerCase();
  const email = String(input.email || '').trim().toLowerCase();
  const displayName = String(input.displayName || '').trim();
  const password = input.password;
  const recoveryAnswer = input.recoveryAnswer;
  const question = input.recoveryQuestion;
  if (!/^[a-z0-9_]{3,24}$/.test(username))
    throw fail('INVALID_USERNAME', 'Usuário: 3 a 24 caracteres, letras, números ou _.', 400);
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
    throw fail('INVALID_EMAIL', 'E-mail inválido.', 400);
  if (displayName.length < 2 || displayName.length > 40)
    throw fail('INVALID_NAME', 'Nome deve conter entre 2 e 40 caracteres.', 400);
  validatePassword(password, fail);
  if (!QUESTIONS.includes(question)) throw fail('INVALID_QUESTION', 'Escolha uma pergunta válida.', 400);
  if (typeof recoveryAnswer !== 'string' || normalizedAnswer(recoveryAnswer).length < 2 ||
      normalizedAnswer(recoveryAnswer).length > 100)
    throw fail('INVALID_ANSWER', 'Resposta de recuperação inválida.', 400);
  return { username, email, displayName, password, question,
    recoveryAnswer: normalizedAnswer(recoveryAnswer) };
}

function validatePassword(password, fail) {
  if (typeof password !== 'string' || Array.from(password).length < 8 ||
      Buffer.byteLength(password, 'utf8') > 128)
    throw fail('INVALID_PASSWORD', 'Use uma senha com pelo menos 8 caracteres (máximo de 128 bytes).', 400);
}

function publicUser(row) {
  return { id: row.id, username: row.username, displayName: row.display_name,
    bio: row.bio || '', customStatus: row.custom_status || '', accentColor: row.accent_color || '#8093ff',
    profileBgPrimary: row.profile_bg_primary || '', profileBgSecondary: row.profile_bg_secondary || '',
    hasAvatar: !!row.avatar_mime, hasBanner: !!row.banner_mime,
    createdAt: row.created_at, updatedAt: row.updated_at || row.created_at || null };
}

// Limitação conservadora por identificador sem armazenar/logar o identificador puro.
function throttle(action, identity, fail) {
  const key = digest(`${action}:${String(identity || '').trim().toLowerCase()}`);
  const now = Date.now();
  let bucket = attempts.get(key);
  if (!bucket || bucket.until < now) bucket = { count: 0, until: now + 15 * 60_000 };
  bucket.count++;
  attempts.set(key, bucket);
  if (bucket.count > (action === 'register-ip' ? 20 : 7))
    throw fail('TOO_MANY_ATTEMPTS', 'Muitas tentativas. Aguarde 15 minutos.', 429);
  if (attempts.size > 10000) for (const [hash, record] of attempts)
    if (record.until < now) attempts.delete(hash);
}

async function issueSession(client, userId) {
  const sessionToken = randomBytes(32).toString('base64url');
  await client.query(`INSERT INTO nexo_sessions (id, user_id, token_hash, expires_at)
    VALUES ($1, $2, $3, NOW() + INTERVAL '30 days')`,
  [randomUUID(), userId, digest(sessionToken)]);
  return sessionToken;
}

function bearer(req) {
  const header = String(req.headers.authorization || '');
  const match = /^Bearer ([A-Za-z0-9_-]{40,80})$/.exec(header);
  return match ? match[1] : null;
}

function avatarMime(data) {
  if (data.length >= 24 && data.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) &&
      data.readUInt32BE(16) <= 2048 && data.readUInt32BE(20) <= 2048) return 'image/png';
  if (data.length >= 4 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff)
    return 'image/jpeg';
  if (data.length >= 12 && data.toString('ascii', 0, 4) === 'RIFF' &&
      data.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

async function readImage(req, fail, max = 256 * 1024, label = 'A foto') {
  const chunks = []; let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > max) throw fail('AVATAR_TOO_LARGE', `${label} deve ter no máximo ${Math.round(max / 1024)} KB.`, 413);
    chunks.push(chunk);
  }
  const data = Buffer.concat(chunks);
  if (!data.length || !avatarMime(data))
    throw fail('AVATAR_INVALID', 'Envie um PNG, JPG ou WEBP válido.', 400);
  return { data, mime: avatarMime(data) };
}

async function sessionUser(pool, req, fail) {
  const token = bearer(req);
  if (!token) throw fail('UNAUTHORIZED', 'Entre na sua conta.', 401);
  const { rows } = await pool.query(`SELECT u.id, u.username, u.email, u.display_name,
    u.bio, u.custom_status, u.accent_color, u.profile_bg_primary, u.profile_bg_secondary,
    u.avatar_mime, u.banner_mime, u.created_at, u.updated_at, u.suspended_at, u.suspended_reason
    FROM nexo_sessions s JOIN nexo_users u ON u.id = s.user_id
    WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > NOW()`, [digest(token)]);
  if (!rows.length) throw fail('UNAUTHORIZED', 'Sessão expirada. Entre novamente.', 401);
  if (rows[0].suspended_at) {
    throw fail('ACCOUNT_SUSPENDED', rows[0].suspended_reason || 'Conta suspensa temporariamente pelo administrador.', 403);
  }
  return rows[0];
}

function createAccountHandler({ database, rooms, telemetry, fail, json, bodyJson, limit, clientIp }) {
  const getIp = req => (typeof clientIp === 'function' ? clientIp(req) : String(req.socket?.remoteAddress || 'unknown'));
  const routes = new Set(['/api/auth/register', '/api/auth/login', '/api/auth/logout',
    '/api/auth/me', '/api/auth/recovery/reset', '/api/profile/me', '/api/profile/avatar', '/api/profile/banner']);
  function touchAccountActivity(pool, userId, req) {
    if (!telemetry || !userId) return;
    let queryVer = '';
    try { queryVer = new URL(req.url || '/', 'http://localhost').searchParams.get('v') || ''; } catch (_) {}
    const rawVer = String(queryVer || req.headers['x-nexo-version'] || '').trim().slice(0, 40);
    if (rawVer) {
      telemetry.recordVersion(rawVer);
      pool.query(`UPDATE nexo_users SET last_seen_at=NOW(), last_app_version=$2 WHERE id=$1`, [userId, rawVer]).catch(() => {});
    } else {
      pool.query(`UPDATE nexo_users SET last_seen_at=NOW() WHERE id=$1`, [userId]).catch(() => {});
    }
  }
  return async function accountHandler(req, res, route) {
    const avatarMatch = /^\/api\/profiles\/([a-f0-9-]{36})\/avatar$/i.exec(route);
    const bannerMatch = /^\/api\/profiles\/([a-f0-9-]{36})\/banner$/i.exec(route);
    const profileMatch = /^\/api\/profiles\/([a-f0-9-]{36})$/i.exec(route);
    if (!routes.has(route) && !avatarMatch && !bannerMatch && !profileMatch) return false;
    if (!database?.ready) throw fail('DB_UNAVAILABLE', 'Cadastro temporariamente indisponível.', 503);
    const pool = database.pool;
    if (avatarMatch) {
      if (req.method !== 'GET') throw fail('METHOD', 'Método não permitido.', 405);
      await sessionUser(pool, req, fail);
      const { rows } = await pool.query(`SELECT avatar_data, avatar_mime FROM nexo_users
        WHERE id=$1`, [avatarMatch[1]]);
      if (!rows[0]?.avatar_data) throw fail('NOT_FOUND', 'Foto não encontrada.', 404);
      res.writeHead(200, { 'content-type': rows[0].avatar_mime,
        'content-length': rows[0].avatar_data.length, 'cache-control': 'no-store',
        'x-content-type-options': 'nosniff', 'access-control-allow-origin': '*' });
      res.end(rows[0].avatar_data);
      return;
    }
    if (bannerMatch) {
      if (req.method !== 'GET') throw fail('METHOD', 'Método não permitido.', 405);
      await sessionUser(pool, req, fail);
      const { rows } = await pool.query(`SELECT banner_data, banner_mime FROM nexo_users
        WHERE id=$1`, [bannerMatch[1]]);
      if (!rows[0]?.banner_data) throw fail('NOT_FOUND', 'Banner não encontrado.', 404);
      res.writeHead(200, { 'content-type': rows[0].banner_mime,
        'content-length': rows[0].banner_data.length, 'cache-control': 'no-store',
        'x-content-type-options': 'nosniff', 'access-control-allow-origin': '*' });
      res.end(rows[0].banner_data);
      return;
    }
    if (profileMatch) {
      if (req.method !== 'GET') throw fail('METHOD', 'Método não permitido.', 405);
      const viewer = await sessionUser(pool, req, fail);
      rooms?.touchUser?.(viewer.id);
      const targetId = profileMatch[1];
      const { rows } = await pool.query(`SELECT id, username, display_name, bio, custom_status,
        accent_color, profile_bg_primary, profile_bg_secondary, avatar_mime, banner_mime, created_at, updated_at FROM nexo_users WHERE id=$1`, [targetId]);
      if (!rows[0]) throw fail('PROFILE_NOT_FOUND', 'Perfil não encontrado.', 404);
      let sharedSpacesCount = 0;
      if (targetId !== viewer.id) {
        const shared = await pool.query(`SELECT COUNT(*)::int AS total
          FROM nexo_space_members a JOIN nexo_space_members b ON b.space_id = a.space_id
          WHERE a.user_id=$1 AND b.user_id=$2`, [viewer.id, targetId]);
        sharedSpacesCount = Number(shared.rows[0]?.total) || 0;
      }
      const status = rooms?.userGlobalStatus ? rooms.userGlobalStatus(targetId) : 'offline';
      return json(res, 200, {
        profile: { ...publicUser(rows[0]), status, online: status !== 'offline', sharedSpacesCount },
      });
    }
    if (route === '/api/profile/avatar') {
      if (req.method === 'DELETE') {
        limit(req);
        const user = await sessionUser(pool, req, fail);
        await pool.query(`UPDATE nexo_users SET avatar_mime=NULL, avatar_data=NULL,
          updated_at=NOW() WHERE id=$1`, [user.id]);
        rooms?.broadcastProfileUpdated?.(user.id);
        return json(res, 200, { ok: true, hasAvatar: false });
      }
      if (req.method !== 'POST') throw fail('METHOD', 'Método não permitido.', 405);
      limit(req);
      const user = await sessionUser(pool, req, fail);
      const { data, mime } = await readImage(req, fail);
      await pool.query(`UPDATE nexo_users SET avatar_mime=$1, avatar_data=$2,
        updated_at=NOW() WHERE id=$3`, [mime, data, user.id]);
      rooms?.broadcastProfileUpdated?.(user.id);
      return json(res, 200, { ok: true, hasAvatar: true });
    }
    if (route === '/api/profile/banner') {
      if (req.method === 'DELETE') {
        limit(req);
        const user = await sessionUser(pool, req, fail);
        await pool.query(`UPDATE nexo_users SET banner_mime=NULL, banner_data=NULL,
          updated_at=NOW() WHERE id=$1`, [user.id]);
        rooms?.broadcastProfileUpdated?.(user.id);
        return json(res, 200, { ok: true, hasBanner: false });
      }
      if (req.method !== 'POST') throw fail('METHOD', 'Método não permitido.', 405);
      limit(req);
      const user = await sessionUser(pool, req, fail);
      const { data, mime } = await readImage(req, fail, 512 * 1024, 'O banner');
      await pool.query(`UPDATE nexo_users SET banner_mime=$1, banner_data=$2,
        updated_at=NOW() WHERE id=$3`, [mime, data, user.id]);
      rooms?.broadcastProfileUpdated?.(user.id);
      return json(res, 200, { ok: true, hasBanner: true });
    }
    if (route === '/api/auth/me') {
      if (req.method !== 'GET') throw fail('METHOD', 'Método não permitido.', 405);
      const user = await sessionUser(pool, req, fail);
      rooms?.touchUser?.(user.id);
      touchAccountActivity(pool, user.id, req);
      return json(res, 200, { user: publicUser(user), email: user.email });
    }
    if (route === '/api/profile/me') {
      if (req.method !== 'PATCH') throw fail('METHOD', 'Método não permitido.', 405);
      limit(req);
      const user = await sessionUser(pool, req, fail);
      const input = await bodyJson(req);
      const displayName = String(input.displayName ?? user.display_name).trim();
      const bio = String(input.bio ?? user.bio ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();
      const customStatus = String(input.customStatus ?? user.custom_status ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim();
      const accent = String(input.accentColor ?? user.accent_color ?? '#8093ff');
      const rawBgPrimary = input.profileBgPrimary !== undefined ? String(input.profileBgPrimary ?? '').trim() : String(user.profile_bg_primary ?? '').trim();
      const rawBgSecondary = input.profileBgSecondary !== undefined ? String(input.profileBgSecondary ?? '').trim() : String(user.profile_bg_secondary ?? '').trim();
      const validOptionalHex = v => v === '' || /^#[0-9a-fA-F]{6}$/.test(v);
      if (displayName.length < 2 || displayName.length > 40 || bio.length > 180 || customStatus.length > 60 ||
        !/^#[0-9a-fA-F]{6}$/.test(accent) || !validOptionalHex(rawBgPrimary) || !validOptionalHex(rawBgSecondary)) {
        throw fail('INVALID_PROFILE', 'Perfil inválido.', 400);
      }
      const profileBgPrimary = rawBgPrimary.toLowerCase();
      const profileBgSecondary = profileBgPrimary ? (rawBgSecondary || rawBgPrimary).toLowerCase() : '';
      const { rows } = await pool.query(`UPDATE nexo_users SET display_name=$1, bio=$2,
        custom_status=$3, accent_color=$4, profile_bg_primary=$5, profile_bg_secondary=$6,
        updated_at=NOW() WHERE id=$7 RETURNING id, username, display_name, bio, custom_status,
        accent_color, profile_bg_primary, profile_bg_secondary, avatar_mime, banner_mime, created_at, updated_at`,
      [displayName, bio, customStatus, accent, profileBgPrimary, profileBgSecondary, user.id]);
      rooms?.broadcastProfileUpdated?.(user.id, rows[0]?.updated_at || new Date().toISOString());
      return json(res, 200, { user: publicUser(rows[0]) });
    }
    if (req.method !== 'POST') throw fail('METHOD', 'Método não permitido.', 405);
    limit(req);
    const input = await bodyJson(req);
    if (route === '/api/auth/register') {
      const details = validateRegistration(input, fail);
      throttle('register-ip', getIp(req), fail);
      throttle('register-email', details.email, fail);
      const [passwordHash, answerHash] = await Promise.all([
        hashSecret(details.password), hashSecret(details.recoveryAnswer)
      ]);
      const recoveryCode = randomBytes(32).toString('base64url');
      const id = randomUUID();
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const { rows } = await client.query(`INSERT INTO nexo_users
          (id, username, email, display_name, password_hash, recovery_question,
           recovery_answer_hash, recovery_code_hash)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
          RETURNING id, username, display_name, bio, accent_color, avatar_mime, created_at`,
        [id, details.username, details.email, details.displayName, passwordHash, details.question,
          answerHash, digest(recoveryCode)]);
        const sessionToken = await issueSession(client, id);
        await client.query('COMMIT');
        telemetry?.recordEvent('register', 'success', details.username, `Nova conta criada: @${details.username}`, {});
        touchAccountActivity(pool, id, req);
        return json(res, 201, { user: publicUser(rows[0]), sessionToken, recoveryCode });
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        if (error.code === '23505') throw fail('ALREADY_EXISTS', 'Usuário ou e-mail já cadastrado.', 409);
        throw error;
      } finally { client.release(); }
    }
    if (route === '/api/auth/login') {
      const identifier = String(input.identifier || '').trim().replace(/^@+/, '').toLowerCase();
      throttle('login', `${getIp(req)}:${identifier}`, fail);
      const { rows } = await pool.query(`SELECT * FROM nexo_users WHERE username=$1 OR email=$1`, [identifier]);
      if (!rows[0] || typeof input.password !== 'string' ||
          !(await verifySecret(input.password, rows[0].password_hash))) {
        telemetry?.recordEvent('login_failed', 'warn', identifier.slice(0, 40) || 'desconhecido', 'Falha de login (credenciais inválidas)', {});
        throw fail('INVALID_LOGIN', 'Usuário/e-mail ou senha inválidos.', 401);
      }
      if (rows[0].suspended_at) {
        throw fail('ACCOUNT_SUSPENDED', rows[0].suspended_reason || 'Esta conta está suspensa temporariamente pelo administrador.', 403);
      }
      const sessionToken = await issueSession(pool, rows[0].id);
      rooms?.touchUser?.(rows[0].id);
      touchAccountActivity(pool, rows[0].id, req);
      telemetry?.recordEvent('login', 'info', rows[0].username, `@${rows[0].username} entrou no Nexo Screen`, {});
      return json(res, 200, { user: publicUser(rows[0]), sessionToken });
    }
    if (route === '/api/auth/logout') {
      const user = await sessionUser(pool, req, fail);
      await pool.query(`UPDATE nexo_sessions SET revoked_at=NOW()
        WHERE token_hash=$1`, [digest(bearer(req))]);
      rooms?.clearUserPresence?.(user.id);
      return json(res, 200, { ok: true });
    }
    if (route === '/api/auth/recovery/reset') {
      const identifier = String(input.identifier || '').trim().replace(/^@+/, '').toLowerCase();
      throttle('recover', `${getIp(req)}:${identifier}`, fail);
      validatePassword(input.newPassword, fail);
      const invalid = () => fail('RECOVERY_INVALID', 'Não foi possível recuperar a conta com os dados informados.', 401);
      if (!QUESTIONS.includes(input.recoveryQuestion) || typeof input.recoveryAnswer !== 'string' ||
          typeof input.recoveryCode !== 'string' || input.recoveryCode.length > 128 ||
          input.recoveryAnswer.length > 120) throw invalid();
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const { rows } = await client.query(`SELECT id, recovery_question, recovery_answer_hash,
          recovery_code_hash FROM nexo_users WHERE username=$1 OR email=$1 FOR UPDATE`, [identifier]);
        const account = rows[0];
        if (!account || account.recovery_question !== input.recoveryQuestion ||
          !(await verifySecret(normalizedAnswer(input.recoveryAnswer), account.recovery_answer_hash)) ||
          !/^[A-Za-z0-9_-]{40,80}$/.test(input.recoveryCode) ||
          !timingSafeEqual(Buffer.from(digest(input.recoveryCode), 'hex'),
            Buffer.from(account.recovery_code_hash, 'hex'))) throw invalid();
        const newCode = randomBytes(32).toString('base64url');
        await client.query(`UPDATE nexo_users SET password_hash=$1, recovery_code_hash=$2,
          updated_at=NOW() WHERE id=$3`, [await hashSecret(input.newPassword), digest(newCode), account.id]);
        await client.query('UPDATE nexo_sessions SET revoked_at=NOW() WHERE user_id=$1', [account.id]);
        await client.query('COMMIT');
        return json(res, 200, { ok: true, recoveryCode: newCode });
      } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; }
      finally { client.release(); }
    }
    return false;
  };
}

module.exports = { createAccountHandler, hashSecret, verifySecret, validateRegistration,
  validatePassword, QUESTIONS, sessionUser, publicUser, digest, readImage };
