const express = require('express');
const { isDbConfigured } = require('../config/database');
const {
  listInventarioFiscal,
  listMovimientosFiscal,
  listMovimientosFiscalMes,
  buildInventarioFiscalXlsx,
  sendLibroXlsx,
  safeFilenamePart,
} = require('../lib/inventario-fiscal');
const { reqPuedeVerCosto } = require('../lib/costo-visibilidad');

const router = express.Router();

function wantsCostoPromedioQuery(req) {
  return ['1', 'si', 'true'].includes(String(req.query.costoPromedio || '').trim().toLowerCase());
}

function resolveIncludeCostoPromedio(req) {
  if (!wantsCostoPromedioQuery(req)) return false;
  return reqPuedeVerCosto(req);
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

router.get('/movimientos', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!isDbConfigured()) {
    return res.status(503).json({ error: 'Base de datos no configurada' });
  }
  const empnit = requireEmpNit(req, res);
  if (!empnit) return;

  try {
    const pool = await req.app.locals.getDbPool();
    const data = await listMovimientosFiscal(pool, {
      empnit,
      mes: parseInt(req.query.mes, 10),
      anio: parseInt(req.query.anio, 10),
      codprod: req.query.codprod,
      modo: req.query.modo,
    });
    res.json(data);
  } catch (err) {
    console.warn('[API GET /inventario-fiscal/movimientos]', err.message);
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

router.get('/export', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!isDbConfigured()) {
    return res.status(503).json({ error: 'Base de datos no configurada' });
  }
  const empnit = requireEmpNit(req, res);
  if (!empnit) return;

  const mes = parseInt(req.query.mes, 10);
  const anio = parseInt(req.query.anio, 10);

  try {
    const pool = await req.app.locals.getDbPool();
    const [data, movimientos] = await Promise.all([
      listInventarioFiscal(pool, {
        empnit,
        mes,
        anio,
        unfiltered: true,
        modo: req.query.modo,
        includeCostoPromedio: resolveIncludeCostoPromedio(req),
      }),
      listMovimientosFiscalMes(pool, { empnit, mes, anio }),
    ]);
    const buffer = await buildInventarioFiscalXlsx(data, { empnit, mes, anio, movimientos });
    const filename = `inventario_fiscal_${safeFilenamePart(empnit)}_${mes}_${anio}.xlsx`;
    sendLibroXlsx(res, buffer, filename);
  } catch (err) {
    console.warn('[API GET /inventario-fiscal/export]', err.message);
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

router.get('/', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!isDbConfigured()) {
    return res.status(503).json({ error: 'Base de datos no configurada' });
  }
  const empnit = requireEmpNit(req, res);
  if (!empnit) return;

  const mes = parseInt(req.query.mes, 10);
  const anio = parseInt(req.query.anio, 10);
  const q = String(req.query.q || '').trim();
  const limit = parseInt(req.query.limit, 10);

  try {
    const pool = await req.app.locals.getDbPool();
    const data = await listInventarioFiscal(pool, {
      empnit,
      mes,
      anio,
      q,
      limit: Number.isFinite(limit) ? limit : 500,
      modo: req.query.modo,
      includeCostoPromedio: resolveIncludeCostoPromedio(req),
    });
    res.json(data);
  } catch (err) {
    console.warn('[API GET /inventario-fiscal]', err.message);
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

module.exports = router;
