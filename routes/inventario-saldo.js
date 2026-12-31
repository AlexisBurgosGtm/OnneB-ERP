const express = require('express');
const sql = require('mssql');
const ExcelJS = require('exceljs');
const { isDbConfigured } = require('../config/database');
const { countMissingInvSaldo, syncMissingInvSaldo, deduplicateInvSaldo, countDuplicateInvSaldo } = require('../lib/invsaldo');
const {
  previewRecalcInventario,
  ejecutarRecalcInventario,
  corregirTipomNulos,
  countTipomNulos,
  RECALC_REQUEST_TIMEOUT_MS,
} = require('../lib/inventario-recalc');
const {
  iniciarJobRecalc,
  obtenerJobRecalc,
  obtenerUltimoJobRecalc,
} = require('../lib/inventario-recalc-jobs');
const {
  listInventarioRetroactivo,
  listInventarioRetroactivoExport,
} = require('../lib/inventario-retroactivo');
const {
  sqlCeroSiServicio,
  roundExistencia,
  roundExistenciaRows,
} = require('../lib/existencia-medida');
const { applyExcelExistenciaFormats, normalizeExportCellValue } = require('../lib/excel-export');
const { reqPuedeVerCosto, filterExportColumns } = require('../lib/costo-visibilidad');
const { parseFechaInput } = require('../lib/documento-fecha');
const { listPseDocumentosHistorico } = require('../lib/pse-documentos-historico');

const router = express.Router();

const INITIAL_LIMIT = 100;
const SEARCH_LIMIT = 500;
const MAX_LIMIT = 2000;

function getEmpNitFromReq(req) {
  return String(req.query.empnit || req.headers['x-emp-nit'] || '').trim();
}

function requireEmpNit(req, res) {
  const empnit = getEmpNitFromReq(req);
  if (!empnit) {
    res.status(400).json({ error: 'EMPNIT requerido (empresa de la sesión)' });
    return null;
  }
  return empnit;
}

function parseListQuery(req) {
  const q = String(req.query.q || '').trim();
  const codmarcaRaw = parseInt(req.query.codmarca, 10);
  const codmarca = Number.isNaN(codmarcaRaw) ? null : codmarcaRaw;
  const habilitadoRaw = String(req.query.habilitado || '').trim().toUpperCase();
  const habilitado = habilitadoRaw === 'SI' || habilitadoRaw === 'NO' ? habilitadoRaw : null;
  let limit = INITIAL_LIMIT;
  const requested = parseInt(req.query.limit, 10);
  if (!Number.isNaN(requested)) {
    if (requested === 0) limit = 0;
    else limit = Math.min(Math.max(requested, 1), MAX_LIMIT);
  }
  if (q) {
    limit = limit === 0 ? SEARCH_LIMIT : Math.min(Math.max(limit, SEARCH_LIMIT), MAX_LIMIT);
  }
  return { q, codmarca, habilitado, limit };
}

/** Habilitado=SI es el default de la vista; no fuerza el listado lento por PRODUCTOS. */
function hasListFilters(q, codmarca, habilitado) {
  return Boolean(q) || codmarca != null || habilitado === 'NO';
}

function isPreviewLoad(q, codmarca, habilitado, limit) {
  return !hasListFilters(q, codmarca, habilitado) && limit === INITIAL_LIMIT;
}

function createSaldoRequest(pool) {
  const request = pool.request();
  request.timeout = 120000;
  return request;
}

function totalsFromRows(rows) {
  const acc = rows.reduce(
    (a, row) => {
      a.SALDO += Number(row.SALDO) || 0;
      a.TOTALCOSTO += Number(row.TOTALCOSTO) || 0;
      a.TOTALCOSTO_PROMEDIO += Number(row.TOTALCOSTO_PROMEDIO) || 0;
      return a;
    },
    { SALDO: 0, TOTALCOSTO: 0, TOTALCOSTO_PROMEDIO: 0 },
  );
  acc.SALDO = roundExistencia(acc.SALDO);
  return acc;
}

function todayDateOnly() {
  return new Date().toISOString().slice(0, 10);
}

/** Costos en Excel: administrador, contabilidad (contador) o superusuario. */
function inventarioExportIncluirCosto(req) {
  return reqPuedeVerCosto(req);
}

const INVENTARIO_EXPORT_COLUMNS_FULL = [
  { header: 'Código', key: 'CODPROD', width: 14 },
  { header: 'Descripción', key: 'DESPROD', width: 32 },
  { header: 'Marca', key: 'DESMARCA', width: 18 },
  { header: 'Tipo', key: 'TIPOPROD', width: 10 },
  { header: 'Saldo', key: 'SALDO', width: 12, type: 'qty' },
  { header: 'Existencia', key: 'EXISTENCIA', width: 12, type: 'qty' },
  { header: 'Físico', key: 'FISICO', width: 12, type: 'qty' },
  { header: 'Costo prom.', key: 'COSTO_PROMEDIO', width: 12, cost: true },
  { header: 'Costo', key: 'COSTO', width: 12, cost: true },
  { header: 'Total costo', key: 'TOTALCOSTO', width: 14, cost: true },
  { header: 'Total costo prom.', key: 'TOTALCOSTO_PROMEDIO', width: 16, cost: true },
  { header: 'Habilitado', key: 'HABILITADO', width: 12 },
];

const RETROACTIVO_EXPORT_COLUMNS_FULL = [
  { header: 'Código', key: 'CODPROD', width: 14 },
  { header: 'Descripción', key: 'DESPROD', width: 32 },
  { header: 'Marca', key: 'DESMARCA', width: 18 },
  { header: 'Tipo', key: 'TIPOPROD', width: 10 },
  { header: 'Saldo', key: 'SALDO', width: 12, type: 'qty' },
  { header: 'Existencia', key: 'EXISTENCIA', width: 12, type: 'qty' },
  { header: 'Físico', key: 'FISICO', width: 12, type: 'qty' },
  { header: 'Costo prom.', key: 'COSTO_PROMEDIO', width: 12, cost: true },
  { header: 'Costo', key: 'COSTO', width: 12, cost: true },
  { header: 'Total costo', key: 'TOTALCOSTO', width: 14, cost: true },
  { header: 'Habilitado', key: 'HABILITADO', width: 12 },
];

const RELLENO_EXPORT_COLUMNS_FULL = [
  { header: 'Código', key: 'CODPROD', width: 14 },
  { header: 'Descripción', key: 'DESPROD', width: 32 },
  { header: 'Marca', key: 'DESMARCA', width: 18 },
  { header: 'Proveedor', key: 'DESPROVEEDOR', width: 22 },
  { header: 'Tipo', key: 'TIPOPROD', width: 10 },
  { header: 'Saldo', key: 'SALDO', width: 12, type: 'qty' },
  { header: 'Existencia', key: 'EXISTENCIA', width: 12, type: 'qty' },
  { header: 'Costo prom.', key: 'COSTO_PROMEDIO', width: 12, cost: true },
  { header: 'Costo', key: 'COSTO', width: 12, cost: true },
  { header: 'Total costo', key: 'TOTALCOSTO', width: 14, cost: true },
  { header: 'Mínimo', key: 'INVMINIMO', width: 12, type: 'qty' },
  { header: 'Máximo', key: 'INVMAXIMO', width: 12, type: 'qty' },
  { header: 'Abastecer', key: 'ABASTECER', width: 12, type: 'qty' },
  { header: 'Habilitado', key: 'HABILITADO', width: 12 },
];

