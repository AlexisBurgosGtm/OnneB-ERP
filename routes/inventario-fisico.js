const express = require('express');
const sql = require('mssql');
const ExcelJS = require('exceljs');
const { isDbConfigured } = require('../config/database');
const { InventarioError } = require('../lib/inventario');
const { parseFechaInput, applyDocumentoFecha, nowParts, normalizePedidoResponse } = require('../lib/documento-fecha');
const {
  STATUS_OPERADO,
  STATUS_BLOQUEADO,
  STATUS_ANULADO,
  isStatusEditable,
  SQL_STATUS_EDITABLE,
} = require('../lib/documento-status');
const { DocumentoDeleteError, deleteDocumentoOperado } = require('../lib/documento-delete');
const { searchMovimientoProductos } = require('../lib/movimiento-productos-search');
const { SQL_INVSALDO_UNICO_JOIN_LINEA, sqlExistenciaMedidaExpr } = require('../lib/existencia-medida');
const { resolveDocLineasOrder } = require('../lib/doc-lineas-order');
const { getSettingSino, SETTING_OPCION } = require('../lib/settings');
const { pickCoddocDefault } = require('../lib/empleado-coddoc-preferido');
const { bindDocproductosBonoInput } = require('../lib/docproductos-bono');
const {
  TIPODOC,
  ensureInventarioFisicoSchema,
  fetchExistenciaProducto,
  agruparConteos,
  agruparLineasDetalle,
  finalizarInventarioFisico,
  anularInventarioFisico,
  resolveProductoLinea,
  roundQty,
  calcLineTotalsFromAjuste,
  calcLineTotalsFromAjusteSoloCosto,
  conteoEnUnidades,
} = require('../lib/inventario-fisico');
const { calcLinePeso } = require('../lib/producto-precio-linea');
const {
  isCodembarqueValido,
  fetchCodembarquesInventario,
  fetchLineasAgrupadasCodembarque,
} = require('../lib/inventario-fisico-agrupado');

const router = express.Router();
const DEFAULT_LIMIT = 60;
const SEARCH_LIMIT = 80;

function parseProductSearchLimit(req) {
  return Math.min(Math.max(parseInt(req.query.limit, 10) || DEFAULT_LIMIT, 1), SEARCH_LIMIT);
}
const MARCA_LIST_LIMIT_PRODUCTS = 2000;
const TIPODOC_SQL = `'${TIPODOC}'`;
const TIPOS_EMPLEADO_INF = [1, 2, 3, 5];

async function fetchEmpleadosInventarioFisico(pool, empnit) {
  const req = pool.request().input('EMPNIT', sql.VarChar, empnit);
  TIPOS_EMPLEADO_INF.forEach((t, i) => req.input(`T${i}`, sql.Int, t));
  const inList = TIPOS_EMPLEADO_INF.map((_, i) => `@T${i}`).join(', ');
  const result = await req.query(`
    SELECT CODEMPLEADO, NOMEMPLEADO, CODTIPOEMPLEADO
    FROM dbo.Empleados
    WHERE EMPNIT = @EMPNIT AND ACTIVO = 'SI' AND CODTIPOEMPLEADO IN (${inList})
    ORDER BY NOMEMPLEADO ASC
  `);
  return result.recordset || [];
}

async function resolveCodvenEmpleado(pool, empnit, raw) {
  if (raw === null || raw === undefined || raw === '') return { ok: true, codven: null };
  const codven = Number(raw);
  if (!Number.isFinite(codven) || codven <= 0) {
    return { ok: false, error: 'Empleado inválido' };
  }
  const result = await pool
    .request()
    .input('EMPNIT', sql.VarChar, empnit)
    .input('CODEMPLEADO', sql.Int, codven)
    .query(`
      SELECT CODEMPLEADO
      FROM dbo.Empleados
      WHERE EMPNIT = @EMPNIT AND CODEMPLEADO = @CODEMPLEADO AND ACTIVO = 'SI'
        AND CODTIPOEMPLEADO IN (${TIPOS_EMPLEADO_INF.join(', ')})
    `);
  if (!result.recordset.length) {
    return { ok: false, error: 'Empleado no encontrado o no permitido para inventario físico' };
  }
  return { ok: true, codven };
}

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

function parseCorrelativo(raw) {
  const n = Number(raw);
  return Number.isNaN(n) ? null : n;
}

function parseMesAnio(req) {
  const now = new Date();
  const mes = parseInt(req.query.mes, 10);
  const anio = parseInt(req.query.anio, 10);
  return {
    mes: mes >= 1 && mes <= 12 ? mes : now.getMonth() + 1,
    anio: anio >= 2000 && anio <= 2100 ? anio : now.getFullYear(),
  };
}

async function getTipoDoc(pool, empnit, coddocPreferred) {
  const reqDb = pool.request().input('EMPNIT', sql.VarChar, empnit);
  if (coddocPreferred) {
    reqDb.input('CODDOC', sql.VarChar, coddocPreferred);
    const one = await reqDb.query(`
      SELECT CODDOC, DESDOC, TIPODOC, CORRELATIVO, TIPOM
      FROM dbo.TIPODOCUMENTOS
      WHERE EMPNIT = @EMPNIT AND CODDOC = @CODDOC
        AND TIPODOC = ${TIPODOC_SQL} AND ACTIVO = 'SI'
    `);
    if (one.recordset.length) return one.recordset[0];
  }
  const all = await pool.request().input('EMPNIT', sql.VarChar, empnit).query(`
    SELECT CODDOC, DESDOC, TIPODOC, CORRELATIVO, TIPOM
    FROM dbo.TIPODOCUMENTOS
    WHERE EMPNIT = @EMPNIT AND TIPODOC = ${TIPODOC_SQL} AND ACTIVO = 'SI'
    ORDER BY CODDOC
  `);
  return all.recordset[0] || null;
}

