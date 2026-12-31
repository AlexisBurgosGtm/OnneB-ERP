/**
 * Jobs en memoria para «Actualización de inventario» (recalc global).
 * POST /inventario/recalcular inicia el job y responde de inmediato; el frontend consulta
 * GET /inventario/recalcular/estado/:jobId hasta que termine. Así el proceso no depende de que
 * la petición HTTP (o el navegador / internet lento) aguante todo el tiempo del cálculo.
 * Un solo job activo por empresa (EMPNIT). Si el servicio se reinicia, el job se pierde y la
 * transacción SQL en curso se revierte (el backfill por lotes ya confirmado es idempotente).
 */
const crypto = require('crypto');
const { ejecutarRecalcInventario } = require('./inventario-recalc');

const RETENCION_MS = 60 * 60 * 1000;

/** @type {Map<string, object>} */
const jobs = new Map();
/** @type {Map<string, string>} EMPNIT → jobId activo */
const activosPorEmpresa = new Map();
/** @type {Map<string, string>} EMPNIT → último jobId */
const ultimoPorEmpresa = new Map();

const FASES = {
  preparando: 'Preparando…',
  backfill: 'Completando entregas (ENTREGADOS) por lotes…',
  calculando: 'Calculando movimientos…',
  escribiendo: 'Actualizando saldos y existencias…',
  resumen: 'Generando resumen…',
  listo: 'Listo',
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
    inicio: job.inicio,
    fin: job.fin,
    transcurridoMs: (job.finMs || Date.now()) - job.inicioMs,
    resultado: job.resultado,
    error: job.error,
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

/**
 * Inicia (o devuelve el ya activo) recálculo de inventario para la empresa.
 * @param {() => Promise<import('mssql').ConnectionPool>} getPool
 * @returns {{ job: object, yaEnCurso: boolean }}
 */
function iniciarJobRecalc(getPool, empnit) {
  limpiarViejos();
  const empnitTrim = String(empnit || '').trim();
  const activoId = activosPorEmpresa.get(empnitTrim);
  if (activoId && jobs.has(activoId)) {
    return { job: vistaJob(jobs.get(activoId)), yaEnCurso: true };
  }

  const job = {
    id: crypto.randomUUID(),
    empnit: empnitTrim,
    estado: 'ejecutando',
    fase: 'preparando',
    progreso: {},
    inicio: new Date().toISOString(),
    inicioMs: Date.now(),
    fin: null,
    finMs: null,
    resultado: null,
    error: null,
  };
  jobs.set(job.id, job);
  activosPorEmpresa.set(empnitTrim, job.id);
  ultimoPorEmpresa.set(empnitTrim, job.id);

  setImmediate(async () => {
    try {
      const pool = await getPool();
      job.resultado = await ejecutarRecalcInventario(pool, empnitTrim, {
        onProgress: (fase, datos) => {
          job.fase = fase;
          if (datos) job.progreso = { ...job.progreso, ...datos };
        },
      });
      job.estado = 'ok';
      job.fase = 'listo';
    } catch (err) {
      console.error('[inventario-recalc-job]', empnitTrim, err.message);
      job.estado = 'error';
      job.fase = 'error';
      job.error = err.message || String(err);
    } finally {
      job.finMs = Date.now();
      job.fin = new Date(job.finMs).toISOString();
      if (activosPorEmpresa.get(empnitTrim) === job.id) activosPorEmpresa.delete(empnitTrim);
    }
  });

  return { job: vistaJob(job), yaEnCurso: false };
}

/** Job por id, solo si pertenece a la empresa indicada. */
function obtenerJobRecalc(jobId, empnit) {
  const job = jobs.get(String(jobId || ''));
  if (!job || job.empnit !== String(empnit || '').trim()) return null;
  return vistaJob(job);
}

/** Último job (activo o terminado en la última hora) de la empresa. */
function obtenerUltimoJobRecalc(empnit) {
  limpiarViejos();
  const id = ultimoPorEmpresa.get(String(empnit || '').trim());
  return id ? vistaJob(jobs.get(id)) : null;
}

module.exports = {
  iniciarJobRecalc,
  obtenerJobRecalc,
  obtenerUltimoJobRecalc,
};
