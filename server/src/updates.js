'use strict';

const DEFAULT_REPO = 'ronizada/nexo-screen-oss';
const CACHE_TTL_MS = 60_000;
const ALLOWED_REDIRECT_HOSTS = new Set([
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'github-releases.githubusercontent.com',
  'github.com',
]);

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

function pickInstallerAsset(assets) {
  if (!Array.isArray(assets)) return null;
  for (const asset of assets) {
    const name = String(asset?.name || '');
    const id = String(asset?.id || '');
    if (!/^\d{1,15}$/.test(id)) continue;
    if (!/^Nexo\.Screen\.Setup\.[A-Za-z0-9._-]+\.exe$/i.test(name)) continue;
    if (/uninstaller/i.test(name)) continue;
    const digestMatch = /^sha256:([a-f0-9]{64})$/i.exec(String(asset?.digest || '').trim());
    return {
      assetId: id,
      name,
      size: Math.max(0, Number(asset?.size) || 0),
      sha256: digestMatch ? digestMatch[1].toLowerCase() : null,
    };
  }
  return null;
}

function pickBootstrapperAsset(assets) {
  if (!Array.isArray(assets)) return null;
  for (const asset of assets) {
    const name = String(asset?.name || '');
    const id = String(asset?.id || '');
    if (!/^\d{1,15}$/.test(id)) continue;
    if (!/^NexoScreenSetup\.exe$/i.test(name)) continue;
    const digestMatch = /^sha256:([a-f0-9]{64})$/i.exec(String(asset?.digest || '').trim());
    return {
      assetId: id,
      name,
      size: Math.max(0, Number(asset?.size) || 0),
      sha256: digestMatch ? digestMatch[1].toLowerCase() : null,
    };
  }
  return null;
}

function findLatestBootstrapper(releases) {
  const list = Array.isArray(releases) ? releases : [];
  for (const item of list) {
    if (!item || item.draft) continue;
    const picked = pickBootstrapperAsset(item.assets);
    if (picked) return picked;
  }
  return null;
}

