/**
 * FEL_CREDENCIALES frase exento (tipo 4) → UPDATE_QUERIES.
 * Uso: npm run seed:updater:fel-credenciales-frase-exento
 */
require('dotenv').config();
const { getUpdateDbConfig } = require('../config/update-database');
const { getUpdateDbPool, closeUpdateDbPool } = require('../lib/update-db-pool');
const { readSqlChunksFromScripts, insertUpdateQueryIfMissing } = require('./lib/seed-update-query');

async function main() {
  if (!getUpdateDbConfig()) {
    throw new Error('UPDATE_* no configurado en .env');
  }
  const chunks = readSqlChunksFromScripts('dbo.FEL_CREDENCIALES_FRASE_EXENTO.sql');
  const pool = await getUpdateDbPool();
  for (const chunk of chunks) {
    const marker = `FEL_CREDENCIALES:FRASE_EXENTO:${chunk.name}`;
    const qry = `/* MODULO:FEL:CREDENCIALES:${marker} */\n${chunk.qry}`;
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
    console.log(
      result.inserted ? `[${chunk.name}] Insertado ID=${result.ids.join(',')}` : `[${chunk.name}] Ya existe`
    );
  }
  await closeUpdateDbPool();
}

main().catch(async (e) => {
  console.error(e);
  try {
    await closeUpdateDbPool();
  } catch {
    /* ignore */
  }
  process.exit(1);
});