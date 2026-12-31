/** Panel lateral de avisos — banner deslizable desde la derecha. */
const OnnebPublicidad = {
  DEFAULT_MS: 7000,
  IMAGE_URL: 'http://alexissoporte-001-site1.etempurl.com/publicidad',
  _hideTimer: null,
  _root: null,
  _body: null,

  escapeHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  },

  ensureElements() {
    if (this._root) return;
    this._root = document.getElementById('onneb-publicidad');
    this._body = document.getElementById('onneb-publicidad-body');
    const closeBtn = document.getElementById('onneb-publicidad-close');
    closeBtn?.addEventListener('click', (e) => {
      e.preventDefault();
      this.hide();
    });
    const reopenBtn = document.getElementById('btn-publicidad-reopen');
    reopenBtn?.addEventListener('click', (e) => {
      e.preventDefault();
      this.showAfterLogin();
    });
  },

  clearTimer() {
    if (this._hideTimer) clearTimeout(this._hideTimer);
    this._hideTimer = null;
  },

  imageSrc() {
    return `${this.IMAGE_URL}?_=${Date.now()}`;
  },

  /**
   * @param {{ html?: string, durationMs?: number }} [opts]
   */
  show(opts = {}) {
    this.ensureElements();
    if (!this._root || !this._body) return;
    const html = opts.html != null ? String(opts.html) : '';
    this._body.innerHTML = html;
    this.clearTimer();
    this._root.hidden = false;
    requestAnimationFrame(() => {
      this._root.classList.add('is-visible');
    });
    const ms = Number(opts.durationMs);
    const duration = Number.isFinite(ms) && ms > 0 ? ms : this.DEFAULT_MS;
    this._hideTimer = setTimeout(() => this.hide(), duration);
  },

  hide() {
    this.clearTimer();
    if (!this._root) return;
    this._root.classList.remove('is-visible');
    window.setTimeout(() => {
      if (!this._root.classList.contains('is-visible')) this._root.hidden = true;
    }, 420);
  },

  /** Cada vez que se entra al ERP (login o recarga con sesión). */
  showAfterLogin() {
    this.show({
      durationMs: this.DEFAULT_MS,
      html: `<img class="onneb-publicidad-img" src="${this.escapeHtml(this.imageSrc())}" alt="">`,
    });
  },

  resetSessionFlag() {
    this.hide();
  },

  init() {
    this.ensureElements();
  },
};

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => OnnebPublicidad.init());
  } else {
    OnnebPublicidad.init();
  }
}
