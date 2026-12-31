const { SETTING_OPCION, getSettingValue, ensureSettingDefault } = require('./settings');
const { SQL_JOIN_MARCA_DESDE_LINEA } = require('./doc-lineas-marca');

const ORDEN_DOC_LINEAS_VALIDOS = ['POR INGRESO', 'POR DESCRIPCION', 'POR MARCA'];

function normalizeDocLineasOrden(value) {
  let s = String(value ?? '')
    .trim()
    .toUpperCase();
  s = s.replace(/Ñ/g, 'N');
  if (s === 'INGRESO' || s === 'POR INGRESO' || s === 'ID') return 'POR INGRESO';
  if (s === 'DESCRIPCION' || s === 'POR DESCRIPCION' || s === 'DESPROD') return 'POR DESCRIPCION';
  if (s === 'MARCA' || s === 'POR MARCA' || s === 'DESMARCA') return 'POR MARCA';
  if (ORDEN_DOC_LINEAS_VALIDOS.includes(s)) return s;
  return 'POR INGRESO';
}

function sqlOrderByDocLineas(orden, lineAlias = 'l') {
  const o = normalizeDocLineasOrden(orden);
  if (o === 'POR DESCRIPCION') {
    return `ORDER BY LTRIM(RTRIM(${lineAlias}.DESPROD)), ${lineAlias}.Id`;
  }
  if (o === 'POR MARCA') {
    return `ORDER BY LTRIM(RTRIM(ISNULL(m.DESMARCA, ''))), LTRIM(RTRIM(${lineAlias}.DESPROD)), ${lineAlias}.Id`;
  }
  return `ORDER BY ${lineAlias}.Id`;
}

function sqlMarcaJoinForDocLineasOrden(orden) {
  return normalizeDocLineasOrden(orden) === 'POR MARCA' ? SQL_JOIN_MARCA_DESDE_LINEA : '';
}

async function getOrdenLineasVentas(pool) {
  const op = SETTING_OPCION.ORDEN_DOCUMENTOS_VENTA;
  await ensureSettingDefault(pool, op);
  const raw = await getSettingValue(pool, op);
  return normalizeDocLineasOrden(raw);
}

async function getOrdenLineasInventario(pool) {
  const op = SETTING_OPCION.ORDEN_DOCUMENTOS_INVENTARIO;
  await ensureSettingDefault(pool, op);
  const raw = await getSettingValue(pool, op);
  return normalizeDocLineasOrden(raw);
}

/** @param {'ventas'|'inventario'} kind */
async function resolveDocLineasOrder(pool, kind) {
  const orden =
    kind === 'inventario' ? await getOrdenLineasInventario(pool) : await getOrdenLineasVentas(pool);
  return {
    orden,
    orderBySql: sqlOrderByDocLineas(orden),
    marcaJoinSql: sqlMarcaJoinForDocLineasOrden(orden),
  };
}

/** TIPODOC que usan ORDEN EN DOCUMENTOS INVENTARIO (entradas, salidas, traslados, compras, OC). */
const TIPODOCS_ORDEN_INVENTARIO = new Set([
  'COM',
  'COP',
  'OCM',
  'ENT',
  'SAL',
  'TSL',
  'TSS',
  'TIN',
  'TES',
  'INF',
]);

function docLineasKindFromTipodoc(tipodoc) {
  const t = String(tipodoc ?? '').trim().toUpperCase();
  return TIPODOCS_ORDEN_INVENTARIO.has(t) ? 'inventario' : 'ventas';
}

module.exports = {
  ORDEN_DOC_LINEAS_VALIDOS,
  normalizeDocLineasOrden,
  sqlOrderByDocLineas,
  sqlMarcaJoinForDocLineasOrden,
  getOrdenLineasVentas,
  getOrdenLineasInventario,
  resolveDocLineasOrder,
  TIPODOCS_ORDEN_INVENTARIO,
  docLineasKindFromTipodoc,
};