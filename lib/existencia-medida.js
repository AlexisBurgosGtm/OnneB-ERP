/** JOIN INVSALDO por EMPNIT + CODPROD (sin bodega). */
const SQL_INVSALDO_JOIN = `
  LEFT JOIN dbo.INVSALDO inv
    ON inv.EMPNIT = p.EMPNIT
   AND inv.CODPROD = p.CODPROD
`;

/** JOIN INVSALDO para líneas DOCPRODUCTOS (alias l). */
const SQL_INVSALDO_JOIN_LINEA = `
  LEFT JOIN dbo.INVSALDO inv
    ON inv.EMPNIT = l.EMPNIT
   AND inv.CODPROD = l.CODPROD
`;

const SQL_INVSALDO_UNICO_JOIN = SQL_INVSALDO_JOIN;
const SQL_INVSALDO_UNICO_JOIN_LINEA = SQL_INVSALDO_JOIN_LINEA;
const SQL_INVSALDO_SALDO_APPLY = SQL_INVSALDO_JOIN;
const SQL_INVSALDO_SALDO_APPLY_LINEA = SQL_INVSALDO_JOIN_LINEA;

function isProductoServicio(tipoprod) {
  return String(tipoprod ?? 'P').trim().toUpperCase() === 'S';
}

/** En reportes/listados: servicios (TIPOPROD=S) siempre muestran 0 en existencia/saldo/físico. */
function sqlCeroSiServicio(tipoprodCol, valueExpr) {
  const col = tipoprodCol || 'p.TIPOPROD';
  const val = valueExpr || '0';
  return `CASE WHEN UPPER(LTRIM(RTRIM(ISNULL(${col}, 'P')))) = 'S' THEN 0 ELSE (${val}) END`;
}

function sqlExistenciaMedidaExpr(equivaleCol, tipoprodCol = 'p.TIPOPROD') {
  const eq = equivaleCol || 'pr.EQUIVALE';
  const inner = `
    CASE
      WHEN ISNULL(${eq}, 0) = 0 THEN 0
      ELSE CAST(ISNULL(inv.SALDO, 0) AS FLOAT) / CAST(${eq} AS FLOAT)
    END`;
  return `${sqlCeroSiServicio(tipoprodCol, inner)} AS EXISTENCIA`;
}

/** Decimales mostrados/exportados en listas de existencia (saldo, existencia, físico). */
const EXISTENCIA_DECIMALS = 2;

const EXISTENCIA_LIST_KEYS = Object.freeze([
  'SALDO',
  'EXISTENCIA',
  'FISICO',
  'ABASTECER',
  'INVMINIMO',
  'INVMAXIMO',
]);

function roundExistencia(n) {
  const x = Number(n);
  if (!Number.isFinite(x)) return 0;
  const f = 10 ** EXISTENCIA_DECIMALS;
  return Math.round(x * f) / f;
}

function isExistenciaQtyKey(key) {
  return EXISTENCIA_LIST_KEYS.includes(String(key || '').toUpperCase());
}

function roundExistenciaRow(row, keys = EXISTENCIA_LIST_KEYS) {
  if (!row || typeof row !== 'object') return row;
  for (const k of keys) {
    if (!Object.prototype.hasOwnProperty.call(row, k)) continue;
    const v = row[k];
    if (v === '' || v == null) continue;
    const n = Number(v);
    if (Number.isFinite(n)) row[k] = roundExistencia(n);
  }
  return row;
}

function roundExistenciaRows(rows, keys = EXISTENCIA_LIST_KEYS) {
  return (rows || []).map((r) => roundExistenciaRow({ ...r }, keys));
}

function calcExistenciaMedida(saldo, equivale, tipoprod) {
  if (isProductoServicio(tipoprod)) return 0;
  const eq = Number(equivale) || 0;
  if (eq === 0) return 0;
  const s = Number(saldo) || 0;
  return roundExistencia(s / eq);
}

module.exports = {
  SQL_INVSALDO_JOIN,
  SQL_INVSALDO_JOIN_LINEA,
  SQL_INVSALDO_UNICO_JOIN,
  SQL_INVSALDO_UNICO_JOIN_LINEA,
  SQL_INVSALDO_SALDO_APPLY,
  SQL_INVSALDO_SALDO_APPLY_LINEA,
  isProductoServicio,
  sqlCeroSiServicio,
  sqlExistenciaMedidaExpr,
  calcExistenciaMedida,
  EXISTENCIA_DECIMALS,
  EXISTENCIA_LIST_KEYS,
  roundExistencia,
  isExistenciaQtyKey,
  roundExistenciaRow,
  roundExistenciaRows,
};