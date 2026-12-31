/**
 * Descarga de traslado desde la nube en segundo plano (no bloquea la petición HTTP).
 * Un job activo por empresa (EMPNIT destino).
 */
const crypto = require('crypto');
const { getAppToken } = require('./app-token');
const { isUpdateDbConfigured } = require('../config/update-database');
const { getUpdateDbPool } = require('./update-db-pool');
const { checkTokenActivo, TOKEN_NO_NUBE_MSG } = require('./community-token');
const { downloadTrasladoFromCommunity } = require('./community-traslado-download');
const { InventarioError } = require('./inventario');
const sql = require('mssql');

const RETENCION_MS = 60 * 60 * 1000;

/** @type {Map<string, object>} */
const jobs = new Map();
/** @type {Map<string, string>} */
const activosPorEmpresa = new Map();
/** @type {Map<string, string>} */
const ultimoPorEmpresa = new Map();

const FASES = {
  preparando: 'Preparando descarga…',
  nube: 'Leyendo traslado en la nube…',
  importando: 'Generando documento e inventario local…',
  nube_eliminar: 'Eliminando copia en la nube…',
  listo: 'Traslado descargado',
  error: 'Error',
};

function vistaJob(job) {
  if (!job) return null;
  return {
    id: job.id,
    empnit: job.empnit,
    estado: job.estado,
    fase: job.fase,
    faseTexto: FASES[job.fase] || job.fase,
    progreso: job.progreso,
    meta: job.meta,
    inicio: job.inicio,
    fin: job.fin,
    transcurridoMs: (job.finMs || Date.now()) - job.inicioMs,
    resultado: job.resultado,
    error: job.error,
    code: job.code,
  };
}

function limpiarViejos() {
  const ahora = Date.now();
  for (const [id, job] of jobs) {
    if (job.finMs && ahora - job.finMs > RETENCION_MS) {
      jobs.delete(id);
      if (ultimoPorEmpresa.get(job.empnit) === id) ultimoPorEmpresa.delete(job.empnit);
    }
  }
}

async function validarSerieRecepcion(pool, empnit, coddocLocal, tipodocSqlIn) {
  const tipoRes = await pool
    .request()
    .input('EMPNIT', sql.VarChar, empnit)
    .input('CODDOC', sql.VarChar, coddocLocal)
    .query(`
      SELECT CODDOC, TIPOM
      FROM dbo.TIPODOCUMENTOS
      WHERE EMPNIT = @EMPNIT AND CODDOC = @CODDOC
        AND TIPODOC IN (${tipodocSqlIn}) AND ACTIVO = 'SI'
    `);
  return tipoRes.recordset.length > 0;
}

/**
 * @param {object} opts
 * @param {() => Promise<import('mssql').ConnectionPool>} opts.getLocalPool
 * @param {string} opts.empnitLocal
 * @param {string} opts.coddocLocal
 * @param {string} opts.usuario
 * @param {string} opts.origenEmpnit
 * @param {string} opts.origenCoddoc
 * @param {number} opts.origenCorrelativo
 * @param {string} opts.tipodocSqlIn — IN clause para TIN/TES
 */
async function iniciarJobDescargaTraslado(opts) {
  limpiarViejos();
  const empnitTrim = String(opts.empnitLocal || '').trim();
  const activoId = activosPorEmpresa.get(empnitTrim);
  if (activoId && jobs.has(activoId)) {
    return { job: vistaJob(jobs.get(activoId)), yaEnCurso: true };
  }

  const token = getAppToken();
  if (!token) throw new Error('TOKEN no configurado en .env');
  if (!isUpdateDbConfigured()) {
    throw new Error('Base de datos de actualizaciones no configurada (UPDATE_* en .env)');
  }

  const localPool = await opts.getLocalPool();
  const hostPool = await getUpdateDbPool();
  if (!hostPool) throw new Error('No se pudo conectar a la base UPDATE_*');

  const tokenCheck = await checkTokenActivo(hostPool, token);
  if (!tokenCheck.ok) {
    const err = new Error(tokenCheck.error || TOKEN_NO_NUBE_MSG);
    err.code = tokenCheck.code;
    throw err;
  }

  const serieOk = await validarSerieRecepcion(
    localPool,
    empnitTrim,
    opts.coddocLocal,
    opts.tipodocSqlIn
  );
  if (!serieOk) {
    throw new Error(`Serie ${opts.coddocLocal} no válida o inactiva para recepción (TIN/TES)`);
  }

  const job = {
    id: crypto.randomUUID(),
    empnit: empnitTrim,
    estado: 'ejecutando',
    fase: 'preparando',
    progreso: {},
    meta: {
      origenEmpnit: opts.origenEmpnit,
      origenCoddoc: opts.origenCoddoc,
      origenCorrelativo: opts.origenCorrelativo,
      coddocLocal: opts.coddocLocal,
      label: `${opts.origenCoddoc} #${opts.origenCorrelativo}`,
    },
    inicio: new Date().toISOString(),
    inicioMs: Date.now(),
    fin: null,
    finMs: null,
    resultado: null,
    error: null,
    code: null,
  };
  jobs.set(job.id, job);
  activosPorEmpresa.set(empnitTrim, job.id);
  ultimoPorEmpresa.set(empnitTrim, job.id);

  setImmediate(async () => {
    try {
      job.fase = 'nube';
      job.resultado = await downloadTrasladoFromCommunity({
        localPool,
        hostPool,
        empnitLocal: empnitTrim,
        coddocLocal: opts.coddocLocal,
        usuario: opts.usuario,
        origenEmpnit: opts.origenEmpnit,
        origenCoddoc: opts.origenCoddoc,
        origenCorrelativo: opts.origenCorrelativo,
        onProgress: (fase, datos) => {
          job.fase = fase;
          if (datos) job.progreso = { ...job.progreso, ...datos };
        },
      });
      job.estado = 'ok';
      job.fase = 'listo';
    } catch (err) {
      console.error('[community-traslado-download-job]', empnitTrim, err.message);
      job.estado = 'error';
      job.fase = 'error';
      job.error = err.message || String(err);
      if (err instanceof InventarioError) job.code = err.code;
      else if (err.code) job.code = err.code;
    } finally {
      job.finMs = Date.now();
      job.fin = new Date(job.finMs).toISOString();
      if (activosPorEmpresa.get(empnitTrim) === job.id) activosPorEmpresa.delete(empnitTrim);
    }
  });

  return { job: vistaJob(job), yaEnCurso: false };
}

function obtenerJobDescarga(jobId, empnit) {
  const job = jobs.get(String(jobId || ''));
  if (!job || job.empnit !== String(empnit || '').trim()) return null;
  return vistaJob(job);
}

function obtenerUltimoJobDescarga(empnit) {
  limpiarViejos();
  const id = ultimoPorEmpresa.get(String(empnit || '').trim());
  return id ? vistaJob(jobs.get(id)) : null;
}

module.exports = {
  iniciarJobDescargaTraslado,
  obtenerJobDescarga,
  obtenerUltimoJobDescarga,
};