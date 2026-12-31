const sql = require('mssql');
const { tableHasColumn } = require('./consultorio-codemp');

const CODTIPO_ADMIN = 1;
const CODTIPO_MEDICO = 10;

function isReqSuperUser(req) {
  return String(req.headers['x-super-user'] || '').trim() === '1';
}

function parseCodtipoFromReq(req) {
  if (isReqSuperUser(req)) return CODTIPO_ADMIN;
  const raw =
    req.headers['x-codtipo-empleado'] ??
    req.query?.codtipoempleado ??
    req.body?.codtipoempleado ??
    '';
  const cod = parseInt(String(raw).trim(), 10);
  return Number.isFinite(cod) && cod > 0 ? cod : null;
}

function parseCodempleadoSesion(req) {
  const raw =
    req.headers['x-cod-empleado'] ??
    req.query?.codempleadoSesion ??
    req.body?.codempleadoSesion ??
    req.query?.codempleado ??
    req.body?.codempleado ??
    '';
  const cod = parseInt(String(raw).trim(), 10);
  return Number.isFinite(cod) && cod > 0 ? cod : null;
}

/** Lista única de enteros desde "1, 2, 3" */
function parseJefesCsv(value) {
  const set = new Set();
  for (const part of String(value ?? '').split(/[,;\s]+/)) {
    const n = parseInt(String(part).trim(), 10);
    if (Number.isFinite(n) && n > 0) set.add(n);
  }
  return [...set].sort((a, b) => a - b);
}

function serializeJefesCsv(codes) {
  const list = parseJefesCsv(
    Array.isArray(codes) ? codes.join(',') : String(codes ?? '')
  );
  return list.length ? list.join(',') : null;
}

async function empleadosTieneJefesCol(pool) {
  return tableHasColumn(pool, 'Empleados', 'JEFES');
}

async function loadJefesForEmpleado(pool, empnit, codempleado) {
  if (!(await empleadosTieneJefesCol(pool))) return [];
  const cod = parseInt(String(codempleado ?? '').trim(), 10);
  if (!Number.isFinite(cod) || cod <= 0) return [];
  const r = await pool
    .request()
    .input('EMPNIT', sql.VarChar, empnit)
    .input('CODEMPLEADO', sql.Int, cod)
    .query(`
      SELECT JEFES FROM dbo.Empleados
      WHERE EMPNIT = @EMPNIT AND CODEMPLEADO = @CODEMPLEADO
    `);
  return parseJefesCsv(r.recordset?.[0]?.JEFES);
}

/**
 * Médicos visibles en turnos según perfil de sesión.
 * @returns {{ mode: 'all_medicos'|'self'|'jefes'|'none', codigos: number[] }}
 */
async function turnosMedicosScope(pool, empnit, req) {
  const codTipo = parseCodtipoFromReq(req);
  const codSesion = parseCodempleadoSesion(req);
  const superUser = isReqSuperUser(req);

  if (superUser || codTipo === CODTIPO_ADMIN) {
    return { mode: 'all_medicos', codigos: [] };
  }
  if (codTipo === CODTIPO_MEDICO) {
    return codSesion ? { mode: 'self', codigos: [codSesion] } : { mode: 'none', codigos: [] };
  }
  if (!codSesion) return { mode: 'none', codigos: [] };
  const jefes = await loadJefesForEmpleado(pool, empnit, codSesion);
  return jefes.length ? { mode: 'jefes', codigos: jefes } : { mode: 'none', codigos: [] };
}

async function listMedicosTurnos(pool, empnit, req) {
  const scope = await turnosMedicosScope(pool, empnit, req);
  if (scope.mode === 'none') return [];

  let sqlFilter = `EMPNIT = @EMPNIT AND UPPER(RTRIM(ISNULL(ACTIVO, 'SI'))) = 'SI'`;
  const request = pool.request().input('EMPNIT', sql.VarChar, empnit);

  if (scope.mode === 'all_medicos') {
    sqlFilter += ` AND CODTIPOEMPLEADO = @CODTIPO_MEDICO`;
    request.input('CODTIPO_MEDICO', sql.Int, CODTIPO_MEDICO);
  } else if (scope.mode === 'self') {
    sqlFilter += ` AND CODEMPLEADO = @CODEMPLEADO`;
    request.input('CODEMPLEADO', sql.Int, scope.codigos[0]);
  } else if (scope.mode === 'jefes') {
    const ids = scope.codigos.slice(0, 200);
    const placeholders = ids.map((id, i) => {
      const key = `J${i}`;
      request.input(key, sql.Int, id);
      return `@${key}`;
    });
    sqlFilter += ` AND CODEMPLEADO IN (${placeholders.join(',')})`;
  }

  const result = await request.query(`
    SELECT CODEMPLEADO, NOMEMPLEADO, CODTIPOEMPLEADO
    FROM dbo.Empleados
    WHERE ${sqlFilter}
    ORDER BY NOMEMPLEADO
  `);
  return result.recordset || [];
}

function parseFiltroMedicoTurnos(req) {
  const raw = req.query?.codempleado ?? req.query?.medico ?? '';
  const cod = parseInt(String(raw).trim(), 10);
  return Number.isFinite(cod) && cod > 0 ? cod : null;
}

/** Filtro efectivo para lista de turnos (validado contra scope). null = todos los permitidos. */
function resolveFiltroMedicoTurnos(scope, filtroCliente) {
  if (scope.mode === 'self') {
    return scope.codigos[0] || null;
  }
  if (scope.mode === 'all_medicos') {
    return filtroCliente || null;
  }
  if (scope.mode === 'jefes') {
    if (!filtroCliente) return null;
    return scope.codigos.includes(filtroCliente) ? filtroCliente : null;
  }
  return -1;
}

function assertMedicoPermitidoTurno(scope, codMedico) {
  const cod = parseInt(String(codMedico ?? '').trim(), 10);
  if (!Number.isFinite(cod) || cod <= 0) return false;
  if (scope.mode === 'all_medicos') return true;
  if (scope.mode === 'self') return scope.codigos[0] === cod;
  if (scope.mode === 'jefes') return scope.codigos.includes(cod);
  return false;
}

function buildInClauseMedicos(scope, request, alias = 't') {
  if (scope.mode === 'self' && scope.codigos[0]) {
    request.input('SCOPE_MED', sql.Int, scope.codigos[0]);
    return ` AND ${alias}.CODEMPLEADO = @SCOPE_MED`;
  }
  if (scope.mode === 'jefes' && scope.codigos.length) {
    const parts = scope.codigos.slice(0, 200).map((id, i) => {
      const key = `SM${i}`;
      request.input(key, sql.Int, id);
      return `@${key}`;
    });
    return ` AND ${alias}.CODEMPLEADO IN (${parts.join(',')})`;
  }
  return '';
}

module.exports = {
  CODTIPO_ADMIN,
  CODTIPO_MEDICO,
  isReqSuperUser,
  parseCodtipoFromReq,
  parseCodempleadoSesion,
  parseJefesCsv,
  serializeJefesCsv,
  empleadosTieneJefesCol,
  loadJefesForEmpleado,
  turnosMedicosScope,
  listMedicosTurnos,
  parseFiltroMedicoTurnos,
  resolveFiltroMedicoTurnos,
  assertMedicoPermitidoTurno,
  buildInClauseMedicos,
};