async function allocateCorrelativo(transaction, empnit, coddoc) {
  const tipoRes = await transaction
    .request()
    .input('EMPNIT', sql.VarChar, empnit)
    .input('CODDOC', sql.VarChar, coddoc)
    .query(`
      SELECT CORRELATIVO FROM dbo.TIPODOCUMENTOS WITH (UPDLOCK, ROWLOCK)
      WHERE EMPNIT = @EMPNIT AND CODDOC = @CODDOC
    `);
  const maxRes = await transaction
    .request()
    .input('EMPNIT', sql.VarChar, empnit)
    .input('CODDOC', sql.VarChar, coddoc)
    .query(`
      SELECT ISNULL(MAX(CORRELATIVO), 0) AS maxCorr FROM dbo.DOCUMENTOS
      WHERE EMPNIT = @EMPNIT AND CODDOC = @CODDOC
    `);
  const tipoCorr = Number(tipoRes.recordset[0]?.CORRELATIVO) || 0;
  const maxCorr = Number(maxRes.recordset[0]?.maxCorr) || 0;
  const next = Math.max(tipoCorr, maxCorr) + 1;
  await transaction
    .request()
    .input('EMPNIT', sql.VarChar, empnit)
    .input('CODDOC', sql.VarChar, coddoc)
    .input('CORR', sql.Decimal(18, 0), next)
    .query(`
      UPDATE dbo.TIPODOCUMENTOS SET CORRELATIVO = @CORR
      WHERE EMPNIT = @EMPNIT AND CODDOC = @CODDOC
    `);
  return next;
}

async function loadDocumento(pool, empnit, coddoc, correlativo) {
  const headerRes = await pool
    .request()
    .input('EMPNIT', sql.VarChar, empnit)
    .input('CODDOC', sql.VarChar, coddoc)
    .input('CORRELATIVO', sql.Decimal(18, 0), correlativo)
    .query(`
      SELECT d.*, t.DESDOC, t.TIPODOC, t.TIPOM,
        emp.NOMEMPLEADO AS NOMEMPLEADO_VEN
      FROM dbo.DOCUMENTOS d
      JOIN dbo.TIPODOCUMENTOS t ON d.CODDOC = t.CODDOC AND d.EMPNIT = t.EMPNIT
      LEFT JOIN dbo.Empleados emp ON emp.EMPNIT = d.EMPNIT AND emp.CODEMPLEADO = d.CODVEN
      WHERE d.EMPNIT = @EMPNIT AND d.CODDOC = @CODDOC AND d.CORRELATIVO = @CORRELATIVO
        AND t.TIPODOC = ${TIPODOC_SQL}
    `);
  if (!headerRes.recordset.length) return null;
  const existCol = await pool
    .request()
    .query(`SELECT COL_LENGTH('dbo.DOCPRODUCTOS', 'EXISTENCIA_SISTEMA') AS LEN`);
  const hasExist = existCol.recordset[0]?.LEN != null;
  const lineOrder = await resolveDocLineasOrder(pool, 'inventario');
  const linesRes = await pool
    .request()
    .input('EMPNIT', sql.VarChar, empnit)
    .input('CODDOC', sql.VarChar, coddoc)
    .input('CORRELATIVO', sql.Decimal(18, 0), correlativo)
    .query(`
      SELECT l.Id AS ID, l.CODPROD, l.DESPROD, l.CODMEDIDA, l.CANTIDAD, l.EQUIVALE, l.PRECIO, l.COSTO,
        l.TOTALPRECIO, l.TOTALCOSTO, l.TOTALUNIDADES, l.TIPOPRECIO,
        l.CANTIDADBONIF, l.TOTALBONIF,
        ${hasExist ? 'l.EXISTENCIA_SISTEMA,' : ''}
        l.TIPOM,
        ${sqlExistenciaMedidaExpr('l.EQUIVALE', 'l.TIPOPROD')},
        ${require('../lib/doc-lineas-marca').SQL_COL_DESMARCA}
      FROM dbo.DOCPRODUCTOS l
      ${require('../lib/doc-lineas-marca').SQL_JOIN_MARCA_DESDE_LINEA}
      ${SQL_INVSALDO_UNICO_JOIN_LINEA}
      WHERE l.EMPNIT = @EMPNIT AND l.CODDOC = @CODDOC AND l.CORRELATIVO = @CORRELATIVO
      ${lineOrder.orderBySql}
    `);
  const lines = linesRes.recordset;
  const doc = normalizePedidoResponse({ header: headerRes.recordset[0], lines });
  doc.grupos = agruparLineasDetalle(lines);
  return doc;
}

router.get('/config', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!isDbConfigured()) return res.status(503).json({ error: 'Base de datos no configurada' });
  const empnit = requireEmpNit(req, res);
  if (!empnit) return;
  try {
    const pool = await req.app.locals.getDbPool();
    await ensureInventarioFisicoSchema(pool);
    const tipos = await pool.request().input('EMPNIT', sql.VarChar, empnit).query(`
      SELECT CODDOC, DESDOC, TIPODOC, CORRELATIVO, TIPOM
      FROM dbo.TIPODOCUMENTOS
      WHERE EMPNIT = @EMPNIT AND TIPODOC = ${TIPODOC_SQL} AND ACTIVO = 'SI'
      ORDER BY CODDOC
    `);
    const empleados = await fetchEmpleadosInventarioFisico(pool, empnit);
    res.json({
      empnit,
      tipodoc: TIPODOC,
      tipodocLabel: 'INF',
      statusOperado: STATUS_OPERADO,
      statusBloqueado: STATUS_BLOQUEADO,
      statusAnulado: STATUS_ANULADO,
      coddocDefault: pickCoddocDefault(tipos.recordset, null),
      tiposDocumento: tipos.recordset,
      empleados,
      muestraDesprod2: await getSettingSino(pool, SETTING_OPCION.MUESTRA_DESPROD2_EN_DOCS_Y_PRODS),
      permiteMoverBotonFinalizarEnDocumentos: await getSettingSino(
        pool,
        SETTING_OPCION.PERMITE_MOVER_BOTON_FINALIZAR_EN_DOCUMENTOS
      ),
    });
  } catch (err) {
    console.warn('[API GET /inventario/fisico/config]', err.message);
    res.status(500).json({ error: err.message });
  }
});

router.get('/productos', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!isDbConfigured()) return res.status(503).json({ error: 'Base de datos no configurada' });
  const empnit = requireEmpNit(req, res);
  if (!empnit) return;
  const q = String(req.query.q || '').trim();
  const codmarcaRaw = parseInt(req.query.codmarca, 10);
  const codmarca = Number.isFinite(codmarcaRaw) && codmarcaRaw > 0 ? codmarcaRaw : null;
  let extraWhereSql = " AND p.TIPOPROD <> 'S'";
  if (codmarca != null) extraWhereSql += ` AND p.CODMARCA = ${codmarca}`;
  const allowMarcaList = codmarca != null && !q;
  const limit = parseProductSearchLimit(req);
  try {
    const pool = await req.app.locals.getDbPool();
    const result = await searchMovimientoProductos(pool, {
      empnit,
      q,
      limit,
      limitProducts: allowMarcaList ? MARCA_LIST_LIMIT_PRODUCTS : null,
      allowEmptyQ: allowMarcaList,
      includeMayoreo: false,
      extraWhereSql,
    });
    const rows = [];
    for (const row of result.rows || []) {
      const existencia = await fetchExistenciaProducto(pool, empnit, row.CODPROD, 0);
      rows.push({ ...row, EXISTENCIA: existencia });
    }
    res.json({ rows, q: result.q });
  } catch (err) {
    console.warn('[API GET /inventario/fisico/productos]', err.message);
    res.status(500).json({ error: err.message });
  }
});

