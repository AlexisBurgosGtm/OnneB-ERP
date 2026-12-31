const sql = require('mssql');
const { isDbConfigured } = require('../config/database');
const { requireEmpNit } = require('../routes/lib/catalogo-empresa');
const { fechaIsoFromValue } = require('./documento-fecha');
const {
  parseCodempleadoFromReq,
  pacientesTieneCodempCol,
  pacientePerteneceMedico,
  tableHasColumn,
} = require('./consultorio-codemp');
const {
  turnosMedicosScope,
  listMedicosTurnos,
  parseFiltroMedicoTurnos,
  resolveFiltroMedicoTurnos,
  assertMedicoPermitidoTurno,
  buildInClauseMedicos,
} = require('./empleado-jefes');

async function turnosTableExists(pool) {
  return tableHasColumn(pool, 'CONSULTORIO_TURNOS', 'CODTURNO');
}

async function nextCodturno(pool, empnit) {
  const result = await pool
    .request()
    .input('EMPNIT', sql.VarChar, empnit)
    .query(`
      SELECT ISNULL(MAX(CODTURNO), 0) + 1 AS nextId
      FROM dbo.CONSULTORIO_TURNOS
      WHERE EMPNIT = @EMPNIT
    `);
  return result.recordset[0]?.nextId;
}

function parseFechaTurno(raw) {
  const f = String(raw || '').trim().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(f) ? f : null;
}

function normalizeTurnoRow(r) {
  return {
    CODTURNO: r.CODTURNO,
    CODPACIENTE: r.CODPACIENTE,
    CODEMPLEADO: r.CODEMPLEADO,
    FECHA_TURNO: fechaIsoFromValue(r.FECHA_TURNO) || null,
    HORA_INGRESO: r.HORA_INGRESO ? new Date(r.HORA_INGRESO).toISOString() : null,
    ESTADO: String(r.ESTADO || 'ESPERA').trim(),
    PACIENTE: String(r.PACIENTE || '').trim(),
    MEDICO: String(r.MEDICO || '').trim(),
  };
}

async function handleListMedicos(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (!isDbConfigured()) return res.status(503).json({ error: 'Base de datos no configurada' });
  const empnit = requireEmpNit(req, res);
  if (!empnit) return;
  try {
    const pool = await req.app.locals.getDbPool();
    const rows = await listMedicosTurnos(pool, empnit, req);
    res.json({ rows });
  } catch (err) {
    console.warn('[API GET /consultorio/medicos]', err.message);
    res.status(500).json({ error: err.message });
  }
}

async function handleListTurnos(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (!isDbConfigured()) return res.status(503).json({ error: 'Base de datos no configurada' });
  const empnit = requireEmpNit(req, res);
  if (!empnit) return;
  const fecha = parseFechaTurno(req.query?.fecha) || parseFechaTurno(new Date().toISOString());
  try {
    const pool = await req.app.locals.getDbPool();
    if (!(await turnosTableExists(pool))) {
      return res.status(503).json({
        error: 'Ejecute Actualizador BD (2026 / P): CONSULTORIO_TURNOS_TABLE',
      });
    }
    const scope = await turnosMedicosScope(pool, empnit, req);
    if (scope.mode === 'none') {
      return res.json({ rows: [], fecha, empnit });
    }
    const filtroCliente = parseFiltroMedicoTurnos(req);
    const codMedico = resolveFiltroMedicoTurnos(scope, filtroCliente);
    if (codMedico === -1) {
      return res.status(403).json({ error: 'No tiene permiso para ver ese médico' });
    }
    const reqSql = pool
      .request()
      .input('EMPNIT', sql.VarChar, empnit)
      .input('FECHA', sql.Date, new Date(`${fecha}T12:00:00`));
    let medFilter = buildInClauseMedicos(scope, reqSql, 't');
    if (Number.isFinite(codMedico) && codMedico > 0) {
      reqSql.input('CODEMPLEADO', sql.Int, codMedico);
      medFilter += ' AND t.CODEMPLEADO = @CODEMPLEADO';
    }
    const result = await reqSql.query(`
      SELECT
        t.CODTURNO,
        t.CODPACIENTE,
        t.CODEMPLEADO,
        t.FECHA_TURNO,
        t.HORA_INGRESO,
        t.ESTADO,
        LTRIM(RTRIM(ISNULL(p.NOMBRE, ''))) AS PACIENTE,
        LTRIM(RTRIM(ISNULL(e.NOMEMPLEADO, ''))) AS MEDICO
      FROM dbo.CONSULTORIO_TURNOS t
      INNER JOIN dbo.CONSULTORIO_PACIENTES p
        ON p.EMPNIT = t.EMPNIT AND p.CODPACIENTE = t.CODPACIENTE
      LEFT JOIN dbo.Empleados e
        ON e.EMPNIT = t.EMPNIT AND e.CODEMPLEADO = t.CODEMPLEADO
      WHERE t.EMPNIT = @EMPNIT
        AND CAST(t.FECHA_TURNO AS DATE) = CAST(@FECHA AS DATE)
        ${medFilter}
      ORDER BY t.HORA_INGRESO ASC, t.CODTURNO ASC
    `);
    res.json({ rows: (result.recordset || []).map(normalizeTurnoRow), fecha, empnit });
  } catch (err) {
    console.warn('[API GET /consultorio/turnos]', err.message);
    res.status(500).json({ error: err.message });
  }
}

