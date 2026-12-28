(() => {
  'use strict';

  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const finePointer = window.matchMedia('(hover: hover) and (pointer: fine)').matches;

  let latestShaFull = '';
  let latestShaDefaultLabel = 'SHA-256 verificado em todas as releases';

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
    const footerShaBtn = document.getElementById('footer-sha-btn');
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
      if (factVersion) factVersion.textContent = `Versão Atual: ${ver}`;

      const parts = [];
      if (bootSize) parts.push(`Instalador online ${bootSize}`);
      else if (fullSize) parts.push(`Instalador ${fullSize}`);
      else parts.push('Instalador online ~250 KB');
      parts.push('Sempre atualizado automaticamente');
      parts.push('SHA-256 verificado');
      if (heroMeta) heroMeta.textContent = parts.join(' · ');

      if (footerSha && data.installer?.sha256) {
        latestShaFull = data.installer.sha256;
        latestShaDefaultLabel = `${ver} · SHA-256: ${latestShaFull.slice(0, 16)}…`;
        footerSha.textContent = latestShaDefaultLabel;
        if (footerShaBtn) footerShaBtn.title = `Copiar SHA-256 completo: ${latestShaFull}`;
      }
    } catch (_) {
      if (kicker) kicker.textContent = 'WINDOWS 10 E 11 (64-BIT)';
      if (factVersion) factVersion.textContent = 'Sempre na última versão';
    }
  }

  // 2. Barra de progresso, header vidro e seção ativa na navbar (determinístico no scroll)
  const header = document.getElementById('site-header');
  const progressBar = document.getElementById('scroll-progress');
  const navLinks = new Map(
    [...document.querySelectorAll('[data-nav-link]')].map(a => [a.dataset.navLink, a])
  );
  const navSections = [...document.querySelectorAll('[data-nav-section]')];
  function setActiveNav(id) {
    navLinks.forEach((link, key) => link.classList.toggle('is-active', key === id));
  }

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
    if (navSections.length) {
      if (y < 220) {
        setActiveNav('');
      } else {
        const triggerY = window.innerHeight * 0.42;
        let current = '';
        for (const sec of navSections) {
          if (sec.getBoundingClientRect().top <= triggerY) {
            current = sec.dataset.navSection || '';
          }
        }
        setActiveNav(current);
      }
    }
  }
  window.addEventListener('scroll', () => {
    if (!scrollTicking) {
      scrollTicking = true;
      requestAnimationFrame(syncScrollUi);
    }
  }, { passive: true });
  syncScrollUi();

  // 3. Revelação suave + pausa de animações off-screen
  const revealNodes = document.querySelectorAll('.reveal');

  if (reducedMotion || !('IntersectionObserver' in window)) {
    revealNodes.forEach(el => el.classList.add('is-visible'));
  } else {
    const revealIo = new IntersectionObserver((entries) => {
      entries.forEach(entry => {
        if (entry.isIntersecting) {
          entry.target.classList.add('is-visible');
          revealIo.unobserve(entry.target);
        }
      });
    }, { threshold: 0.12, rootMargin: '0px 0px -40px 0px' });
    revealNodes.forEach(el => revealIo.observe(el));

    const animatedSections = document.querySelectorAll('#hero-section, #recursos, #instalador');
    const visIo = new IntersectionObserver((entries) => {
      entries.forEach(entry => {
        entry.target.classList.toggle('is-offscreen', !entry.isIntersecting);
      });
    }, { threshold: 0.01 });
    animatedSections.forEach(sec => visIo.observe(sec));
  }

  // 4. Hero spotlight compositor-only (translate3d, zero layout thrash)
  const heroSection = document.getElementById('hero-section');
  const spotlight = document.getElementById('hero-spotlight');
  if (!reducedMotion && finePointer && heroSection && spotlight) {
    const half = 240;
    let targetX = 0, targetY = 0, curX = 0, curY = 0, active = false, rafId = 0;
    const animateSpot = () => {
      curX += (targetX - curX) * 0.14;
      curY += (targetY - curY) * 0.14;
      spotlight.style.transform = `translate3d(${(curX - half).toFixed(1)}px, ${(curY - half).toFixed(1)}px, 0)`;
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

  // 5. Tilt 3D amortecido (interpolação suave por rAF)
  function attachDampedTilt(el, maxDeg) {
    if (!el || reducedMotion || !finePointer) return;
    let targetRx = 0, targetRy = 0, curRx = 0, curRy = 0, rafId = 0;
    const tick = () => {
      curRx += (targetRx - curRx) * 0.14;
      curRy += (targetRy - curRy) * 0.14;
      el.style.transform = `rotateX(${curRx.toFixed(2)}deg) rotateY(${curRy.toFixed(2)}deg)`;
      if (Math.abs(targetRx - curRx) > 0.03 || Math.abs(targetRy - curRy) > 0.03) {
        rafId = requestAnimationFrame(tick);
      } else {
        curRx = targetRx;
        curRy = targetRy;
        el.style.transform = (curRx === 0 && curRy === 0)
          ? ''
          : `rotateX(${curRx.toFixed(2)}deg) rotateY(${curRy.toFixed(2)}deg)`;
        rafId = 0;
      }
    };
    el.addEventListener('pointermove', (e) => {
      const rect = el.getBoundingClientRect();
      const px = ((e.clientX - rect.left) / rect.width) - 0.5;
      const py = ((e.clientY - rect.top) / rect.height) - 0.5;
      targetRx = -py * maxDeg;
      targetRy = px * maxDeg;
      if (!rafId) rafId = requestAnimationFrame(tick);
    });
    el.addEventListener('pointerleave', () => {
      targetRx = 0;
      targetRy = 0;
      if (!rafId) rafId = requestAnimationFrame(tick);
    });
  }
  attachDampedTilt(document.getElementById('hero-tilt'), 2.8);
  attachDampedTilt(document.getElementById('profile-tilt'), 4.5);

  // 6. Botões CTA com atração magnética sutil (máx 4px amortecido via rAF)
  if (!reducedMotion && finePointer) {
    document.querySelectorAll('[data-magnetic]').forEach(btn => {
      let tx = 0, ty = 0, cx = 0, cy = 0, raf = 0;
      const maxShift = 4;
      const step = () => {
        cx += (tx - cx) * 0.2;
        cy += (ty - cy) * 0.2;
        btn.style.transform = `translate3d(${cx.toFixed(2)}px, ${cy.toFixed(2)}px, 0)`;
        if (Math.abs(tx - cx) > 0.05 || Math.abs(ty - cy) > 0.05) {
          raf = requestAnimationFrame(step);
        } else {
          cx = tx;
          cy = ty;
          btn.style.transform = (cx === 0 && cy === 0) ? '' : `translate3d(${cx.toFixed(2)}px, ${cy.toFixed(2)}px, 0)`;
          raf = 0;
        }
      };
      btn.addEventListener('pointermove', (e) => {
        const r = btn.getBoundingClientRect();
        tx = (((e.clientX - r.left) / r.width) - 0.5) * 2 * maxShift;
        ty = (((e.clientY - r.top) / r.height) - 0.5) * 2 * maxShift;
        if (!raf) raf = requestAnimationFrame(step);
      });
      btn.addEventListener('pointerleave', () => {
        tx = 0;
        ty = 0;
        if (!raf) raf = requestAnimationFrame(step);
      });
    });
  }

  // 7. Palco interativo: volume (0-200%), mute, Modo Grade e seleção de membro
  const winStage = document.getElementById('win-stage');
  const stageSingle = document.getElementById('stage-single');
  const stageGrid = document.getElementById('stage-grid');
  const gridBtn = document.getElementById('demo-grid-btn');
  const stageLiveName = document.getElementById('stage-live-name');
  const stageTelemetry = document.getElementById('stage-telemetry');
  const volSlider = document.getElementById('demo-vol-slider');
  const volLabel = document.getElementById('demo-vol-label');
  const muteBtn = document.getElementById('demo-mute-btn');
  const stageEq = document.getElementById('stage-eq');
  const stageCaption = document.getElementById('stage-caption');
  const memberButtons = document.querySelectorAll('[data-demo-member]');

  let gridMode = false;
  let activeMemberName = 'Lucas';
  let activeMemberStatus = 'Transmitindo';
  let activeMemberSpec = '1440p · 60 fps · 11 ms';

  function syncStageHeader() {
    if (gridMode) {
      if (stageLiveName) stageLiveName.textContent = 'Modo Grade · 2 ao vivo';
      if (stageTelemetry) stageTelemetry.textContent = 'P2P Direto · 11 ms';
    } else {
      if (stageLiveName) stageLiveName.textContent = `${activeMemberName} · ${activeMemberStatus}`;
      if (stageTelemetry) stageTelemetry.textContent = activeMemberSpec;
    }
  }

  if (gridBtn && stageSingle && stageGrid) {
    gridBtn.addEventListener('click', () => {
      gridMode = !gridMode;
      gridBtn.classList.toggle('is-on', gridMode);
      gridBtn.setAttribute('aria-pressed', String(gridMode));
      stageSingle.hidden = gridMode;
      stageGrid.hidden = !gridMode;
      syncStageHeader();
    });
  }

  if (memberButtons.length) {
    memberButtons.forEach(btn => {
      btn.addEventListener('click', () => {
        activeMemberName = btn.dataset.demoMember || 'Lucas';
        activeMemberStatus = btn.dataset.demoStatus || 'Transmitindo';
        activeMemberSpec = btn.dataset.demoSpec || '1440p · 60 fps · 11 ms';
        memberButtons.forEach(other => {
          const on = other === btn;
          other.classList.toggle('is-active', on);
          other.setAttribute('aria-pressed', String(on));
        });
        if (gridMode && gridBtn && stageSingle && stageGrid) {
          gridMode = false;
          gridBtn.classList.remove('is-on');
          gridBtn.setAttribute('aria-pressed', 'false');
          stageSingle.hidden = false;
          stageGrid.hidden = true;
        }
        syncStageHeader();
      });
    });
  }

  if (volSlider && volLabel) {
    let lastNonZero = 100;
    const gridBars = document.querySelectorAll('.grid-tile-bars');
    const syncVolume = () => {
      const v = Number(volSlider.value) || 0;
      if (v > 0) lastNonZero = v;
      volLabel.textContent = `${v}%`;
      volLabel.classList.toggle('is-boost', v > 100);
      if (muteBtn) {
        muteBtn.classList.toggle('is-muted', v === 0);
        muteBtn.setAttribute('aria-pressed', String(v === 0));
      }
      if (winStage) winStage.classList.toggle('is-muted', v === 0);
      const scale = Math.max(0.22, Math.min(1.18, 0.22 + (v / 200) * 0.96));
      if (stageEq) {
        stageEq.classList.toggle('is-muted', v === 0);
        stageEq.style.setProperty('--vol-scale', scale.toFixed(2));
      }
      gridBars.forEach(el => el.style.setProperty('--vol-scale', scale.toFixed(2)));
      if (stageCaption) {
        if (v === 0) stageCaption.textContent = 'Áudio silenciado · clique no som para restaurar';
        else if (v > 100) stageCaption.textContent = `Boost ativo em ${v}% · limitador suave sem distorção`;
        else stageCaption.textContent = 'Áudio nativo isolado · teste o dock e os membros';
      }
    };
    volSlider.addEventListener('input', syncVolume);
    if (muteBtn) {
      muteBtn.addEventListener('click', () => {
        const cur = Number(volSlider.value) || 0;
        volSlider.value = cur === 0 ? String(lastNonZero || 100) : '0';
        syncVolume();
      });
    }
    syncVolume();
  }

  // 8. Simulador interativo de Isolamento WASAPI (Ativo vs Eco)
  const audioCompare = document.getElementById('audio-compare');
  const wasapiToggle = document.getElementById('wasapi-toggle');
  const wasapiToggleLabel = document.getElementById('wasapi-toggle-label');
  const discordTrackState = document.getElementById('discord-track-state');
  if (audioCompare && wasapiToggle) {
    let wasapiOn = true;
    wasapiToggle.addEventListener('click', () => {
      wasapiOn = !wasapiOn;
      audioCompare.classList.toggle('is-leaking', !wasapiOn);
      wasapiToggle.classList.toggle('is-on', wasapiOn);
      wasapiToggle.setAttribute('aria-pressed', String(wasapiOn));
      if (wasapiToggleLabel) wasapiToggleLabel.textContent = wasapiOn ? 'WASAPI Ativo' : 'Sem Isolamento';
      if (discordTrackState) {
        discordTrackState.textContent = wasapiOn ? 'Excluído · 0 dB' : 'Vazando · Eco Detectado';
      }
    });
  }

  // 9. Alternador interativo de tema do perfil com feedback tátil
  const profileSection = document.getElementById('perfis');
  const demoCard = document.getElementById('demo-profile-card');
  const themeButtons = document.querySelectorAll('[data-demo-theme]');
  if (demoCard && themeButtons.length) {
    let switchTimer = 0;
    themeButtons.forEach(btn => {
      btn.addEventListener('click', () => {
        const theme = btn.dataset.demoTheme;
        if (!reducedMotion) {
          clearTimeout(switchTimer);
          demoCard.classList.add('is-switching');
          switchTimer = setTimeout(() => demoCard.classList.remove('is-switching'), 130);
        }
        demoCard.className = 'demo-profile-card theme-' + theme + (demoCard.classList.contains('is-switching') ? ' is-switching' : '');
        if (profileSection) profileSection.dataset.mood = theme;
        themeButtons.forEach(b => {
          const active = b === btn;
          b.classList.toggle('is-active', active);
          b.setAttribute('aria-pressed', String(active));
        });
      });
    });
  }

  // 10. Botão SHA-256 copiável no rodapé
  const shaBtn = document.getElementById('footer-sha-btn');
  const shaLabel = document.getElementById('footer-sha');
  if (shaBtn && shaLabel) {
    let copyTimer = 0;
    shaBtn.addEventListener('click', async () => {
      if (!latestShaFull || !navigator.clipboard?.writeText) return;
      try {
        await navigator.clipboard.writeText(latestShaFull);
        clearTimeout(copyTimer);
        shaBtn.classList.add('is-copied');
        shaLabel.textContent = 'SHA-256 Copiado';
        copyTimer = setTimeout(() => {
          shaBtn.classList.remove('is-copied');
          shaLabel.textContent = latestShaDefaultLabel;
        }, 2000);
      } catch (_) { /* ignore */ }
    });
  }

  // 11. Logo volta ao topo com URL limpa
  const brandHome = document.getElementById('brand-home');
  if (brandHome) {
    brandHome.addEventListener('click', (e) => {
      e.preventDefault();
      window.scrollTo({ top: 0, behavior: reducedMotion ? 'auto' : 'smooth' });
      setActiveNav('');
      if (window.location.hash) {
        history.replaceState(null, '', window.location.pathname || '/');
      }
    });
  }

  hydrateLatestRelease();
})();