router.get('/codembarques', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!isDbConfigured()) return res.status(503).json({ error: 'Base de datos no configurada' });
  const empnit = requireEmpNit(req, res);
  if (!empnit) return;
  const { mes, anio } = parseMesAnio(req);
  try {
    const pool = await req.app.locals.getDbPool();
    const rows = await fetchCodembarquesInventario(pool, empnit, mes, anio);
    res.json({ rows, mes, anio });
  } catch (err) {
    console.warn('[API GET /inventario/fisico/codembarques]', err.message);
    res.status(500).json({ error: err.message });
  }
});

function buildAgrupadoExportRow(r) {
  const fecha = r.FECHA instanceof Date ? r.FECHA.toISOString().slice(0, 10) : String(r.FECHA || '').slice(0, 10);
  return {
    DOCUMENTO: `${r.CODDOC} #${r.CORRELATIVO}`,
    FECHA: fecha,
    ESTADO: r.STATUS,
    USUARIO: r.USUARIO,
    OBS_DOC: r.OBS,
    CODPROD: r.CODPROD,
    DESPROD: r.DESPROD,
    DESMARCA: r.DESMARCA,
    CODMEDIDA: r.CODMEDIDA,
    CONTEO: Number(r.CONTEO) || 0,
    EXISTENCIA_SISTEMA: r.EXISTENCIA_SISTEMA != null ? Number(r.EXISTENCIA_SISTEMA) : '',
    AJUSTE: Number(r.AJUSTE) || 0,
    COSTO: Number(r.COSTO) || 0,
    TOTALCOSTO: Number(r.TOTALCOSTO) || 0,
  };
}

router.get('/agrupado/lineas', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!isDbConfigured()) return res.status(503).json({ error: 'Base de datos no configurada' });
  const empnit = requireEmpNit(req, res);
  if (!empnit) return;
  const { mes, anio } = parseMesAnio(req);
  const codembarque = String(req.query.codembarque || '').trim();
  if (!isCodembarqueValido(codembarque)) {
    return res.status(400).json({ error: 'Indique el grupo de inventario (CODEMBARQUE)' });
  }
  try {
    const pool = await req.app.locals.getDbPool();
    const data = await fetchLineasAgrupadasCodembarque(pool, empnit, { mes, anio, codembarque });
    res.json(data);
  } catch (err) {
    console.warn('[API GET /inventario/fisico/agrupado/lineas]', err.message);
    res.status(500).json({ error: err.message });
  }
});

