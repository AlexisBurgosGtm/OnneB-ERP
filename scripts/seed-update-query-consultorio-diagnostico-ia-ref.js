/**
 * CONSULTORIO_CONSULTAS.DIAGNOSTICO_IA_REF → UPDATE_QUERIES (2026 / P).
 * Uso: npm run seed:updater:consultorio-diagnostico-ia-ref
 */
require('dotenv').config();
const { getUpdateDbConfig } = require('../config/update-database');
const { getUpdateDbPool, closeUpdateDbPool } = require('../lib/update-db-pool');
const { readSqlChunksFromScripts, insertUpdateQueryIfMissing } = require('./lib/seed-update-query');

async function main() {
  if (!getUpdateDbConfig()) {
    throw new Error('UPDATE_* no configurado en .env');
  }
  const chunks = readSqlChunksFromScripts('dbo.CONSULTORIO_CONSULTAS.sql').filter(
    (c) => c.name === 'CONSULTORIO_CONSULTAS_DIAGNOSTICO_IA'
  );
  if (!chunks.length) {
    throw new Error('No se encontró chunk CONSULTORIO_CONSULTAS_DIAGNOSTICO_IA');
  }
  const pool = await getUpdateDbPool();
  for (const chunk of chunks) {
    const marker = `CONSULTORIO:CONSULTAS:${chunk.name}`;
    const qry = `/* MODULO:CONSULTORIO:CONSULTAS:${marker} */\n${chunk.qry}`;
    const result = await insertUpdateQueryIfMissing(pool, {
      qry,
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