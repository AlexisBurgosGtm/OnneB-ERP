const express = require('express');
const sql = require('mssql');
const { isDbConfigured } = require('../config/database');
const { verifySettingPass, SETTING_OPCION } = require('../lib/settings');
const { cambiarEmpnitEnTodasLasTablas } = require('../lib/cambiar-empnit');
const { scanEmpnitDataSummary, deleteEmpnitData } = require('../lib/eliminar-empnit');
const { getDefaultEmpnit } = require('../lib/default-empnit');
const {
  loadEmpresaRegimenFel,
  persistEmpresaRegimenFel,
  empresasTieneRegimenFel,
} = require('../lib/empresa-regimen-fel');
const { empresasTieneGiro, loadEmpresaGiro, persistEmpresaGiro } = require('../lib/empresa-giro');

const router = express.Router();

/** Columnas editables de dbo.Empresas (sin EMPLOGO, EMPMESPROCESO, EMPANIOPROCESO). */
const FIELDS = [
  'EMPNIT',
  'EMPNOMBRE',
  'EMPRAZONSOCIAL',
  'EMPDIRECCION',
  'EMPTELEFONO',
  'EMPEMAIL',
  'EMPCONTACTO',
  'EMPTELCONTACTO',
  'CODTIPOEMPRESA',
  'EMPREGIMENFEL',
  'OBJETIVO',
  'PRESUPUESTO',
  'GIRO',
];

const INT_FIELDS = ['CODTIPOEMPRESA'];
const FLOAT_FIELDS = ['OBJETIVO', 'PRESUPUESTO'];
const LOGO_MAX_HEX_LEN = 2_000_000;

function parseLogo(raw) {
  if (raw === undefined) return undefined;
  if (raw === null || raw === '') return null;
  const hex = String(raw).trim().replace(/^0x/i, '').replace(/\s/g, '');
  if (!hex) return null;
  if (!/^[0-9a-fA-F]+$/.test(hex)) {
    throw new Error('LOGO debe ser una cadena hexadecimal válida');
  }
  if (hex.length > LOGO_MAX_HEX_LEN) {
    throw new Error('Logo demasiado grande');
  }
  return hex;
}

function fieldsForSql(hasRegimenCol, hasGiroCol) {
  let list = FIELDS.filter((f) => (hasRegimenCol ? true : f !== 'EMPREGIMENFEL'));
  if (!hasGiroCol) list = list.filter((f) => f !== 'GIRO');
  return list;
}

function mapEmpresaRow(r, { includeLogo = false, regimenFel = null } = {}) {
  const row = {};
  for (const key of FIELDS) {
    if (key === 'EMPREGIMENFEL' && regimenFel != null) {
      row[key] = regimenFel;
    } else {
      row[key] = r[key] ?? null;
    }
  }
  if (includeLogo) {
    row.LOGO = r.EMPLOGO ?? r.LOGO ?? null;
  }
  return row;
}

function parseEmpregimenfel(raw) {
  const v = String(raw ?? 'GEN').trim().toUpperCase();
  return v === 'PEQ' ? 'PEQ' : 'GEN';
}

function parseBody(body) {
  const data = {};
  for (const key of FIELDS) {
    const raw = body[key];
    if (key === 'GIRO') {
      if (raw === undefined) data[key] = null;
      else data[key] = String(raw);
      continue;
    }
    if (raw === undefined || raw === '') {
      data[key] = key === 'EMPREGIMENFEL' ? 'GEN' : null;
    } else if (key === 'EMPREGIMENFEL') {
      data[key] = parseEmpregimenfel(raw);
    } else if (INT_FIELDS.includes(key)) {
      const n = Number(raw);
      data[key] = Number.isNaN(n) ? null : n;
    } else if (FLOAT_FIELDS.includes(key)) {
      const n = Number(raw);
      data[key] = Number.isNaN(n) ? null : n;
    } else {
      data[key] = String(raw).trim();
    }
  }
  return data;
}