function pickInventarioExportRow(row, columns) {
  const out = {};
  for (const c of columns || []) {
    out[c.key] = normalizeExportCellValue(c, row[c.key]);
  }
  return out;
}

function bindSaldoFilters(request, empnit, q, qLike, codmarca, habilitado) {
  request.input('EMPNIT', sql.VarChar, empnit);
  request.input('q', sql.NVarChar, q || null);
  request.input('qLike', sql.NVarChar, qLike);
  request.input('codmarca', sql.Int, codmarca);
  request.input('habilitado', sql.VarChar, habilitado);
}

function parseExcluirMinMaxCero(req) {
  const raw = String(req.query.excluirMinMaxCero || req.query.sinMinMax || '')
    .trim()
    .toUpperCase();
  return raw === '1' || raw === 'SI' || raw === 'TRUE';
}

function hasRellenoListFilters(q, codmarca, habilitado, excluirMinMaxCero) {
  return Boolean(q) || codmarca != null || habilitado === 'NO' || excluirMinMaxCero;
}

function bindRellenoFilters(request, empnit, q, qLike, codmarca, habilitado, excluirMinMaxCero) {
  bindSaldoFilters(request, empnit, q, qLike, codmarca, habilitado);
  request.input('excluirMinMaxCero', sql.Bit, excluirMinMaxCero ? 1 : 0);
}

/** Existencia actual del producto (PRODUCTOS) — servicios siempre 0. */
const EXISTENCIA_VALOR_EXPR = sqlCeroSiServicio('p.TIPOPROD', 'ISNULL(p.EXISTENCIA, 0)');

const LIST_SELECT_INVSALDO = `
  i.CODPROD,
  p.DESPROD,
  ${sqlCeroSiServicio('p.TIPOPROD', 'i.SALDO')} AS SALDO,
  ${sqlCeroSiServicio('p.TIPOPROD', 'p.EXISTENCIA')} AS EXISTENCIA,
  ${sqlCeroSiServicio('p.TIPOPROD', 'ISNULL(i.FISICO, ISNULL(p.FISICO, 0))')} AS FISICO,
  m.DESMARCA,
  p.TIPOPROD,
  p.COSTO,
  p.COSTO_PROMEDIO,
  p.HABILITADO,
  CAST(ISNULL(p.COSTO, 0) * ${EXISTENCIA_VALOR_EXPR} AS DECIMAL(18, 4)) AS TOTALCOSTO,
  CAST(ISNULL(p.COSTO_PROMEDIO, 0) * ${EXISTENCIA_VALOR_EXPR} AS DECIMAL(18, 4)) AS TOTALCOSTO_PROMEDIO
`;

const LIST_FROM_PREVIEW = `
  FROM (
    SELECT MIN(i2.ID) AS ID
    FROM dbo.INVSALDO i2
    WHERE i2.EMPNIT = @EMPNIT
    GROUP BY LTRIM(RTRIM(i2.CODPROD))
  ) pick
  INNER JOIN dbo.INVSALDO i ON i.ID = pick.ID
  LEFT JOIN dbo.PRODUCTOS p ON i.EMPNIT = p.EMPNIT AND LTRIM(RTRIM(i.CODPROD)) = LTRIM(RTRIM(p.CODPROD))
  LEFT JOIN dbo.Marcas m ON p.EMPNIT = m.EMPNIT AND p.CODMARCA = m.CODMARCA
`;

const LIST_WHERE_PREVIEW = `
  WHERE i.EMPNIT = @EMPNIT
    AND (@habilitado IS NULL OR UPPER(LTRIM(RTRIM(ISNULL(p.HABILITADO, '')))) = @habilitado)
`;

const LIST_SELECT_PRODUCT = `
  p.CODPROD,
  p.DESPROD,
  ${sqlCeroSiServicio('p.TIPOPROD', 'ISNULL(inv.SALDO, 0)')} AS SALDO,
  ${sqlCeroSiServicio('p.TIPOPROD', 'p.EXISTENCIA')} AS EXISTENCIA,
  ${sqlCeroSiServicio('p.TIPOPROD', 'ISNULL(inv.FISICO, ISNULL(p.FISICO, 0))')} AS FISICO,
  m.DESMARCA,
  p.TIPOPROD,
  p.COSTO,
  p.COSTO_PROMEDIO,
  p.HABILITADO,
  CAST(ISNULL(p.COSTO, 0) * ${EXISTENCIA_VALOR_EXPR} AS DECIMAL(18, 4)) AS TOTALCOSTO,
  CAST(ISNULL(p.COSTO_PROMEDIO, 0) * ${EXISTENCIA_VALOR_EXPR} AS DECIMAL(18, 4)) AS TOTALCOSTO_PROMEDIO
`;

const LIST_FROM_PRODUCT = `
  FROM dbo.PRODUCTOS p
  LEFT JOIN dbo.Marcas m ON p.EMPNIT = m.EMPNIT AND p.CODMARCA = m.CODMARCA
  OUTER APPLY (
    SELECT TOP 1 i.SALDO, i.FISICO
    FROM dbo.INVSALDO i
    WHERE i.EMPNIT = p.EMPNIT
      AND LTRIM(RTRIM(i.CODPROD)) = LTRIM(RTRIM(p.CODPROD))
    ORDER BY CASE WHEN ISNULL(i.CODBODEGA, 0) = 0 THEN 0 ELSE 1 END, i.ID
  ) inv
`;

const LIST_WHERE_PRODUCT = `
  WHERE p.EMPNIT = @EMPNIT
    AND (@codmarca IS NULL OR p.CODMARCA = @codmarca)
    AND (@habilitado IS NULL OR UPPER(LTRIM(RTRIM(ISNULL(p.HABILITADO, '')))) = @habilitado)
    AND (
      @q IS NULL OR @q = ''
      OR p.CODPROD LIKE @qLike
      OR p.DESPROD LIKE @qLike
    )
`;