async function handleCreateTurno(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (!isDbConfigured()) return res.status(503).json({ error: 'Base de datos no configurada' });
  const empnit = requireEmpNit(req, res);
  if (!empnit) return;
  const codpaciente = parseInt(String(req.body?.CODPACIENTE ?? req.body?.codpaciente ?? '').trim(), 10);
  const codempleado = parseInt(String(req.body?.CODEMPLEADO ?? req.body?.codempleado ?? '').trim(), 10);
  if (!Number.isFinite(codpaciente) || codpaciente <= 0) {
    return res.status(400).json({ error: 'Paciente inválido' });
  }
  if (!Number.isFinite(codempleado) || codempleado <= 0) {
    return res.status(400).json({ error: 'Seleccione el médico' });
  }
  const fechaTurno = parseFechaTurno(req.body?.FECHA_TURNO ?? req.body?.fecha) || parseFechaTurno(new Date().toISOString());
  try {
    const pool = await req.app.locals.getDbPool();
    if (!(await turnosTableExists(pool))) {
      return res.status(503).json({ error: 'Tabla de turnos no disponible. Ejecute Actualizador BD.' });
    }
    const scope = await turnosMedicosScope(pool, empnit, req);
    if (!assertMedicoPermitidoTurno(scope, codempleado)) {
      return res.status(403).json({ error: 'No puede asignar turno a ese médico' });
    }
    const tienePacCodemp = await pacientesTieneCodempCol(pool);
    if (tienePacCodemp) {
      const pr = await pool
        .request()
        .input('EMPNIT', sql.VarChar, empnit)
        .input('CODPACIENTE', sql.Int, codpaciente)
        .query(`
          SELECT CODEMP FROM dbo.CONSULTORIO_PACIENTES
          WHERE EMPNIT = @EMPNIT AND CODPACIENTE = @CODPACIENTE
        `);
      const row = pr.recordset?.[0];
      if (!row) {
        return res.status(404).json({ error: 'Paciente no encontrado' });
      }
      if (row.CODEMP == null || row.CODEMP === '') {
        await pool
          .request()
          .input('EMPNIT', sql.VarChar, empnit)
          .input('CODPACIENTE', sql.Int, codpaciente)
          .input('CODEMP', sql.Int, codempleado)
          .query(`
            UPDATE dbo.CONSULTORIO_PACIENTES
            SET CODEMP = @CODEMP
            WHERE EMPNIT = @EMPNIT AND CODPACIENTE = @CODPACIENTE
          `);
      } else if (!pacientePerteneceMedico(row, codempleado)) {
        return res.status(403).json({ error: 'Paciente no pertenece al médico seleccionado' });
      }
    }
    const codturno = await nextCodturno(pool, empnit);
    const horaIngresoRaw = String(req.body?.HORA_INGRESO || '').trim();
    const horaIngreso = horaIngresoRaw ? new Date(horaIngresoRaw) : new Date();
    await pool
      .request()
      .input('EMPNIT', sql.VarChar, empnit)
      .input('CODTURNO', sql.Int, codturno)
      .input('CODPACIENTE', sql.Int, codpaciente)
      .input('CODEMPLEADO', sql.Int, codempleado)
      .input('FECHA_TURNO', sql.Date, new Date(`${fechaTurno}T12:00:00`))
      .input('HORA_INGRESO', sql.DateTime, horaIngreso)
      .query(`
        INSERT INTO dbo.CONSULTORIO_TURNOS (
          EMPNIT, CODTURNO, CODPACIENTE, CODEMPLEADO, FECHA_TURNO, HORA_INGRESO, ESTADO
        ) VALUES (
          @EMPNIT, @CODTURNO, @CODPACIENTE, @CODEMPLEADO, @FECHA_TURNO, @HORA_INGRESO, 'ESPERA'
        )
      `);
    res.status(201).json({ ok: true, CODTURNO: codturno });
  } catch (err) {
    console.warn('[API POST /consultorio/turnos]', err.message);
    res.status(500).json({ error: err.message });
  }
}