function bindFields(request, data, fieldList = FIELDS) {
  for (const key of fieldList) {
    const value = data[key];
    if (INT_FIELDS.includes(key)) {
      request.input(key, sql.Int, value);
    } else if (FLOAT_FIELDS.includes(key)) {
      request.input(key, sql.Float, value);
    } else if (key === 'GIRO') {
      request.input(key, sql.NVarChar(sql.MAX), value);
    } else {
      request.input(key, sql.VarChar, value);
    }
  }
}

function insertColsSql(fieldList) {
  return fieldList.join(', ');
}

function insertValsSql(fieldList) {
  return fieldList.map((k) => `@${k}`).join(', ');
}

function updateSetSql(fieldList) {
  return fieldList
    .filter((k) => k !== 'EMPNIT')
    .map((k) => `${k} = @${k}`)
    .join(', ');
}

/** LOGO o EMPLOGO en dbo.Empresas; false si no existe ninguna. */
let logoColumnCache;

async function resolveLogoColumn(pool) {
  if (logoColumnCache !== undefined) return logoColumnCache;
  try {
    const r = await pool.request().query(`
      SELECT COLUMN_NAME
      FROM INFORMATION_SCHEMA.COLUMNS
      WHERE TABLE_SCHEMA = 'dbo' AND TABLE_NAME = 'Empresas'
        AND COLUMN_NAME IN ('LOGO', 'EMPLOGO')
    `);
    const names = new Set(
      r.recordset.map((row) => String(row.COLUMN_NAME || '').trim().toUpperCase())
    );
    if (names.has('LOGO')) logoColumnCache = 'LOGO';
    else if (names.has('EMPLOGO')) logoColumnCache = 'EMPLOGO';
    else logoColumnCache = false;
  } catch {
    logoColumnCache = false;
  }
  return logoColumnCache;
}

function emptyLogoResponse(empNit) {
  return { EMPNIT: empNit, hex: null, hasLogo: false };
}

/** Login: EMPNIT, EMPNOMBRE y tipo (1 PRINCIPAL / 2 SUCURSAL) */
router.get('/combo', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!isDbConfigured()) {
    return res.status(503).json({ error: 'Base de datos no configurada' });
  }
  try {
    const pool = await req.app.locals.getDbPool();
    const defaultEmpnit = getDefaultEmpnit();
    const result = await pool
      .request()
      .input('DEFAULT_EMPNIT', sql.VarChar, defaultEmpnit || null)
      .query(`
        SELECT
          EMPNIT,
          EMPNOMBRE,
          CODTIPOEMPRESA
        FROM dbo.Empresas
        WHERE EMPNIT IS NOT NULL AND LTRIM(RTRIM(EMPNIT)) <> ''
          AND (
            @DEFAULT_EMPNIT IS NULL
            OR UPPER(LTRIM(RTRIM(EMPNIT))) = UPPER(LTRIM(RTRIM(@DEFAULT_EMPNIT)))
          )
        ORDER BY EMPNOMBRE
      `);
    res.json({ rows: result.recordset, total: result.recordset.length });
  } catch (err) {
    console.warn('[API GET /empresas/combo]', err.message);
    res.status(500).json({ error: err.message });
  }
});

/** Tipo de empresa de la sesión (CODTIPOEMPRESA). */
router.get('/tipo', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!isDbConfigured()) {
    return res.status(503).json({ error: 'Base de datos no configurada' });
  }
  const empnit = String(req.query.empnit || req.headers['x-emp-nit'] || '').trim();
  if (!empnit) return res.status(400).json({ error: 'EMPNIT requerido' });
  try {
    const pool = await req.app.locals.getDbPool();
    const result = await pool
      .request()
      .input('EMPNIT', sql.VarChar, empnit)
      .query(`
        SELECT TOP 1 CODTIPOEMPRESA
        FROM dbo.Empresas
        WHERE EMPNIT = @EMPNIT
      `);
    if (!result.recordset.length) {
      return res.status(404).json({ error: 'Empresa no encontrada' });
    }
    const raw = result.recordset[0].CODTIPOEMPRESA;
    const codTipoEmpresa = raw == null || raw === '' ? null : Number(raw);
    res.json({
      EMPNIT: empnit,
      CODTIPOEMPRESA: Number.isFinite(codTipoEmpresa) ? codTipoEmpresa : null,
    });
  } catch (err) {
    console.warn('[API GET /empresas/tipo]', err.message);
    res.status(500).json({ error: err.message });
  }
});

