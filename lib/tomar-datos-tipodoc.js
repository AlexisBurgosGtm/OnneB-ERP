/** Filtro de TIPODOC en modales «Tomar datos» (ventas / compras). */

const TOMAR_DATOS_TIPODOC_TODOS = 'TODOS';

const TOMAR_DATOS_VENTAS_TIPODOCS = ['ENV', 'COT', 'CRS', 'REC'];
const TOMAR_DATOS_COMPRAS_TIPODOCS = ['OCM'];

const TOMAR_DATOS_TIPODOC_LABELS = {
  [TOMAR_DATOS_TIPODOC_TODOS]: 'Todos',
  ENV: 'Pedido (ENV)',
  COT: 'Cotización (COT)',
  CRS: 'Comanda (CRS)',
  REC: 'Receta (REC)',
  OCM: 'Orden de compra (OCM)',
};

function tipodocLabel(code) {
  const key = String(code ?? '').trim().toUpperCase();
  return TOMAR_DATOS_TIPODOC_LABELS[key] || key;
}

function ventasValues(disponibles) {
  const base =
    Array.isArray(disponibles) && disponibles.length
      ? disponibles.map((t) => String(t).trim().toUpperCase()).filter(Boolean)
      : [...TOMAR_DATOS_VENTAS_TIPODOCS];
  return [TOMAR_DATOS_TIPODOC_TODOS, ...base];
}

function comprasValues(disponibles) {
  const base =
    Array.isArray(disponibles) && disponibles.length
      ? disponibles.map((t) => String(t).trim().toUpperCase()).filter(Boolean)
      : [...TOMAR_DATOS_COMPRAS_TIPODOCS];
  return [TOMAR_DATOS_TIPODOC_TODOS, ...base];
}

function normalizeTomarDatosTipodocVentas(value, disponibles) {
  const s = String(value ?? TOMAR_DATOS_TIPODOC_TODOS)
    .trim()
    .toUpperCase();
  const allowed = ventasValues(disponibles);
  return allowed.includes(s) ? s : TOMAR_DATOS_TIPODOC_TODOS;
}

function normalizeTomarDatosTipodocCompras(value, disponibles) {
  const s = String(value ?? TOMAR_DATOS_TIPODOC_TODOS)
    .trim()
    .toUpperCase();
  const allowed = comprasValues(disponibles);
  return allowed.includes(s) ? s : TOMAR_DATOS_TIPODOC_TODOS;
}

function isValidTomarDatosTipodocVentas(value) {
  const s = String(value ?? '').trim().toUpperCase();
  return ventasValues().includes(s);
}

function isValidTomarDatosTipodocCompras(value) {
  const s = String(value ?? '').trim().toUpperCase();
  return comprasValues().includes(s);
}

module.exports = {
  TOMAR_DATOS_TIPODOC_TODOS,
  TOMAR_DATOS_VENTAS_TIPODOCS,
  TOMAR_DATOS_COMPRAS_TIPODOCS,
  TOMAR_DATOS_TIPODOC_LABELS,
  tipodocLabel,
  ventasValues,
  comprasValues,
  normalizeTomarDatosTipodocVentas,
  normalizeTomarDatosTipodocCompras,
  isValidTomarDatosTipodocVentas,
  isValidTomarDatosTipodocCompras,
};