const DocTomarDatosUi = {
  TODOS: 'TODOS',
  VENTAS_ALL: ['ENV', 'COT', 'CRS', 'REC'],
  COMPRAS_ALL: ['OCM'],
  LABELS: {
    TODOS: 'Todos',
    ENV: 'Pedido (ENV)',
    COT: 'Cotización (COT)',
    CRS: 'Comanda (CRS)',
    REC: 'Receta (REC)',
    OCM: 'Orden de compra (OCM)',
  },
  escapeHtml(e) {
    return e == null
      ? ''
      : String(e)
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;');
  },
  label(code) {
    const key = String(code || '').trim().toUpperCase();
    return this.LABELS[key] || key;
  },
  valuesForKind(kind, disponibles) {
    const list = Array.isArray(disponibles) && disponibles.length ? disponibles : null;
    const base =
      kind === 'compras'
        ? list || this.COMPRAS_ALL
        : list || this.VENTAS_ALL;
    return [this.TODOS, ...base.map((t) => String(t).trim().toUpperCase()).filter(Boolean)];
  },
  normalizeVentas(val, disponibles) {
    const v = String(val ?? this.TODOS).trim().toUpperCase();
    return this.valuesForKind('ventas', disponibles).includes(v) ? v : this.TODOS;
  },
  normalizeCompras(val, disponibles) {
    const v = String(val ?? this.TODOS).trim().toUpperCase();
    return this.valuesForKind('compras', disponibles).includes(v) ? v : this.TODOS;
  },
  selectOptionsHtml(kind, selected, disponibles) {
    const sel = String(selected || this.TODOS).trim().toUpperCase();
    return this.valuesForKind(kind, disponibles)
      .map(
        (v) =>
          `<option value="${this.escapeHtml(v)}"${v === sel ? ' selected' : ''}>${this.escapeHtml(this.label(v))}</option>`
      )
      .join('');
  },
  filterRowHtml({
    kind,
    selectId,
    searchId,
    tipodocSelected,
    searchValue,
    searchPlaceholder,
    disponibles,
  }) {
    return `<div class="row g-2 mt-2 align-items-end doc-tomar-datos-filters">
      <div class="col-sm-4 col-md-3">
        <label class="form-label small mb-0" for="${this.escapeHtml(selectId)}">Tipo documento</label>
        <select class="form-select form-select-sm" id="${this.escapeHtml(selectId)}">${this.selectOptionsHtml(kind, tipodocSelected, disponibles)}</select>
      </div>
      <div class="col-sm-8 col-md-9">
        <label class="form-label small mb-0" for="${this.escapeHtml(searchId)}">Buscar</label>
        <div class="input-group input-group-sm">
          <span class="input-group-text"><i class="fa-solid fa-magnifying-glass"></i></span>
          <input type="search" class="form-control" id="${this.escapeHtml(searchId)}" placeholder="${this.escapeHtml(searchPlaceholder || 'Buscar…')}" value="${this.escapeHtml(searchValue || '')}" autocomplete="off">
        </div>
      </div>
    </div>`;
  },
};