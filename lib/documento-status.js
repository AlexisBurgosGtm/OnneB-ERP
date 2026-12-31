/** Estados de DOCUMENTOS: O operado, I bloqueado, A anulado (excluido de inventario e informes). */
const STATUS_OPERADO = 'O';
const STATUS_BLOQUEADO = 'I';
const STATUS_ANULADO = 'A';

function normalizeStatus(status) {
  return String(status || '').trim().toUpperCase();
}

function isStatusEditable(status) {
  return normalizeStatus(status) === STATUS_OPERADO;
}

function isCorteCajaCerrado(corte) {
  return String(corte || 'NO').trim().toUpperCase() === 'SI';
}

/** Operado y no incluido aún en un corte de caja. */
function isDocumentoEditable(status, corte) {
  return isStatusEditable(status) && !isCorteCajaCerrado(corte);
}

const { TIPODOC_FPC, isTipodocComoFac } = require('./tipodoc-fpc');

/** Factura interna/normal (FAC o FPC operativo sin FEL IVA general). */
function isTipodocFacturaNormal(tipodoc) {
  return isTipodocComoFac(tipodoc);
}

const TIPODOC_FACTURA_VENTA = ['FAC', TIPODOC_FPC, 'FEF', 'FES', 'FEC'];

function isTipodocFacturaVenta(tipodoc) {
  return TIPODOC_FACTURA_VENTA.includes(String(tipodoc || '').trim().toUpperCase());
}

/**
 * FAC/FEL operada en corte de caja: solo administrador/superusuario puede editar contenido.
 * Finalizar y otros flujos que exigen documento «sin corte» siguen usando isDocumentoEditable.
 */
function canEditFacturaConCorte(status, corte, tipodoc, { isAdmin } = {}) {
  if (!isAdmin) return false;
  return (
    isStatusEditable(status) &&
    isCorteCajaCerrado(corte) &&
    isTipodocFacturaVenta(tipodoc)
  );
}

/** @deprecated Use canEditFacturaConCorte */
function canEditFacturaNormalConCorte(status, corte, tipodoc, opts) {
  return canEditFacturaConCorte(status, corte, tipodoc, opts);
}

/** @deprecated Use canEditFacturaConCorte */
function canEditPrecioFacturaNormalConCorte(status, corte, tipodoc, opts) {
  return canEditFacturaConCorte(status, corte, tipodoc, opts);
}

function isStatusOperado(status) {
  return normalizeStatus(status) === STATUS_OPERADO;
}

function isStatusExcludedFromReports(status) {
  const s = normalizeStatus(status);
  return s === STATUS_ANULADO || s === STATUS_BLOQUEADO;
}

const SQL_STATUS_EDITABLE = `STATUS = '${STATUS_OPERADO}'`;
const SQL_DOCUMENTO_EDITABLE = `STATUS = '${STATUS_OPERADO}' AND ISNULL(CORTE, 'NO') <> 'SI'`;
const SQL_STATUS_INFORMES = `STATUS = '${STATUS_OPERADO}'`;

/**
 * Tipos de documento visibles en dashboards/informes / CXC.
 * REPORTES = 'NO' se excluye; NULL o vacío se trata como 'SI'.
 * Prefijo de alias típico: t (TIPODOCUMENTOS). Use sqlTipodocReportesSi(alias) si el alias no es `t`.
 */
function sqlTipodocReportesSi(alias = 't') {
  const a = String(alias || 't').trim() || 't';
  return `UPPER(ISNULL(NULLIF(LTRIM(RTRIM(${a}.REPORTES)), ''), 'SI')) = 'SI'`;
}

const SQL_TIPODOC_REPORTES_SI = sqlTipodocReportesSi('t');

/** Tipos FEL en informes contables: CONTABLE = 'SI'. */
function sqlTipodocContableSi(alias = 't') {
  const a = String(alias || 't').trim() || 't';
  return `UPPER(ISNULL(NULLIF(LTRIM(RTRIM(${a}.CONTABLE)), ''), 'NO')) = 'SI'`;
}

const SQL_TIPODOC_CONTABLE_SI = sqlTipodocContableSi('t');

/** Documento no anulado (O, I u otro distinto de A). Alias típico: d. */
function sqlDocumentoNoAnulado(alias = 'd') {
  const a = String(alias || 'd').trim() || 'd';
  return `ISNULL(${a}.STATUS, '') <> '${STATUS_ANULADO}'`;
}

