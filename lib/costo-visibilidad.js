/** Administrador y Contabilidad (contador) pueden ver costos en inventario/reportes. */
const CODTIPO_EMPLEADO_ADMIN = 1;
const CODTIPO_EMPLEADO_CONTABILIDAD = 7;

function isReqSuperUser(req) {
  return String(req?.headers?.['x-super-user'] || req?.query?.superUser || '').trim() === '1';
}

function parseCodtipoEmpleadoFromReq(req) {
  const cod = parseInt(
    req?.headers?.['x-codtipo-empleado'] ?? req?.query?.codtipoempleado ?? '',
    10
  );
  return Number.isFinite(cod) && cod > 0 ? cod : null;
}

function codtipoPuedeVerCosto(codtipo) {
  const cod = Number(codtipo);
  if (!Number.isFinite(cod) || cod <= 0) return false;
  return cod === CODTIPO_EMPLEADO_ADMIN || cod === CODTIPO_EMPLEADO_CONTABILIDAD;
}

/** Costos en export/API: superusuario, administrador o contabilidad (tipo 7). */
function reqPuedeVerCosto(req) {
  if (isReqSuperUser(req)) return true;
  return codtipoPuedeVerCosto(parseCodtipoEmpleadoFromReq(req));
}

function filterExportColumns(columns, incluirCosto) {
  if (incluirCosto) return columns;
  return (columns || []).filter((c) => !c.cost);
}

function pickExportRow(row, columns) {
  const out = {};
  for (const c of columns || []) {
    out[c.key] = row[c.key];
  }
  return out;
}

module.exports = {
  CODTIPO_EMPLEADO_ADMIN,
  CODTIPO_EMPLEADO_CONTABILIDAD,
  codtipoPuedeVerCosto,
  reqPuedeVerCosto,
  filterExportColumns,
  pickExportRow,
};