/**
 * DOCPRODUCTOS.EXISTENCIA_SISTEMA + DOCUMENTOS.CODBODEGA (inventario físico INF).
 * Uso: npm run seed:updater:inventario-fisico
 */
require('dotenv').config();
const { getUpdateDbConfig } = require('../config/update-database');
const { getUpdateDbPool, closeUpdateDbPool } = require('../lib/update-db-pool');
const { readSqlFromScripts, insertUpdateQueryIfMissing } = require('./lib/seed-update-query');

async function main() {
  if (!getUpdateDbConfig()) {
    throw new Error('UPDATE_* no configurado en .env');
  }

  let qry = readSqlFromScripts('dbo.INVENTARIO_FISICO.sql');
  qry = `${qry}\n/* MODULO:INVENTARIO:FISICO */`;
  const pool = await getUpdateDbPool();
  const result = await insertUpdateQueryIfMissing(pool, {
    qry,
    existsQuery: `
      SELECT ID FROM UPDATE_QUERIES
      WHERE VERSION = @VERSION AND DB = @DB
        AND QRY LIKE '%EXISTENCIA_SISTEMA%'
        AND QRY LIKE '%DOCUMENTOS%CODBODEGA%'
    `,
  });

  if (result.inserted) {
    console.log('Insertado UPDATE_QUERIES ID=', result.ids.join(', '));
  } else {
    console.log('Ya existe en UPDATE_QUERIES:', result.ids.join(', '));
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