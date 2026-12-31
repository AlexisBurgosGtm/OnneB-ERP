const sql = require('mssql');
const { isDbConfigured } = require('../config/database');
const { requireEmpNit } = require('../routes/lib/catalogo-empresa');
const {
  consultasTieneCodempleadoCol,
  tableHasColumn,
} = require('./consultorio-codemp');
const {
  parseCodempleadoSesion,
  parseCodtipoFromReq,
  CODTIPO_ADMIN,
  CODTIPO_MEDICO,
  isReqSuperUser,
} = require('./empleado-jefes');

function parseMesAnio(mesRaw, anioRaw) {
  const mes = parseInt(mesRaw, 10);
  const anio = parseInt(anioRaw, 10);
  if (!Number.isFinite(mes) || mes < 1 || mes > 12) return null;
  if (!Number.isFinite(anio) || anio < 2020 || anio > 2035) return null;
  return { mes, anio };
}

function monthRange(mes, anio) {
  const desde = new Date(anio, mes - 1, 1);
  const hasta = new Date(anio, mes, 0);
  return { desde, hasta, dias: hasta.getDate() };
}

function sqlFiltroMedicoConsultas(tieneColEmp) {
  if (tieneColEmp) {
    return `
      AND (
        c.CODEMPLEADO = @CODEMPLEADO
        OR (
          c.CODDOC_RECETA IS NOT NULL
          AND d.CODVEN = @CODEMPLEADO
        )
      )`;
  }
  return `
      AND c.CODDOC_RECETA IS NOT NULL
      AND d.CODVEN = @CODEMPLEADO`;
}

function buildDiaSeries(diasEnMes, rows, valueKey) {
  const map = new Map();
  for (const r of rows || []) {
    const d = parseInt(r.dia, 10);
    if (Number.isFinite(d)) map.set(d, Number(r[valueKey]) || 0);
  }
  const labels = [];
  const values = [];
  for (let d = 1; d <= diasEnMes; d += 1) {
    labels.push(String(d));
    values.push(map.get(d) || 0);
  }
  return { labels, values };
}

async function fetchConsultasPorDia(pool, empnit, codMedico, desde, hasta, tieneColEmp) {
  const result = await pool
    .request()
    .input('EMPNIT', sql.VarChar, empnit)
    .input('CODEMPLEADO', sql.Int, codMedico)
    .input('DESDE', sql.Date, desde)
    .input('HASTA', sql.Date, hasta)
    .query(`
      SELECT DAY(c.FECHA) AS dia, COUNT(*) AS total
      FROM dbo.CONSULTORIO_CONSULTAS c
      LEFT JOIN dbo.DOCUMENTOS d
        ON d.EMPNIT = c.EMPNIT
        AND d.CODDOC = c.CODDOC_RECETA
        AND d.CORRELATIVO = c.CORRELATIVO_RECETA
      WHERE c.EMPNIT = @EMPNIT
        AND CAST(c.FECHA AS DATE) >= CAST(@DESDE AS DATE)
        AND CAST(c.FECHA AS DATE) <= CAST(@HASTA AS DATE)
        ${sqlFiltroMedicoConsultas(tieneColEmp)}
      GROUP BY DAY(c.FECHA)
      ORDER BY dia
    `);
  return result.recordset || [];
}

async function fetchProductosRecetados(pool, empnit, codMedico, desde, hasta, tieneColEmp) {
  const result = await pool
    .request()
    .input('EMPNIT', sql.VarChar, empnit)
    .input('CODEMPLEADO', sql.Int, codMedico)
    .input('DESDE', sql.Date, desde)
    .input('HASTA', sql.Date, hasta)
    .query(`
      SELECT
        LTRIM(RTRIM(dp.CODPROD)) AS CODPROD,
        LTRIM(RTRIM(MAX(ISNULL(dp.DESPROD, '')))) AS DESPROD,
        LTRIM(RTRIM(MAX(ISNULL(dp.CODMEDIDA, '')))) AS CODMEDIDA,
        SUM(CAST(ISNULL(dp.CANTIDAD, 0) AS FLOAT)) AS CANTIDAD_TOTAL,
        COUNT(DISTINCT c.CODCONSULTA) AS NUM_CONSULTAS
      FROM dbo.CONSULTORIO_CONSULTAS c
      INNER JOIN dbo.DOCPRODUCTOS dp
        ON dp.EMPNIT = c.EMPNIT
        AND dp.CODDOC = c.CODDOC_RECETA
        AND dp.CORRELATIVO = c.CORRELATIVO_RECETA
      LEFT JOIN dbo.DOCUMENTOS d
        ON d.EMPNIT = c.EMPNIT
        AND d.CODDOC = c.CODDOC_RECETA
        AND d.CORRELATIVO = c.CORRELATIVO_RECETA
      WHERE c.EMPNIT = @EMPNIT
        AND c.CODDOC_RECETA IS NOT NULL
        AND CAST(c.FECHA AS DATE) >= CAST(@DESDE AS DATE)
        AND CAST(c.FECHA AS DATE) <= CAST(@HASTA AS DATE)
        ${sqlFiltroMedicoConsultas(tieneColEmp)}
      GROUP BY LTRIM(RTRIM(dp.CODPROD)), LTRIM(RTRIM(dp.CODMEDIDA))
      ORDER BY CANTIDAD_TOTAL DESC, DESPROD ASC
    `);
  return (result.recordset || []).map((r) => ({
    CODPROD: r.CODPROD,
    DESPROD: r.DESPROD,
    CODMEDIDA: r.CODMEDIDA,
    CANTIDAD_TOTAL: Math.round((Number(r.CANTIDAD_TOTAL) || 0) * 1000) / 1000,
    NUM_CONSULTAS: Number(r.NUM_CONSULTAS) || 0,
  }));
}

