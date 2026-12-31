const sql = require('mssql');
const { STATUS_OPERADO, STATUS_ANULADO } = require('./documento-status');
const { TIPODOC_FACTURA } = require('./corte-caja-docs');
const { TIPODOC_CUENTAS_PAGAR } = require('./cuentas-pagar-docs');

const TIPODOC_CONCRE_PERMITIDOS = [...TIPODOC_FACTURA, ...TIPODOC_CUENTAS_PAGAR];

function roundMoney(n) {
  return Math.round(Number(n) * 1000) / 1000;
}

function normalizeConcre(raw) {
  const c = String(raw || 'CON').trim().toUpperCase();
  if (c !== 'CON' && c !== 'CRE') return null;
  return c;
}

function isTipodocConcrePermitido(tipodoc) {
  return TIPODOC_CONCRE_PERMITIDOS.includes(String(tipodoc || '').trim().toUpperCase());
}

/**
 * Calcula DOC_ABONO y DOC_SALDO tras cambiar CONCRE.
 * @param {'CON'|'CRE'} concre
 * @param {number} totalPrecio
 * @param {number} abonoActual — abonos ya registrados (recibos / pagos)
 */
function saldosTrasCambioConcre(concre, totalPrecio, abonoActual = 0) {
  const total = roundMoney(totalPrecio);
  if (concre === 'CRE') {
    const abono = roundMoney(Math.max(0, Math.min(abonoActual, total)));
    return {
      DOC_ABONO: abono,
      DOC_SALDO: roundMoney(Math.max(0, total - abono)),
    };
  }
  return {
    DOC_ABONO: total,
    DOC_SALDO: 0,
  };
}

class DocumentoCambiarConcreError extends Error {
  constructor(message, statusCode = 400) {
    super(message);
    this.name = 'DocumentoCambiarConcreError';
    this.statusCode = statusCode;
  }
}

/**
 * @param {import('mssql').ConnectionPool} pool
 */
async function cambiarConcreDocumento(pool, empnit, coddoc, correlativo, concreRaw) {
  const empnitTrim = String(empnit || '').trim();
  const cod = String(coddoc || '').trim();
  const corr = Number(correlativo);
  const concre = normalizeConcre(concreRaw);
  if (!empnitTrim || !cod || !Number.isFinite(corr)) {
    throw new DocumentoCambiarConcreError('Parámetros inválidos');
  }
  if (!concre) {
    throw new DocumentoCambiarConcreError('CONCRE debe ser CON o CRE');
  }

  const docRes = await pool
    .request()
    .input('EMPNIT', sql.VarChar, empnitTrim)
    .input('CODDOC', sql.VarChar, cod)
    .input('CORRELATIVO', sql.Decimal(18, 0), corr)
    .query(`
      SELECT
        d.STATUS,
        ISNULL(d.CONCRE, 'CON') AS CONCRE,
        ISNULL(d.TOTALPRECIO, 0) AS TOTALPRECIO,
        ISNULL(d.DOC_ABONO, 0) AS DOC_ABONO,
        ISNULL(d.DOC_SALDO, 0) AS DOC_SALDO,
        t.TIPODOC
      FROM dbo.DOCUMENTOS d
      INNER JOIN dbo.TIPODOCUMENTOS t ON t.EMPNIT = d.EMPNIT AND t.CODDOC = d.CODDOC
      WHERE d.EMPNIT = @EMPNIT AND d.CODDOC = @CODDOC AND d.CORRELATIVO = @CORRELATIVO
    `);

  const row = docRes.recordset[0];
  if (!row) throw new DocumentoCambiarConcreError('Documento no encontrado', 404);

  const status = String(row.STATUS || '').trim().toUpperCase();
  if (status === STATUS_ANULADO) {
    throw new DocumentoCambiarConcreError('No se puede cambiar la forma de pago de un documento anulado');
  }
  if (status !== STATUS_OPERADO) {
    throw new DocumentoCambiarConcreError('Solo documentos operados permiten cambiar la forma de pago');
  }

  const tipodoc = String(row.TIPODOC || '').trim().toUpperCase();
  if (!isTipodocConcrePermitido(tipodoc)) {
    throw new DocumentoCambiarConcreError(
      'Este tipo de documento no permite cambiar la forma de pago desde Archivo'
    );
  }

  const actual = normalizeConcre(row.CONCRE) || 'CON';
  if (actual === concre) {
    return {
      ok: true,
      unchanged: true,
      CONCRE: concre,
      TIPOPAGO: concre === 'CRE' ? 'CREDITO' : 'CONTADO',
      DOC_ABONO: roundMoney(row.DOC_ABONO),
      DOC_SALDO: roundMoney(row.DOC_SALDO),
      TOTALPRECIO: roundMoney(row.TOTALPRECIO),
    };
  }

  const totalPrecio = roundMoney(row.TOTALPRECIO);
  const abonoActual = roundMoney(row.DOC_ABONO);
  const saldos = saldosTrasCambioConcre(concre, totalPrecio, abonoActual);
  const tipopago = concre === 'CRE' ? 'CREDITO' : 'CONTADO';

  const transaction = new sql.Transaction(pool);
  await transaction.begin();
  try {
    const req = transaction
      .request()
      .input('EMPNIT', sql.VarChar, empnitTrim)
      .input('CODDOC', sql.VarChar, cod)
      .input('CORRELATIVO', sql.Decimal(18, 0), corr)
      .input('CONCRE', sql.VarChar, concre)
      .input('TIPOPAGO', sql.VarChar, tipopago)
      .input('DOC_ABONO', sql.Decimal(18, 3), saldos.DOC_ABONO)
      .input('DOC_SALDO', sql.Decimal(18, 3), saldos.DOC_SALDO);

    let sqlUpdate = `
      UPDATE dbo.DOCUMENTOS
      SET CONCRE = @CONCRE,
          TIPOPAGO = @TIPOPAGO,
          DOC_ABONO = @DOC_ABONO,
          DOC_SALDO = @DOC_SALDO
    `;

    if (concre === 'CRE') {
      sqlUpdate += `,
          FPAGO_EFECTIVO = 0,
          FPAGO_TARJETA = 0,
          FPAGO_DEPOSITO = 0,
          FPAGO_CHEQUE = 0,
          FPAGO_DESCRIPCION = ''`;
    }

    sqlUpdate += `
      WHERE EMPNIT = @EMPNIT AND CODDOC = @CODDOC AND CORRELATIVO = @CORRELATIVO
        AND STATUS = '${STATUS_OPERADO}'
    `;

    const upd = await req.query(sqlUpdate);
    if (!upd.rowsAffected[0]) {
      throw new DocumentoCambiarConcreError('No se pudo actualizar el documento', 404);
    }

    await transaction.commit();
    return {
      ok: true,
      unchanged: false,
      CONCRE: concre,
      TIPOPAGO: tipopago,
      DOC_ABONO: saldos.DOC_ABONO,
      DOC_SALDO: saldos.DOC_SALDO,
      TOTALPRECIO: totalPrecio,
      anterior: { CONCRE: actual, DOC_ABONO: abonoActual, DOC_SALDO: roundMoney(row.DOC_SALDO) },
    };
  } catch (err) {
    await transaction.rollback();
    throw err;
  }
}

module.exports = {
  cambiarConcreDocumento,
  saldosTrasCambioConcre,
  isTipodocConcrePermitido,
  TIPODOC_CONCRE_PERMITIDOS,
  DocumentoCambiarConcreError,
};