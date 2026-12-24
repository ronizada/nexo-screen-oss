'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { loadConfig, DEFAULT_SERVER_URL, DEFAULT_GITHUB_REPO } = require('./src/config');

test('config.js usa localhost:8080 por padrão quando não há env nem config.json', t => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexo-cfg-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const cfg = loadConfig({ env: {}, baseDir: tmpDir });
  assert.equal(cfg.serverUrl, DEFAULT_SERVER_URL);
  assert.equal(cfg.serverHost, 'localhost');
  assert.equal(cfg.healthUrl, 'http://localhost:8080/healthz');
  assert.equal(cfg.updatesBridgeUrl, 'http://localhost:8080/api/updates/check');
  assert.equal(cfg.githubRepo, DEFAULT_GITHUB_REPO);
});

test('config.js lê desktop/config.json e prioriza variável de ambiente NEXO_SERVER_URL', t => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexo-cfg-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  fs.writeFileSync(path.join(tmpDir, 'config.json'), JSON.stringify({
    serverUrl: 'https://nexo.meudominio.com/',
    githubRepo: 'meu-user/meu-nexo',
  }));

  const fromFile = loadConfig({ env: {}, baseDir: tmpDir });
  assert.equal(fromFile.serverUrl, 'https://nexo.meudominio.com');
  assert.equal(fromFile.serverHost, 'nexo.meudominio.com');
  assert.equal(fromFile.healthUrl, 'https://nexo.meudominio.com/healthz');
  assert.equal(fromFile.githubRepo, 'meu-user/meu-nexo');

  const fromEnv = loadConfig({
    env: { NEXO_SERVER_URL: 'https://override.example.com/', NEXO_GITHUB_REPO: '' },
    baseDir: tmpDir,
  });
  assert.equal(fromEnv.serverUrl, 'https://override.example.com');
  assert.equal(fromEnv.githubRepo, '');
  assert.equal(fromEnv.releasesApiUrl, '');
});