async function handleUpdateTurnoEstado(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (!isDbConfigured()) return res.status(503).json({ error: 'Base de datos no configurada' });
  const empnit = requireEmpNit(req, res);
  if (!empnit) return;
  const codturno = parseInt(String(req.params?.codturno || '').trim(), 10);
  const estado = String(req.body?.ESTADO || req.body?.estado || '').trim().toUpperCase();
  if (!Number.isFinite(codturno) || codturno <= 0) return res.status(400).json({ error: 'Turno inválido' });
  if (!['ESPERA', 'ATENDIDO', 'CANCELADO'].includes(estado)) {
    return res.status(400).json({ error: 'Estado inválido' });
  }
  try {
    const pool = await req.app.locals.getDbPool();
    const result = await pool
      .request()
      .input('EMPNIT', sql.VarChar, empnit)
      .input('CODTURNO', sql.Int, codturno)
      .input('ESTADO', sql.VarChar, estado)
      .query(`
        UPDATE dbo.CONSULTORIO_TURNOS
        SET ESTADO = @ESTADO
        WHERE EMPNIT = @EMPNIT AND CODTURNO = @CODTURNO
      `);
    if (!result.rowsAffected[0]) return res.status(404).json({ error: 'Turno no encontrado' });
    res.json({ ok: true });
  } catch (err) {
    console.warn('[API PATCH /consultorio/turnos/:codturno]', err.message);
    res.status(500).json({ error: err.message });
  }
}

async function handleDeleteTurno(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (!isDbConfigured()) return res.status(503).json({ error: 'Base de datos no configurada' });
  const empnit = requireEmpNit(req, res);
  if (!empnit) return;
  const codturno = parseInt(String(req.params?.codturno || '').trim(), 10);
  if (!Number.isFinite(codturno) || codturno <= 0) return res.status(400).json({ error: 'Turno inválido' });
  try {
    const pool = await req.app.locals.getDbPool();
    const result = await pool
      .request()
      .input('EMPNIT', sql.VarChar, empnit)
      .input('CODTURNO', sql.Int, codturno)
      .query(`DELETE FROM dbo.CONSULTORIO_TURNOS WHERE EMPNIT = @EMPNIT AND CODTURNO = @CODTURNO`);
    if (!result.rowsAffected[0]) return res.status(404).json({ error: 'Turno no encontrado' });
    res.json({ ok: true });
  } catch (err) {
    console.warn('[API DELETE /consultorio/turnos/:codturno]', err.message);
    res.status(500).json({ error: err.message });
  }
}

module.exports = {
  handleListMedicos,
  handleListTurnos,
  handleCreateTurno,
  handleUpdateTurnoEstado,
  handleDeleteTurno,
};