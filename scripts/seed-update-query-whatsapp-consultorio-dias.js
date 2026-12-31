/**
 * RECORDATORIO_CITA_DIAS en whatsapp_consultorio_config → UPDATE_QUERIES (2026 / P).
 * Uso: npm run seed:updater:whatsapp-consultorio-dias
 */
require('dotenv').config();
const { getUpdateDbConfig } = require('../config/update-database');
const { getUpdateDbPool, closeUpdateDbPool } = require('../lib/update-db-pool');
const { readSqlChunksFromScripts, insertUpdateQueryIfMissing } = require('./lib/seed-update-query');

async function main() {
  if (!getUpdateDbConfig()) {
    throw new Error('UPDATE_* no configurado en .env');
  }
  const chunks = readSqlChunksFromScripts('dbo.WHATSAPP_CONSULTORIO_RECORDATORIO_DIAS.sql').filter(
    (c) => c.name === 'WHATSAPP_CONSULTORIO_RECORDATORIO_DIAS'
  );
  if (!chunks.length) throw new Error('Chunk WHATSAPP_CONSULTORIO_RECORDATORIO_DIAS no encontrado');
  const pool = await getUpdateDbPool();
  const marker = 'WHATSAPP:CONSULTORIO_RECORDATORIO_DIAS';
  for (const chunk of chunks) {
    const qry = `/* MODULO:${marker} */\n${chunk.qry}`;
    const result = await insertUpdateQueryIfMissing(pool, {
      qry,
      version: 2026,
      db: 'P',
      existsQuery: `SELECT ID FROM UPDATE_QUERIES WHERE VERSION = @VERSION AND DB = @DB AND QRY LIKE @LIKE`,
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