/**
 * UPDATE_QUERIES para «Actualización de inventario» (perf/recalculo-inventario):
 *  1) Índice IX_DOCPRODUCTOS_RECALC (opcional, idempotente).
 *  2) Backfill de una sola vez DOCPRODUCTOS.ENTREGADOS_* (por lotes, tope ~45 s, idempotente).
 * Ambos son opcionales: el recálculo funciona sin ellos (el backfill también corre por lotes dentro del proceso).
 * Uso: npm run seed:updater:recalculo-inventario
 */
require('dotenv').config();
const { getUpdateDbConfig } = require('../config/update-database');
const { getUpdateDbPool, closeUpdateDbPool } = require('../lib/update-db-pool');
const { readSqlFromScripts, insertUpdateQueryIfMissing } = require('./lib/seed-update-query');

async function main() {
  if (!getUpdateDbConfig()) {
    throw new Error('UPDATE_* no configurado en .env');
  }
  const pool = await getUpdateDbPool();

  const qryIndice = `${readSqlFromScripts('dbo.DOCPRODUCTOS_IX_RECALC.sql')}\n/* MODULO:INVENTARIO:RECALC:INDICE */`;
  const r1 = await insertUpdateQueryIfMissing(pool, {
    qry: qryIndice,
    existsQuery: `
      SELECT ID FROM UPDATE_QUERIES
      WHERE VERSION = @VERSION AND DB = @DB
        AND QRY LIKE '%IX_DOCPRODUCTOS_RECALC%'
    `,
  });
  console.log(r1.inserted ? 'Insertado índice ID=' : 'Índice ya existe ID=', r1.ids.join(', '));

  const qryBackfill = `${readSqlFromScripts('dbo.DOCPRODUCTOS_ENTREGADOS_BACKFILL.sql')}\n/* MODULO:INVENTARIO:RECALC:BACKFILL_ENTREGADOS */`;
  const r2 = await insertUpdateQueryIfMissing(pool, {
    qry: qryBackfill,
    existsQuery: `
      SELECT ID FROM UPDATE_QUERIES
      WHERE VERSION = @VERSION AND DB = @DB
        AND QRY LIKE '%MODULO:INVENTARIO:RECALC:BACKFILL_ENTREGADOS%'
    `,
  });
  console.log(r2.inserted ? 'Insertado backfill ID=' : 'Backfill ya existe ID=', r2.ids.join(', '));

  await closeUpdateDbPool();
}

main().catch(async (err) => {
  console.error(err);
  try {
    await closeUpdateDbPool();
  } catch {
    /* ignore */
  }
  process.exit(1);
});
