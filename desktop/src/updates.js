'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const config = require('./config');

const UPDATES_BRIDGE_URL = config.updatesBridgeUrl;
const GITHUB_REPO = config.githubRepo;
const RELEASES_API_URL = config.releasesApiUrl;
const RELEASES_PAGE_URL = config.releasesPageUrl;
const GITHUB_DOWNLOAD_HOSTS = new Set([
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'github-releases.githubusercontent.com',
]);

function getAllowedDownloadHosts() {
  const hosts = new Set(GITHUB_DOWNLOAD_HOSTS);
  if (config.serverHost) hosts.add(config.serverHost.toLowerCase());
  return hosts;
}

function parseVersion(raw) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([a-zA-Z]+)\.?(\d+)?)?/.exec(String(raw || '').trim());
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    preTag: match[4] ? match[4].toLowerCase() : null,
    preNum: match[5] !== undefined ? Number(match[5]) : null,
    normalized: match[4]
      ? `${match[1]}.${match[2]}.${match[3]}-${match[4].toLowerCase()}${match[5] !== undefined ? '.' + match[5] : ''}`
      : `${match[1]}.${match[2]}.${match[3]}`,
  };
}

function compareVersions(a, b) {
  const pa = typeof a === 'string' ? parseVersion(a) : a;
  const pb = typeof b === 'string' ? parseVersion(b) : b;
  if (!pa || !pb) return 0;
  for (const key of ['major', 'minor', 'patch']) {
    if (pa[key] !== pb[key]) return pa[key] > pb[key] ? 1 : -1;
  }
  if (!pa.preTag && !pb.preTag) return 0;
  if (!pa.preTag) return 1;
  if (!pb.preTag) return -1;
  if (pa.preTag !== pb.preTag) return pa.preTag > pb.preTag ? 1 : -1;
  const na = pa.preNum ?? 0;
  const nb = pb.preNum ?? 0;
  if (na !== nb) return na > nb ? 1 : -1;
  return 0;
}

function isAllowedReleaseUrl(rawUrl) {
  if (!GITHUB_REPO || typeof rawUrl !== 'string' || rawUrl.length > 300) return false;
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'https:' &&
      parsed.hostname === 'github.com' &&
      !parsed.pathname.includes('..') &&
      (parsed.pathname === `/${GITHUB_REPO}/releases` ||
        parsed.pathname.startsWith(`/${GITHUB_REPO}/releases/`));
  } catch (_) {
    return false;
  }
}

function isAllowedDownloadUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || rawUrl.length > 1200) return false;
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    const isLocalDevHost = (host === 'localhost' || host === '127.0.0.1') && host === config.serverHost.toLowerCase();
    if (parsed.pathname.includes('..')) return false;
    if (parsed.protocol !== 'https:' && !(isLocalDevHost && parsed.protocol === 'http:')) return false;
    if (!getAllowedDownloadHosts().has(host)) return false;
    if (host === 'github.com') {
      return !!GITHUB_REPO && parsed.pathname.startsWith(`/${GITHUB_REPO}/releases/download/`);
    }
    if (host === config.serverHost.toLowerCase()) {
      return /^\/api\/updates\/download\/\d{1,15}$/.test(parsed.pathname);
    }
    return true;
  } catch (_) {
    return false;
  }
}

function pickInstallerAsset(assets) {
  if (!Array.isArray(assets)) return null;
  for (const asset of assets) {
    const name = String(asset?.name || '');
    if (!/^Nexo\.Screen\.Setup\.[A-Za-z0-9._-]+\.exe$/i.test(name)) continue;
    if (/uninstaller/i.test(name)) continue;
    const url = asset?.browser_download_url;
    if (!isAllowedDownloadUrl(url)) continue;
    const digestMatch = /^sha256:([a-f0-9]{64})$/i.exec(String(asset?.digest || '').trim());
    return {
      name,
      size: Math.max(0, Number(asset?.size) || 0),
      url,
      sha256: digestMatch ? digestMatch[1].toLowerCase() : null,
    };
  }
  return null;
}

