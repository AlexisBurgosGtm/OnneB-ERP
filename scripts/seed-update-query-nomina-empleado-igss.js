/**
 * NOMINA_EMPLEADO — APLICA_IGSS, IGSS_NOMINAL, IGSS_PATRONAL_MONTO → UPDATE_QUERIES (2026 / P).
 * Uso: npm run seed:updater:nomina-empleado-igss
 */
require('dotenv').config();
const { getUpdateDbConfig } = require('../config/update-database');
const { getUpdateDbPool, closeUpdateDbPool } = require('../lib/update-db-pool');
const { readSqlChunksFromScripts, insertUpdateQueryIfMissing } = require('./lib/seed-update-query');

async function main() {
  if (!getUpdateDbConfig()) {
    throw new Error('UPDATE_* no configurado en .env');
  }
  const chunks = readSqlChunksFromScripts('dbo.NOMINA_EMPLEADO_IGSS_MONTOS.sql');
  const pool = await getUpdateDbPool();
  for (const chunk of chunks) {
    const marker = `NOMINA:EMPLEADO_IGSS:${chunk.name}`;
    const qryWithTag = `/* MODULO:${marker} */\n${chunk.qry}`;
    const result = await insertUpdateQueryIfMissing(pool, {
      qry: qryWithTag,
      version: 2026,
      db: 'P',
      existsQuery: `
        SELECT ID FROM UPDATE_QUERIES
        WHERE VERSION = @VERSION AND DB = @DB AND QRY LIKE @LIKE
      `,
      existsInputs: { LIKE: `%${marker}%` },
    });
    if (result.inserted) {
      console.log(`[${chunk.name}] Insertado UPDATE_QUERIES ID=`, result.ids.join(', '));
    } else {
      console.log(`[${chunk.name}] Ya existe:`, result.ids.join(', '));
    }
  }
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