function pickLatestRelease(releases, currentVersion, repo = DEFAULT_REPO) {
  const current = parseVersion(currentVersion);
  const allowPrerelease = !current || !!current.preTag;
  const list = Array.isArray(releases) ? releases : [];
  const releasesPage = `https://github.com/${repo}/releases`;
  let best = null;

  for (const item of list) {
    if (!item || item.draft) continue;
    if (item.prerelease && !allowPrerelease) continue;
    const parsed = parseVersion(item.tag_name || item.name);
    if (!parsed) continue;
    if (!best || compareVersions(parsed, best.parsed) > 0) {
      best = {
        parsed,
        version: parsed.normalized,
        title: String(item.name || item.tag_name || '').slice(0, 120),
        url: typeof item.html_url === 'string' && item.html_url.startsWith(`https://github.com/${repo}/releases`)
          ? item.html_url
          : releasesPage,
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
      url: releasesPage,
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

function isAllowedRedirectLocation(rawUrl) {
  if (typeof rawUrl !== 'string' || rawUrl.length > 2000) return false;
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'https:' && ALLOWED_REDIRECT_HOSTS.has(parsed.hostname);
  } catch (_) {
    return false;
  }
}

function createUpdatesHandler({
  fail,
  json,
  limit,
  telemetry = null,
  fetchImpl = globalThis.fetch,
  getToken = () => process.env.GITHUB_RELEASES_TOKEN || process.env.GITHUB_TOKEN || '',
  repo = process.env.GITHUB_RELEASES_REPO || DEFAULT_REPO,
} = {}) {
  let cache = { fetchedAt: 0, releases: null, webRelease: null };

  function githubHeaders(accept = 'application/vnd.github+json') {
    const token = String(getToken() || '').trim();
    return {
      Accept: accept,
      'User-Agent': 'Nexo-Screen-Server',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    };
  }

  async function loadReleases({ force = false } = {}) {
    if (!force && cache.releases && Date.now() - cache.fetchedAt < CACHE_TTL_MS) {
      return cache.releases;
    }
    const response = await fetchImpl(`https://api.github.com/repos/${repo}/releases?per_page=30`, {
      method: 'GET',
      headers: githubHeaders('application/vnd.github+json'),
      signal: AbortSignal.timeout(8000),
    });
    if (response.status === 404 || response.status === 401 || response.status === 403) {
      const hasToken = !!String(getToken() || '').trim();
      throw fail(
        hasToken ? 'UPDATES_FORBIDDEN' : 'UPDATES_UNCONFIGURED',
        hasToken
          ? 'O token do GitHub configurado no servidor não tem permissão para ler releases.'
          : 'Configure a variável GITHUB_TOKEN no servidor para liberar o auto-update de repositórios privados.',
        503
      );
    }
    if (!response.ok) {
      throw fail('UPDATES_UPSTREAM', `GitHub respondeu com status ${response.status}.`, 502);
    }
    const releases = await response.json();
    if (!Array.isArray(releases)) {
      throw fail('UPDATES_UPSTREAM', 'Resposta inválida do GitHub Releases.', 502);
    }
    cache = { fetchedAt: Date.now(), releases, webRelease: cache.webRelease };
    return releases;
  }

  async function resolveBootstrapper(releases) {
    const inList = findLatestBootstrapper(releases);
    if (inList) return inList;
    if (cache.webRelease && Date.now() - cache.fetchedAt < CACHE_TTL_MS) {
      return pickBootstrapperAsset(cache.webRelease.assets);
    }
    try {
      const res = await fetchImpl(`https://api.github.com/repos/${repo}/releases/tags/web-installer`, {
        method: 'GET',
        headers: githubHeaders('application/vnd.github+json'),
        signal: AbortSignal.timeout(5000),
      });
      if (res.ok) {
        const tagRelease = await res.json();
        cache.webRelease = tagRelease;
        return pickBootstrapperAsset(tagRelease?.assets);
      }
    } catch (_) { /* fallback abaixo */ }
    return null;
  }

  function findApprovedAsset(releases, assetId) {
    for (const item of releases) {
      if (!item || item.draft) continue;
      const installer = pickInstallerAsset(item.assets);
      if (installer && installer.assetId === assetId) return installer;
      const bootstrapper = pickBootstrapperAsset(item.assets);
      if (bootstrapper && bootstrapper.assetId === assetId) return bootstrapper;
    }
    if (cache.webRelease && !cache.webRelease.draft) {
      const bootstrapper = pickBootstrapperAsset(cache.webRelease.assets);
      if (bootstrapper && bootstrapper.assetId === assetId) return bootstrapper;
    }
    return null;
  }

  async function redirectToAsset(res, assetId) {
    const upstream = await fetchImpl(`https://api.github.com/repos/${repo}/releases/assets/${assetId}`, {
      method: 'GET',
      headers: githubHeaders('application/octet-stream'),
      redirect: 'manual',
      signal: AbortSignal.timeout(10000),
    });
    const location = upstream.headers?.get?.('location');
    if (upstream.status >= 300 && upstream.status < 400 && isAllowedRedirectLocation(location)) {
      res.writeHead(302, {
        location,
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      });
      res.end();
      return;
    }
    throw fail('UPDATES_DOWNLOAD_FAILED', 'Não foi possível gerar o link temporário do instalador.', 502);
  }

  return async function updatesHandler(req, res, route) {
    const isUpdatesRoute = route.startsWith('/api/updates');
    const isDownloadRoute = route === '/download/latest' || route === '/download/web-installer' || route === '/download/setup';
    if (!isUpdatesRoute && !isDownloadRoute) return false;
    if (req.method !== 'GET') throw fail('METHOD', 'Método não permitido.', 405);
    limit?.(req);

    const host = req.headers.host || 'localhost:8080';
    const proto = req.headers['x-forwarded-proto'] || (/^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(host) ? 'http' : 'https');

    if (route === '/api/updates/check' || route === '/api/updates/latest') {
      const parsedUrl = new URL(req.url, 'http://localhost');
      const current = route === '/api/updates/check'
        ? String(parsedUrl.searchParams.get('current') || '').trim().slice(0, 40)
        : '';
      if (current) telemetry?.recordVersion?.(current);
      const releases = await loadReleases();
      const result = pickLatestRelease(releases, current, repo);
      if (result.installer?.assetId) {
        result.installer = {
          ...result.installer,
          url: `${proto}://${host}/api/updates/download/${result.installer.assetId}`,
        };
      }
      if (route === '/api/updates/latest') {
        const boot = await resolveBootstrapper(releases);
        return json(res, 200, {
          ok: true,
          version: result.latestVersion,
          title: result.title,
          prerelease: result.prerelease,
          publishedAt: result.publishedAt,
          installer: result.installer,
          bootstrapper: boot ? {
            ...boot,
            url: `${proto}://${host}/api/updates/download/${boot.assetId}`,
          } : null,
          directDownloadUrl: `${proto}://${host}/download/latest`,
          webInstallerUrl: `${proto}://${host}/download/web-installer`,
        });
      }
      return json(res, 200, result);
    }

    if (route === '/download/latest') {
      const releases = await loadReleases();
      const latest = pickLatestRelease(releases, '', repo);
      if (!latest.installer?.assetId) {
        throw fail('ASSET_NOT_FOUND', 'Nenhum instalador publicado encontrado.', 404);
      }
      telemetry?.recordDownload?.('full', latest.latestVersion || '');
      return redirectToAsset(res, latest.installer.assetId);
    }

    if (route === '/download/web-installer' || route === '/download/setup') {
      const releases = await loadReleases();
      const boot = await resolveBootstrapper(releases);
      const latest = pickLatestRelease(releases, '', repo);
      if (boot?.assetId) {
        telemetry?.recordDownload?.('web', latest.latestVersion || '');
        return redirectToAsset(res, boot.assetId);
      }
      if (latest.installer?.assetId) {
        telemetry?.recordDownload?.('full', latest.latestVersion || '');
        return redirectToAsset(res, latest.installer.assetId);
      }
      throw fail('ASSET_NOT_FOUND', 'Nenhum instalador publicado encontrado.', 404);
    }

    const dlMatch = /^\/api\/updates\/download\/(\d{1,15})$/.exec(route);
    if (dlMatch) {
      const assetId = dlMatch[1];
      let releases = await loadReleases();
      let asset = findApprovedAsset(releases, assetId);
      if (!asset) {
        releases = await loadReleases({ force: true });
        asset = findApprovedAsset(releases, assetId);
      }
      if (!asset) {
        throw fail('ASSET_NOT_FOUND', 'Instalador não encontrado nas releases oficiais.', 404);
      }
      return redirectToAsset(res, assetId);
    }

    throw fail('NOT_FOUND', 'Rota não encontrada.', 404);
  };
}

module.exports = {
  parseVersion,
  compareVersions,
  pickInstallerAsset,
  pickBootstrapperAsset,
  pickLatestRelease,
  createUpdatesHandler,
};