function pickLatestRelease(releases, currentVersion) {
  const current = parseVersion(currentVersion);
  const allowPrerelease = !!current?.preTag;
  const list = Array.isArray(releases) ? releases : [];
  let best = null;

  for (const item of list) {
    if (!item || item.draft) continue;
    if (item.prerelease && !allowPrerelease) continue;
    const parsed = parseVersion(item.tag_name || item.name);
    if (!parsed) continue;
    const url = isAllowedReleaseUrl(item.html_url) ? item.html_url : RELEASES_PAGE_URL;
    if (!best || compareVersions(parsed, best.parsed) > 0) {
      best = {
        parsed,
        version: parsed.normalized,
        tag: String(item.tag_name || '').slice(0, 64),
        title: String(item.name || item.tag_name || '').slice(0, 120),
        url,
        prerelease: !!item.prerelease,
        publishedAt: typeof item.published_at === 'string' ? item.published_at : null,
        installer: pickInstallerAsset(item.assets),
      };
    }
  }

  if (!best) {
    return {
      ok: true,
      available: false,
      currentVersion: current?.normalized || String(currentVersion || ''),
      latestVersion: null,
      title: null,
      url: RELEASES_PAGE_URL,
      prerelease: false,
      publishedAt: null,
      installer: null,
    };
  }

  return {
    ok: true,
    available: current ? compareVersions(best.parsed, current) > 0 : false,
    currentVersion: current?.normalized || String(currentVersion || ''),
    latestVersion: best.version,
    title: best.title,
    url: best.url,
    prerelease: best.prerelease,
    publishedAt: best.publishedAt,
    installer: best.installer,
  };
}

function normalizeBridgePayload(payload, currentVersion) {
  if (!payload || payload.ok !== true) return null;
  const current = parseVersion(currentVersion);
  const latest = payload.latestVersion ? parseVersion(payload.latestVersion) : null;
  const rawInstaller = payload.installer;
  let installer = null;
  if (rawInstaller &&
    /^Nexo\.Screen\.Setup\.[A-Za-z0-9._-]+\.exe$/i.test(String(rawInstaller.name || '')) &&
    !/uninstaller/i.test(String(rawInstaller.name || '')) &&
    isAllowedDownloadUrl(rawInstaller.url)) {
    installer = {
      name: String(rawInstaller.name),
      size: Math.max(0, Number(rawInstaller.size) || 0),
      url: String(rawInstaller.url),
      sha256: typeof rawInstaller.sha256 === 'string' && /^[a-f0-9]{64}$/i.test(rawInstaller.sha256)
        ? rawInstaller.sha256.toLowerCase()
        : null,
    };
  }
  return {
    ok: true,
    available: !!(current && latest && compareVersions(latest, current) > 0),
    currentVersion: current?.normalized || String(currentVersion || ''),
    latestVersion: latest?.normalized || null,
    title: typeof payload.title === 'string' ? payload.title.slice(0, 120) : null,
    url: isAllowedReleaseUrl(payload.url) ? payload.url : RELEASES_PAGE_URL,
    prerelease: !!payload.prerelease,
    publishedAt: typeof payload.publishedAt === 'string' ? payload.publishedAt : null,
    installer,
  };
}

async function checkForUpdates(currentVersion, fetchImpl = globalThis.fetch) {
  if (typeof fetchImpl !== 'function') {
    throw new Error('Verificação de atualização indisponível neste ambiente.');
  }
  const safeVersion = String(currentVersion || '0.0.0').replace(/[^\w.-]/g, '');
  let bridgeError = null;
  try {
    const bridgeResponse = await fetchImpl(`${UPDATES_BRIDGE_URL}?current=${encodeURIComponent(safeVersion)}`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'User-Agent': `Nexo-Screen/${safeVersion}`,
      },
      signal: AbortSignal.timeout(8000),
    });
    const body = await bridgeResponse.json().catch(() => null);
    if (bridgeResponse.ok) {
      const normalized = normalizeBridgePayload(body, currentVersion);
      if (normalized) return normalized;
    } else if (body?.error?.message && bridgeResponse.status !== 404) {
      bridgeError = new Error(body.error.message);
    }
  } catch (_) {
    // Tenta fallback direto no GitHub caso a ponte esteja indisponível.
  }

  if (!RELEASES_API_URL) {
    if (bridgeError) throw bridgeError;
    return {
      ok: true,
      available: false,
      currentVersion: parseVersion(currentVersion)?.normalized || String(currentVersion || ''),
      latestVersion: null,
      title: null,
      url: '',
      prerelease: false,
      publishedAt: null,
      installer: null,
    };
  }

  const response = await fetchImpl(RELEASES_API_URL, {
    method: 'GET',
    headers: {
      Accept: 'application/vnd.github+json',
      'User-Agent': `Nexo-Screen/${safeVersion}`,
    },
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) {
    if (bridgeError) throw bridgeError;
    throw new Error(`GitHub respondeu com status ${response.status}.`);
  }
  const releases = await response.json();
  return pickLatestRelease(releases, currentVersion);
}

