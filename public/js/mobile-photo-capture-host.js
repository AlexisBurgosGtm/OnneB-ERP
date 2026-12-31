/**
 * Captura de foto vía QR (teléfono → input file en el ERP).
 * Panel en card a la derecha del modal (columna split) sin cerrar SweetAlert.
 */
const MobilePhotoCaptureHost = {
  _pollTimer: null,
  _activeToken: null,
  _sessionDone: false,
  _closeSessionOnHide: true,
  _layoutPopup: null,
  _activeSplit: null,

  escapeHtml(text) {
    return String(text ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  },

  ensureStyles() {
    if (document.getElementById('mobile-photo-capture-styles')) return;
    const st = document.createElement('style');
    st.id = 'mobile-photo-capture-styles';
    st.textContent = `
      .swal2-popup.mobile-capture-layout-open {
        width: min(920px, 98vw) !important;
        max-width: 98vw;
      }
      .mobile-capture-split__qr-col .mobile-capture-qr-side {
        min-height: 120px;
      }
      .mobile-capture-split:not(.mobile-capture-split--qr-active) > .mobile-capture-split__qr-col {
        display: none !important;
      }
      .mobile-capture-split:not(.mobile-capture-split--qr-active) > .mobile-capture-split__main.col-lg-7 {
        flex: 0 0 100%;
        max-width: 100%;
      }
      .mobile-capture-qr-panel {
        padding: 0.25rem 0.15rem;
        text-align: center;
      }
      .mobile-capture-qr-panel__title {
        font-size: 0.9rem;
        font-weight: 600;
        margin: 0 0 0.35rem;
      }
      .mobile-capture-qr-overlay {
        position: fixed;
        inset: 0;
        z-index: 20100;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 1rem;
        background: color-mix(in srgb, #000 45%, transparent);
        backdrop-filter: blur(4px);
      }
      .mobile-capture-qr-overlay[hidden] { display: none !important; }
      .mobile-capture-qr-overlay .mobile-capture-qr-side {
        max-width: min(360px, 96vw);
        margin: 0;
        box-shadow: 0 12px 40px rgba(0,0,0,.25);
      }
    `;
    document.head.appendChild(st);
  },

  findSplitRoot(input) {
    return input?.closest?.('.mobile-capture-split') || null;
  },

  setSplitQrActive(split, on) {
    if (!split) return;
    split.classList.toggle('mobile-capture-split--qr-active', Boolean(on));
    if (on) this._activeSplit = split;
    else if (this._activeSplit === split) this._activeSplit = null;
  },

  clearSplitQrActive() {
    document.querySelectorAll('.mobile-capture-split--qr-active').forEach((el) => {
      el.classList.remove('mobile-capture-split--qr-active');
    });
    this._activeSplit = null;
  },

  ensureSplitLayout(input) {
    this.ensureStyles();
    const popup = input?.closest?.('.swal2-popup');
    let split = this.findSplitRoot(input);

    if (!split) {
      const mount = popup?.querySelector?.('.swal2-html-container');
      if (!mount) return null;
      split = document.createElement('div');
      split.className = 'mobile-capture-split row g-3';
      const main = document.createElement('div');
      main.className = 'mobile-capture-split__main col-lg-7';
      const qrCol = document.createElement('div');
      qrCol.className = 'mobile-capture-split__qr-col col-lg-5';
      const slot = document.createElement('div');
      slot.id = 'mobile-capture-qr-slot';
      slot.className = 'mobile-capture-qr-side card shadow-sm';
      slot.hidden = true;
      slot.innerHTML =
        '<div class="card-body py-3 px-2" id="mobile-capture-qr-slot-body"></div>';
      while (mount.firstChild) main.appendChild(mount.firstChild);
      qrCol.appendChild(slot);
      split.appendChild(main);
      split.appendChild(qrCol);
      mount.appendChild(split);
    }

    const slot = split.querySelector('#mobile-capture-qr-slot');
    if (popup) {
      popup.classList.add('mobile-capture-layout-open');
      this._layoutPopup = popup;
    }
    return { split, slot, popup };
  },

  getSlotBody(slot) {
    return slot?.querySelector('#mobile-capture-qr-slot-body') || slot;
  },

  buildPanelHtml({ title, hint, qrSrc, urlNoteHtml }) {
    return `
      <p class="mobile-capture-qr-panel__title">${this.escapeHtml(title)}</p>
      <p class="small text-muted mb-2">${this.escapeHtml(hint)}</p>
      ${urlNoteHtml || ''}
      <div class="my-2">
        <img src="${qrSrc}" alt="Código QR" width="240" height="240" class="border rounded bg-white w-100" style="max-width:240px;">
      </div>
      <p class="small text-muted mb-2" data-role="status">Esperando foto del teléfono…</p>
      <button type="button" class="btn btn-outline-secondary btn-sm" data-role="close">Cerrar QR</button>`;
  },

  bindPanelClose(panel) {
    panel.querySelector('[data-role="close"]')?.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.hideQrPanel();
    });
  },

  setPanelStatus(text) {
    const el = document.querySelector('[data-role="status"]');
    if (el) el.textContent = text || '';
  },

  hideQrPanel() {
    this.stopPolling();
    const token = this._activeToken;
    if (this._closeSessionOnHide && !this._sessionDone && token) {
      F.fetchJson(
        `/api/mobile-photo-capture/session/${encodeURIComponent(token)}/host-close`,
        { method: 'POST' }
      ).catch(() => {});
    }
    this._activeToken = null;
    this._closeSessionOnHide = true;

    const slot = document.getElementById('mobile-capture-qr-slot');
    if (slot) {
      slot.hidden = true;
      const body = this.getSlotBody(slot);
      if (body) body.innerHTML = '';
    }

    const overlay = document.getElementById('mobile-photo-capture-qr-overlay');
    if (overlay) {
      overlay.hidden = true;
      overlay.innerHTML = '';
    }

    if (this._layoutPopup) {
      this._layoutPopup.classList.remove('mobile-capture-layout-open');
      this._layoutPopup = null;
    }
    this.clearSplitQrActive();
  },

  stopPolling() {
    if (this._pollTimer) {
      clearInterval(this._pollTimer);
      this._pollTimer = null;
    }
  },

  applyFileToInput(input, file) {
    if (!input || !file) return;
    const dt = new DataTransfer();
    dt.items.add(file);
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  },

  async pollOnce(token, input, onPhoto) {
    const data = await F.fetchJson(
      `/api/mobile-photo-capture/session/${encodeURIComponent(token)}/status`,
      { cache: 'no-store' }
    );
    if (data.status === 'cancelled' || data.status === 'expired') {
      this.stopPolling();
      this._sessionDone = true;
      this.setPanelStatus('Captura cancelada en el teléfono.');
      setTimeout(() => this.hideQrPanel(), 700);
      return;
    }
    if (data.status !== 'uploaded' || !data.downloadUrl) return;
    this.stopPolling();
    const blob = await fetch(data.downloadUrl, { cache: 'no-store' }).then((r) => {
      if (!r.ok) throw new Error('No se pudo descargar la foto');
      return r.blob();
    });
    const file = new File(
      [blob],
      data.fileName || 'foto.jpg',
      { type: data.mimeType || blob.type || 'image/jpeg' }
    );
    this._sessionDone = true;
    this._closeSessionOnHide = false;
    if (typeof onPhoto === 'function') onPhoto(file);
    else this.applyFileToInput(input, file);
    this.setPanelStatus('Foto recibida en el formulario.');
    setTimeout(() => this.hideQrPanel(), 500);
  },

  openQrPanelOverlay({ input, title, hint, qrSrc, urlNoteHtml, session, onPhoto }) {
    this.ensureStyles();
    let overlay = document.getElementById('mobile-photo-capture-qr-overlay');
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.id = 'mobile-photo-capture-qr-overlay';
      overlay.className = 'mobile-capture-qr-overlay';
      document.body.appendChild(overlay);
    }
    overlay.hidden = false;
    overlay.innerHTML =
      '<div class="mobile-capture-qr-side card"><div class="card-body mobile-capture-qr-panel"></div></div>';
    const panel = overlay.querySelector('.mobile-capture-qr-panel');
    panel.innerHTML = this.buildPanelHtml({ title, hint, qrSrc, urlNoteHtml });
    this.bindPanelClose(panel);
    this.startPolling(session, input, onPhoto);
  },

  openQrPanel({ input, title, hint, qrSrc, urlNoteHtml, session, onPhoto }) {
    const layout = this.ensureSplitLayout(input);
    if (!layout?.slot) {
      this.openQrPanelOverlay({ input, title, hint, qrSrc, urlNoteHtml, session, onPhoto });
      return;
    }
    const { slot, popup, split } = layout;
    slot.hidden = false;
    this.setSplitQrActive(split, true);
    if (popup) this._layoutPopup = popup;
    const body = this.getSlotBody(slot);
    body.innerHTML = `<div class="mobile-capture-qr-panel">${this.buildPanelHtml({
      title,
      hint,
      qrSrc,
      urlNoteHtml,
    })}</div>`;
    this.bindPanelClose(body.querySelector('.mobile-capture-qr-panel'));
    this.startPolling(session, input, onPhoto);
  },

  startPolling(session, input, onPhoto) {
    this.stopPolling();
    this._sessionDone = false;
    this._closeSessionOnHide = true;
    this._activeToken = session.token;
    this._pollTimer = setInterval(() => {
      this.pollOnce(session.token, input, onPhoto).catch((err) => {
        this.stopPolling();
        this.setPanelStatus(err.message || 'Error al recibir foto');
      });
    }, 1200);
  },

  async openForFileInput(options = {}) {
    const input = options.input;
    if (!input) {
      F.toast('No hay campo de imagen', 'warning');
      return;
    }
    const purpose = options.purpose || 'generic';
    const title = options.title || 'Foto con el teléfono';
    const hint =
      options.hint ||
      'Escanee el código QR con la cámara del teléfono. Tome la foto y pulse Enviar.';

    this.hideQrPanel();

    let session;
    try {
      session = await F.fetchJson('/api/mobile-photo-capture/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          purpose,
          origin: window.location.origin,
        }),
      });
    } catch (err) {
      F.toast(err.message || 'No se pudo iniciar captura', 'error');
      return;
    }

    if (session.loopbackQr) {
      const list = (session.suggestedOrigins || []).slice(0, 3).join(', ');
      F.toast(
        list
          ? `Use en el ERP una IP de red (no localhost). Ej.: ${list}`
          : 'Configure MOBILE_CAPTURE_PUBLIC_ORIGIN en .env',
        'warning'
      );
      return;
    }

    const qrSrc = `/api/qr?size=240&data=${encodeURIComponent(session.captureUrl)}`;
    const urlNote = session.publicOrigin
      ? `<p class="small text-muted mb-2">Teléfono:<br><code class="user-select-all">${this.escapeHtml(session.publicOrigin)}</code></p>`
      : '';

    const onPhoto =
      typeof options.onPhoto === 'function'
        ? options.onPhoto
        : (file) => this.applyFileToInput(input, file);

    this.openQrPanel({
      input,
      title,
      hint,
      qrSrc,
      urlNoteHtml: urlNote,
      session,
      onPhoto,
    });
  },

  wireQrButton({ button, input, purpose, title, hint, onPhoto }) {
    if (!button || !input) return;
    if (button.dataset.mobilePhotoQrWired === '1') return;
    button.dataset.mobilePhotoQrWired = '1';
    button.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.openForFileInput({ input, purpose, title, hint, onPhoto }).catch((err) => {
        F.toast(err?.message || 'No se pudo abrir captura por QR', 'error');
      });
    });
  },
};