function getListSqlParts(q, codmarca, habilitado) {
  if (hasListFilters(q, codmarca, habilitado)) {
    return {
      select: LIST_SELECT_PRODUCT,
      from: LIST_FROM_PRODUCT,
      where: LIST_WHERE_PRODUCT,
      orderBy: 'p.CODPROD',
      totalsSelect: `
        SUM(ISNULL(inv.SALDO, 0)) AS SUM_SALDO,
        SUM(CAST(ISNULL(p.COSTO, 0) * ${EXISTENCIA_VALOR_EXPR} AS DECIMAL(18, 4))) AS SUM_TOTALCOSTO,
        SUM(CAST(ISNULL(p.COSTO_PROMEDIO, 0) * ${EXISTENCIA_VALOR_EXPR} AS DECIMAL(18, 4))) AS SUM_TOTALCOSTO_PROMEDIO
      `,
    };
  }
  return {
    select: LIST_SELECT_INVSALDO,
    from: LIST_FROM_PREVIEW,
    where: LIST_WHERE_PREVIEW,
    orderBy: 'i.CODPROD',
    totalsSelect: `
      SUM(ISNULL(i.SALDO, 0)) AS SUM_SALDO,
      SUM(CAST(ISNULL(p.COSTO, 0) * ${EXISTENCIA_VALOR_EXPR} AS DECIMAL(18, 4))) AS SUM_TOTALCOSTO,
      SUM(CAST(ISNULL(p.COSTO_PROMEDIO, 0) * ${EXISTENCIA_VALOR_EXPR} AS DECIMAL(18, 4))) AS SUM_TOTALCOSTO_PROMEDIO
    `,
  };
}

router.get('/saldo', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!isDbConfigured()) {
    return res.status(503).json({ error: 'Base de datos no configurada' });
  }
  const empnit = requireEmpNit(req, res);
  if (!empnit) return undefined;

  const { q, codmarca, habilitado, limit } = parseListQuery(req);
  const qLike = q ? `%${q}%` : null;
  const preview = isPreviewLoad(q, codmarca, habilitado, limit);
  const skipExactMeta = preview || Boolean(q);
  const sqlParts = getListSqlParts(q, codmarca, habilitado);

  try {
    const pool = await req.app.locals.getDbPool();

    let total = 0;
    if (!skipExactMeta) {
      const countReq = createSaldoRequest(pool);
      bindSaldoFilters(countReq, empnit, q, qLike, codmarca, habilitado);
      const countResult = await countReq.query(`
        SELECT COUNT(*) AS total
        ${sqlParts.from}
        ${sqlParts.where}
      `);
      total = countResult.recordset[0]?.total ?? 0;
    }

    const listReq = createSaldoRequest(pool);
    bindSaldoFilters(listReq, empnit, q, qLike, codmarca, habilitado);
    if (limit > 0) listReq.input('limit', sql.Int, limit);
    const topClause = limit > 0 ? 'TOP (@limit)' : '';
    const listResult = await listReq.query(`
      SELECT ${topClause} ${sqlParts.select}
      ${sqlParts.from}
      ${sqlParts.where}
      ORDER BY ${sqlParts.orderBy}
    `);

    const rows = roundExistenciaRows(listResult.recordset);
    if (skipExactMeta) {
      total = rows.length;
    }

    let totals = { SALDO: 0, TOTALCOSTO: 0, TOTALCOSTO_PROMEDIO: 0 };
    if (skipExactMeta) {
      totals = totalsFromRows(rows);
      totals.SALDO = roundExistencia(totals.SALDO);
    } else {
      const totalsReq = createSaldoRequest(pool);
      bindSaldoFilters(totalsReq, empnit, q, qLike, codmarca, habilitado);
      const totalsResult = await totalsReq.query(`
        SELECT
          ${sqlParts.totalsSelect}
        ${sqlParts.from}
        ${sqlParts.where}
      `);
      const totalsRow = totalsResult.recordset[0] || {};
      totals = {
        SALDO: roundExistencia(totalsRow.SUM_SALDO ?? 0),
        TOTALCOSTO: totalsRow.SUM_TOTALCOSTO ?? 0,
        TOTALCOSTO_PROMEDIO: totalsRow.SUM_TOTALCOSTO_PROMEDIO ?? 0,
      };
    }

    const truncated = skipExactMeta
      ? limit > 0 && rows.length >= limit
      : total > rows.length;

    res.json({
      rows,
      total,
      limit,
      truncated,
      empnit,
      codmarca,
      habilitado,
      totals,
    });
  } catch (err) {
    console.error('[API GET /inventario/saldo]', err.message);
    res.status(500).json({ error: err.message });
  }
  return undefined;
});