/**
 * Cambia EMPNIT en todas las tablas base que tengan la columna.
 * Responde NDJSON (una línea por evento) para progreso en UI.
 */
router.post('/cambiar-empnit', async (req, res) => {
  if (!isDbConfigured()) {
    return res.status(503).json({ error: 'Base de datos no configurada' });
  }
  const pass = String(req.body?.pass ?? req.body?.PASS ?? '');
  const fromEmpnit = String(req.body?.EMPNIT_ACTUAL ?? req.body?.from ?? '').trim();
  const toEmpnit = String(req.body?.EMPNIT_NUEVO ?? req.body?.to ?? '').trim();
  if (!pass) {
    return res.status(401).json({ error: 'Clave de administrador requerida' });
  }
  if (!fromEmpnit || !toEmpnit) {
    return res.status(400).json({ error: 'EMPNIT actual y nuevo son obligatorios' });
  }

  try {
    const pool = await req.app.locals.getDbPool();
    const okPass = await verifySettingPass(pool, pass, SETTING_OPCION.CLAVE_ADMIN);
    if (!okPass) {
      return res.status(401).json({ error: 'Clave incorrecta' });
    }

    const wantsStream =
      String(req.headers.accept || '').includes('application/x-ndjson') ||
      String(req.query.stream || '') === '1';

    if (wantsStream) {
      res.status(200);
      res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Accel-Buffering', 'no');
      if (typeof res.flushHeaders === 'function') res.flushHeaders();

      const writeEvent = (evt) => {
        res.write(`${JSON.stringify(evt)}\n`);
        if (typeof res.flush === 'function') res.flush();
      };

      try {
        await cambiarEmpnitEnTodasLasTablas(pool, fromEmpnit, toEmpnit, writeEvent);
      } catch (err) {
        writeEvent({
          type: 'fatal',
          error: err.message || String(err),
          statusCode: err.statusCode || 500,
        });
      }
      return res.end();
    }

    const summary = await cambiarEmpnitEnTodasLasTablas(pool, fromEmpnit, toEmpnit);
    res.json(summary);
  } catch (err) {
    console.warn('[API POST /empresas/cambiar-empnit]', err.message);
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

router.get('/', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!isDbConfigured()) {
    return res.status(503).json({ error: 'Base de datos no configurada' });
  }
  try {
    const pool = await req.app.locals.getDbPool();
    const hasRegimenCol = await empresasTieneRegimenFel(pool);
    const hasGiroCol = await empresasTieneGiro(pool);
    const cols = fieldsForSql(hasRegimenCol, hasGiroCol).join(', ');
    const result = await pool
      .request()
      .query(`SELECT ${cols} FROM dbo.Empresas ORDER BY EMPNOMBRE`);
    const rows = [];
    for (const r of result.recordset) {
      const regimenFel = await loadEmpresaRegimenFel(pool, r.EMPNIT);
      const row = mapEmpresaRow(r, { regimenFel });
      const giro =
        hasGiroCol && String(r.GIRO ?? '').trim()
          ? String(r.GIRO).trim()
          : await loadEmpresaGiro(pool, r.EMPNIT);
      row.GIRO = giro;
      rows.push(row);
    }
    res.json({ rows, total: rows.length });
  } catch (err) {
    console.warn('[API GET /empresas]', err.message);
    res.status(500).json({ error: err.message });
  }
});

function wantsNdjsonStream(req) {
  return (
    String(req.headers.accept || '').includes('application/x-ndjson') ||
    String(req.query.stream || '') === '1'
  );
}

function setupNdjsonResponse(res) {
  res.status(200);
  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Accel-Buffering', 'no');
  if (typeof res.flushHeaders === 'function') res.flushHeaders();
  return (evt) => {
    res.write(`${JSON.stringify(evt)}\n`);
    if (typeof res.flush === 'function') res.flush();
  };
}

async function verifyAdminPass(pool, pass, res) {
  const key = String(pass ?? '');
  if (!key) {
    res.status(401).json({ error: 'Clave de administrador requerida' });
    return false;
  }
  const okPass = await verifySettingPass(pool, key, SETTING_OPCION.CLAVE_ADMIN);
  if (!okPass) {
    res.status(401).json({ error: 'Clave incorrecta' });
    return false;
  }
  return true;
}

/**
 * Resumen de registros por tabla con EMPNIT (NDJSON para no bloquear UI).
 */
router.post('/:empnit/eliminacion-resumen', async (req, res) => {
  if (!isDbConfigured()) {
    return res.status(503).json({ error: 'Base de datos no configurada' });
  }
  const empnit = String(req.params.empnit || '').trim();
  const pass = String(req.body?.pass ?? req.body?.PASS ?? '');
  if (!empnit) return res.status(400).json({ error: 'EMPNIT inválido' });

  try {
    const pool = await req.app.locals.getDbPool();
    if (!(await verifyAdminPass(pool, pass, res))) return;

    if (wantsNdjsonStream(req)) {
      const writeEvent = setupNdjsonResponse(res);
      try {
        await scanEmpnitDataSummary(pool, empnit, writeEvent);
      } catch (err) {
        writeEvent({
          type: 'fatal',
          error: err.message || String(err),
          statusCode: err.statusCode || 500,
        });
      }
      return res.end();
    }

    const summary = await scanEmpnitDataSummary(pool, empnit);
    res.json(summary);
  } catch (err) {
    console.warn('[API POST /empresas/:empnit/eliminacion-resumen]', err.message);
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

/**
 * Elimina registros de una tabla o de todas las tablas con EMPNIT.
 */
router.post('/:empnit/eliminar-datos', async (req, res) => {
  if (!isDbConfigured()) {
    return res.status(503).json({ error: 'Base de datos no configurada' });
  }
  const empnit = String(req.params.empnit || '').trim();
  const pass = String(req.body?.pass ?? req.body?.PASS ?? '');
  const all = Boolean(req.body?.all);
  const schema = String(req.body?.schema || '').trim();
  const name = String(req.body?.name || req.body?.tableName || '').trim();
  if (!empnit) return res.status(400).json({ error: 'EMPNIT inválido' });

  try {
    const pool = await req.app.locals.getDbPool();
    if (!(await verifyAdminPass(pool, pass, res))) return;

    const options = all ? { all: true } : { schema, name };

    if (wantsNdjsonStream(req)) {
      const writeEvent = setupNdjsonResponse(res);
      try {
        await deleteEmpnitData(pool, empnit, options, writeEvent);
      } catch (err) {
        writeEvent({
          type: 'fatal',
          error: err.message || String(err),
          statusCode: err.statusCode || 500,
        });
      }
      return res.end();
    }

    const summary = await deleteEmpnitData(pool, empnit, options);
    res.json(summary);
  } catch (err) {
    console.warn('[API POST /empresas/:empnit/eliminar-datos]', err.message);
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

const { loadEmpresaLogoBinary } = require('../lib/empresa-logo-print');

router.get('/:empnit/logo/file', async (req, res) => {
  res.setHeader('Cache-Control', 'private, max-age=300');
  if (!isDbConfigured()) {
    return res.status(503).end();
  }
  const empNit = String(req.params.empnit || '').trim();
  if (!empNit) return res.status(400).end();
  try {
    const pool = await req.app.locals.getDbPool();
    const logo = await loadEmpresaLogoBinary(pool, empNit);
    if (!logo?.buffer?.length) return res.status(404).end();
    res.setHeader('Content-Type', logo.mime || 'image/png');
    res.send(logo.buffer);
  } catch (err) {
    console.warn('[API GET /empresas/logo/file]', err.message);
    res.status(500).end();
  }
});

router.get('/:empnit/logo', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!isDbConfigured()) {
    return res.status(503).json({ error: 'Base de datos no configurada' });
  }
  const empNit = String(req.params.empnit || '').trim();
  if (!empNit) return res.status(400).json({ error: 'EMPNIT inválido' });
  try {
    const pool = await req.app.locals.getDbPool();
    const logoCol = await resolveLogoColumn(pool);
    if (!logoCol) {
      return res.json(emptyLogoResponse(empNit));
    }
    const result = await pool
      .request()
      .input('EMPNIT', sql.VarChar, empNit)
      .query(`
        SELECT ${logoCol} AS LOGO_VAL
        FROM dbo.Empresas
        WHERE EMPNIT = @EMPNIT
      `);
    if (!result.recordset.length) {
      return res.json(emptyLogoResponse(empNit));
    }
    const hex = result.recordset[0].LOGO_VAL ?? null;
    res.json({ EMPNIT: empNit, hex: hex || null, hasLogo: Boolean(hex) });
  } catch (err) {
    console.warn('[API GET /empresas/logo]', err.message);
    res.json(emptyLogoResponse(empNit));
  }
});

router.get('/:empnit', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!isDbConfigured()) {
    return res.status(503).json({ error: 'Base de datos no configurada' });
  }
  const empNit = String(req.params.empnit || '').trim();
  if (!empNit) return res.status(400).json({ error: 'EMPNIT inválido' });
  try {
    const pool = await req.app.locals.getDbPool();
    const hasRegimenCol = await empresasTieneRegimenFel(pool);
    const hasGiroCol = await empresasTieneGiro(pool);
    const cols = fieldsForSql(hasRegimenCol, hasGiroCol).join(', ');
    const logoCol = await resolveLogoColumn(pool);
    const logoSelect = logoCol ? `, ${logoCol}` : '';
    const result = await pool
      .request()
      .input('EMPNIT', sql.VarChar, empNit)
      .query(`
        SELECT ${cols}${logoSelect}
        FROM dbo.Empresas
        WHERE UPPER(LTRIM(RTRIM(ISNULL(EMPNIT, '')))) = UPPER(LTRIM(RTRIM(@EMPNIT)))
      `);
    if (!result.recordset.length) {
      return res.status(404).json({ error: 'Empresa no encontrada' });
    }
    const row = result.recordset[0];
    if (logoCol && row[logoCol] !== undefined) {
      row.LOGO = row[logoCol];
      row.EMPLOGO = row[logoCol];
    }
    const regimenFel = await loadEmpresaRegimenFel(pool, row.EMPNIT || empNit);
    const mapped = mapEmpresaRow(row, { includeLogo: Boolean(logoCol), regimenFel });
    const giroCol = hasGiroCol && String(row.GIRO ?? '').trim();
    mapped.GIRO = giroCol ? String(row.GIRO).trim() : await loadEmpresaGiro(pool, empNit);
    res.json(mapped);
  } catch (err) {
    console.warn('[API GET /empresas/:empnit]', err.message);
    res.status(500).json({ error: err.message });
  }
});

router.post('/', async (req, res) => {
  if (!isDbConfigured()) {
    return res.status(503).json({ error: 'Base de datos no configurada' });
  }
  const data = parseBody(req.body);
  if (!data.EMPNIT) {
    return res.status(400).json({ error: 'EMPNIT es obligatorio' });
  }
  let logoHex;
  try {
    logoHex = parseLogo(req.body?.LOGO ?? req.body?.EMPLOGO);
  } catch (logoErr) {
    return res.status(400).json({ error: logoErr.message });
  }
  try {
    const pool = await req.app.locals.getDbPool();
    const hasRegimenCol = await empresasTieneRegimenFel(pool);
    const hasGiroCol = await empresasTieneGiro(pool);
    const fieldList = fieldsForSql(hasRegimenCol, hasGiroCol);
    const request = pool.request();
    bindFields(request, data, fieldList);
    const insertCols = insertColsSql(fieldList);
    const insertVals = insertValsSql(fieldList);
    const logoCol = await resolveLogoColumn(pool);
    if (logoHex !== undefined && logoCol) {
      request.input('LOGO_HEX', sql.VarChar(sql.MAX), logoHex);
      await request.query(`
        INSERT INTO dbo.Empresas (${insertCols}, ${logoCol})
        VALUES (${insertVals}, @LOGO_HEX)
      `);
    } else {
      await request.query(`
        INSERT INTO dbo.Empresas (${insertCols})
        VALUES (${insertVals})
      `);
    }
    await persistEmpresaRegimenFel(pool, data.EMPNIT, data.EMPREGIMENFEL);
    await persistEmpresaGiro(pool, data.EMPNIT, data.GIRO);
    res.status(201).json({ ok: true, EMPNIT: data.EMPNIT });
  } catch (err) {
    console.warn('[API POST /empresas]', err.message);
    res.status(500).json({ error: err.message });
  }
});

router.put('/:empnit', async (req, res) => {
  if (!isDbConfigured()) {
    return res.status(503).json({ error: 'Base de datos no configurada' });
  }
  const empNit = req.params.empnit;
  const data = parseBody(req.body);
  data.EMPNIT = empNit;
  let logoHex;
  try {
    logoHex = parseLogo(req.body?.LOGO ?? req.body?.EMPLOGO);
  } catch (logoErr) {
    return res.status(400).json({ error: logoErr.message });
  }
  try {
    const pool = await req.app.locals.getDbPool();
    const hasRegimenCol = await empresasTieneRegimenFel(pool);
    const hasGiroCol = await empresasTieneGiro(pool);
    const fieldList = fieldsForSql(hasRegimenCol, hasGiroCol);
    const request = pool.request();
    request.input('EMPNIT_KEY', sql.VarChar, empNit);
    bindFields(request, data, fieldList);
    const logoCol = await resolveLogoColumn(pool);
    let sqlUpdate = `UPDATE dbo.Empresas SET ${updateSetSql(fieldList)}`;
    if (logoHex !== undefined && logoCol) {
      request.input('LOGO_HEX', sql.VarChar(sql.MAX), logoHex);
      sqlUpdate += `, ${logoCol} = @LOGO_HEX`;
    }
    sqlUpdate += `
      WHERE UPPER(LTRIM(RTRIM(ISNULL(EMPNIT, '')))) = UPPER(LTRIM(RTRIM(@EMPNIT_KEY)))
    `;
    const result = await request.query(sqlUpdate);
    if (result.rowsAffected[0] === 0) {
      return res.status(404).json({ error: 'Empresa no encontrada' });
    }
    await persistEmpresaRegimenFel(pool, empNit, data.EMPREGIMENFEL);
    if (data.GIRO !== undefined) {
      await persistEmpresaGiro(pool, empNit, data.GIRO);
    }
    res.json({ ok: true, EMPNIT: empNit });
  } catch (err) {
    console.warn('[API PUT /empresas]', err.message);
    res.status(500).json({ error: err.message });
  }
});

router.delete('/:empnit', async (req, res) => {
  if (!isDbConfigured()) {
    return res.status(503).json({ error: 'Base de datos no configurada' });
  }
  try {
    const pool = await req.app.locals.getDbPool();
    const result = await pool
      .request()
      .input('EMPNIT', sql.VarChar, req.params.empnit)
      .query('DELETE FROM dbo.Empresas WHERE EMPNIT = @EMPNIT');
    if (result.rowsAffected[0] === 0) {
      return res.status(404).json({ error: 'Empresa no encontrada' });
    }
    res.json({ ok: true });
  } catch (err) {
    console.warn('[API DELETE /empresas]', err.message);
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
