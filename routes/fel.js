const express = require('express');
const { isDbConfigured } = require('../config/database');
const { certificarDocumentoFel } = require('../lib/fel/certificar');
const { anularDocumentoFel } = require('../lib/fel/anular');
const { lookupContribuyente, normalizeIdentificador } = require('../lib/fel/contribuyente-lookup');

const {
  TIPODOC_CERTIFICABLES,
  TIPODOC_FEL_DESCRIPCION,
} = require('../lib/fel/constants');
const { buildFelApiErrorDetails } = require('../lib/fel/infile-error');
const { previewFelXml } = require('../lib/fel/preview-xml');
const { FEL_XML_BUILD_ID } = require('../lib/fel/build-xml');

const router = express.Router();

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
  return Number.isFinite(n) ? n : null;
}

router.get('/tipos-certificables', (_req, res) => {
  const tipos = [...TIPODOC_CERTIFICABLES];
  res.json({
    tipos,
    descripcion: TIPODOC_FEL_DESCRIPCION,
    regimen: 'IVA general (FEF/FEC/FNC) y pequeño contribuyente certificable (FPC → SAT FPEQ)',
  });
});

router.get('/contribuyente', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!isDbConfigured()) {
    return res.status(503).json({ error: 'Base de datos no configurada' });
  }
  const empnit = requireEmpNit(req, res);
  if (!empnit) return;

  const identificador = normalizeIdentificador(req.query.identificador || req.query.nit || req.query.cui);
  if (!identificador) {
    return res.status(400).json({ error: 'Identificador inválido (NIT o CUI)' });
  }

  try {
    const pool = await req.app.locals.getDbPool();
    const data = await lookupContribuyente(pool, empnit, identificador);
    res.json(data);
  } catch (err) {
    console.warn('[API GET /fel/contribuyente]', err.message);
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

router.get('/preview-xml/:coddoc/:correlativo', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!isDbConfigured()) return res.status(503).json({ error: 'Base de datos no configurada' });
  const empnit = requireEmpNit(req, res);
  if (!empnit) return;
  const coddoc = String(req.params.coddoc || '').trim();
  const correlativo = parseCorrelativo(req.params.correlativo);
  if (!coddoc || correlativo === null) {
    return res.status(400).json({ error: 'Documento inválido' });
  }
  try {
    const pool = await req.app.locals.getDbPool();
    const preview = await previewFelXml(pool, empnit, coddoc, correlativo);
    res.json({
      ok: true,
      serverFelBuildId: FEL_XML_BUILD_ID,
      ...preview,
      hint:
        'Si afiliacionIva no es GEN, idReceptor no es CF o falta TotalImpuestos, reinicie el servicio Node (código antiguo en memoria o binario viejo).',
    });
  } catch (err) {
    console.warn('[API GET /fel/preview-xml]', err.message);
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

router.post('/certificar/:coddoc/:correlativo', async (req, res) => {
  if (!isDbConfigured()) {
    return res.status(503).json({ error: 'Base de datos no configurada' });
  }
  const empnit = requireEmpNit(req, res);
  if (!empnit) return;

  const coddoc = String(req.params.coddoc || '').trim();
  const correlativo = parseCorrelativo(req.params.correlativo);
  if (!coddoc || correlativo === null) {
    return res.status(400).json({ error: 'Documento inválido' });
  }

  try {
    const pool = await req.app.locals.getDbPool();
    const result = await certificarDocumentoFel(pool, empnit, coddoc, correlativo);
    res.json(result);
  } catch (err) {
    console.warn('[API POST /fel/certificar]', err.message);
    if (err.infileBody) {
      console.warn('[API POST /fel/certificar] Infile body:', String(err.infileBody).slice(0, 2000));
    }
    const details = buildFelApiErrorDetails(err, coddoc, correlativo);
    const httpStatus =
      err.statusCode >= 400 && err.statusCode < 600 ? err.statusCode : 502;
    res.status(httpStatus).json({
      ok: false,
      error: err.message,
      details,
    });
  }
});

router.post('/anular/:coddoc/:correlativo', async (req, res) => {
  if (!isDbConfigured()) {
    return res.status(503).json({ error: 'Base de datos no configurada' });
  }
  const empnit = requireEmpNit(req, res);
  if (!empnit) return;

  const coddoc = String(req.params.coddoc || '').trim();
  const correlativo = parseCorrelativo(req.params.correlativo);
  if (!coddoc || correlativo === null) {
    return res.status(400).json({ error: 'Documento inválido' });
  }

  const motivo = String(req.body?.motivo ?? req.body?.MOTIVO ?? '').trim();
  const adminPass = String(req.body?.adminPass ?? req.body?.pass ?? req.body?.PASS ?? '');

  try {
    const pool = await req.app.locals.getDbPool();
    const result = await anularDocumentoFel(pool, empnit, coddoc, correlativo, {
      motivo,
      adminPass,
    });
    res.json(result);
  } catch (err) {
    console.warn('[API POST /fel/anular]', err.message);
    if (err.infileBody) {
      console.warn('[API POST /fel/anular] Infile body:', String(err.infileBody).slice(0, 2000));
    }
    const details = buildFelApiErrorDetails(err, coddoc, correlativo);
    const httpStatus =
      err.statusCode >= 400 && err.statusCode < 600 ? err.statusCode : 502;
    res.status(httpStatus).json({
      ok: false,
      error: err.message,
      details,
    });
  }
});

module.exports = router;
