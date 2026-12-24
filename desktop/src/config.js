'use strict';

const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_SERVER_URL = 'http://localhost:8080';
const DEFAULT_GITHUB_REPO = 'ronizada/nexo-screen-oss';

function normalizeServerUrl(raw) {
  const candidate = String(raw || '').trim().replace(/\/+$/, '');
  if (!candidate) return DEFAULT_SERVER_URL;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return DEFAULT_SERVER_URL;
    return `${parsed.protocol}//${parsed.host}${parsed.pathname === '/' ? '' : parsed.pathname}`.replace(/\/+$/, '');
  } catch (_) {
    return DEFAULT_SERVER_URL;
  }
}

function normalizeGithubRepo(raw) {
  const candidate = String(raw || '').trim();
  if (!candidate) return '';
  return /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(candidate) ? candidate : DEFAULT_GITHUB_REPO;
}

function readJsonConfig(filePath) {
  try {
    if (!fs.existsSync(filePath)) return {};
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch (_) {
    return {};
  }
}

function loadConfig({ env = process.env, baseDir = path.join(__dirname, '..') } = {}) {
  const fileConfig = readJsonConfig(path.join(baseDir, 'config.json'));
  const serverUrl = normalizeServerUrl(env.NEXO_SERVER_URL || fileConfig.serverUrl || DEFAULT_SERVER_URL);
  const parsedServer = new URL(serverUrl);
  const hasExplicitRepo = env.NEXO_GITHUB_REPO !== undefined || fileConfig.githubRepo !== undefined;
  const rawRepo = env.NEXO_GITHUB_REPO !== undefined
    ? env.NEXO_GITHUB_REPO
    : (fileConfig.githubRepo !== undefined ? fileConfig.githubRepo : DEFAULT_GITHUB_REPO);
  const githubRepo = hasExplicitRepo ? normalizeGithubRepo(rawRepo) : DEFAULT_GITHUB_REPO;

  return {
    serverUrl,
    serverOrigin: parsedServer.origin,
    serverHost: parsedServer.hostname,
    serverHostWithPort: parsedServer.host,
    serverProtocol: parsedServer.protocol,
    healthUrl: `${serverUrl}/healthz`,
    updatesBridgeUrl: `${serverUrl}/api/updates/check`,
    githubRepo,
    releasesApiUrl: githubRepo ? `https://api.github.com/repos/${githubRepo}/releases?per_page=15` : '',
    releasesPageUrl: githubRepo ? `https://github.com/${githubRepo}/releases` : '',
  };
}

const config = loadConfig();

module.exports = {
  DEFAULT_SERVER_URL,
  DEFAULT_GITHUB_REPO,
  normalizeServerUrl,
  normalizeGithubRepo,
  loadConfig,
  ...config,
};
