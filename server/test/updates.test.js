'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createUpdatesHandler } = require('../src/updates');
const { fail } = require('../src/rooms');

function makeRes() {
  return {
    status: null,
    headers: {},
    body: null,
    writeHead(status, headers) { this.status = status; this.headers = headers || {}; },
    end(raw) { this.body = raw ? JSON.parse(raw) : null; },
  };
}

function json(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

test('ponte /api/updates/check e /api/updates/download/:id consulta repo privado e gera redirect assinado', async () => {
  const sha = 'a'.repeat(64);
  const githubCalls = [];
  const fakeFetch = async (url, options = {}) => {
    githubCalls.push({ url, auth: options.headers?.Authorization, accept: options.headers?.Accept });
    if (url.includes('/releases?')) {
      return {
        ok: true,
        status: 200,
        json: async () => [
          {
            tag_name: 'v0.5.0-beta.16',
            name: 'Nexo Screen v0.5.0-beta.16',
            draft: false,
            prerelease: true,
            html_url: 'https://github.com/ronizada/nexo-screen-oss/releases/tag/v0.5.0-beta.16',
            published_at: '2026-11-27T00:00:00Z',
            assets: [
              { id: 999001, name: 'Nexo-Screen-Server.zip', size: 22000 },
              { id: 999002, name: 'Nexo.Screen.Setup.0.5.0-beta.16.exe', size: 120000000, digest: 'sha256:' + sha },
            ],
          },
        ],
      };
    }
    if (url.endsWith('/releases/assets/999002')) {
      return {
        ok: false,
        status: 302,
        headers: new Map([['location', 'https://objects.githubusercontent.com/signed-exe-token']]),
      };
    }
    return { ok: false, status: 404, headers: new Map() };
  };

  const handler = createUpdatesHandler({
    fail,
    json,
    fetchImpl: fakeFetch,
    getToken: () => 'ghp_test_token',
  });

  // 1. Check retorna metadados + URL da ponte para o .exe oficial
  const res1 = makeRes();
  await handler({
    method: 'GET',
    url: '/api/updates/check?current=0.5.0-beta.15',
    headers: { host: 'nexo.example.com', 'x-forwarded-proto': 'https' },
  }, res1, '/api/updates/check');

  assert.equal(res1.status, 200);
  assert.equal(res1.body.available, true);
  assert.equal(res1.body.latestVersion, '0.5.0-beta.16');
  assert.equal(res1.body.installer.url, 'https://nexo.example.com/api/updates/download/999002');
  assert.equal(res1.body.installer.sha256, sha);
  assert.equal(githubCalls[0].auth, 'Bearer ghp_test_token');

  // 2. Download do asset aprovado redireciona para objects.githubusercontent.com (302)
  const res2 = makeRes();
  await handler({ method: 'GET', url: '/api/updates/download/999002', headers: {} }, res2, '/api/updates/download/999002');
  assert.equal(res2.status, 302);
  assert.equal(res2.headers.location, 'https://objects.githubusercontent.com/signed-exe-token');

  // 3. Asset não-instalador (ZIP do servidor) é bloqueado com 404
  const res3 = makeRes();
  await assert.rejects(
    () => handler({ method: 'GET', url: '/api/updates/download/999001', headers: {} }, res3, '/api/updates/download/999001'),
    err => err.code === 'ASSET_NOT_FOUND' && err.status === 404
  );

  // 4. /api/updates/latest e /download/latest funcionam para o site e para o bootstrapper
  const res4 = makeRes();
  await handler({
    method: 'GET',
    url: '/api/updates/latest',
    headers: { host: 'nexo.example.com', 'x-forwarded-proto': 'https' },
  }, res4, '/api/updates/latest');
  assert.equal(res4.status, 200);
  assert.equal(res4.body.version, '0.5.0-beta.16');
  assert.equal(res4.body.installer.url, 'https://nexo.example.com/api/updates/download/999002');
  assert.equal(res4.body.webInstallerUrl, 'https://nexo.example.com/download/web-installer');

  const res5 = makeRes();
  await handler({ method: 'GET', url: '/download/latest', headers: {} }, res5, '/download/latest');
  assert.equal(res5.status, 302);
  assert.equal(res5.headers.location, 'https://objects.githubusercontent.com/signed-exe-token');

  // Fallback: sem NexoScreenSetup.exe na release, /download/web-installer redireciona para o instalador completo
  const res6 = makeRes();
  await handler({ method: 'GET', url: '/download/web-installer', headers: {} }, res6, '/download/web-installer');
  assert.equal(res6.status, 302);
  assert.equal(res6.headers.location, 'https://objects.githubusercontent.com/signed-exe-token');
});

test('/download/web-installer prioriza NexoScreenSetup.exe quando publicado na release', async () => {
  const bootSha = 'b'.repeat(64);
  const fullSha = 'c'.repeat(64);
  const fakeFetch = async url => {
    if (url.includes('/releases?')) {
      return {
        ok: true,
        status: 200,
        json: async () => [
          {
            tag_name: 'web-installer',
            name: 'Nexo Screen Web Installer',
            draft: false,
            prerelease: false,
            html_url: 'https://github.com/ronizada/nexo-screen-oss/releases/tag/web-installer',
            published_at: '2026-11-28T00:00:00Z',
            assets: [
              { id: 777001, name: 'NexoScreenSetup.exe', size: 280000, digest: 'sha256:' + bootSha },
            ],
          },
          {
            tag_name: 'v0.5.0-beta.33',
            name: 'Nexo Screen v0.5.0-beta.33',
            draft: false,
            prerelease: true,
            html_url: 'https://github.com/ronizada/nexo-screen-oss/releases/tag/v0.5.0-beta.33',
            published_at: '2026-11-28T00:00:00Z',
            assets: [
              { id: 777002, name: 'Nexo.Screen.Setup.0.5.0-beta.33.exe', size: 95000000, digest: 'sha256:' + fullSha },
            ],
          },
        ],
      };
    }
    if (url.endsWith('/releases/assets/777001')) {
      return {
        ok: false,
        status: 302,
        headers: new Map([['location', 'https://objects.githubusercontent.com/signed-web-setup']]),
      };
    }
    return { ok: false, status: 404, headers: new Map() };
  };

  const handler = createUpdatesHandler({
    fail,
    json,
    fetchImpl: fakeFetch,
    getToken: () => 'ghp_test_token',
  });

  const latestRes = makeRes();
  await handler({
    method: 'GET',
    url: '/api/updates/latest',
    headers: { host: 'nexo.example.com', 'x-forwarded-proto': 'https' },
  }, latestRes, '/api/updates/latest');
  assert.equal(latestRes.status, 200);
  assert.equal(latestRes.body.version, '0.5.0-beta.33');
  assert.equal(latestRes.body.bootstrapper.name, 'NexoScreenSetup.exe');
  assert.equal(latestRes.body.bootstrapper.sha256, bootSha);

  const webRes = makeRes();
  await handler({ method: 'GET', url: '/download/web-installer', headers: {} }, webRes, '/download/web-installer');
  assert.equal(webRes.status, 302);
  assert.equal(webRes.headers.location, 'https://objects.githubusercontent.com/signed-web-setup');
});

test('ponte /api/updates/check retorna erro claro quando GITHUB_TOKEN não está configurado para repo privado', async () => {
  const handler = createUpdatesHandler({
    fail,
    json,
    fetchImpl: async () => ({ ok: false, status: 404 }),
    getToken: () => '',
  });
  const res = makeRes();
  await assert.rejects(
    () => handler({ method: 'GET', url: '/api/updates/check?current=0.5.0-beta.15', headers: {} }, res, '/api/updates/check'),
    err => err.code === 'UPDATES_UNCONFIGURED' && err.status === 503 && /GITHUB_TOKEN/.test(err.message)
  );
});