router.get('/saldo/export', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!isDbConfigured()) {
    return res.status(503).json({ error: 'Base de datos no configurada' });
  }
  const empnit = requireEmpNit(req, res);
  if (!empnit) return undefined;

  const { q, codmarca, habilitado } = parseListQuery(req);
  const qLike = q ? `%${q}%` : null;
  const sqlParts = getListSqlParts(q, codmarca, habilitado);

  try {
    const pool = await req.app.locals.getDbPool();
    const listReq = createSaldoRequest(pool);
    bindSaldoFilters(listReq, empnit, q, qLike, codmarca, habilitado);
    const listResult = await listReq.query(`
      SELECT ${sqlParts.select}
      ${sqlParts.from}
      ${sqlParts.where}
      ORDER BY ${sqlParts.orderBy}
    `);

    const totalsReq = createSaldoRequest(pool);
    bindSaldoFilters(totalsReq, empnit, q, qLike, codmarca, habilitado);
    const totalsResult = await totalsReq.query(`
      SELECT
        ${sqlParts.totalsSelect}
      ${sqlParts.from}
      ${sqlParts.where}
    `);
    const totalsRow = totalsResult.recordset[0] || {};
    const incluirCosto = inventarioExportIncluirCosto(req);
    const columns = filterExportColumns(INVENTARIO_EXPORT_COLUMNS_FULL, incluirCosto);

    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Inventario');
    sheet.columns = columns.map(({ header, key, width }) => ({ header, key, width }));
    sheet.getRow(1).font = { bold: true };

    for (const row of listResult.recordset) {
      sheet.addRow(pickInventarioExportRow(row, columns));
    }

    if (listResult.recordset.length) {
      const totals = {
        CODPROD: '',
        DESPROD: '',
        DESMARCA: '',
        TIPOPROD: 'Totales',
        SALDO: totalsRow.SUM_SALDO ?? 0,
        EXISTENCIA: '',
        FISICO: '',
        HABILITADO: '',
      };
      if (incluirCosto) {
        totals.COSTO_PROMEDIO = '';
        totals.COSTO = '';
        totals.TOTALCOSTO = totalsRow.SUM_TOTALCOSTO ?? 0;
        totals.TOTALCOSTO_PROMEDIO = totalsRow.SUM_TOTALCOSTO_PROMEDIO ?? 0;
      }
      const totalRow = sheet.addRow(pickInventarioExportRow(totals, columns));
      totalRow.font = { bold: true };
    }
    applyExcelExistenciaFormats(sheet, columns);

    const buffer = await workbook.xlsx.writeBuffer();
    const safeEmp = empnit.replace(/[^\w-]+/g, '_');
    const stamp = todayDateOnly();
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="inventario_${safeEmp}_${stamp}.xlsx"`,
    );
    res.send(Buffer.from(buffer));
  } catch (err) {
    console.error('[API GET /inventario/saldo/export]', err.message);
    res.status(500).json({ error: err.message });
  }
  return undefined;
});

router.get('/retroactivo', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!isDbConfigured()) {
    return res.status(503).json({ error: 'Base de datos no configurada' });
  }
  const empnit = requireEmpNit(req, res);
  if (!empnit) return undefined;

  const { q, codmarca, habilitado, limit } = parseListQuery(req);
  const mes = parseInt(req.query.mes, 10);
  const anio = parseInt(req.query.anio, 10);

  try {
    const pool = await req.app.locals.getDbPool();
    const data = await listInventarioRetroactivo(pool, {
      empnit,
      mes,
      anio,
      q,
      codmarca,
      habilitado,
      limit,
    });
    res.json(data);
  } catch (err) {
    console.error('[API GET /inventario/retroactivo]', err.message);
    res.status(err.statusCode || 500).json({ error: err.message });
  }
  return undefined;
});

router.get('/retroactivo/export', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!isDbConfigured()) {
    return res.status(503).json({ error: 'Base de datos no configurada' });
  }
  const empnit = requireEmpNit(req, res);
  if (!empnit) return undefined;

  const { q, codmarca, habilitado } = parseListQuery(req);
  const mes = parseInt(req.query.mes, 10);
  const anio = parseInt(req.query.anio, 10);

  try {
    const pool = await req.app.locals.getDbPool();
    const data = await listInventarioRetroactivoExport(pool, {
      empnit,
      mes,
      anio,
      q,
      codmarca,
      habilitado,
    });

    const incluirCosto = inventarioExportIncluirCosto(req);
    const columns = filterExportColumns(RETROACTIVO_EXPORT_COLUMNS_FULL, incluirCosto);

    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Inventario Retroactivo');
    sheet.columns = columns;
    sheet.getRow(1).font = { bold: true };

    for (const row of data.rows) {
      sheet.addRow(pickInventarioExportRow(row, columns));
    }

    if (data.rows.length) {
      const totals = {
        CODPROD: '',
        DESPROD: '',
        DESMARCA: '',
        TIPOPROD: 'Totales',
        SALDO: data.totals.SUM_SALDO ?? 0,
        EXISTENCIA: '',
        FISICO: data.totals.SUM_FISICO ?? 0,
        COSTO_PROMEDIO: '',
        COSTO: '',
        TOTALCOSTO: data.totals.SUM_TOTALCOSTO ?? 0,
        HABILITADO: '',
      };
      const totalRow = sheet.addRow(pickInventarioExportRow(totals, columns));
      totalRow.font = { bold: true };
    }
    applyExcelExistenciaFormats(sheet, columns);

    const buffer = await workbook.xlsx.writeBuffer();
    const safeEmp = empnit.replace(/[^\w-]+/g, '_');
    const stamp = `${data.anio}-${String(data.mes).padStart(2, '0')}`;
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="inventario_retroactivo_${safeEmp}_${stamp}.xlsx"`,
    );
    res.send(Buffer.from(buffer));
  } catch (err) {
    console.error('[API GET /inventario/retroactivo/export]', err.message);
    res.status(err.statusCode || 500).json({ error: err.message });
  }
  return undefined;
});

router.get('/saldo/pendientes', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!isDbConfigured()) {
    return res.status(503).json({ error: 'Base de datos no configurada' });
  }
  const empnit = requireEmpNit(req, res);
  if (!empnit) return undefined;

  try {
    const pool = await req.app.locals.getDbPool();
    const pendientes = await countMissingInvSaldo(pool, empnit);
    res.json({ empnit, pendientes });
  } catch (err) {
    console.error('[API GET /inventario/saldo/pendientes]', err.message);
    res.status(500).json({ error: err.message });
  }
  return undefined;
});

router.post('/saldo/sincronizar', async (req, res) => {
  if (!isDbConfigured()) {
    return res.status(503).json({ error: 'Base de datos no configurada' });
  }
  const empnit = requireEmpNit(req, res);
  if (!empnit) return undefined;

  try {
    const pool = await req.app.locals.getDbPool();
    const creados = await syncMissingInvSaldo(pool, empnit);
    const pendientes = await countMissingInvSaldo(pool, empnit);
    res.json({ ok: true, empnit, creados, pendientes });
  } catch (err) {
    console.error('[API POST /inventario/saldo/sincronizar]', err.message);
    res.status(500).json({ error: err.message });
  }
  return undefined;
});

router.post('/saldo/deduplicar', async (req, res) => {
  if (!isDbConfigured()) {
    return res.status(503).json({ error: 'Base de datos no configurada' });
  }
  const empnit = requireEmpNit(req, res);
  if (!empnit) return undefined;

  try {
    const pool = await req.app.locals.getDbPool();
    const result = await deduplicateInvSaldo(pool, empnit);
    const duplicados = await countDuplicateInvSaldo(pool, empnit);
    res.json({ ok: true, empnit, ...result, duplicadosRestantes: duplicados });
  } catch (err) {
    console.error('[API POST /inventario/saldo/deduplicar]', err.message);
    res.status(500).json({ error: err.message });
  }
  return undefined;
});

router.get('/recalcular/tipom-nulos', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!isDbConfigured()) {
    return res.status(503).json({ error: 'Base de datos no configurada' });
  }
  const empnit = requireEmpNit(req, res);
  if (!empnit) return undefined;

  try {
    const pool = await req.app.locals.getDbPool();
    const tipomNulos = await countTipomNulos(pool, empnit);
    res.json({ tipomNulos });
  } catch (err) {
    console.error('[API GET /inventario/recalcular/tipom-nulos]', err.message);
    res.status(500).json({ error: err.message });
  }
  return undefined;
});

/** Margen HTTP sobre el timeout SQL del recálculo (preview y modo síncrono). */
const RECALC_ROUTE_TIMEOUT_MS = RECALC_REQUEST_TIMEOUT_MS + 60_000;

router.get('/recalcular/preview', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!isDbConfigured()) {
    return res.status(503).json({ error: 'Base de datos no configurada' });
  }
  const empnit = requireEmpNit(req, res);
  if (!empnit) return undefined;

  req.setTimeout(RECALC_ROUTE_TIMEOUT_MS);
  res.setTimeout(RECALC_ROUTE_TIMEOUT_MS);

  try {
    const pool = await req.app.locals.getDbPool();
    const preview = await previewRecalcInventario(pool, empnit);
    res.json(preview);
  } catch (err) {
    console.error('[API GET /inventario/recalcular/preview]', err.message);
    res.status(500).json({ error: err.message });
  }
  return undefined;
});

/**
 * Inicia el recálculo como job en segundo plano (202 + jobId).
 * Compatibilidad: ?modo=sync ejecuta y responde al terminar (como antes).
 */
