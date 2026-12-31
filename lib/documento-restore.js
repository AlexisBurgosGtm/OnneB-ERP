const sql = require('mssql');
const { getInsertableColumns, pickRowValues, insertRow } = require('./community-documento-copy');
const { getDocumentoEliminadoById } = require('./documentos-eliminados');
const {
  InventarioError,
  aplicarMovimientoInventarioDocumento,
  getPermiteInventarioNegativo,
} = require('./inventario');
const { isDocumentoFelCertificado } = require('./fel/fel-certificado');
const { DocumentoDeleteError } = require('./documento-delete');

class DocumentoRestoreError extends Error {
  constructor(message, statusCode = 400) {
    super(message);
    this.name = 'DocumentoRestoreError';
    this.statusCode = statusCode;
  }
}

const SKIP_HEADER_KEYS = new Set(['DESDOC', 'TIPODOC']);

function normalizeArchiveHeader(header, empnit) {
  const h = { ...(header || {}) };
  if (empnit && !h.EMPNIT) h.EMPNIT = empnit;
  return h;
}

/**
 * Recrea DOCUMENTOS + DOCPRODUCTOS desde snapshot DOCUMENTOS_ELIMINADOS (misma serie/correlativo).
 */
async function restoreDocumentoFromEliminado(pool, { empnit, archiveId, usuario }) {
  const archive = await getDocumentoEliminadoById(pool, { empnit, id: archiveId });
  if (!archive) {
    throw new DocumentoRestoreError('Registro de eliminación no encontrado', 404);
  }

  const payload = archive.PAYLOAD;
  if (!payload || !payload.header) {
    throw new DocumentoRestoreError('El snapshot no contiene encabezado del documento');
  }

  const coddoc = String(archive.CODDOC || payload.header.CODDOC || '').trim();
  const correlativo = Number(archive.CORRELATIVO ?? payload.header.CORRELATIVO);
  if (!coddoc || !Number.isFinite(correlativo)) {
    throw new DocumentoRestoreError('Coddoc o correlativo inválidos en el snapshot');
  }

  const header = normalizeArchiveHeader(payload.header, empnit);
  if (isDocumentoFelCertificado(header)) {
    throw new DocumentoRestoreError(
      'No se puede recuperar un documento con certificación FEL en el snapshot'
    );
  }

  const lines = Array.isArray(payload.lines) ? payload.lines : [];

  /** SI en Config → Permite inventario negativo: no bloquear por saldo al recuperar. */
  const permiteNegativo = await getPermiteInventarioNegativo(pool);

  const transaction = new sql.Transaction(pool);
  await transaction.begin();
  try {
    const exists = await transaction
      .request()
      .input('EMPNIT', sql.VarChar, empnit)
      .input('CODDOC', sql.VarChar, coddoc)
      .input('CORRELATIVO', sql.Decimal(18, 0), correlativo)
      .query(`
        SELECT 1 AS OK
        FROM dbo.DOCUMENTOS
        WHERE EMPNIT = @EMPNIT AND CODDOC = @CODDOC AND CORRELATIVO = @CORRELATIVO
      `);
    if (exists.recordset.length) {
      throw new DocumentoRestoreError(
        `Ya existe el documento ${coddoc} #${correlativo}. No se puede recuperar encima.`
      );
    }

    const docCols = await getInsertableColumns(pool, 'DOCUMENTOS');
    const docValues = pickRowValues(header, docCols, {
      EMPNIT: empnit,
      CODDOC: coddoc,
      CORRELATIVO: correlativo,
    });
    for (const key of SKIP_HEADER_KEYS) {
      delete docValues[key];
    }
    if (!docValues.EMPNIT) docValues.EMPNIT = empnit;

    const statusSnap = String(docValues.STATUS || '').trim().toUpperCase();
    if (statusSnap && statusSnap !== 'A') {
      docValues.STATUS = 'O';
    }

    const obsNote = ` | Recuperado ${new Date().toISOString().slice(0, 10)}`;
    if (docValues.OBS != null && docValues.OBS !== '') {
      docValues.OBS = String(docValues.OBS).slice(0, 240) + obsNote;
    }

    await insertRow(transaction, 'DOCUMENTOS', docValues);

    const lineCols = await getInsertableColumns(pool, 'DOCPRODUCTOS');
    const lineExtras = { EMPNIT: empnit, CODDOC: coddoc, CORRELATIVO: correlativo };
    for (let i = 0; i < lines.length; i += 1) {
      const lineValues = pickRowValues(lines[i], lineCols, lineExtras);
      try {
        await insertRow(transaction, 'DOCPRODUCTOS', lineValues);
      } catch (err) {
        throw new DocumentoRestoreError(
          `${err.message || 'Error al insertar línea'} (línea ${i + 1})`
        );
      }
    }

    await aplicarMovimientoInventarioDocumento(transaction, {
      empnit,
      coddoc,
      correlativo,
      permiteNegativo,
    });

    await transaction.commit();
    return {
      ok: true,
      CODDOC: coddoc,
      CORRELATIVO: correlativo,
      TIPODOC: archive.TIPODOC || null,
      LINEAS: lines.length,
      USUARIO: String(usuario || '').trim().slice(0, 50) || null,
    };
  } catch (err) {
    await transaction.rollback();
    if (err instanceof InventarioError) {
      throw new DocumentoRestoreError(err.message, err.statusCode || 400);
    }
    if (err instanceof DocumentoRestoreError || err instanceof DocumentoDeleteError) {
      throw err;
    }
    throw err;
  }
}

module.exports = {
  DocumentoRestoreError,
  restoreDocumentoFromEliminado,
};