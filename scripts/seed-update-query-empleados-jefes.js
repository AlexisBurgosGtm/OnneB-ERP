/**
 * EMPLEADOS.JEFES → UPDATE_QUERIES (2026 / P).
 * Uso: npm run seed:updater:empleados-jefes
 */
require('dotenv').config();
const { getUpdateDbConfig } = require('../config/update-database');
const { getUpdateDbPool, closeUpdateDbPool } = require('../lib/update-db-pool');
const { readSqlChunksFromScripts, insertUpdateQueryIfMissing } = require('./lib/seed-update-query');

async function main() {
  if (!getUpdateDbConfig()) {
    throw new Error('UPDATE_* no configurado en .env');
  }
  const chunks = readSqlChunksFromScripts('dbo.Empleados.JEFES.sql').filter(
    (c) => c.name === 'EMPLEADOS_JEFES'
  );
  if (!chunks.length) throw new Error('Chunk EMPLEADOS_JEFES no encontrado');
  const pool = await getUpdateDbPool();
  for (const chunk of chunks) {
    const qry = `/* MODULO:RH:EMPLEADOS_JEFES */\n${chunk.qry}`;
    const result = await insertUpdateQueryIfMissing(pool, {
      qry,
      version: 2026,
      db: 'P',
      existsQuery: `
        SELECT ID FROM UPDATE_QUERIES
        WHERE VERSION = @VERSION AND DB = @DB AND QRY LIKE '%EMPLEADOS_JEFES%'
      `,
    });
    console.log(result.inserted ? `Insertado ID=${result.ids.join(',')}` : `Ya existe: ${result.ids.join(',')}`);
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