router.post('/recalcular', async (req, res) => {
  if (!isDbConfigured()) {
    return res.status(503).json({ error: 'Base de datos no configurada' });
  }
  const empnit = requireEmpNit(req, res);
  if (!empnit) return undefined;

  if (String(req.query.modo || '').toLowerCase() === 'sync') {
    req.setTimeout(RECALC_ROUTE_TIMEOUT_MS);
    res.setTimeout(RECALC_ROUTE_TIMEOUT_MS);
    try {
      const pool = await req.app.locals.getDbPool();
      const result = await ejecutarRecalcInventario(pool, empnit);
      res.json(result);
    } catch (err) {
      console.error('[API POST /inventario/recalcular]', err.message);
      res.status(500).json({ error: err.message });
    }
    return undefined;
  }

  try {
    const { job, yaEnCurso } = iniciarJobRecalc(() => req.app.locals.getDbPool(), empnit);
    res.status(yaEnCurso ? 200 : 202).json({ jobId: job.id, yaEnCurso, job });
  } catch (err) {
    console.error('[API POST /inventario/recalcular]', err.message);
    res.status(500).json({ error: err.message });
  }
  return undefined;
});

/** Último job de recálculo de la empresa (para retomar el progreso al volver a la pantalla). */
router.get('/recalcular/estado', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const empnit = requireEmpNit(req, res);
  if (!empnit) return undefined;
  res.json({ job: obtenerUltimoJobRecalc(empnit) });
  return undefined;
});

router.get('/recalcular/estado/:jobId', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const empnit = requireEmpNit(req, res);
  if (!empnit) return undefined;
  const job = obtenerJobRecalc(req.params.jobId, empnit);
  if (!job) {
    return res.status(404).json({ error: 'Proceso no encontrado (pudo reiniciarse el servicio).' });
  }
  res.json({ job });
  return undefined;
});

router.post('/recalcular/corregir-tipom', async (req, res) => {
  if (!isDbConfigured()) {
    return res.status(503).json({ error: 'Base de datos no configurada' });
  }
  const empnit = requireEmpNit(req, res);
  if (!empnit) return undefined;

  const routeTimeoutMs = 3_600_000;
  req.setTimeout(routeTimeoutMs);
  res.setTimeout(routeTimeoutMs);

  try {
    const pool = await req.app.locals.getDbPool();
    const result = await corregirTipomNulos(pool, empnit);
    res.json(result);
  } catch (err) {
    console.error('[API POST /inventario/recalcular/corregir-tipom]', err.message);
    res.status(500).json({ error: err.message });
  }
  return undefined;
});

/** Existencia operativa para relleno (INVSALDO; fallback PRODUCTOS.EXISTENCIA). */
const RELLENO_EXISTENCIA_EXPR = sqlCeroSiServicio(
  'p.TIPOPROD',
  'ISNULL(inv.SALDO, ISNULL(p.EXISTENCIA, 0))'
);

const LIST_SELECT_RELLENO = `
  p.CODPROD,
  p.DESPROD,
  ${sqlCeroSiServicio('p.TIPOPROD', 'ISNULL(inv.SALDO, 0)')} AS SALDO,
  ${sqlCeroSiServicio('p.TIPOPROD', 'p.EXISTENCIA')} AS EXISTENCIA,
  m.DESMARCA,
  ISNULL(pr.EMPRESA, '') AS DESPROVEEDOR,
  p.TIPOPROD,
  p.COSTO,
  p.HABILITADO,
  CAST(ISNULL(p.COSTO, 0) * ISNULL(inv.SALDO, 0) AS DECIMAL(18, 4)) AS TOTALCOSTO,
  ISNULL(p.INVMINIMO, 0) AS INVMINIMO,
  ISNULL(p.INVMAXIMO, 0) AS INVMAXIMO,
  CAST(ISNULL(p.INVMAXIMO, 0) - (${RELLENO_EXISTENCIA_EXPR}) AS DECIMAL(18, 4)) AS ABASTECER
`;

const LIST_FROM_RELLENO = `
  FROM dbo.PRODUCTOS p
  LEFT JOIN dbo.Marcas m ON p.EMPNIT = m.EMPNIT AND p.CODMARCA = m.CODMARCA
  LEFT JOIN dbo.PROVEEDORES pr ON p.EMPNIT = pr.EMPNIT AND p.CODCLADOS = pr.CODPROV
  OUTER APPLY (
    SELECT TOP 1 i.SALDO
    FROM dbo.INVSALDO i
    WHERE i.EMPNIT = p.EMPNIT
      AND LTRIM(RTRIM(i.CODPROD)) = LTRIM(RTRIM(p.CODPROD))
    ORDER BY CASE WHEN ISNULL(i.CODBODEGA, 0) = 0 THEN 0 ELSE 1 END, i.ID
  ) inv
`;

const LIST_WHERE_RELLENO = `
  WHERE p.EMPNIT = @EMPNIT
    AND (${RELLENO_EXISTENCIA_EXPR}) <= ISNULL(p.INVMINIMO, 0)
    AND (@codmarca IS NULL OR p.CODMARCA = @codmarca)
    AND (@habilitado IS NULL OR UPPER(LTRIM(RTRIM(ISNULL(p.HABILITADO, '')))) = @habilitado)
    AND (
      @excluirMinMaxCero = 0
      OR NOT (ISNULL(p.INVMINIMO, 0) = 0 AND ISNULL(p.INVMAXIMO, 0) = 0)
    )
    AND (
      @q IS NULL OR @q = ''
      OR p.CODPROD LIKE @qLike
      OR p.DESPROD LIKE @qLike
    )
`;

function totalsRellenoFromRows(rows) {
  const acc = rows.reduce(
    (a, row) => {
      a.SALDO += Number(row.SALDO) || 0;
      a.TOTALCOSTO += Number(row.TOTALCOSTO) || 0;
      a.ABASTECER += Number(row.ABASTECER) || 0;
      return a;
    },
    { SALDO: 0, TOTALCOSTO: 0, ABASTECER: 0 },
  );
  acc.SALDO = roundExistencia(acc.SALDO);
  acc.ABASTECER = roundExistencia(acc.ABASTECER);
  return acc;
}

function resolvePseHistoricoRango(req) {
  const hoy = new Date().toISOString().slice(0, 10);
  let desde = parseFechaInput(req.query.desde);
  let hasta = parseFechaInput(req.query.hasta);
  if (!desde) desde = { fecha: hoy };
  if (!hasta) hasta = { fecha: hoy };
  let desdeFecha = desde.fecha;
  let hastaFecha = hasta.fecha;
  if (desdeFecha > hastaFecha) {
    const tmp = desdeFecha;
    desdeFecha = hastaFecha;
    hastaFecha = tmp;
  }
  return { desde: desdeFecha, hasta: hastaFecha };
}

router.get('/relleno/pse-historico', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!isDbConfigured()) {
    return res.status(503).json({ error: 'Base de datos no configurada' });
  }
  const empnit = requireEmpNit(req, res);
  if (!empnit) return undefined;

  const { desde, hasta } = resolvePseHistoricoRango(req);
  const limit = parseInt(String(req.query.limit || ''), 10);

  try {
    const pool = await req.app.locals.getDbPool();
    const result = await listPseDocumentosHistorico(pool, {
      empnit,
      desde,
      hasta,
      limit: Number.isFinite(limit) ? limit : undefined,
    });
    const incluirCosto = reqPuedeVerCosto(req);
    const rows = incluirCosto
      ? result.rows
      : result.rows.map((r) => ({ ...r, COSTO: null }));
    res.json({
      ...result,
      rows,
      desde,
      hasta,
      incluirCosto,
    });
  } catch (err) {
    console.error('[API GET /inventario/relleno/pse-historico]', err.message);
    res.status(500).json({ error: err.message });
  }
  return undefined;
});

