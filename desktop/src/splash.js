'use strict';

const card = document.getElementById('splash-card');
const statusEl = document.getElementById('splash-status');
const detailEl = document.getElementById('splash-detail');
const progressWrap = document.getElementById('splash-progress-wrap');
const progressFill = document.getElementById('splash-progress-fill');
const versionEl = document.getElementById('splash-version');
const closeBtn = document.getElementById('splash-close');

function applyState(state) {
  if (!state) return;
  card.dataset.phase = state.phase || 'checking';
  if (state.status) statusEl.textContent = state.status;
  detailEl.textContent = state.detail || '';
  if (state.version) versionEl.textContent = `v${state.version}`;

  if (state.showProgress) {
    progressWrap.classList.remove('hidden');
    if (state.indeterminate) {
      progressWrap.classList.add('is-indeterminate');
      progressWrap.removeAttribute('aria-valuenow');
      progressFill.style.width = '';
    } else {
      progressWrap.classList.remove('is-indeterminate');
      const pct = Math.max(0, Math.min(100, Math.round(Number(state.percent) || 0)));
      progressWrap.setAttribute('aria-valuenow', String(pct));
      progressFill.style.width = `${pct}%`;
    }
  } else {
    progressWrap.classList.add('hidden');
    progressWrap.classList.remove('is-indeterminate');
  }
}

closeBtn.addEventListener('click', () => window.nexoSplash?.close?.());

window.nexoSplash?.onState?.(applyState);
window.nexoSplash?.ready?.().then(applyState).catch(() => {});
