/**
 * Publica en UPDATE_QUERIES (2026 / P) todos los chunks de consultorio
 * (pacientes + consultas) que aún no existan por marcador MODULO.
 */
require('dotenv').config();
const { getUpdateDbConfig } = require('../config/update-database');
const { getUpdateDbPool, closeUpdateDbPool } = require('../lib/update-db-pool');
const { readSqlChunksFromScripts, insertUpdateQueryIfMissing } = require('./lib/seed-update-query');
const {
  markerForPacientesChunk,
  markerForConsultasChunk,
} = require('./lib/consultorio-updater-markers');

async function seedFileChunks(pool, sqlFile, markerFn) {
  const chunks = readSqlChunksFromScripts(sqlFile);
  for (const chunk of chunks) {
    const marker = markerFn(chunk.name);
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
}

async function main() {
  if (!getUpdateDbConfig()) {
    throw new Error('UPDATE_* no configurado en .env');
  }
  const pool = await getUpdateDbPool();
  await seedFileChunks(pool, 'dbo.CONSULTORIO_PACIENTES.sql', markerForPacientesChunk);
  await seedFileChunks(pool, 'dbo.CONSULTORIO_CONSULTAS.sql', markerForConsultasChunk);
  await seedFileChunks(pool, 'dbo.CONSULTORIO_LESIONES.sql', markerForConsultasChunk);
  const waChunks = readSqlChunksFromScripts('dbo.WHATSAPP_CONSULTORIO.sql');
  for (const chunk of waChunks) {
    const marker = 'WHATSAPP:CONSULTORIO_CONFIG';
    const qry = `/* MODULO:${marker} */\n${chunk.qry}`;
    const result = await insertUpdateQueryIfMissing(pool, {
      qry,
      version: 2026,
      db: 'P',
      existsQuery: `SELECT ID FROM UPDATE_QUERIES WHERE VERSION = @VERSION AND DB = @DB AND QRY LIKE @LIKE`,
      existsInputs: { LIKE: `%${marker}%` },
    });
    console.log(
      `${result.inserted ? 'Insertado' : 'Ya existe'} [${marker}] ID=${result.ids.join(',')}`
    );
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