router.get('/relleno', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!isDbConfigured()) {
    return res.status(503).json({ error: 'Base de datos no configurada' });
  }
  const empnit = requireEmpNit(req, res);
  if (!empnit) return undefined;

  const { q, codmarca, habilitado, limit } = parseListQuery(req);
  const excluirMinMaxCero = parseExcluirMinMaxCero(req);
  const qLike = q ? `%${q}%` : null;
  const preview = !hasRellenoListFilters(q, codmarca, habilitado, excluirMinMaxCero) && limit === INITIAL_LIMIT;
  const skipExactMeta = preview || Boolean(q);

  try {
    const pool = await req.app.locals.getDbPool();

    let total = 0;
    if (!skipExactMeta) {
      const countReq = createSaldoRequest(pool);
      bindRellenoFilters(countReq, empnit, q, qLike, codmarca, habilitado, excluirMinMaxCero);
      const countResult = await countReq.query(`
        SELECT COUNT(*) AS total
        ${LIST_FROM_RELLENO}
        ${LIST_WHERE_RELLENO}
      `);
      total = countResult.recordset[0]?.total ?? 0;
    }

    const listReq = createSaldoRequest(pool);
    bindRellenoFilters(listReq, empnit, q, qLike, codmarca, habilitado, excluirMinMaxCero);
    if (limit > 0) listReq.input('limit', sql.Int, limit);
    const topClause = limit > 0 ? 'TOP (@limit)' : '';
    const listResult = await listReq.query(`
      SELECT ${topClause} ${LIST_SELECT_RELLENO}
      ${LIST_FROM_RELLENO}
      ${LIST_WHERE_RELLENO}
      ORDER BY p.CODPROD
    `);

    const rows = roundExistenciaRows(listResult.recordset);
    if (skipExactMeta) {
      total = rows.length;
    }

    let totals;
    if (skipExactMeta || limit === 0 || rows.length >= total) {
      totals = totalsRellenoFromRows(rows);
    } else {
      const totalsReq = createSaldoRequest(pool);
      bindRellenoFilters(totalsReq, empnit, q, qLike, codmarca, habilitado, excluirMinMaxCero);
      const totalsResult = await totalsReq.query(`
        SELECT
          SUM(ISNULL(inv.SALDO, 0)) AS SUM_SALDO,
          SUM(CAST(ISNULL(p.COSTO, 0) * ISNULL(inv.SALDO, 0) AS DECIMAL(18, 4))) AS SUM_TOTALCOSTO,
          SUM(CAST(ISNULL(p.INVMAXIMO, 0) - (${RELLENO_EXISTENCIA_EXPR}) AS DECIMAL(18, 4))) AS SUM_ABASTECER
        ${LIST_FROM_RELLENO}
        ${LIST_WHERE_RELLENO}
      `);
      const t = totalsResult.recordset[0] || {};
      totals = {
        SALDO: roundExistencia(Number(t.SUM_SALDO) || 0),
        TOTALCOSTO: Number(t.SUM_TOTALCOSTO) || 0,
        ABASTECER: roundExistencia(Number(t.SUM_ABASTECER) || 0),
      };
    }

    const truncated = limit > 0 && !skipExactMeta && total > rows.length;
    res.json({
      rows,
      total,
      truncated,
      empnit,
      codmarca,
      habilitado,
      excluirMinMaxCero,
      totals,
    });
  } catch (err) {
    console.error('[API GET /inventario/relleno]', err.message);
    res.status(500).json({ error: err.message });
  }
  return undefined;
});