async function fetchTurnosPorDia(pool, empnit, codMedico, desde, hasta) {
  const tiene = await tableHasColumn(pool, 'CONSULTORIO_TURNOS', 'CODTURNO');
  if (!tiene) {
    return { rows: [], totales: { espera: 0, atendido: 0, total: 0 }, disponible: false };
  }
  const result = await pool
    .request()
    .input('EMPNIT', sql.VarChar, empnit)
    .input('CODEMPLEADO', sql.Int, codMedico)
    .input('DESDE', sql.Date, desde)
    .input('HASTA', sql.Date, hasta)
    .query(`
      SELECT
        DAY(t.FECHA_TURNO) AS dia,
        SUM(CASE WHEN UPPER(RTRIM(ISNULL(t.ESTADO, 'ESPERA'))) = 'ATENDIDO' THEN 1 ELSE 0 END) AS atendidos,
        SUM(CASE WHEN UPPER(RTRIM(ISNULL(t.ESTADO, 'ESPERA'))) = 'ESPERA' THEN 1 ELSE 0 END) AS pendientes
      FROM dbo.CONSULTORIO_TURNOS t
      WHERE t.EMPNIT = @EMPNIT
        AND t.CODEMPLEADO = @CODEMPLEADO
        AND CAST(t.FECHA_TURNO AS DATE) >= CAST(@DESDE AS DATE)
        AND CAST(t.FECHA_TURNO AS DATE) <= CAST(@HASTA AS DATE)
        AND UPPER(RTRIM(ISNULL(t.ESTADO, 'ESPERA'))) <> 'CANCELADO'
      GROUP BY DAY(t.FECHA_TURNO)
      ORDER BY dia
    `);
  const rows = result.recordset || [];
  let espera = 0;
  let atendido = 0;
  for (const r of rows) {
    espera += Number(r.pendientes) || 0;
    atendido += Number(r.atendidos) || 0;
  }
  return {
    rows,
    totales: { espera, atendido, total: espera + atendido },
    disponible: true,
  };
}

async function loadMedicoDashboard(pool, empnit, mes, anio, codMedico) {
  const { desde, hasta, dias } = monthRange(mes, anio);
  const tieneColEmp = await consultasTieneCodempleadoCol(pool);

  const [consultasDia, productos, turnos] = await Promise.all([
    fetchConsultasPorDia(pool, empnit, codMedico, desde, hasta, tieneColEmp),
    fetchProductosRecetados(pool, empnit, codMedico, desde, hasta, tieneColEmp),
    fetchTurnosPorDia(pool, empnit, codMedico, desde, hasta),
  ]);

  const consultasChart = buildDiaSeries(dias, consultasDia, 'total');
  const turnosPend = buildDiaSeries(
    dias,
    turnos.rows.map((r) => ({ dia: r.dia, total: r.pendientes })),
    'total'
  );
  const turnosAtend = buildDiaSeries(
    dias,
    turnos.rows.map((r) => ({ dia: r.dia, total: r.atendidos })),
    'total'
  );

  const totalConsultas = consultasChart.values.reduce((a, b) => a + b, 0);

  return {
    mes,
    anio,
    codempleado: codMedico,
    diasEnMes: dias,
    consultas: {
      total: totalConsultas,
      labels: consultasChart.labels,
      porDia: consultasChart.values,
    },
    productosRecetados: productos,
    turnos: {
      disponible: turnos.disponible,
      totales: turnos.totales,
      labels: turnosPend.labels,
      pendientesPorDia: turnosPend.values,
      atendidosPorDia: turnosAtend.values,
      tablaPorDia: turnos.rows.map((r) => ({
        dia: Number(r.dia),
        pendientes: Number(r.pendientes) || 0,
        atendidos: Number(r.atendidos) || 0,
      })),
    },
  };
}

function resolveCodMedicoDashboard(req) {
  const sesion = parseCodempleadoSesion(req);
  const qCod = parseInt(String(req.query?.codempleado || '').trim(), 10);
  const tipo = parseCodtipoFromReq(req);
  const superUser = isReqSuperUser(req);
  if (superUser || tipo === CODTIPO_ADMIN) {
    if (Number.isFinite(qCod) && qCod > 0) return qCod;
    return sesion;
  }
  if (tipo === CODTIPO_MEDICO && sesion) return sesion;
  if (sesion) return sesion;
  if (Number.isFinite(qCod) && qCod > 0) return qCod;
  return null;
}

async function handleMedicoDashboard(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (!isDbConfigured()) return res.status(503).json({ error: 'Base de datos no configurada' });
  const empnit = requireEmpNit(req, res);
  if (!empnit) return;

  const codMedico = resolveCodMedicoDashboard(req);
  if (!Number.isFinite(codMedico) || codMedico <= 0) {
    return res.status(400).json({ error: 'codempleado del médico requerido' });
  }

  const now = new Date();
  const period = parseMesAnio(
    req.query?.mes ?? now.getMonth() + 1,
    req.query?.anio ?? now.getFullYear()
  );
  if (!period) return res.status(400).json({ error: 'Mes o año inválido' });

  try {
    const pool = await req.app.locals.getDbPool();
    const data = await loadMedicoDashboard(pool, empnit, period.mes, period.anio, codMedico);
    res.json(data);
  } catch (err) {
    console.warn('[API GET /consultorio/dashboard/medico]', err.message);
    res.status(500).json({ error: err.message });
  }
}

module.exports = {
  loadMedicoDashboard,
  handleMedicoDashboard,
  parseMesAnio,
};