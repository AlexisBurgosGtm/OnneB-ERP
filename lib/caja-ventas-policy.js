const sql = require('mssql');
const { isTipodocFacturaVenta } = require('./documento-status');
const {
  SETTING_OPCION,
  getSettingValue,
  ensureSettingDefault,
  normalizeSino,
  SETTING_DEFAULTS,
} = require('./settings');

const OPCION = SETTING_OPCION.PERMITE_VENTAS_SIN_CAJA_ABIERTA;
const { listCajasAbiertasConDefault } = require('./empleado-coddoc-preferido');

async function getPermiteVentasSinCajaAbierta(pool) {
  await ensureSettingDefault(pool, OPCION);
  const raw = await getSettingValue(pool, OPCION);
  const fallback = SETTING_DEFAULTS[OPCION] ?? 'SI';
  return normalizeSino(raw ?? fallback);
}

async function assertHayCajasAbiertasParaAltaVenta(pool, empnit, tipodoc, codempleado) {
  if (!isTipodocFacturaVenta(tipodoc)) return;

  const permite = await getPermiteVentasSinCajaAbierta(pool);
  if (permite === 'SI') return;

  const data = await listCajasAbiertasConDefault(pool, sql, empnit, codempleado);
  if (!(data.rows || []).length) {
    const err = new Error(
      'No hay cajas abiertas. Abra una caja antes de crear documentos de venta.'
    );
    err.statusCode = 400;
    throw err;
  }
}

async function assertCajaAbiertaParaFinalizarVenta(pool, empnit, tipodoc, codcaja) {
  if (!isTipodocFacturaVenta(tipodoc)) return;

  const permite = await getPermiteVentasSinCajaAbierta(pool);
  if (permite === 'SI') return;

  const cod = Number(codcaja);
  if (!Number.isFinite(cod) || cod <= 0) {
    const err = new Error('Debe seleccionar una caja abierta antes de finalizar la venta.');
    err.statusCode = 400;
    throw err;
  }

  const row = await pool
    .request()
    .input('EMPNIT', sql.VarChar, empnit)
    .input('CODCAJA', sql.Int, cod)
    .query(`
      SELECT TOP 1 ISNULL(STATUS, 0) AS STATUS
      FROM dbo.Cajas
      WHERE EMPNIT = @EMPNIT AND CODCAJA = @CODCAJA
    `);

  if (!row.recordset.length) {
    const err = new Error('La caja seleccionada no existe.');
    err.statusCode = 400;
    throw err;
  }
  if (Number(row.recordset[0].STATUS) !== 1) {
    const err = new Error('La caja seleccionada no está abierta.');
    err.statusCode = 400;
    throw err;
  }
}

module.exports = {
  getPermiteVentasSinCajaAbierta,
  assertHayCajasAbiertasParaAltaVenta,
  assertCajaAbiertaParaFinalizarVenta,
};