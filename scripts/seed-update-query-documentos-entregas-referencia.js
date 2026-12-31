/**
 * DOCUMENTOS_ENTREGAS.REFERENCIA → UPDATE_QUERIES (VERSION 2026 / DB P).
 * Uso: npm run seed:updater:documentos-entregas-referencia
 */
require('dotenv').config();
const { getUpdateDbConfig } = require('../config/update-database');
const { getUpdateDbPool, closeUpdateDbPool } = require('../lib/update-db-pool');
const { readSqlChunksFromScripts, insertUpdateQueryIfMissing } = require('./lib/seed-update-query');

async function main() {
  if (!getUpdateDbConfig()) {
    throw new Error('UPDATE_* no configurado en .env');
  }

  const chunks = readSqlChunksFromScripts('dbo.DOCUMENTOS_ENTREGAS.sql').filter(
    (c) => c.name === 'DocumentosEntregasReferencia'
  );
  if (!chunks.length) {
    throw new Error('No se encontró chunk DocumentosEntregasReferencia');
  }

  const pool = await getUpdateDbPool();
  for (const chunk of chunks) {
    const marker = `DOCUMENTOS_ENTREGAS:REFERENCIA:${chunk.name}`;
    const qry = `/* MODULO:DESPACHO:ENTREGAS:${marker} */\n${chunk.qry}`;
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