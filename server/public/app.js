(() => {
  'use strict';

  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const finePointer = window.matchMedia('(hover: hover) and (pointer: fine)').matches;

  function formatSize(bytes) {
    const num = Number(bytes) || 0;
    if (num <= 0) return '';
    if (num < 1024 * 1024) return `${Math.round(num / 1024)} KB`;
    return `${(num / (1024 * 1024)).toFixed(1).replace('.', ',')} MB`;
  }

  // 1. Hidrata versão real e SHA-256 via /api/updates/latest
  async function hydrateLatestRelease() {
    const kicker = document.getElementById('release-version-label');
    const heroMeta = document.getElementById('hero-meta');
    const factVersion = document.getElementById('fact-version');
    const footerSha = document.getElementById('footer-sha');
    const heroBtnLabel = document.getElementById('hero-download-label');
    try {
      const res = await fetch('/api/updates/latest', { cache: 'no-store' });
      if (!res.ok) throw new Error('status ' + res.status);
      const data = await res.json();
      if (!data?.version) throw new Error('sem versao');

      const ver = 'v' + data.version;
      const bootSize = data.bootstrapper?.size ? formatSize(data.bootstrapper.size) : '';
      const fullSize = data.installer?.size ? formatSize(data.installer.size) : '';

      if (kicker) kicker.textContent = `WINDOWS 10 E 11 · ${ver}`;
      if (heroBtnLabel) heroBtnLabel.textContent = 'Baixar para Windows';
      if (factVersion) factVersion.textContent = `Versão atual: ${ver}`;

      const parts = [];
      if (bootSize) parts.push(`Instalador online ${bootSize}`);
      else if (fullSize) parts.push(`Instalador ${fullSize}`);
      else parts.push('Instalador online ~250 KB');
      parts.push('Sempre atualizado automaticamente');
      parts.push('SHA-256 verificado');
      if (heroMeta) heroMeta.textContent = parts.join(' · ');

      if (footerSha && data.installer?.sha256) {
        footerSha.textContent = `${ver} · SHA-256: ${data.installer.sha256.slice(0, 16)}…`;
        footerSha.title = data.installer.sha256;
      }
    } catch (_) {
      if (kicker) kicker.textContent = 'WINDOWS 10 E 11 (64-BIT)';
      if (factVersion) factVersion.textContent = 'Sempre na última versão';
    }
  }

  // 2. Barra de progresso de leitura + header vidro ao rolar (GPU-accelerated)
  const header = document.getElementById('site-header');
  const progressBar = document.getElementById('scroll-progress');
  let scrollTicking = false;
  function syncScrollUi() {
    scrollTicking = false;
    const y = window.scrollY || 0;
    if (header) header.classList.toggle('is-scrolled', y > 24);
    if (progressBar) {
      const docHeight = document.documentElement.scrollHeight - window.innerHeight;
      const ratio = docHeight > 0 ? Math.min(1, Math.max(0, y / docHeight)) : 0;
      progressBar.style.transform = `scaleX(${ratio})`;
    }
  }
  window.addEventListener('scroll', () => {
    if (!scrollTicking) {
      scrollTicking = true;
      requestAnimationFrame(syncScrollUi);
    }
  }, { passive: true });
  syncScrollUi();

  // 3. Revelação suave por seção via IntersectionObserver
  const revealNodes = document.querySelectorAll('.reveal');
  if (reducedMotion || !('IntersectionObserver' in window)) {
    revealNodes.forEach(el => el.classList.add('is-visible'));
  } else {
    const io = new IntersectionObserver((entries) => {
      entries.forEach(entry => {
        if (entry.isIntersecting) {
          entry.target.classList.add('is-visible');
          io.unobserve(entry.target);
        }
      });
    }, { threshold: 0.14, rootMargin: '0px 0px -48px 0px' });
    revealNodes.forEach(el => io.observe(el));
  }

  // 4. Hero spotlight suave seguindo o ponteiro
  const heroSection = document.getElementById('hero-section');
  const spotlight = document.getElementById('hero-spotlight');
  if (!reducedMotion && finePointer && heroSection && spotlight) {
    let targetX = 0, targetY = 0, curX = 0, curY = 0, active = false, rafId = 0;
    const animateSpot = () => {
      curX += (targetX - curX) * 0.12;
      curY += (targetY - curY) * 0.12;
      spotlight.style.left = `${curX}px`;
      spotlight.style.top = `${curY}px`;
      if (active || Math.abs(targetX - curX) > 0.5 || Math.abs(targetY - curY) > 0.5) {
        rafId = requestAnimationFrame(animateSpot);
      } else {
        rafId = 0;
      }
    };
    heroSection.addEventListener('pointerenter', (e) => {
      const rect = heroSection.getBoundingClientRect();
      targetX = curX = e.clientX - rect.left;
      targetY = curY = e.clientY - rect.top;
      active = true;
      spotlight.classList.add('is-active');
      if (!rafId) rafId = requestAnimationFrame(animateSpot);
    });
    heroSection.addEventListener('pointermove', (e) => {
      const rect = heroSection.getBoundingClientRect();
      targetX = e.clientX - rect.left;
      targetY = e.clientY - rect.top;
      if (!rafId) rafId = requestAnimationFrame(animateSpot);
    });
    heroSection.addEventListener('pointerleave', () => {
      active = false;
      spotlight.classList.remove('is-active');
    });
  }

  // 5. Tilt 3D sutil no palco do app e no cartão de perfil
  function attachSubtleTilt(el, maxDeg) {
    if (!el || reducedMotion || !finePointer) return;
    el.addEventListener('pointermove', (e) => {
      const rect = el.getBoundingClientRect();
      const px = ((e.clientX - rect.left) / rect.width) - 0.5;
      const py = ((e.clientY - rect.top) / rect.height) - 0.5;
      const rx = (-py * maxDeg).toFixed(2);
      const ry = (px * maxDeg).toFixed(2);
      el.style.transform = `rotateX(${rx}deg) rotateY(${ry}deg)`;
    });
    el.addEventListener('pointerleave', () => {
      el.style.transform = 'rotateX(0deg) rotateY(0deg)';
    });
  }
  attachSubtleTilt(document.getElementById('hero-tilt'), 4.5);
  attachSubtleTilt(document.getElementById('profile-tilt'), 7);

  // 6. Controle interativo do volume vertical (0-200%) reagindo no equalizador ao vivo
  const volSlider = document.getElementById('demo-vol-slider');
  const volLabel = document.getElementById('demo-vol-label');
  const stageEq = document.getElementById('stage-eq');
  if (volSlider && volLabel) {
    const syncVolume = () => {
      const v = Number(volSlider.value) || 0;
      volLabel.textContent = `${v}%`;
      volLabel.classList.toggle('is-boost', v > 100);
      if (stageEq) {
        stageEq.classList.toggle('is-muted', v === 0);
        const scale = Math.max(0.18, Math.min(1.5, v / 100));
        stageEq.style.setProperty('--vol-scale', scale.toFixed(2));
      }
    };
    volSlider.addEventListener('input', syncVolume);
    syncVolume();
  }

  // 7. Alternador interativo de tema do perfil com mudança de atmosfera da seção inteira
  const profileSection = document.getElementById('perfis');
  const demoCard = document.getElementById('demo-profile-card');
  const themeButtons = document.querySelectorAll('[data-demo-theme]');
  if (demoCard && themeButtons.length) {
    themeButtons.forEach(btn => {
      btn.addEventListener('click', () => {
        const theme = btn.dataset.demoTheme;
        demoCard.className = 'demo-profile-card theme-' + theme;
        if (profileSection) profileSection.dataset.mood = theme;
        themeButtons.forEach(b => b.classList.toggle('is-active', b === btn));
      });
    });
  }

  // 8. Logo volta ao topo com URL limpa (sem /#topo na barra de endereço)
  const brandHome = document.getElementById('brand-home');
  if (brandHome) {
    brandHome.addEventListener('click', (e) => {
      e.preventDefault();
      window.scrollTo({ top: 0, behavior: reducedMotion ? 'auto' : 'smooth' });
      if (window.location.hash) {
        history.replaceState(null, '', window.location.pathname || '/');
      }
    });
  }

  hydrateLatestRelease();
})();
