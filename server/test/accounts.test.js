'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { hashSecret, verifySecret, validateRegistration, QUESTIONS } = require('../src/accounts');
const { databaseConfigured, createDatabase } = require('../src/database');
const { fail } = require('../src/rooms');

test('hash usa sal aleatório e rejeita senha incorreta', async () => {
  const a = await hashSecret('Uma senha longa e diferente!');
  const b = await hashSecret('Uma senha longa e diferente!');
  assert.notEqual(a, b);
  assert.equal(await verifySecret('Uma senha longa e diferente!', a), true);
  assert.equal(await verifySecret('senha errada', a), false);
  assert.equal(await verifySecret('qualquer', 'texto malformado'), false);
});

test('cadastro exige login, email e pergunta válidos', () => {
  const valid = { username: 'Alex_dev', email: 'ALEX@example.com', displayName: 'Alex',
    password: 'senha muito longa', recoveryQuestion: QUESTIONS[0], recoveryAnswer: 'Rosa' };
  const parsed = validateRegistration(valid, fail);
  assert.equal(parsed.username, 'alex_dev');
  assert.equal(validateRegistration({ ...valid, username: '@Alex_dev' }, fail).username, 'alex_dev');
  assert.equal(parsed.email, 'alex@example.com');
  assert.equal(parsed.recoveryAnswer, 'rosa');
  assert.throws(() => validateRegistration({ ...valid, password: '123' }, fail), /senha/i);
  assert.equal(validateRegistration({ ...valid, password: '12345678' }, fail).password, '12345678');
  assert.throws(() => validateRegistration({ ...valid, password: '1234567' }, fail), /senha/i);
  assert.throws(() => validateRegistration({ ...valid, password: '🔒🔒🔒🔒' }, fail), /senha/i);
  assert.throws(() => validateRegistration({ ...valid, recoveryQuestion: 'data_nascimento' }, fail), /pergunta/i);
});

test('sem credenciais de banco modo legado continua disponível', () => {
  assert.equal(databaseConfigured({}), false);
  assert.equal(createDatabase({}), null);
  assert.equal(databaseConfigured({ PGHOST: 'db.local', PGUSER: 'nexo_app',
    PGDATABASE: 'nexo_screen', PGPASSWORD: 'só para teste' }), true);
});
