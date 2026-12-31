const sql = require('mssql');

const { STATUS_OPERADO } = require('../documento-status');

const { assertCertificableTipodoc } = require('./tipo-documento');
const { loadEmpresaRegimenFel, assertCertificacionRegimenFel } = require('../empresa-regimen-fel');
const { isDocumentoFelCertificado } = require('./fel-certificado');
const { resolveDocLineasOrder } = require('../doc-lineas-order');



async function loadDocumentoFel(pool, empnit, coddoc, correlativo, opts = {}) {

  const headerRes = await pool

    .request()

    .input('EMPNIT', sql.VarChar, empnit)

    .input('CODDOC', sql.VarChar, coddoc)

    .input('CORRELATIVO', sql.Decimal(18, 0), correlativo)

    .query(`

      SELECT d.*, t.DESDOC, t.TIPODOC,

        c.NEGOCIO AS CLI_NEGOCIO, c.TIPONEGOCIO AS CLI_TIPONEGOCIO,

        c.NOMBRECLIENTE AS CLI_NOMBRE, c.DIRCLIENTE AS CLI_DIR, c.NIT AS CLI_NIT

      FROM dbo.DOCUMENTOS d

      JOIN dbo.TIPODOCUMENTOS t ON d.CODDOC = t.CODDOC AND d.EMPNIT = t.EMPNIT

      LEFT JOIN dbo.CLIENTES c ON c.EMPNIT = d.EMPNIT AND c.CODCLIENTE = d.CODCLIENTE

      WHERE d.CODDOC = @CODDOC AND d.CORRELATIVO = @CORRELATIVO
        AND UPPER(LTRIM(RTRIM(ISNULL(d.EMPNIT, '')))) = UPPER(LTRIM(RTRIM(@EMPNIT)))

    `);

  if (!headerRes.recordset.length) {

    const err = new Error('Documento no encontrado');

    err.statusCode = 404;

    throw err;

  }

  const header = headerRes.recordset[0];

  assertCertificableTipodoc(header.TIPODOC);
  const regimenFel = await loadEmpresaRegimenFel(pool, empnit);
  assertCertificacionRegimenFel(regimenFel, header.TIPODOC, empnit);

  if (!opts.preview) {
    if (String(header.STATUS || '').trim().toUpperCase() !== STATUS_OPERADO) {
      const err = new Error('Solo se pueden certificar documentos en estado operado');
      err.statusCode = 400;
      throw err;
    }

    if (isDocumentoFelCertificado(header)) {
      const err = new Error('El documento ya está certificado ante SAT');
      err.statusCode = 409;
      throw err;
    }
  }

  const lineOrder = await resolveDocLineasOrder(pool, 'ventas');

  const linesRes = await pool

    .request()

    .input('EMPNIT', sql.VarChar, empnit)

    .input('CODDOC', sql.VarChar, coddoc)

    .input('CORRELATIVO', sql.Decimal(18, 0), correlativo)

    .query(`

      SELECT l.Id AS ID, l.CODPROD, l.DESPROD, l.CODMEDIDA, l.CANTIDAD, l.EQUIVALE, l.PRECIO, l.COSTO,

        l.TOTALPRECIO, l.TOTALCOSTO, l.TOTALUNIDADES, l.TIPOPRECIO, ISNULL(l.EXENTO, 0) AS EXENTO,

        ISNULL(l.TIPOPROD, 'P') AS TIPOPROD

      FROM dbo.DOCPRODUCTOS l

      ${lineOrder.marcaJoinSql}

      WHERE l.EMPNIT = @EMPNIT AND l.CODDOC = @CODDOC AND l.CORRELATIVO = @CORRELATIVO

      ${lineOrder.orderBySql}

    `);

  if (!linesRes.recordset.length) {

    const err = new Error('El documento no tiene líneas para certificar');

    err.statusCode = 400;

    throw err;

  }



  let referencia = null;

  if (String(header.TIPODOC || '').trim().toUpperCase() === 'FNC') {

    referencia = await loadReferenciaNotaCredito(pool, empnit, header);

  }



  return { header, lines: linesRes.recordset, referencia };

}



async function loadDocumentoReferencia(pool, empnit, seriefac, nofac) {

  const corrRaw = Number(String(nofac).replace(/[^\d.-]/g, ''));

  if (!Number.isFinite(corrRaw)) {

    const err = new Error('NOFAC de referencia inválido');

    err.statusCode = 400;

    throw err;

  }

  const result = await pool

    .request()

    .input('EMPNIT', sql.VarChar, empnit)

    .input('CODDOC', sql.VarChar, seriefac)

    .input('CORRELATIVO', sql.Decimal(18, 0), corrRaw)

    .query(`

      SELECT d.CODDOC, d.CORRELATIVO, d.FECHA, d.ANIO, d.MES, d.DIA,

        d.FEL_UUDI, d.FEL_SERIE, d.FEL_NUMERO, d.FEL_FECHA,

        t.TIPODOC

      FROM dbo.DOCUMENTOS d

      JOIN dbo.TIPODOCUMENTOS t ON d.CODDOC = t.CODDOC AND d.EMPNIT = t.EMPNIT

      WHERE d.CODDOC = @CODDOC AND d.CORRELATIVO = @CORRELATIVO
        AND UPPER(LTRIM(RTRIM(ISNULL(d.EMPNIT, '')))) = UPPER(LTRIM(RTRIM(@EMPNIT)))

    `);

  return result.recordset[0] || null;

}



async function loadReferenciaNotaCredito(pool, empnit, header) {

  const seriefac = String(header.SERIEFAC || '').trim();

  const nofac = String(header.NOFAC || '').trim();

  if (!seriefac || !nofac) {

    const err = new Error('La nota de crédito debe referenciar la factura original (SERIEFAC / NOFAC)');

    err.statusCode = 400;

    throw err;

  }

  const orig = await loadDocumentoReferencia(pool, empnit, seriefac, nofac);

  if (!orig) {

    const err = new Error('No se encontró el documento original referenciado por la nota de crédito');

    err.statusCode = 400;

    throw err;

  }

  if (!String(orig.FEL_UUDI || '').trim()) {

    const err = new Error('La factura original aún no está certificada ante SAT');

    err.statusCode = 400;

    throw err;

  }

  const { fechaIsoFromFelFecha } = require('../documento-fecha');
  if (!fechaIsoFromFelFecha(orig.FEL_FECHA)) {
    const err = new Error(
      'La factura original no tiene FEL_FECHA de SAT; no se puede certificar la nota de crédito'
    );
    err.statusCode = 400;
    throw err;
  }

  return orig;

}



module.exports = { loadDocumentoFel };


