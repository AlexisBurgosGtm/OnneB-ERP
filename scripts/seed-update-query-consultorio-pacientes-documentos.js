/**
 * CONSULTORIO_PACIENTES_DOCUMENTOS → UPDATE_QUERIES (2026 / P).
 */
require('dotenv').config();
const { getUpdateDbConfig } = require('../config/update-database');
const { getUpdateDbPool, closeUpdateDbPool } = require('../lib/update-db-pool');
const { readSqlChunksFromScripts, insertUpdateQueryIfMissing } = require('./lib/seed-update-query');

async function main() {
  if (!getUpdateDbConfig()) {
    throw new Error('UPDATE_* no configurado en .env');
  }
  const chunks = readSqlChunksFromScripts('dbo.CONSULTORIO_PACIENTES_DOCUMENTOS.sql').filter(
    (c) => c.name === 'CONSULTORIO_PACIENTES_DOCUMENTOS_TABLE'
  );
  if (!chunks.length) throw new Error('Chunk documentos no encontrado');
  const pool = await getUpdateDbPool();
  for (const chunk of chunks) {
    const marker = `CONSULTORIO:PACIENTES_DOCUMENTOS:${chunk.name}`;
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