async function downloadUpdateInstaller({
  url,
  name,
  expectedSha256 = null,
  expectedSize = 0,
  destDir,
  onProgress = null,
  fetchImpl = globalThis.fetch,
}) {
  if (!isAllowedDownloadUrl(url)) {
    throw new Error('Endereço do instalador não autorizado.');
  }
  if (!/^Nexo\.Screen\.Setup\.[A-Za-z0-9._-]+\.exe$/i.test(String(name || ''))) {
    throw new Error('Nome do instalador inválido.');
  }
  if (typeof fetchImpl !== 'function') {
    throw new Error('Download indisponível neste ambiente.');
  }
  fs.mkdirSync(destDir, { recursive: true });
  const finalPath = path.join(destDir, name);
  const partPath = finalPath + '.part';

  // Se o instalador já foi baixado antes e confere com o SHA-256 esperado, reaproveita.
  if (expectedSha256 && fs.existsSync(finalPath)) {
    const existingHash = crypto.createHash('sha256').update(fs.readFileSync(finalPath)).digest('hex');
    if (existingHash === expectedSha256.toLowerCase()) {
      const size = fs.statSync(finalPath).size;
      onProgress?.({ percent: 100, transferred: size, total: size });
      return { filePath: finalPath, sha256: existingHash, size, cached: true };
    }
  }

  const response = await fetchImpl(url, {
    method: 'GET',
    redirect: 'follow',
    headers: { 'User-Agent': 'Nexo-Screen-Updater' },
  });
  if (!response.ok) {
    throw new Error(`Falha ao baixar atualização (HTTP ${response.status}).`);
  }
  if (response.url && !isAllowedDownloadUrl(response.url)) {
    throw new Error('Redirecionamento do instalador bloqueado por segurança.');
  }

  const total = Math.max(Number(response.headers?.get?.('content-length')) || 0, Number(expectedSize) || 0);
  const hash = crypto.createHash('sha256');
  const writer = fs.createWriteStream(partPath, { mode: 0o600 });
  let transferred = 0;
  let lastPercent = -1;

  try {
    if (response.body && typeof response.body.getReader === 'function') {
      const reader = response.body.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const buf = Buffer.from(value);
        hash.update(buf);
        transferred += buf.length;
        if (!writer.write(buf)) {
          await new Promise(resolve => writer.once('drain', resolve));
        }
        const percent = total > 0 ? Math.min(99, Math.floor((transferred / total) * 100)) : 0;
        if (percent !== lastPercent) {
          lastPercent = percent;
          onProgress?.({ percent, transferred, total });
        }
      }
    } else {
      const buf = Buffer.from(await response.arrayBuffer());
      hash.update(buf);
      transferred = buf.length;
      writer.write(buf);
    }
    await new Promise((resolve, reject) => {
      writer.once('error', reject);
      writer.end(resolve);
    });
    const actualSha256 = hash.digest('hex');
    if (expectedSha256 && actualSha256 !== expectedSha256.toLowerCase()) {
      throw new Error('Falha na verificação de integridade (SHA-256) do instalador.');
    }
    fs.renameSync(partPath, finalPath);
    onProgress?.({ percent: 100, transferred, total: total || transferred });
    return { filePath: finalPath, sha256: actualSha256, size: transferred, cached: false };
  } catch (error) {
    writer.destroy();
    try { fs.unlinkSync(partPath); } catch (_) { /* ok */ }
    throw error;
  }
}

function cleanupOldUpdateInstallers(destDir, currentVersion) {
  const removed = [];
  if (!destDir || !fs.existsSync(destDir)) return removed;
  const current = parseVersion(currentVersion);
  for (const entry of fs.readdirSync(destDir)) {
    const fullPath = path.join(destDir, entry);
    if (entry.endsWith('.part')) {
      try { fs.unlinkSync(fullPath); removed.push(entry); } catch (_) { /* ok */ }
      continue;
    }
    const match = /^Nexo\.Screen\.Setup\.([A-Za-z0-9._-]+)\.exe$/i.exec(entry);
    if (!match) continue;
    const fileVersion = parseVersion(match[1]);
    if (!current || !fileVersion || compareVersions(fileVersion, current) <= 0) {
      try { fs.unlinkSync(fullPath); removed.push(entry); } catch (_) { /* ok */ }
    }
  }
  return removed;
}

module.exports = {
  UPDATES_BRIDGE_URL,
  RELEASES_API_URL,
  RELEASES_PAGE_URL,
  parseVersion,
  compareVersions,
  isAllowedReleaseUrl,
  isAllowedDownloadUrl,
  pickInstallerAsset,
  pickLatestRelease,
  checkForUpdates,
  downloadUpdateInstaller,
  cleanupOldUpdateInstallers,
};