const SQL_DOCUMENTO_NO_ANULADO = sqlDocumentoNoAnulado('d');

/** Filtro opcional por STATUS en listados de pedidos. Vacío = todos los estados. */
function sqlPedidosListStatusFilter(statusRaw, { defaultAll = false } = {}) {
  const fallback = defaultAll ? 'ALL' : STATUS_OPERADO;
  const raw = String(statusRaw ?? fallback).trim().toUpperCase();
  if (!raw || raw === 'ALL' || raw === 'TODOS' || raw === '*') return '';
  const allowed = [STATUS_OPERADO, STATUS_BLOQUEADO, STATUS_ANULADO];
  if (!allowed.includes(raw)) return defaultAll ? '' : ` AND d.STATUS = '${STATUS_OPERADO}'`;
  return ` AND d.STATUS = '${raw}'`;
}

function resolvePedidosListStatusLabel(statusRaw, { defaultAll = false } = {}) {
  const fallback = defaultAll ? 'ALL' : STATUS_OPERADO;
  const raw = String(statusRaw ?? fallback).trim().toUpperCase();
  if (!raw || raw === 'ALL' || raw === 'TODOS' || raw === '*') return 'ALL';
  const allowed = [STATUS_OPERADO, STATUS_BLOQUEADO, STATUS_ANULADO];
  return allowed.includes(raw) ? raw : defaultAll ? 'ALL' : STATUS_OPERADO;
}

/** Listado en módulos: operados + bloqueados (query `status=OI`). */
const LIST_STATUS_OPERADO_Y_BLOQUEADO = 'OI';

function sqlDocumentosListStatusFilter(statusRaw, alias = 'd') {
  const raw = String(statusRaw ?? STATUS_OPERADO).trim().toUpperCase();
  const col = String(alias || 'd').trim() || 'd';
  if (
    raw === LIST_STATUS_OPERADO_Y_BLOQUEADO ||
    raw === 'ACTIVOS' ||
    raw === 'OPERADOS_Y_BLOQUEADOS'
  ) {
    return ` AND ${col}.STATUS IN ('${STATUS_OPERADO}', '${STATUS_BLOQUEADO}')`;
  }
  const allowed = [STATUS_OPERADO, STATUS_BLOQUEADO, STATUS_ANULADO];
  if (allowed.includes(raw)) return ` AND ${col}.STATUS = '${raw}'`;
  return ` AND ${col}.STATUS = '${STATUS_OPERADO}'`;
}

function resolveDocumentosListStatusLabel(statusRaw) {
  const raw = String(statusRaw ?? STATUS_OPERADO).trim().toUpperCase();
  if (
    raw === LIST_STATUS_OPERADO_Y_BLOQUEADO ||
    raw === 'ACTIVOS' ||
    raw === 'OPERADOS_Y_BLOQUEADOS'
  ) {
    return LIST_STATUS_OPERADO_Y_BLOQUEADO;
  }
  const allowed = [STATUS_OPERADO, STATUS_BLOQUEADO, STATUS_ANULADO];
  return allowed.includes(raw) ? raw : STATUS_OPERADO;
}

module.exports = {
  STATUS_OPERADO,
  STATUS_BLOQUEADO,
  STATUS_ANULADO,
  normalizeStatus,
  isStatusEditable,
  isCorteCajaCerrado,
  isDocumentoEditable,
  isTipodocFacturaNormal,
  isTipodocFacturaVenta,
  canEditFacturaConCorte,
  canEditFacturaNormalConCorte,
  canEditPrecioFacturaNormalConCorte,
  isStatusOperado,
  isStatusExcludedFromReports,
  SQL_STATUS_EDITABLE,
  SQL_DOCUMENTO_EDITABLE,
  SQL_STATUS_INFORMES,
  SQL_TIPODOC_REPORTES_SI,
  sqlTipodocReportesSi,
  SQL_TIPODOC_CONTABLE_SI,
  sqlTipodocContableSi,
  sqlDocumentoNoAnulado,
  SQL_DOCUMENTO_NO_ANULADO,
  sqlPedidosListStatusFilter,
  resolvePedidosListStatusLabel,
  LIST_STATUS_OPERADO_Y_BLOQUEADO,
  sqlDocumentosListStatusFilter,
  resolveDocumentosListStatusLabel,
};
