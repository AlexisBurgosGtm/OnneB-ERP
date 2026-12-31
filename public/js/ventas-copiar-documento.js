const VentasCopiarDocumento = {
  /** Bootstrap modal del listado (ver ensureModalElement). */
  MODAL_Z_INDEX: 20060,
  SWAL_Z_INDEX: 20080,
  swalConfirm(opts = {}) {
    if (typeof Swal === 'undefined') return Promise.resolve({ isConfirmed: false });
    const userDidOpen = opts.didOpen;
    const base =
      typeof CatalogosUI !== 'undefined' && CatalogosUI.modalBase
        ? CatalogosUI.modalBase({ reverseButtons: opts.reverseButtons !== false })
        : {};
    return Swal.fire({
      ...base,
      ...opts,
      didOpen: (popup) => {
        const container = typeof Swal.getContainer === 'function' ? Swal.getContainer() : null;
        if (container) container.style.zIndex = String(this.SWAL_Z_INDEX);
        if (typeof userDidOpen === 'function') userDidOpen(popup);
      },
    });
  },
  escapeHtml(e) {
    return null == e
      ? ''
      : String(e)
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;');
  },
  formatMoney(e) {
    const t = Number(e);
    return Number.isNaN(t) ? 'Q 0.00' : t.toLocaleString('es-GT', { style: 'currency', currency: 'GTQ' });
  },
  todayIsoDate() {
    const t = new Date();
    return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
  },
  familiaFromTipodoc(tipodoc) {
    const t = String(tipodoc || '')
      .trim()
      .toUpperCase();
    if (t === 'FAC' || t === 'FPC') return 'fac';
    if (['FEF', 'FES', 'FEC'].includes(t)) return 'fel';
    return null;
  },
  resolveFamiliaForCopiar(view, header) {
    const fromHeader = this.familiaFromTipodoc(header?.TIPODOC);
    if (fromHeader) return fromHeader;
    const coddoc = String(header?.CODDOC || view?._selectedCoddoc || '').trim();
    const tipos = view?._config?.tiposDocumento;
    if (coddoc && Array.isArray(tipos)) {
      const tipo = tipos.find((x) => String(x.CODDOC || '').trim() === coddoc);
      const fromTipo = this.familiaFromTipodoc(tipo?.TIPODOC);
      if (fromTipo) return fromTipo;
    }
    const g = String(view?._grupo || 'fac').toLowerCase();
    if (g === 'fel' || g === 'fel-extra') return 'fel';
    return 'fac';
  },
  defaultFechaForModal(view, header) {
    const listFecha = String(view?._listFecha || '').trim().slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(listFecha)) return listFecha;
    if (typeof DocFecha !== 'undefined' && DocFecha.inputValueFromHeader) {
      const fromHeader = DocFecha.inputValueFromHeader(header);
      if (fromHeader) return fromHeader;
    }
    if (typeof view?.todayIsoDate === 'function') return view.todayIsoDate();
    return this.todayIsoDate();
  },
  buildOrigenCopiarParams({ fecha, tipodocFamilia, q, docKey }) {
    const params = {
      fecha: String(fecha || '').slice(0, 10),
      tipodocFamilia,
      _: String(Date.now()),
    };
    const qTrim = String(q || '').trim();
    if (qTrim) params.q = qTrim;
    if (docKey?.coddoc != null && docKey.coddoc !== '' && Number.isFinite(Number(docKey.correlativo))) {
      params.excludeCoddoc = String(docKey.coddoc).trim();
      params.excludeCorrelativo = String(docKey.correlativo);
    }
    return params;
  },
  statusLabel(status) {
    const s = String(status || '')
      .trim()
      .toUpperCase();
    if (s === 'O') return 'Operado';
    if (s === 'A') return 'Anulado';
    if (s === 'I') return 'Bloqueado';
    return s || '—';
  },
  statusBadgeClass(status) {
    const s = String(status || '')
      .trim()
      .toUpperCase();
    if (s === 'O') return 'text-bg-success';
    if (s === 'A') return 'text-bg-danger';
    if (s === 'I') return 'text-bg-secondary';
    return 'text-bg-light border';
  },
  headerButtonHtml(btnId) {
    return `
      <button type="button" class="btn btn-sm btn-outline-secondary text-nowrap"
        id="${this.escapeHtml(btnId)}" title="Copiar productos y cliente desde otro documento">
        <i class="fa-regular fa-copy me-1" aria-hidden="true"></i>Copiar documento
      </button>`;
  },
  ensureModalElement() {
    const id = 'ventas-copiar-documento-modal';
    let el = document.getElementById(id);
    if (el) return el;
    el = document.createElement('div');
    el.id = id;
    el.className = 'modal fade';
    el.setAttribute('tabindex', '-1');
    el.setAttribute('aria-hidden', 'true');
    el.innerHTML = `
      <div class="modal-dialog modal-dialog-centered modal-xl">
        <div class="modal-content">
          <div class="modal-header py-2">
            <h5 class="modal-title fs-6">Copiar documento</h5>
            <button type="button" class="btn-close" data-bs-dismiss="modal" aria-label="Cerrar"></button>
          </div>
          <div class="modal-body text-start pt-2">
            <div class="row g-2 align-items-end mb-2">
              <div class="col-sm-4 col-md-3">
                <label class="form-label small mb-0" for="ventas-copiar-fecha">Fecha</label>
                <input type="date" class="form-control form-control-sm" id="ventas-copiar-fecha" autocomplete="off">
              </div>
              <div class="col-sm-8 col-md-9">
                <label class="form-label small mb-0" for="ventas-copiar-q">Buscar</label>
                <input type="search" class="form-control form-control-sm" id="ventas-copiar-q"
                  placeholder="Correlativo, NIT, cliente…" autocomplete="off">
              </div>
            </div>
            <div class="d-none" id="ventas-copiar-loading">
              <p class="text-muted small text-center py-3 mb-0">
                <i class="fa-solid fa-spinner fa-spin me-1"></i>Cargando…
              </p>
            </div>
            <div id="ventas-copiar-table-wrap" class="table-responsive" style="max-height:min(55vh,420px);overflow-y:auto"></div>
          </div>
        </div>
      </div>`;
    document.body.appendChild(el);
    el.style.zIndex = String(this.MODAL_Z_INDEX);
    return el;
  },
  renderTable(rows) {
    if (!rows?.length) {
      return '<p class="text-muted small text-center py-3 mb-0">No hay documentos para esta fecha o búsqueda</p>';
    }
    const trs = rows
      .map((row) => {
        const cod = this.escapeHtml(row.CODDOC);
        const corr = this.escapeHtml(row.CORRELATIVO);
        const nit = this.escapeHtml(row.DOC_NIT || '—');
        const cliente = this.escapeHtml(row.DOC_NOMCLIE || '—');
        const importe = this.escapeHtml(this.formatMoney(row.TOTALPRECIO));
        const st = this.escapeHtml(this.statusLabel(row.STATUS));
        const badge = this.statusBadgeClass(row.STATUS);
        const lineas = Number(row.LINEAS) || 0;
        return `
        <tr class="ventas-copiar-row" role="button" tabindex="0"
          data-coddoc="${cod}" data-correlativo="${corr}"
          data-label="${cod}-${corr}">
          <td class="small">${cod}</td>
          <td class="small text-end">${corr}</td>
          <td class="small">${nit}</td>
          <td class="small">${cliente}</td>
          <td class="small text-end text-nowrap">${importe}</td>
          <td class="small"><span class="badge ${badge}">${st}</span></td>
          <td class="small text-muted text-end">${lineas}</td>
        </tr>`;
      })
      .join('');
    return `
      <table class="table table-sm table-hover table-striped mb-0 align-middle ventas-copiar-table">
        <thead class="table-light sticky-top">
          <tr>
            <th class="small">Coddoc</th>
            <th class="small text-end">Correlativo</th>
            <th class="small">NIT</th>
            <th class="small">Cliente</th>
            <th class="small text-end">Importe</th>
            <th class="small">Status</th>
            <th class="small text-end" title="Líneas">Lín.</th>
          </tr>
        </thead>
        <tbody>${trs}</tbody>
      </table>`;
  },
  bind(container, btnId, getView) {
    const btn = container?.querySelector(`#${btnId}`);
    if (!btn) return;
    btn.addEventListener('click', () => {
      this.openModal(getView).catch((e) => F.toast(e.message || 'Error al copiar documento', 'danger'));
    });
  },
  async openModal(getView) {
    const view = typeof getView === 'function' ? getView() : null;
    if (!view?.apiUrl) throw new Error('Vista no disponible');
    const header = view._pedido?.header;
    if (!header) {
      F.toast('Abra o cree un documento primero', 'warning');
      return;
    }
    const editable = typeof view.docEditable === 'function' ? view.docEditable(header) : true;
    if (!editable) {
      F.toast('Documento no editable', 'warning');
      return;
    }
    const docKey = typeof view.docKey === 'function' ? view.docKey() : null;
    if (!docKey) {
      F.toast('No hay documento activo', 'warning');
      return;
    }
    const familia = this.resolveFamiliaForCopiar(view, header);
    const modalEl = this.ensureModalElement();
    const fechaInp = modalEl.querySelector('#ventas-copiar-fecha');
    const qInp = modalEl.querySelector('#ventas-copiar-q');
    const loadingEl = modalEl.querySelector('#ventas-copiar-loading');
    const tableWrap = modalEl.querySelector('#ventas-copiar-table-wrap');
    if (!fechaInp || !qInp || !tableWrap) return;

    if (typeof bootstrap === 'undefined' || !bootstrap.Modal) {
      F.toast('Modal no disponible', 'warning');
      return;
    }

    const tipodocFamilia = familia;
    fechaInp.value = this.defaultFechaForModal(view, header);
    qInp.value = '';
    tableWrap.innerHTML =
      '<p class="text-muted small text-center py-3 mb-0"><i class="fa-solid fa-spinner fa-spin me-1"></i>Cargando…</p>';

    let searchTimer = null;
    const modal = bootstrap.Modal.getOrCreateInstance(modalEl, { backdrop: 'static', keyboard: true });

    const setLoading = (on) => {
      loadingEl?.classList.toggle('d-none', !on);
      tableWrap.classList.toggle('opacity-50', on);
    };

    const fetchRows = async () => {
      const fechaVal = String(fechaInp.value || '').slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(fechaVal)) {
        tableWrap.innerHTML =
          '<p class="text-warning small text-center py-3 mb-0">Seleccione una fecha válida</p>';
        return;
      }
      setLoading(true);
      try {
        const data = await F.fetchJson(
          view.apiUrl(
            '/pedidos/origen-copiar',
            this.buildOrigenCopiarParams({
              fecha: fechaVal,
              tipodocFamilia,
              q: qInp.value,
              docKey,
            })
          ),
          { cache: 'no-store' }
        );
        const rows = Array.isArray(data?.rows) ? data.rows : [];
        tableWrap.innerHTML = this.renderTable(rows);
        this.bindTableRows(modalEl, tableWrap, view, docKey, modal);
      } catch (err) {
        tableWrap.innerHTML = `<p class="text-danger small text-center py-3">${this.escapeHtml(err.message)}</p>`;
      } finally {
        setLoading(false);
      }
    };

    const onFecha = () => fetchRows();
    const onQ = () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => fetchRows(), 320);
    };

    fechaInp.addEventListener('change', onFecha);
    qInp.addEventListener('input', onQ);

    modalEl.addEventListener(
      'hidden.bs.modal',
      () => {
        fechaInp.removeEventListener('change', onFecha);
        qInp.removeEventListener('input', onQ);
        clearTimeout(searchTimer);
      },
      { once: true }
    );

    const onShown = () => {
      const backs = document.querySelectorAll('.modal-backdrop');
      const last = backs[backs.length - 1];
      if (last) last.style.zIndex = '20050';
      qInp.focus();
    };
    modalEl.addEventListener('shown.bs.modal', onShown, { once: true });

    modal.show();
    fetchRows().catch((err) => {
      tableWrap.innerHTML = `<p class="text-danger small text-center py-3">${this.escapeHtml(err.message)}</p>`;
      setLoading(false);
    });
  },
  bindTableRows(modalEl, tableWrap, view, docKey, modal) {
    const pick = async (coddoc, correlativo, label) => {
      if (view._cartBusy) {
        F.toast('Espere a que termine la operación en curso', 'info');
        return;
      }
      const { isConfirmed } = await this.swalConfirm({
        title: '¿Copiar documento?',
        html: `Se reemplazarán las <strong>líneas</strong> y los datos del <strong>cliente</strong> del documento actual por los de <strong>${this.escapeHtml(label)}</strong>.`,
        icon: 'question',
        showCancelButton: true,
        confirmButtonText: 'Sí, copiar',
        cancelButtonText: 'Cancelar',
        reverseButtons: true,
        focusCancel: true,
      });
      if (!isConfirmed) return;
      view._cartBusy = true;
      try {
        const result = await F.fetchJson(
          view.apiUrl(
            `/pedidos/${encodeURIComponent(docKey.coddoc)}/${encodeURIComponent(docKey.correlativo)}/copiar-desde`
          ),
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              CODDOC_ORIGEN: coddoc,
              CORRELATIVO_ORIGEN: correlativo,
            }),
          }
        );
        view._pedido = result.pedido;
        if (typeof view.renderAll === 'function') view.renderAll();
        else if (typeof view.loadPedido === 'function') {
          await view.loadPedido(docKey.coddoc, docKey.correlativo);
        }
        modal.hide();
        F.toast('Documento copiado', 'success');
      } finally {
        view._cartBusy = false;
      }
    };

    tableWrap.querySelectorAll('.ventas-copiar-row').forEach((tr) => {
      const go = () => {
        const coddoc = tr.getAttribute('data-coddoc');
        const correlativo = tr.getAttribute('data-correlativo');
        const label = tr.getAttribute('data-label') || `${coddoc}-${correlativo}`;
        if (coddoc && correlativo) {
          pick(coddoc, correlativo, label).catch((e) => F.toast(e.message || 'No se pudo copiar', 'danger'));
        }
      };
      tr.addEventListener('click', go);
      tr.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          go();
        }
      });
    });
  },
};