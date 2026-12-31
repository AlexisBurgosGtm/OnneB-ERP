/**
 * Formas de pago provisionales en documentos abiertos (STATUS operado, sin corte).
 * Mientras el usuario arma el documento sin finalizar, refleja el total en efectivo
 * para que el corte de caja no quede con FPAGO en cero. Al finalizar, el flujo normal
 * aplica las formas de pago reales (incl. tarjeta); no se sobrescriben si ya hay mezcla.
 */
const sql = require('mssql');
const { STATUS_OPERADO, isCorteCajaCerrado } = require('./documento-status');

const FP_EPS = 0.005;

function roundMoney(n) {
  return Math.round((Number(n) || 0) * 1000) / 1000;
}

function parseFpagoField(raw) {
  return roundMoney(raw);
}

function normalizeConcre(concre) {
  return String(concre || 'CON').trim().toUpperCase() || 'CON';
}

/**
 * ¿Aún en modo provisional? No tocar documentos con tarjeta/depósito/cheque ya cargados.
 */
function debeAplicarFpagoProvisional(row) {
  if (!row) return false;
  const status = String(row.STATUS || '').trim().toUpperCase();
  if (status !== STATUS_OPERADO) return false;
  if (isCorteCajaCerrado(row.CORTE)) return false;

  const total = roundMoney(row.TOTALPRECIO);
  const e = parseFpagoField(row.FPAGO_EFECTIVO);
  const t = parseFpagoField(row.FPAGO_TARJETA);
  const d = parseFpagoField(row.FPAGO_DEPOSITO);
  const c = parseFpagoField(row.FPAGO_CHEQUE);
  const sum = roundMoney(e + t + d + c);

  if (total <= FP_EPS && sum <= FP_EPS) return true;
  if (sum <= FP_EPS) return true;
  if (t > FP_EPS || d > FP_EPS || c > FP_EPS) return false;
  return true;
}

function fpagoProvisionalParaTotal(concre, totalPrecio) {
  const total = roundMoney(totalPrecio);
  if (normalizeConcre(concre) === 'CRE') {
    return {
      FPAGO_EFECTIVO: 0,
      FPAGO_TARJETA: 0,
      FPAGO_DEPOSITO: 0,
      FPAGO_CHEQUE: 0,
      FPAGO_DESCRIPCION: '',
    };
  }
  return {
    FPAGO_EFECTIVO: total > FP_EPS ? total : 0,
    FPAGO_TARJETA: 0,
    FPAGO_DEPOSITO: 0,
    FPAGO_CHEQUE: 0,
    FPAGO_DESCRIPCION: '',
  };
}

function fpagoYaCoincide(row, fpago) {
  return (
    parseFpagoField(row.FPAGO_EFECTIVO) === fpago.FPAGO_EFECTIVO &&
    parseFpagoField(row.FPAGO_TARJETA) === 0 &&
    parseFpagoField(row.FPAGO_DEPOSITO) === 0 &&
    parseFpagoField(row.FPAGO_CHEQUE) === 0 &&
    String(row.FPAGO_DESCRIPCION || '').trim() === ''
  );
}

/**
 * Tras actualizar TOTALPRECIO en un documento editable, alinea FPAGO (efectivo = total).
 * @returns {Promise<boolean>} true si hubo UPDATE
 */
