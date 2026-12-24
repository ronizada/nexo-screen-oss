'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');

function databaseConfigured(env = process.env) {
  return Boolean(env.DATABASE_URL || (env.PGHOST && env.PGUSER && env.PGDATABASE && env.PGPASSWORD));
}

function createDatabase(env = process.env) {
  if (!databaseConfigured(env)) return null;
  // Sem configuração, o servidor antigo continua rodando durante a migração.
  const { Pool } = require('pg');
  const options = {
    max: 5,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 30000,
    application_name: 'nexo-screen',
  };
  if (env.DATABASE_URL) options.connectionString = env.DATABASE_URL;
  else Object.assign(options, { host: env.PGHOST, port: Number(env.PGPORT || 5432),
    user: env.PGUSER, password: env.PGPASSWORD, database: env.PGDATABASE });
  if (env.PGSSLMODE === 'require') options.ssl = true;
  const pool = new Pool(options);
  let ready = false;
  pool.on('error', error => {
    ready = false;
    // Nunca imprimir message/stack: drivers podem conter dados de conexão.
    console.error(JSON.stringify({ app: 'nexo-database', event: 'pool-error', code: error.code || 'UNKNOWN' }));
  });

  return {
    pool,
    get ready() { return ready; },
    async initialize() {
      const sqlDir = path.join(__dirname, '..', 'sql');
      const files = (await fs.readdir(sqlDir)).filter(f => f.endsWith('.sql')).sort();
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        for (const name of files) {
          const sql = await fs.readFile(path.join(sqlDir, name), 'utf8');
          await client.query(sql);
        }
        await client.query('COMMIT');
        ready = true;
        console.log(JSON.stringify({ app: 'nexo-database', event: 'database-ready', migrations: files.length }));
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        ready = false;
        console.error(JSON.stringify({ app: 'nexo-database', event: 'migration-failed', code: error.code || 'UNKNOWN' }));
        throw error;
      } finally {
        client.release();
      }
    },
    async check() {
      if (!ready) return false;
      try { await pool.query('SELECT 1'); return true; }
      catch (_) { return false; }
    },
    async close() { await pool.end(); },
  };
}

module.exports = { createDatabase, databaseConfigured };
