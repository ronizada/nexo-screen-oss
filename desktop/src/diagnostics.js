'use strict';

// Registro deliberadamente restrito: nenhuma propriedade arbitrária, SDP, candidato
// bruto, endereço de rede, token ou código da sala atravessa esta fronteira.
(function initDiagnostics(root) {
  const VERSION = '0.4.3';
  const MAX_ENTRIES = 500;
  const ALLOWED_TEXT = new Set([
    'peer', 'direction', 'offer', 'phase', 'ice', 'connection', 'signaling',
    'gathering', 'candidateType', 'localType', 'remoteType', 'transport',
    'kind', 'result', 'state', 'reason',
  ]);
  const ALLOWED_NUMBER = new Set([
    'attempt', 'delayMs', 'queued', 'errorCode', 'count', 'rttMs', 'fps',
    'packetsLost', 'bytesSent', 'bytesReceived', 'stunCount', 'turnCount',
  ]);
  const SAFE_TEXT = /^[a-zA-Z0-9_-]{1,80}$/;

  class NexoDiagnostics {
    constructor(clock = () => new Date()) {
      this.clock = clock;
      this.entries = [];
      this.peerLabels = new Map();
    }

    peer(id) {
      if (!this.peerLabels.has(id)) this.peerLabels.set(id, `P${this.peerLabels.size + 1}`);
      return this.peerLabels.get(id);
    }

    add(event, data = {}) {
      if (typeof event !== 'string' || !SAFE_TEXT.test(event)) return;
      const fields = {};
      for (const [key, value] of Object.entries(data)) {
        if (ALLOWED_TEXT.has(key) && typeof value === 'string' && SAFE_TEXT.test(value)) fields[key] = value;
        if (ALLOWED_NUMBER.has(key) && typeof value === 'number' && Number.isFinite(value))
          fields[key] = Math.max(0, Math.round(value));
      }
      this.entries.push({ at: this.clock().toISOString(), event, ...fields });
      if (this.entries.length > MAX_ENTRIES) this.entries.splice(0, this.entries.length - MAX_ENTRIES);
    }

    snapshot(peers = []) {
      return { app: 'Nexo Screen', version: VERSION, exportedAt: this.clock().toISOString(),
        notice: 'Relatório técnico: sem IPs, nomes, códigos de sala, credenciais, SDP, ICE bruto, áudio ou vídeo.',
        peers, entries: this.entries.slice(),
      };
    }

    clear() { this.entries.length = 0; }
  }

  root.NexoDiagnostics = NexoDiagnostics;
  if (typeof module !== 'undefined' && module.exports) module.exports = { NexoDiagnostics };
})(typeof window === 'undefined' ? globalThis : window);
