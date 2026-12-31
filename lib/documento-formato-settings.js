/**
 * Opciones de formato por tipo de documento (marcas y medida en impresión).
 */
const { getSettingSino, SETTING_OPCION } = require('./settings');
const { TIPODOC_FACTURA, TIPODOC_DEVOLUCION } = require('./corte-caja-docs');

/** Documentos de venta: marcas controladas por MUESTRA MARCAS EN DOCUMENTOS DE VENTAS. */
const TIPODOCS_MARCAS_VENTAS = new Set([
  ...TIPODOC_FACTURA,
  'COT',
  ...TIPODOC_DEVOLUCION,
  'FNA',
  'DVP',
  'ENV',
  'CRS',
]);

/** Documentos de venta: columna medida junto a cantidad (MUESTRA MEDIDA EN DOCUMENTOS DE VENTAS). */
const TIPODOCS_MEDIDA_VENTAS = new Set([
  ...TIPODOC_FACTURA,
  'COT',
  ...TIPODOC_DEVOLUCION,
  'FNA',
  'DVP',
  'ENV',
  'CRS',
  'PED',
]);

function normalizeTipodoc(tipodoc) {
  return String(tipodoc || '').trim().toUpperCase();
}

function isTipodocMarcasVentas(tipodoc) {
  return TIPODOCS_MARCAS_VENTAS.has(normalizeTipodoc(tipodoc));
}

function isTipodocMedidaVentas(tipodoc) {
  return TIPODOCS_MEDIDA_VENTAS.has(normalizeTipodoc(tipodoc));
}

async function resolveMuestraMarcasEnDocumento(pool, tipodoc) {
  if (!pool) return false;
  const t = normalizeTipodoc(tipodoc);
  if (isTipodocMarcasVentas(t)) {
    return (
      (await getSettingSino(pool, SETTING_OPCION.MUESTRA_MARCAS_EN_DOCUMENTOS_DE_VENTAS)) === 'SI'
    );
  }
  return (await getSettingSino(pool, SETTING_OPCION.MUESTRA_MARCAS_EN_DOCUMENTOS)) === 'SI';
}

async function resolveMuestraMedidaVentasEnDocumento(pool, tipodoc) {
  if (!pool) return false;
  const t = normalizeTipodoc(tipodoc);
  if (!isTipodocMedidaVentas(t)) return false;
  return (
    (await getSettingSino(pool, SETTING_OPCION.MUESTRA_MEDIDA_EN_DOCUMENTOS_DE_VENTAS)) === 'SI'
  );
}

/** Compras / inventario: medida fija en plantilla carta genérica (columna Med. antes de Cant.). */
function resolveMuestraMedidaGeneralEnDocumento(tipodoc) {
  const t = normalizeTipodoc(tipodoc);
  if (!t) return true;
  return !isTipodocMedidaVentas(t);
}

async function loadFormatoImpresionFlags(pool, tipodoc) {
  const muestraMarcas = await resolveMuestraMarcasEnDocumento(pool, tipodoc);
  const muestraMedidaVentas = await resolveMuestraMedidaVentasEnDocumento(pool, tipodoc);
  const muestraMedidaGeneral = resolveMuestraMedidaGeneralEnDocumento(tipodoc);
  return { muestraMarcas, muestraMedidaVentas, muestraMedidaGeneral };
}

module.exports = {
  TIPODOCS_MARCAS_VENTAS,
  TIPODOCS_MEDIDA_VENTAS,
  normalizeTipodoc,
  isTipodocMarcasVentas,
  isTipodocMedidaVentas,
  resolveMuestraMarcasEnDocumento,
  resolveMuestraMedidaVentasEnDocumento,
  resolveMuestraMedidaGeneralEnDocumento,
  loadFormatoImpresionFlags,
};