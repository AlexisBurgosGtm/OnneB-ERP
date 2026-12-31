/**
 * CONSULTORIO_LESIONES + TIPO DERMATOLOGIA → UPDATE_QUERIES (2026 / P).
 */
require('dotenv').config();
const { getUpdateDbConfig } = require('../config/update-database');
const { getUpdateDbPool, closeUpdateDbPool } = require('../lib/update-db-pool');
const { readSqlChunksFromScripts, insertUpdateQueryIfMissing } = require('./lib/seed-update-query');

const MARKERS = {
  CONSULTORIO_CONSULTAS_TIPO_DERMATOLOGIA: 'CONSULTORIO:CONSULTAS_TIPO_DERMATOLOGIA',
  CONSULTORIO_LESIONES_TABLE: 'CONSULTORIO:LESIONES_TABLE',
  CONSULTORIO_LESIONES_CODCONSULTA_NULL: 'CONSULTORIO:LESIONES_CODCONSULTA_NULL',
};

async function main() {
  if (!getUpdateDbConfig()) {
    throw new Error('UPDATE_* no configurado en .env');
  }
  const pool = await getUpdateDbPool();
  const chunks = readSqlChunksFromScripts('dbo.CONSULTORIO_LESIONES.sql');
  for (const chunk of chunks) {
    const marker = MARKERS[chunk.name] || `CONSULTORIO:LESIONES:${chunk.name}`;
    const qry = `/* MODULO:${marker} */\n${chunk.qry}`;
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
    const status = result.inserted ? 'Insertado' : 'Ya existe';
    console.log(`${status} [${marker}] ID=${result.ids.join(',')}`);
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