router.get('/relleno/export', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!isDbConfigured()) {
    return res.status(503).json({ error: 'Base de datos no configurada' });
  }
  const empnit = requireEmpNit(req, res);
  if (!empnit) return undefined;

  const { q, codmarca, habilitado } = parseListQuery(req);
  const excluirMinMaxCero = parseExcluirMinMaxCero(req);
  const qLike = q ? `%${q}%` : null;

  try {
    const pool = await req.app.locals.getDbPool();
    const listReq = createSaldoRequest(pool);
    bindRellenoFilters(listReq, empnit, q, qLike, codmarca, habilitado, excluirMinMaxCero);
    const listResult = await listReq.query(`
      SELECT ${LIST_SELECT_RELLENO}
      ${LIST_FROM_RELLENO}
      ${LIST_WHERE_RELLENO}
      ORDER BY p.CODPROD
    `);

    const totalsReq = createSaldoRequest(pool);
    bindRellenoFilters(totalsReq, empnit, q, qLike, codmarca, habilitado, excluirMinMaxCero);
    const totalsResult = await totalsReq.query(`
      SELECT
        SUM(ISNULL(inv.SALDO, 0)) AS SUM_SALDO,
        SUM(CAST(ISNULL(p.COSTO, 0) * ISNULL(inv.SALDO, 0) AS DECIMAL(18, 4))) AS SUM_TOTALCOSTO,
        SUM(CAST(ISNULL(p.INVMAXIMO, 0) - (${RELLENO_EXISTENCIA_EXPR}) AS DECIMAL(18, 4))) AS SUM_ABASTECER
      ${LIST_FROM_RELLENO}
      ${LIST_WHERE_RELLENO}
    `);
    const totalsRow = totalsResult.recordset[0] || {};

    const incluirCosto = inventarioExportIncluirCosto(req);
    const columns = filterExportColumns(RELLENO_EXPORT_COLUMNS_FULL, incluirCosto);

    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Relleno inventario');
    sheet.columns = columns;
    sheet.getRow(1).font = { bold: true };

    for (const row of listResult.recordset) {
      sheet.addRow(pickInventarioExportRow(row, columns));
    }

    if (listResult.recordset.length) {
      const totals = {
        CODPROD: '',
        DESPROD: '',
        DESMARCA: '',
        DESPROVEEDOR: '',
        TIPOPROD: 'Totales',
        SALDO: totalsRow.SUM_SALDO ?? 0,
        EXISTENCIA: '',
        COSTO_PROMEDIO: '',
        COSTO: '',
        TOTALCOSTO: totalsRow.SUM_TOTALCOSTO ?? 0,
        INVMINIMO: '',
        INVMAXIMO: '',
        ABASTECER: totalsRow.SUM_ABASTECER ?? 0,
        HABILITADO: '',
      };
      const totalRow = sheet.addRow(pickInventarioExportRow(totals, columns));
      totalRow.font = { bold: true };
    }
    applyExcelExistenciaFormats(sheet, columns);

    const buffer = await workbook.xlsx.writeBuffer();
    const safeEmp = empnit.replace(/[^\w-]+/g, '_');
    const stamp = todayDateOnly();
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="relleno_inventario_${safeEmp}_${stamp}.xlsx"`,
    );
    res.send(Buffer.from(buffer));
  } catch (err) {
    console.error('[API GET /inventario/relleno/export]', err.message);
    res.status(500).json({ error: err.message });
  }
  return undefined;
});

/** Facturas de venta (FAC + FEL: FEF/FES/FEC). */
/** Ventas válidas FAC / FEL (TIPOM salida, no anuladas). */
const { TIPODOC_FPC } = require('../lib/tipodoc-fpc');
const TIPODOC_VENTA_VALIDAS = ['FAC', TIPODOC_FPC, 'FEF', 'FES', 'FEC'];
const SQL_TIPODOC_VENTA_IN = TIPODOC_VENTA_VALIDAS.map((t) => `'${t}'`).join(', ');

function parseMesesSinMovQuery(req) {
  let meses = parseInt(req.query.meses, 10);
  if (!Number.isFinite(meses) || meses < 1) meses = 12;
  if (meses > 36) meses = 36;
  return meses;
}

function bindSinMovimientosFilters(request, empnit, q, qLike, codmarca, habilitado, meses) {
  bindSaldoFilters(request, empnit, q, qLike, codmarca, habilitado);
  request.input('MESES', sql.Int, meses);
}

const LIST_FROM_SIN_MOV = `
  FROM dbo.PRODUCTOS p
  LEFT JOIN dbo.Marcas m ON p.EMPNIT = m.EMPNIT AND p.CODMARCA = m.CODMARCA
  OUTER APPLY (
    SELECT TOP 1 i.FISICO
    FROM dbo.INVSALDO i
    WHERE i.EMPNIT = p.EMPNIT
      AND LTRIM(RTRIM(i.CODPROD)) = LTRIM(RTRIM(p.CODPROD))
    ORDER BY CASE WHEN ISNULL(i.CODBODEGA, 0) = 0 THEN 0 ELSE 1 END, i.ID
  ) inv
`;

const LIST_WHERE_SIN_MOV = `
  WHERE p.EMPNIT = @EMPNIT
    AND (@codmarca IS NULL OR p.CODMARCA = @codmarca)
    AND (@habilitado IS NULL OR UPPER(LTRIM(RTRIM(ISNULL(p.HABILITADO, '')))) = @habilitado)
    AND (
      @q IS NULL OR @q = ''
      OR p.CODPROD LIKE @qLike
      OR p.DESPROD LIKE @qLike
    )
    AND NOT EXISTS (
      SELECT 1
      FROM dbo.DOCPRODUCTOS dp
      INNER JOIN dbo.DOCUMENTOS d
        ON dp.EMPNIT = d.EMPNIT
        AND dp.CODDOC = d.CODDOC
        AND dp.CORRELATIVO = d.CORRELATIVO
      INNER JOIN dbo.TIPODOCUMENTOS t
        ON t.EMPNIT = d.EMPNIT AND t.CODDOC = d.CODDOC
      WHERE dp.EMPNIT = p.EMPNIT
        AND LTRIM(RTRIM(CAST(dp.CODPROD AS VARCHAR(50)))) = LTRIM(RTRIM(CAST(p.CODPROD AS VARCHAR(50))))
        AND CAST(d.FECHA AS DATE) >= DATEADD(MONTH, -@MESES, CAST(GETDATE() AS DATE))
        AND ISNULL(d.STATUS, '') <> 'A'
        AND UPPER(LTRIM(RTRIM(ISNULL(t.TIPODOC, '')))) IN (${SQL_TIPODOC_VENTA_IN})
        AND ISNULL(t.TIPOM, 0) = -1
        AND ABS(ISNULL(dp.TOTALUNIDADES, ISNULL(dp.CANTIDAD, 0))) > 0
    )
`;

const LIST_SELECT_SIN_MOV = `
  p.CODPROD,
  p.DESPROD,
  m.DESMARCA,
  ${sqlCeroSiServicio('p.TIPOPROD', 'ISNULL(p.EXISTENCIA, 0)')} AS EXISTENCIA,
  ${sqlCeroSiServicio('p.TIPOPROD', 'ISNULL(inv.FISICO, ISNULL(p.FISICO, 0))')} AS FISICO,
  p.HABILITADO
`;

/**
 * Calcula INVMAXIMO (promedio mensual de TOTALUNIDADES vendidas) e INVMINIMO
 * (promedio / días) para todos los productos de la empresa.
 * Solo documentos FAC/FEL no anulados con TIPOM = SALIDA (-1).
 */
router.get('/sin-movimientos', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!isDbConfigured()) {
    return res.status(503).json({ error: 'Base de datos no configurada' });
  }
  const empnit = requireEmpNit(req, res);
  if (!empnit) return undefined;

  const meses = parseMesesSinMovQuery(req);
  const { q, codmarca, habilitado, limit } = parseListQuery(req);
  const qLike = q ? `%${q}%` : null;
  const preview = isPreviewLoad(q, codmarca, habilitado, limit) && meses === 12;
  const skipExactMeta = preview || Boolean(q);

  try {
    const pool = await req.app.locals.getDbPool();

    let total = 0;
    if (!skipExactMeta) {
      const countReq = createSaldoRequest(pool);
      bindSinMovimientosFilters(countReq, empnit, q, qLike, codmarca, habilitado, meses);
      const countResult = await countReq.query(`
        SELECT COUNT(*) AS total
        ${LIST_FROM_SIN_MOV}
        ${LIST_WHERE_SIN_MOV}
      `);
      total = countResult.recordset[0]?.total ?? 0;
    }

    const listReq = createSaldoRequest(pool);
    bindSinMovimientosFilters(listReq, empnit, q, qLike, codmarca, habilitado, meses);
    if (limit > 0) listReq.input('limit', sql.Int, limit);
    const topClause = limit > 0 ? 'TOP (@limit)' : '';
    const listResult = await listReq.query(`
      SELECT ${topClause} ${LIST_SELECT_SIN_MOV}
      ${LIST_FROM_SIN_MOV}
      ${LIST_WHERE_SIN_MOV}
      ORDER BY p.CODPROD
    `);

    const rows = roundExistenciaRows(listResult.recordset);
    if (skipExactMeta) {
      total = rows.length;
    }

    const truncated = limit > 0 && !skipExactMeta && total > rows.length;
    res.json({
      rows,
      total,
      truncated,
      empnit,
      meses,
      codmarca,
      habilitado,
    });
  } catch (err) {
    console.error('[API GET /inventario/sin-movimientos]', err.message);
    res.status(500).json({ error: err.message });
  }
  return undefined;
});

router.get('/sin-movimientos/export', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!isDbConfigured()) {
    return res.status(503).json({ error: 'Base de datos no configurada' });
  }
  const empnit = requireEmpNit(req, res);
  if (!empnit) return undefined;

  const meses = parseMesesSinMovQuery(req);
  const { q, codmarca, habilitado } = parseListQuery(req);
  const qLike = q ? `%${q}%` : null;

  try {
    const pool = await req.app.locals.getDbPool();
    const listReq = createSaldoRequest(pool);
    bindSinMovimientosFilters(listReq, empnit, q, qLike, codmarca, habilitado, meses);
    const listResult = await listReq.query(`
      SELECT ${LIST_SELECT_SIN_MOV}
      ${LIST_FROM_SIN_MOV}
      ${LIST_WHERE_SIN_MOV}
      ORDER BY p.CODPROD
    `);

    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Sin movimientos');
    const sinMovCols = [
      { header: 'Código', key: 'CODPROD', width: 14 },
      { header: 'Descripción', key: 'DESPROD', width: 36 },
      { header: 'Marca', key: 'DESMARCA', width: 18 },
      { header: 'Existencia', key: 'EXISTENCIA', width: 12, type: 'qty' },
      { header: 'Físico', key: 'FISICO', width: 12, type: 'qty' },
      { header: 'Habilitado', key: 'HABILITADO', width: 12 },
    ];
    sheet.columns = sinMovCols;
    sheet.getRow(1).font = { bold: true };
    sheet.getCell('A1').note = `Sin ventas FAC/FEL en los últimos ${meses} mes(es)`;

    for (const row of listResult.recordset) {
      sheet.addRow(pickInventarioExportRow(row, sinMovCols));
    }
    applyExcelExistenciaFormats(sheet, sinMovCols);

    const buffer = await workbook.xlsx.writeBuffer();
    const stamp = todayDateOnly().replace(/-/g, '');
    const safeEmp = String(empnit).replace(/[^\w\-]+/g, '_');
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="productos_sin_movimientos_${safeEmp}_${stamp}.xlsx"`,
    );
    res.send(Buffer.from(buffer));
  } catch (err) {
    console.error('[API GET /inventario/sin-movimientos/export]', err.message);
    res.status(500).json({ error: err.message });
  }
  return undefined;
});