async function syncFpagoProvisionalDocumento(transaction, empnit, coddoc, correlativo) {
  const res = await transaction
    .request()
    .input('EMPNIT', sql.VarChar, empnit)
    .input('CODDOC', sql.VarChar, coddoc)
    .input('CORRELATIVO', sql.Decimal(18, 0), correlativo)
    .query(`
      SELECT STATUS, ISNULL(CORTE, 'NO') AS CORTE, ISNULL(CONCRE, 'CON') AS CONCRE,
             ISNULL(TOTALPRECIO, 0) AS TOTALPRECIO,
             ISNULL(FPAGO_EFECTIVO, 0) AS FPAGO_EFECTIVO,
             ISNULL(FPAGO_TARJETA, 0) AS FPAGO_TARJETA,
             ISNULL(FPAGO_DEPOSITO, 0) AS FPAGO_DEPOSITO,
             ISNULL(FPAGO_CHEQUE, 0) AS FPAGO_CHEQUE,
             ISNULL(FPAGO_DESCRIPCION, '') AS FPAGO_DESCRIPCION
      FROM dbo.DOCUMENTOS
      WHERE EMPNIT = @EMPNIT AND CODDOC = @CODDOC AND CORRELATIVO = @CORRELATIVO
    `);
  const row = res.recordset[0];
  if (!row || !debeAplicarFpagoProvisional(row)) return false;

  const fpago = fpagoProvisionalParaTotal(row.CONCRE, row.TOTALPRECIO);
  if (fpagoYaCoincide(row, fpago)) return false;

  await transaction
    .request()
    .input('EMPNIT', sql.VarChar, empnit)
    .input('CODDOC', sql.VarChar, coddoc)
    .input('CORRELATIVO', sql.Decimal(18, 0), correlativo)
    .input('FPAGO_EFECTIVO', sql.Decimal(18, 3), fpago.FPAGO_EFECTIVO)
    .input('FPAGO_TARJETA', sql.Decimal(18, 3), fpago.FPAGO_TARJETA)
    .input('FPAGO_DEPOSITO', sql.Decimal(18, 3), fpago.FPAGO_DEPOSITO)
    .input('FPAGO_CHEQUE', sql.Decimal(18, 3), fpago.FPAGO_CHEQUE)
    .input('FPAGO_DESCRIPCION', sql.VarChar, fpago.FPAGO_DESCRIPCION)
    .query(`
      UPDATE dbo.DOCUMENTOS
      SET FPAGO_EFECTIVO = @FPAGO_EFECTIVO,
          FPAGO_TARJETA = @FPAGO_TARJETA,
          FPAGO_DEPOSITO = @FPAGO_DEPOSITO,
          FPAGO_CHEQUE = @FPAGO_CHEQUE,
          FPAGO_DESCRIPCION = @FPAGO_DESCRIPCION
      WHERE EMPNIT = @EMPNIT AND CODDOC = @CODDOC AND CORRELATIVO = @CORRELATIVO
    `);
  return true;
}

/**
 * Si el cliente no envió formas de pago, asume efectivo = total (p. ej. RCC/RCP en un solo paso).
 * Si envió montos, devuelve sum/total para validar en el llamador.
 */
function resolveFormasPagoConFallbackEfectivo(body, totalPrecio, concre = 'CON') {
  const parseFpagoAmount = (raw) => {
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 0) return 0;
    return roundMoney(n);
  };
  const fpago = {
    FPAGO_EFECTIVO: parseFpagoAmount(body?.FPAGO_EFECTIVO),
    FPAGO_TARJETA: parseFpagoAmount(body?.FPAGO_TARJETA),
    FPAGO_DEPOSITO: parseFpagoAmount(body?.FPAGO_DEPOSITO),
    FPAGO_CHEQUE: parseFpagoAmount(body?.FPAGO_CHEQUE),
    FPAGO_DESCRIPCION: String(body?.FPAGO_DESCRIPCION || '').trim(),
  };
  const sum = roundMoney(
    fpago.FPAGO_EFECTIVO + fpago.FPAGO_TARJETA + fpago.FPAGO_DEPOSITO + fpago.FPAGO_CHEQUE
  );
  const total = roundMoney(totalPrecio);
  if (sum <= FP_EPS && total > FP_EPS) {
    return { provisional: true, fpago: fpagoProvisionalParaTotal(concre, total) };
  }
  return { provisional: false, fpago, sum, total };
}

module.exports = {
  debeAplicarFpagoProvisional,
  fpagoProvisionalParaTotal,
  syncFpagoProvisionalDocumento,
  resolveFormasPagoConFallbackEfectivo,
};