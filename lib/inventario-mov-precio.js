/** Entradas, salidas y traslados: DOCPRODUCTOS.PRECIO = costo (sin precio de venta). */
const INVENTARIO_MOV_TIPODOCS = new Set(['ENT', 'SAL', 'TSL', 'TSS', 'TIN', 'TES', 'INF']);

function isInventarioMovTipodoc(tipodoc) {
  return INVENTARIO_MOV_TIPODOCS.has(String(tipodoc || '').trim().toUpperCase());
}

function roundLineMoney(n) {
  return Math.round(Number(n) * 1000) / 1000;
}

function normalizeInventarioMovLine(ln) {
  if (!ln) return ln;
  const costo = Number(ln.COSTO) || 0;
  const totalCosto = Number(ln.TOTALCOSTO);
  const cantidad = Number(ln.CANTIDAD) || 0;
  const totalPrecio =
    Number.isFinite(totalCosto) && totalCosto >= 0
      ? roundLineMoney(totalCosto)
      : roundLineMoney(cantidad * costo);
  return { ...ln, PRECIO: costo, TOTALPRECIO: totalPrecio };
}

function normalizeInventarioMovLines(lines) {
  return (lines || []).map((ln) => normalizeInventarioMovLine(ln));
}

function normalizeInventarioMovHeader(header, lines) {
  const h = header || {};
  const normalized = normalizeInventarioMovLines(lines);
  const sumLineCosto = normalized.reduce((s, ln) => s + (Number(ln.TOTALCOSTO) || Number(ln.TOTALPRECIO) || 0), 0);
  const totalCosto = Number(h.TOTALCOSTO);
  const total = Number.isFinite(totalCosto) && totalCosto >= 0 ? totalCosto : roundLineMoney(sumLineCosto);
  return { ...h, TOTALCOSTO: total, TOTALPRECIO: total };
}

function coerceInventarioMovLineForSave(costo, precio) {
  const c = Number(costo) || 0;
  return { costo: c, precio: c };
}

module.exports = {
  INVENTARIO_MOV_TIPODOCS,
  isInventarioMovTipodoc,
  normalizeInventarioMovLine,
  normalizeInventarioMovLines,
  normalizeInventarioMovHeader,
  coerceInventarioMovLineForSave,
};