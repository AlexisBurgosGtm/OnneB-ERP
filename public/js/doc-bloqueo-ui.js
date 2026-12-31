/**
 * Listados con acción Bloquear: mantener fila en lista (status O+I) y ocultar editar/eliminar si STATUS=I.
 */
const DocBloqueoUI = {
  LIST_STATUS: 'OI',

  isBloqueado(row) {
    return String(row?.STATUS || '').trim().toUpperCase() === 'I';
  },

  listRowActionsHtml(row, { showBloquear = true, middleHtml = '', labeled = false } = {}) {
    const bloq = this.isBloqueado(row);
    if (labeled) {
      const editBtn = bloq
        ? ''
        : `<button type="button" class="btn btn-sm btn-outline-primary inv-card-btn" data-action="editar">
        <i class="fa-solid fa-pen me-1"></i>Editar
      </button>`;
      const imprimirBtn = `<button type="button" class="btn btn-sm btn-outline-secondary inv-card-btn" data-action="imprimir">
        <i class="fa-solid fa-print me-1"></i>Imprimir
      </button>`;
      const bloquearBtn =
        bloq || showBloquear === false
          ? ''
          : `<button type="button" class="btn btn-sm btn-outline-danger inv-card-btn" data-action="bloquear">
        <i class="fa-solid fa-lock me-1"></i>Bloquear
      </button>`;
      const eliminarBtn = bloq
        ? ''
        : `<button type="button" class="btn btn-sm btn-outline-danger inv-card-btn" data-action="eliminar">
        <i class="fa-solid fa-trash me-1"></i>Eliminar
      </button>`;
      return `${editBtn}${imprimirBtn}${middleHtml || ''}${bloquearBtn}${eliminarBtn}`;
    }
    const editBtn = bloq
      ? ''
      : `
      <button type="button" class="btn btn-sm btn-outline-primary inv-card-btn" data-action="editar" title="Editar">
        <i class="fa-solid fa-pen"></i>
      </button>`;
    const imprimirBtn = `
      <button type="button" class="btn btn-sm btn-outline-secondary inv-card-btn" data-action="imprimir" title="Imprimir">
        <i class="fa-solid fa-print"></i>
      </button>`;
    const bloquearBtn =
      bloq || showBloquear === false
        ? ''
        : `
      <button type="button" class="btn btn-sm btn-outline-danger inv-card-btn" data-action="bloquear" title="Bloquear">
        <i class="fa-solid fa-lock"></i>
      </button>`;
    const eliminarBtn = bloq
      ? ''
      : `
      <button type="button" class="btn btn-sm btn-outline-danger inv-card-btn" data-action="eliminar" title="Eliminar">
        <i class="fa-solid fa-trash"></i>
      </button>`;
    return `${editBtn}${imprimirBtn}${middleHtml || ''}${bloquearBtn}${eliminarBtn}`;
  },

  bloquearConfirmHtml(label, escapeHtml) {
    const esc = escapeHtml || ((v) => String(v ?? ''));
    return `<p class="mb-0">El documento <strong>${esc(label)}</strong> pasará a estado bloqueado (I). Permanecerá en el listado; solo se ocultarán las acciones de editar y eliminar.</p>`;
  },
};