router.get('/agrupado/export', async (req, res) => {
  if (!isDbConfigured()) return res.status(503).json({ error: 'Base de datos no configurada' });
  const empnit = requireEmpNit(req, res);
  if (!empnit) return;
  const { mes, anio } = parseMesAnio(req);
  const codembarque = String(req.query.codembarque || '').trim();
  if (!isCodembarqueValido(codembarque)) {
    return res.status(400).json({ error: 'Indique el grupo de inventario (CODEMBARQUE)' });
  }
  try {
    const pool = await req.app.locals.getDbPool();
    const data = await fetchLineasAgrupadasCodembarque(pool, empnit, { mes, anio, codembarque });
    const columns = [
      { header: 'Documento', key: 'DOCUMENTO', width: 14 },
      { header: 'Fecha', key: 'FECHA', width: 12 },
      { header: 'Estado', key: 'ESTADO', width: 6 },
      { header: 'Usuario', key: 'USUARIO', width: 10 },
      { header: 'Obs. documento', key: 'OBS_DOC', width: 24 },
      { header: 'Código', key: 'CODPROD', width: 14 },
      { header: 'Descripción', key: 'DESPROD', width: 36 },
      { header: 'Marca', key: 'DESMARCA', width: 16 },
      { header: 'Medida', key: 'CODMEDIDA', width: 10 },
      { header: 'Conteo', key: 'CONTEO', width: 10 },
      { header: 'Exist. sistema', key: 'EXISTENCIA_SISTEMA', width: 12 },
      { header: 'Ajuste', key: 'AJUSTE', width: 10 },
      { header: 'Costo u.', key: 'COSTO', width: 11 },
      { header: 'Total costo', key: 'TOTALCOSTO', width: 12 },
    ];
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Inventario físico');
    sheet.columns = columns;
    sheet.getRow(1).font = { bold: true };
    for (const r of data.rows || []) {
      sheet.addRow(buildAgrupadoExportRow(r));
    }
    const buffer = await workbook.xlsx.writeBuffer();
    const safeNom = codembarque.replace(/[^\w.\-]+/g, '_').slice(0, 40);
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="inf_${safeNom}_${mes}-${anio}.xlsx"`,
    );
    res.send(Buffer.from(buffer));
  } catch (err) {
    console.warn('[API GET /inventario/fisico/agrupado/export]', err.message);
    res.status(500).json({ error: err.message });
  }
});

router.get('/documentos', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!isDbConfigured()) return res.status(503).json({ error: 'Base de datos no configurada' });
  const empnit = requireEmpNit(req, res);
  if (!empnit) return;
  const { mes, anio } = parseMesAnio(req);
  const coddoc = String(req.query.coddoc || '').trim();
  const statusRaw = String(req.query.status || 'ABIERTOS').trim().toUpperCase();
  let statusFilter = `AND d.STATUS IN ('${STATUS_OPERADO}', '${STATUS_BLOQUEADO}')`;
  if (statusRaw === STATUS_OPERADO) statusFilter = `AND d.STATUS = '${STATUS_OPERADO}'`;
  else if (statusRaw === STATUS_BLOQUEADO) statusFilter = `AND d.STATUS = '${STATUS_BLOQUEADO}'`;
  else if (statusRaw === STATUS_ANULADO) statusFilter = `AND d.STATUS = '${STATUS_ANULADO}'`;
  try {
    const pool = await req.app.locals.getDbPool();
    const request = pool
      .request()
      .input('EMPNIT', sql.VarChar, empnit)
      .input('MES', sql.Int, mes)
      .input('ANIO', sql.Int, anio);
    let coddocFilter = '';
    if (coddoc) {
      request.input('CODDOC', sql.VarChar, coddoc);
      coddocFilter = ' AND d.CODDOC = @CODDOC';
    }
    const fromWhere = `
      FROM dbo.DOCUMENTOS d
      JOIN dbo.TIPODOCUMENTOS t ON d.CODDOC = t.CODDOC AND d.EMPNIT = t.EMPNIT
      WHERE d.EMPNIT = @EMPNIT
        AND t.TIPODOC = ${TIPODOC_SQL}
        AND d.MES = @MES AND d.ANIO = @ANIO
        ${statusFilter}
        ${coddocFilter}
    `;
    const countResult = await request.query(`SELECT COUNT(*) AS total ${fromWhere}`);
    const total = Number(countResult.recordset[0]?.total) || 0;
    const result = await request.query(`
      SELECT
        d.CODDOC, d.CORRELATIVO, d.FECHA, d.HORA, d.MINUTO, d.STATUS,
        d.TOTALCOSTO, d.OBS, d.MES, d.ANIO, d.USUARIO, ISNULL(d.CORTE, 'NO') AS CORTE,
        d.CODEMBARQUE, d.OBSMARCA,
        (SELECT COUNT(*) FROM dbo.DOCPRODUCTOS l
         WHERE l.EMPNIT = d.EMPNIT AND l.CODDOC = d.CODDOC AND l.CORRELATIVO = d.CORRELATIVO) AS LINEAS
      ${fromWhere}
      ORDER BY d.ID DESC
    `);
    const rows = result.recordset;
    res.json({
      rows,
      total,
      mes,
      anio,
      listUnlimited: true,
      truncated: rows.length < total,
    });
  } catch (err) {
    console.warn('[API GET /inventario/fisico/documentos]', err.message);
    res.status(500).json({ error: err.message });
  }
});

router.get('/documentos/:coddoc/:correlativo', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!isDbConfigured()) return res.status(503).json({ error: 'Base de datos no configurada' });
  const empnit = requireEmpNit(req, res);
  if (!empnit) return;
  const coddoc = String(req.params.coddoc || '').trim();
  const correlativo = parseCorrelativo(req.params.correlativo);
  if (!coddoc || correlativo === null) return res.status(400).json({ error: 'Documento inválido' });
  try {
    const pool = await req.app.locals.getDbPool();
    const doc = await loadDocumento(pool, empnit, coddoc, correlativo);
    if (!doc) return res.status(404).json({ error: 'Documento no encontrado' });
    res.json(doc);
  } catch (err) {
    console.warn('[API GET /inventario/fisico/documentos/:id]', err.message);
    res.status(500).json({ error: err.message });
  }
});

router.get('/documentos/:coddoc/:correlativo/resumen', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!isDbConfigured()) return res.status(503).json({ error: 'Base de datos no configurada' });
  const empnit = requireEmpNit(req, res);
  if (!empnit) return;
  const coddoc = String(req.params.coddoc || '').trim();
  const correlativo = parseCorrelativo(req.params.correlativo);
  if (!coddoc || correlativo === null) return res.status(400).json({ error: 'Documento inválido' });
  try {
    const pool = await req.app.locals.getDbPool();
    const doc = await loadDocumento(pool, empnit, coddoc, correlativo);
    if (!doc) return res.status(404).json({ error: 'Documento no encontrado' });
    const grupos = agruparConteos(doc.lines || []);
    const preview = [];
    for (const g of grupos) {
      const existencia = await fetchExistenciaProducto(pool, empnit, g.CODPROD, 0);
      const conteo = roundQty(g.conteoTotal);
      preview.push({
        ...g,
        existenciaActual: existencia,
        ajuste: roundQty(conteo - existencia),
      });
    }
    res.json({
      grupos: preview,
      lineasConteo: (doc.lines || []).length,
      nombreInventario: String(doc.header?.CODEMBARQUE || '').trim(),
    });
  } catch (err) {
    console.warn('[API GET /inventario/fisico/resumen]', err.message);
    res.status(500).json({ error: err.message });
  }
});

router.post('/documentos', async (req, res) => {
  if (!isDbConfigured()) return res.status(503).json({ error: 'Base de datos no configurada' });
  const empnit = requireEmpNit(req, res);
  if (!empnit) return;
  const coddocBody = String(req.body?.CODDOC || '').trim();
  const usuario = String(req.body?.USUARIO || req.body?.usuario || 'INV').trim();
  const obs = String(req.body?.OBS || '').trim();
  const codembarque = String(req.body?.CODEMBARQUE ?? req.body?.nombreInventario ?? '').trim();
  const codvenBody = req.body?.CODVEN;
  if (!codembarque) {
    return res.status(400).json({ error: 'Indique el nombre del inventario' });
  }
  const codembarqueDb = codembarque.slice(0, 50);

  try {
    const pool = await req.app.locals.getDbPool();
    await ensureInventarioFisicoSchema(pool);
    const tipo = await getTipoDoc(pool, empnit, coddocBody);
    if (!tipo) {
      return res.status(400).json({
        error: 'No hay tipo de documento INF activo. Configure TIPODOCUMENTOS (serie INVFISICO u otra, TIPODOC=INF, TIPOM entrada).',
      });
    }
    const coddoc = tipo.CODDOC;
    let codven = null;
    if (codvenBody !== undefined && codvenBody !== null && codvenBody !== '') {
      const ven = await resolveCodvenEmpleado(pool, empnit, codvenBody);
      if (!ven.ok) return res.status(400).json({ error: ven.error });
      codven = ven.codven;
    }
    const parts = nowParts();
    const transaction = new sql.Transaction(pool);
    await transaction.begin();
    try {
      const correlativo = await allocateCorrelativo(transaction, empnit, coddoc);
      const ins = transaction
        .request()
        .input('EMPNIT', sql.VarChar, empnit)
        .input('ANIO', sql.Int, parts.anio)
        .input('MES', sql.Int, parts.mes)
        .input('DIA', sql.Int, parts.dia)
        .input('FECHA', sql.Date, parts.fecha)
        .input('HORA', sql.Int, parts.hora)
        .input('MINUTO', sql.Int, parts.minuto)
        .input('CODDOC', sql.VarChar, coddoc)
        .input('CORRELATIVO', sql.Decimal(18, 0), correlativo)
        .input('USUARIO', sql.VarChar, usuario)
        .input('OBS', sql.VarChar, obs)
        .input('CODEMBARQUE', sql.VarChar, codembarqueDb)
        .input('CODVEN', sql.Int, codven);
      await ins.query(`
        INSERT INTO dbo.DOCUMENTOS (
          EMPNIT, ANIO, MES, DIA, FECHA, HORA, MINUTO, CODDOC, CORRELATIVO,
          CODCLIENTE, DOC_NIT, DOC_NOMCLIE, DOC_DIRCLIE, CODVEN,
          TOTALCOSTO, TOTALPRECIO, CODEMBARQUE, STATUS, USUARIO, CONCRE, CORTE,
          MARCA, OBS, DOC_SALDO, DOC_ABONO, OBSMARCA, TOTALDESCUENTO, CODCAJA,
          DIRENTREGA, NOGUIA, VALORENTREGA, TOTALEXENTO, TIPOPAGO, NODOCPAGO,
          VENCIMIENTO, DIASCREDITO, TOTALIVA, TOTALSINIVA, PAGO, VUELTO
        ) VALUES (
          @EMPNIT, @ANIO, @MES, @DIA, @FECHA, @HORA, @MINUTO, @CODDOC, @CORRELATIVO,
          0, 'CF', 'INVENTARIO FISICO', 'SN', @CODVEN,
          0, 0, @CODEMBARQUE, '${STATUS_OPERADO}', @USUARIO, 'CON', 'NO',
          'SN', @OBS, 0, 0, 'SN', 0, 1,
          'SN', 'SN', 0, 0, 'CONTADO', 'SN',
          @FECHA, 0, 0, 0, 0, 0
        )
      `);
      await transaction.commit();
      const doc = await loadDocumento(pool, empnit, coddoc, correlativo);
      res.status(201).json(doc);
    } catch (inner) {
      await transaction.rollback();
      throw inner;
    }
  } catch (err) {
    console.warn('[API POST /inventario/fisico/documentos]', err.message);
    res.status(500).json({ error: err.message });
  }
});

router.patch('/documentos/:coddoc/:correlativo', async (req, res) => {
  if (!isDbConfigured()) return res.status(503).json({ error: 'Base de datos no configurada' });
  const empnit = requireEmpNit(req, res);
  if (!empnit) return;
  const coddoc = String(req.params.coddoc || '').trim();
  const correlativo = parseCorrelativo(req.params.correlativo);
  if (!coddoc || correlativo === null) return res.status(400).json({ error: 'Documento inválido' });

  const hasObs = req.body?.OBS !== undefined;
  const hasFecha = req.body?.FECHA !== undefined;
  const hasNombre =
    req.body?.CODEMBARQUE !== undefined || req.body?.nombreInventario !== undefined;
  const hasCodven = req.body?.CODVEN !== undefined;
  if (!hasObs && !hasFecha && !hasNombre && !hasCodven) {
    return res.status(400).json({ error: 'Sin campos para actualizar' });
  }

  try {
    const pool = await req.app.locals.getDbPool();
    await ensureInventarioFisicoSchema(pool);
    const transaction = new sql.Transaction(pool);
    await transaction.begin();
    try {
      if (hasObs) {
        await transaction
          .request()
          .input('EMPNIT', sql.VarChar, empnit)
          .input('CODDOC', sql.VarChar, coddoc)
          .input('CORRELATIVO', sql.Decimal(18, 0), correlativo)
          .input('OBS', sql.VarChar, String(req.body.OBS || ''))
          .query(`
            UPDATE dbo.DOCUMENTOS SET OBS = @OBS
            WHERE EMPNIT = @EMPNIT AND CODDOC = @CODDOC AND CORRELATIVO = @CORRELATIVO
              AND ${SQL_STATUS_EDITABLE}
          `);
      }
      if (hasFecha) {
        const parts = parseFechaInput(req.body.FECHA);
        if (!parts) {
          await transaction.rollback();
          return res.status(400).json({ error: 'Fecha inválida (use YYYY-MM-DD)' });
        }
        await applyDocumentoFecha(transaction, sql, empnit, coddoc, correlativo, parts);
      }
      if (hasNombre) {
        const nom = String(req.body.CODEMBARQUE ?? req.body.nombreInventario ?? '').trim();
        if (!nom) {
          await transaction.rollback();
          return res.status(400).json({ error: 'Nombre de inventario inválido' });
        }
        await transaction
          .request()
          .input('EMPNIT', sql.VarChar, empnit)
          .input('CODDOC', sql.VarChar, coddoc)
          .input('CORRELATIVO', sql.Decimal(18, 0), correlativo)
          .input('CODEMBARQUE', sql.VarChar, nom.slice(0, 50))
          .query(`
            UPDATE dbo.DOCUMENTOS SET CODEMBARQUE = @CODEMBARQUE
            WHERE EMPNIT = @EMPNIT AND CODDOC = @CODDOC AND CORRELATIVO = @CORRELATIVO
              AND ${SQL_STATUS_EDITABLE}
          `);
      }
      if (hasCodven) {
        const ven = await resolveCodvenEmpleado(pool, empnit, req.body.CODVEN);
        if (!ven.ok) {
          await transaction.rollback();
          return res.status(400).json({ error: ven.error });
        }
        await transaction
          .request()
          .input('EMPNIT', sql.VarChar, empnit)
          .input('CODDOC', sql.VarChar, coddoc)
          .input('CORRELATIVO', sql.Decimal(18, 0), correlativo)
          .input('CODVEN', sql.Int, ven.codven)
          .query(`
            UPDATE dbo.DOCUMENTOS SET CODVEN = @CODVEN
            WHERE EMPNIT = @EMPNIT AND CODDOC = @CODDOC AND CORRELATIVO = @CORRELATIVO
              AND ${SQL_STATUS_EDITABLE}
          `);
      }
      await transaction.commit();
      const doc = await loadDocumento(pool, empnit, coddoc, correlativo);
      if (!doc) return res.status(404).json({ error: 'Documento no encontrado' });
      res.json(doc);
    } catch (inner) {
      await transaction.rollback();
      throw inner;
    }
  } catch (err) {
    console.warn('[API PATCH /inventario/fisico/documentos]', err.message);
    res.status(500).json({ error: err.message });
  }
});

router.post('/documentos/:coddoc/:correlativo/lineas', async (req, res) => {
  if (!isDbConfigured()) return res.status(503).json({ error: 'Base de datos no configurada' });
  const empnit = requireEmpNit(req, res);
  if (!empnit) return;
  const coddoc = String(req.params.coddoc || '').trim();
  const correlativo = parseCorrelativo(req.params.correlativo);
  const codprod = String(req.body?.CODPROD || '').trim();
  const codmedida = String(req.body?.CODMEDIDA || 'UNIDAD').trim();
  const forceUnidad = Boolean(req.body?.forceUnidad);
  const conteo = Number(req.body?.CONTEO ?? req.body?.CANTIDAD);
  if (!coddoc || correlativo === null || !codprod) {
    return res.status(400).json({ error: 'Parámetros inválidos' });
  }
  if (!Number.isFinite(conteo) || conteo < 0) {
    return res.status(400).json({ error: 'Conteo físico inválido (debe ser ≥ 0)' });
  }

  try {
    const pool = await req.app.locals.getDbPool();
    await ensureInventarioFisicoSchema(pool);
    const hdr = await pool
      .request()
      .input('EMPNIT', sql.VarChar, empnit)
      .input('CODDOC', sql.VarChar, coddoc)
      .input('CORRELATIVO', sql.Decimal(18, 0), correlativo)
      .query(`
        SELECT d.STATUS
        FROM dbo.DOCUMENTOS d
        JOIN dbo.TIPODOCUMENTOS t ON t.CODDOC = d.CODDOC AND t.EMPNIT = d.EMPNIT
        WHERE d.EMPNIT = @EMPNIT AND d.CODDOC = @CODDOC AND d.CORRELATIVO = @CORRELATIVO
          AND t.TIPODOC = ${TIPODOC_SQL}
      `);
    if (!hdr.recordset.length) return res.status(404).json({ error: 'Documento no encontrado' });
    if (!isStatusEditable(hdr.recordset[0].STATUS)) {
      return res.status(400).json({ error: 'El documento ya no está en edición' });
    }
    const codbodega = 0;
    const meta = await resolveProductoLinea(pool, empnit, codprod, codmedida, forceUnidad);
    if (!meta) return res.status(404).json({ error: 'Producto o medida no encontrado' });

    const existencia = await fetchExistenciaProducto(pool, empnit, codprod, codbodega);
    const conteoR = roundQty(conteo);
    const conteoUnidades = conteoEnUnidades(conteoR, meta.equivale);
    const ajuste = roundQty(conteoUnidades - existencia);
    const { cantidad, totalUnidades, totalCosto, totalPrecio, precioUnit } =
      calcLineTotalsFromAjusteSoloCosto(ajuste, meta.costo);
    const totalPeso = calcLinePeso(Math.abs(conteoUnidades), meta.peso);
    const parts = nowParts();

    const transaction = new sql.Transaction(pool);
    await transaction.begin();
    try {
      const hasExistCol = await pool
        .request()
        .query(`SELECT COL_LENGTH('dbo.DOCPRODUCTOS', 'EXISTENCIA_SISTEMA') AS LEN`);
      const existenciaSql = hasExistCol.recordset[0]?.LEN != null ? ', EXISTENCIA_SISTEMA' : '';
      const existenciaVal = hasExistCol.recordset[0]?.LEN != null ? ', @EXIST_SIS' : '';

      const insReq = transaction
        .request()
        .input('EMPNIT', sql.VarChar, empnit)
        .input('ANIO', sql.Int, parts.anio)
        .input('MES', sql.Int, parts.mes)
        .input('DIA', sql.Int, parts.dia)
        .input('CODDOC', sql.VarChar, coddoc)
        .input('CORRELATIVO', sql.Decimal(18, 0), correlativo)
        .input('CODPROD', sql.VarChar, meta.codprod)
        .input('DESPROD', sql.VarChar, meta.desprod)
        .input('CODMEDIDA', sql.VarChar, meta.codmedida)
        .input('CANTIDAD', sql.Float, cantidad)
        .input('CONTEO', sql.Float, conteoR)
        .input('EXIST_SIS', sql.Float, existencia)
        .input('EQUIVALE', sql.Int, meta.equivale)
        .input('TOTALUNIDADES', sql.Float, totalUnidades)
        .input('COSTO', sql.Decimal(18, 3), meta.costo)
        .input('PRECIO', sql.Decimal(18, 3), precioUnit)
        .input('TOTALCOSTO', sql.Decimal(18, 3), totalCosto)
        .input('TOTALPRECIO', sql.Decimal(18, 3), totalPrecio)
        .input('ENT_U', sql.Float, 0)
        .input('ENT_C', sql.Decimal(18, 3), 0)
        .input('ENT_P', sql.Decimal(18, 3), 0)
        .input('EXENTO', sql.Decimal(18, 3), meta.exento)
        .input('TIPOPROD', sql.VarChar, meta.tipoprod)
        .input('TIPOPRECIO', sql.VarChar, meta.tipoprecio)
        .input('PESO', sql.Decimal(18, 3), meta.peso)
        .input('TOTALPESO', sql.Decimal(18, 3), totalPeso)
        .input('TIPOM', sql.Int, 0)
        .input('BODEGA', sql.Int, codbodega);
      bindDocproductosBonoInput(insReq, sql, meta.lineBono);

      const ins = await insReq.query(`
        INSERT INTO dbo.DOCPRODUCTOS (
          EMPNIT, ANIO, MES, DIA, CODDOC, CORRELATIVO, CODPROD, DESPROD, CODMEDIDA,
          CANTIDAD, CANTIDADBONIF, EQUIVALE, TOTALUNIDADES, TOTALBONIF,
          COSTO, PRECIO, TOTALCOSTO, TOTALPRECIO,
          ENTREGADOS_TOTALUNIDADES, ENTREGADOS_TOTALCOSTO, ENTREGADOS_TOTALPRECIO,
          COSTOANTERIOR, COSTOPROMEDIO, CODBODEGAENTRADA, CODBODEGASALIDA,
          DESCUENTO, PORCDESCUENTO, NOSERIE, EXENTO, OBS,
          TIPOPROD, TIPOPRECIO, PESO, TOTALPESO, TIPOM, LASTUPDATE, BONO
          ${existenciaSql}
        ) VALUES (
          @EMPNIT, @ANIO, @MES, @DIA, @CODDOC, @CORRELATIVO, @CODPROD, @DESPROD, @CODMEDIDA,
          @CANTIDAD, @CONTEO, @EQUIVALE, @TOTALUNIDADES, @CONTEO,
          @COSTO, @PRECIO, @TOTALCOSTO, @TOTALPRECIO,
          @ENT_U, @ENT_C, @ENT_P,
          0, 0, @BODEGA, @BODEGA,
          0, 0, 'SN', @EXENTO, 'SN',
          @TIPOPROD, @TIPOPRECIO, @PESO, @TOTALPESO, @TIPOM, CAST(GETDATE() AS DATE), @BONO
          ${existenciaVal}
        );
        SELECT SCOPE_IDENTITY() AS ID;
      `);
      await transaction.commit();
      const doc = await loadDocumento(pool, empnit, coddoc, correlativo);
      res.status(201).json({ lineId: ins.recordset[0]?.ID, documento: doc });
    } catch (inner) {
      await transaction.rollback();
      throw inner;
    }
  } catch (err) {
    if (err instanceof InventarioError) {
      return res.status(err.statusCode || 400).json({ error: err.message, code: err.code });
    }
    console.warn('[API POST /inventario/fisico/lineas]', err.message);
    res.status(500).json({ error: err.message });
  }
});

router.patch('/documentos/:coddoc/:correlativo/lineas/:lineId', async (req, res) => {
  if (!isDbConfigured()) return res.status(503).json({ error: 'Base de datos no configurada' });
  const empnit = requireEmpNit(req, res);
  if (!empnit) return;
  const coddoc = String(req.params.coddoc || '').trim();
  const correlativo = parseCorrelativo(req.params.correlativo);
  const lineId = parseInt(req.params.lineId, 10);
  const conteo = Number(req.body?.CONTEO ?? req.body?.CANTIDAD);
  if (!coddoc || correlativo === null || Number.isNaN(lineId)) {
    return res.status(400).json({ error: 'Parámetros inválidos' });
  }
  if (!Number.isFinite(conteo) || conteo < 0) {
    return res.status(400).json({ error: 'Conteo inválido' });
  }

  try {
    const pool = await req.app.locals.getDbPool();
    const lineRes = await pool
      .request()
      .input('ID', sql.Int, lineId)
      .input('EMPNIT', sql.VarChar, empnit)
      .input('CODDOC', sql.VarChar, coddoc)
      .input('CORRELATIVO', sql.Decimal(18, 0), correlativo)
      .query(`
        SELECT l.*, d.STATUS
        FROM dbo.DOCPRODUCTOS l
        JOIN dbo.DOCUMENTOS d ON d.EMPNIT = l.EMPNIT AND d.CODDOC = l.CODDOC AND d.CORRELATIVO = l.CORRELATIVO
        WHERE l.ID = @ID AND l.EMPNIT = @EMPNIT AND l.CODDOC = @CODDOC AND l.CORRELATIVO = @CORRELATIVO
      `);
    if (!lineRes.recordset.length) return res.status(404).json({ error: 'Línea no encontrada' });
    const ln = lineRes.recordset[0];
    if (!isStatusEditable(ln.STATUS)) {
      return res.status(400).json({ error: 'El documento ya no está en edición' });
    }
  if (Number(ln.TIPOM) !== 0) {
      return res.status(400).json({ error: 'Línea ya aplicada; no se puede editar' });
    }

    const existencia =
      ln.EXISTENCIA_SISTEMA != null
        ? roundQty(ln.EXISTENCIA_SISTEMA)
        : await fetchExistenciaProducto(pool, empnit, ln.CODPROD, 0);
    const conteoR = roundQty(conteo);
    const conteoUnidades = conteoEnUnidades(conteoR, ln.EQUIVALE);
    const ajuste = roundQty(conteoUnidades - existencia);
    const { cantidad, totalUnidades, totalCosto, totalPrecio, precioUnit } =
      calcLineTotalsFromAjusteSoloCosto(ajuste, ln.COSTO);
    const totalPeso = calcLinePeso(Math.abs(conteoUnidades), ln.PESO);

    await pool
      .request()
      .input('ID', sql.Int, lineId)
      .input('CANTIDAD', sql.Float, cantidad)
      .input('CONTEO', sql.Float, conteoR)
      .input('TOTALUNIDADES', sql.Float, totalUnidades)
      .input('TOTALBONIF', sql.Float, conteoR)
      .input('CANTIDADBONIF', sql.Float, conteoR)
      .input('TOTALCOSTO', sql.Decimal(18, 3), totalCosto)
      .input('TOTALPRECIO', sql.Decimal(18, 3), totalPrecio)
      .input('PRECIO', sql.Decimal(18, 3), precioUnit)
      .input('TOTALPESO', sql.Decimal(18, 3), totalPeso)
      .query(`
        UPDATE dbo.DOCPRODUCTOS SET
          CANTIDAD = @CANTIDAD,
          CANTIDADBONIF = @CANTIDADBONIF,
          TOTALUNIDADES = @TOTALUNIDADES,
          TOTALBONIF = @TOTALBONIF,
          PRECIO = @PRECIO,
          TOTALCOSTO = @TOTALCOSTO,
          TOTALPRECIO = @TOTALPRECIO,
          TOTALPESO = @TOTALPESO,
          LASTUPDATE = CAST(GETDATE() AS DATE)
        WHERE ID = @ID
      `);
    const doc = await loadDocumento(pool, empnit, coddoc, correlativo);
    res.json({ documento: doc });
  } catch (err) {
    console.warn('[API PATCH /inventario/fisico/lineas]', err.message);
    res.status(500).json({ error: err.message });
  }
});

router.delete('/documentos/:coddoc/:correlativo/lineas/:lineId', async (req, res) => {
  if (!isDbConfigured()) return res.status(503).json({ error: 'Base de datos no configurada' });
  const empnit = requireEmpNit(req, res);
  if (!empnit) return;
  const coddoc = String(req.params.coddoc || '').trim();
  const correlativo = parseCorrelativo(req.params.correlativo);
  const lineId = parseInt(req.params.lineId, 10);
  if (!coddoc || correlativo === null || Number.isNaN(lineId)) {
    return res.status(400).json({ error: 'Parámetros inválidos' });
  }

  try {
    const pool = await req.app.locals.getDbPool();
    const chk = await pool
      .request()
      .input('ID', sql.Int, lineId)
      .input('EMPNIT', sql.VarChar, empnit)
      .input('CODDOC', sql.VarChar, coddoc)
      .input('CORRELATIVO', sql.Decimal(18, 0), correlativo)
      .query(`
        SELECT l.TIPOM, d.STATUS
        FROM dbo.DOCPRODUCTOS l
        JOIN dbo.DOCUMENTOS d ON d.EMPNIT = l.EMPNIT AND d.CODDOC = l.CODDOC AND d.CORRELATIVO = l.CORRELATIVO
        WHERE l.ID = @ID AND l.EMPNIT = @EMPNIT AND l.CODDOC = @CODDOC AND l.CORRELATIVO = @CORRELATIVO
      `);
    if (!chk.recordset.length) return res.status(404).json({ error: 'Línea no encontrada' });
    if (!isStatusEditable(chk.recordset[0].STATUS)) {
      return res.status(400).json({ error: 'El documento ya no está en edición' });
    }
    if (Number(chk.recordset[0].TIPOM) !== 0) {
      return res.status(400).json({ error: 'No se puede eliminar línea ya aplicada' });
    }
    await pool.request().input('ID', sql.Int, lineId).query(`DELETE FROM dbo.DOCPRODUCTOS WHERE ID = @ID`);
    const doc = await loadDocumento(pool, empnit, coddoc, correlativo);
    res.json({ documento: doc });
  } catch (err) {
    console.warn('[API DELETE /inventario/fisico/lineas]', err.message);
    res.status(500).json({ error: err.message });
  }
});

router.post('/documentos/:coddoc/:correlativo/finalizar', async (req, res) => {
  if (!isDbConfigured()) return res.status(503).json({ error: 'Base de datos no configurada' });
  const empnit = requireEmpNit(req, res);
  if (!empnit) return;
  const coddoc = String(req.params.coddoc || '').trim();
  const correlativo = parseCorrelativo(req.params.correlativo);
  if (!coddoc || correlativo === null) return res.status(400).json({ error: 'Documento inválido' });
  const obs = req.body?.OBS !== undefined ? String(req.body.OBS || '').trim() : null;

  try {
    const pool = await req.app.locals.getDbPool();
    const transaction = new sql.Transaction(pool);
    await transaction.begin();
    try {
      if (obs !== null) {
        await transaction
          .request()
          .input('EMPNIT', sql.VarChar, empnit)
          .input('CODDOC', sql.VarChar, coddoc)
          .input('CORRELATIVO', sql.Decimal(18, 0), correlativo)
          .input('OBS', sql.VarChar, obs)
          .query(`
            UPDATE dbo.DOCUMENTOS SET OBS = @OBS
            WHERE EMPNIT = @EMPNIT AND CODDOC = @CODDOC AND CORRELATIVO = @CORRELATIVO
              AND ${SQL_STATUS_EDITABLE}
          `);
      }
      const inv = await finalizarInventarioFisico(transaction, { empnit, coddoc, correlativo });
      await transaction.commit();
      const doc = await loadDocumento(pool, empnit, coddoc, correlativo);
      res.json({ ok: true, documento: doc, inventario: inv });
    } catch (inner) {
      await transaction.rollback();
      if (inner instanceof InventarioError) {
        return res.status(inner.statusCode || 400).json({ error: inner.message, code: inner.code });
      }
      throw inner;
    }
  } catch (err) {
    if (err instanceof InventarioError) {
      return res.status(err.statusCode || 400).json({ error: err.message, code: err.code });
    }
    console.warn('[API POST /inventario/fisico/finalizar]', err.message);
    res.status(500).json({ error: err.message });
  }
});

router.post('/documentos/:coddoc/:correlativo/anular', async (req, res) => {
  if (!isDbConfigured()) return res.status(503).json({ error: 'Base de datos no configurada' });
  const empnit = requireEmpNit(req, res);
  if (!empnit) return;
  const coddoc = String(req.params.coddoc || '').trim();
  const correlativo = parseCorrelativo(req.params.correlativo);
  if (!coddoc || correlativo === null) return res.status(400).json({ error: 'Documento inválido' });

  try {
    const pool = await req.app.locals.getDbPool();
    const transaction = new sql.Transaction(pool);
    await transaction.begin();
    try {
      await anularInventarioFisico(transaction, empnit, coddoc, correlativo);
      await transaction.commit();
      const doc = await loadDocumento(pool, empnit, coddoc, correlativo);
      res.json({ ok: true, documento: doc });
    } catch (inner) {
      await transaction.rollback();
      if (inner instanceof InventarioError) {
        return res.status(inner.statusCode || 400).json({ error: inner.message, code: inner.code });
      }
      throw inner;
    }
  } catch (err) {
    if (err instanceof InventarioError) {
      return res.status(err.statusCode || 400).json({ error: err.message, code: err.code });
    }
    console.warn('[API POST /inventario/fisico/anular]', err.message);
    res.status(500).json({ error: err.message });
  }
});

router.delete('/documentos/:coddoc/:correlativo', async (req, res) => {
  if (!isDbConfigured()) return res.status(503).json({ error: 'Base de datos no configurada' });
  const empnit = requireEmpNit(req, res);
  if (!empnit) return;
  const coddoc = String(req.params.coddoc || '').trim();
  const correlativo = parseCorrelativo(req.params.correlativo);
  if (!coddoc || correlativo === null) return res.status(400).json({ error: 'Documento inválido' });
  try {
    const pool = await req.app.locals.getDbPool();
    const chk = await pool
      .request()
      .input('EMPNIT', sql.VarChar, empnit)
      .input('CODDOC', sql.VarChar, coddoc)
      .input('CORRELATIVO', sql.Decimal(18, 0), correlativo)
      .query(`
        SELECT STATUS, ISNULL(CORTE, 'NO') AS CORTE FROM dbo.DOCUMENTOS
        WHERE EMPNIT = @EMPNIT AND CODDOC = @CODDOC AND CORRELATIVO = @CORRELATIVO
      `);
    if (!chk.recordset.length) return res.status(404).json({ error: 'Documento no encontrado' });
    if (String(chk.recordset[0].CORTE).toUpperCase() === 'SI') {
      return res.status(400).json({ error: 'No elimine un inventario físico aplicado; anúlelo' });
    }
    const result = await deleteDocumentoOperado(pool, empnit, coddoc, correlativo);
    res.json(result);
  } catch (err) {
    if (err instanceof DocumentoDeleteError) {
      return res.status(err.statusCode || 400).json({ error: err.message });
    }
    console.warn('[API DELETE /inventario/fisico/documentos]', err.message);
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;