router.post('/relleno/calcular-min-max', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!isDbConfigured()) {
    return res.status(503).json({ error: 'Base de datos no configurada' });
  }
  const empnit = requireEmpNit(req, res);
  if (!empnit) return undefined;

  const body = req.body || {};
  const mesInicial = parseInt(body.mesInicial ?? body.mes_inicial, 10);
  const mesFinal = parseInt(body.mesFinal ?? body.mes_final, 10);
  const anio = parseInt(body.anio, 10);
  const dias = parseInt(body.dias, 10);

  if (!Number.isInteger(mesInicial) || mesInicial < 1 || mesInicial > 12) {
    return res.status(400).json({ error: 'Mes inicial inválido (1–12)' });
  }
  if (!Number.isInteger(mesFinal) || mesFinal < 1 || mesFinal > 12) {
    return res.status(400).json({ error: 'Mes final inválido (1–12)' });
  }
  if (mesInicial > mesFinal) {
    return res.status(400).json({ error: 'El mes inicial no puede ser mayor que el mes final' });
  }
  if (!Number.isInteger(anio) || anio < 2020 || anio > 2060) {
    return res.status(400).json({ error: 'Año inválido (2020–2060)' });
  }
  if (!Number.isInteger(dias) || dias < 1 || dias > 30) {
    return res.status(400).json({ error: 'Días de mínimo inválidos (1–30)' });
  }

  const meses = mesFinal - mesInicial + 1;

  try {
    const pool = await req.app.locals.getDbPool();
    const request = pool.request();
    request.timeout = 300000;
    request.input('EMPNIT', sql.VarChar, empnit);
    request.input('ANIO', sql.Int, anio);
    request.input('MES_INI', sql.Int, mesInicial);
    request.input('MES_FIN', sql.Int, mesFinal);
    request.input('MESES', sql.Int, meses);
    request.input('DIAS', sql.Int, dias);

    const result = await request.query(`
      IF OBJECT_ID('tempdb..#relleno_ventas') IS NOT NULL DROP TABLE #relleno_ventas;

      SELECT
        LTRIM(RTRIM(CAST(dp.CODPROD AS VARCHAR(50)))) AS CODPROD,
        SUM(CAST(ISNULL(dp.TOTALUNIDADES, 0) AS DECIMAL(18, 4))) AS TOTAL_UNIDADES
      INTO #relleno_ventas
      FROM dbo.DOCPRODUCTOS dp
      INNER JOIN dbo.DOCUMENTOS d
        ON dp.EMPNIT = d.EMPNIT
        AND dp.CODDOC = d.CODDOC
        AND dp.CORRELATIVO = d.CORRELATIVO
      INNER JOIN dbo.TIPODOCUMENTOS t
        ON t.EMPNIT = d.EMPNIT AND t.CODDOC = d.CODDOC
      WHERE d.EMPNIT = @EMPNIT
        AND d.ANIO = @ANIO
        AND d.MES BETWEEN @MES_INI AND @MES_FIN
        AND ISNULL(d.STATUS, '') <> 'A'
        AND UPPER(LTRIM(RTRIM(ISNULL(t.TIPODOC, '')))) IN (${SQL_TIPODOC_VENTA_IN})
        AND ISNULL(t.TIPOM, 0) = -1
      GROUP BY LTRIM(RTRIM(CAST(dp.CODPROD AS VARCHAR(50))));

      UPDATE p
      SET
        INVMAXIMO = CAST(ROUND(ISNULL(v.TOTAL_UNIDADES, 0) / NULLIF(@MESES, 0), 4) AS DECIMAL(18, 4)),
        INVMINIMO = CAST(ROUND(
          (ISNULL(v.TOTAL_UNIDADES, 0) / NULLIF(@MESES, 0)) / NULLIF(@DIAS, 0),
          4
        ) AS DECIMAL(18, 4))
      FROM dbo.PRODUCTOS p
      LEFT JOIN #relleno_ventas v
        ON LTRIM(RTRIM(CAST(p.CODPROD AS VARCHAR(50)))) = v.CODPROD
      WHERE p.EMPNIT = @EMPNIT;

      SELECT
        (SELECT COUNT(*) FROM dbo.PRODUCTOS WHERE EMPNIT = @EMPNIT) AS productosActualizados,
        (SELECT COUNT(*) FROM #relleno_ventas WHERE TOTAL_UNIDADES > 0) AS productosConVentas;
    `);

    const sets = result.recordsets || [];
    const meta = (sets.length ? sets[sets.length - 1]?.[0] : null) || result.recordset?.[0] || {};
    res.json({
      ok: true,
      empnit,
      anio,
      mesInicial,
      mesFinal,
      meses,
      dias,
      productosActualizados: Number(meta.productosActualizados) || 0,
      productosConVentas: Number(meta.productosConVentas) || 0,
    });
  } catch (err) {
    console.error('[API POST /inventario/relleno/calcular-min-max]', err.message);
    res.status(500).json({ error: err.message });
  }
  return undefined;
});

module.exports = router;
