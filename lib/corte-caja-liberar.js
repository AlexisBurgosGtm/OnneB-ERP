const sql = require('mssql');

/** Documento en Archivo/Documentos que representa un cierre (legacy y catálogo OnneB). */
const TIPODOC_DOCUMENTO_CORTE_CAJA = new Set(['COR']);

function isTipodocDocumentoCorteCaja(tipodoc) {
  return TIPODOC_DOCUMENTO_CORTE_CAJA.has(String(tipodoc || '').trim().toUpperCase());
}

/**
 * Resuelve el NOCORTE / fila CORTES asociada al documento COR que se va a eliminar.
 * @returns {Promise<{ nocorte: number, codcaja: number|null, corteId: number|null }|null>}
 */
async function resolveCorteCajaDesdeDocumento(transaction, empnit, meta) {
  const tipodoc = String(meta?.TIPODOC || '').trim().toUpperCase();
  if (!isTipodocDocumentoCorteCaja(tipodoc)) return null;

  const corrDoc = Number(meta?.CORRELATIVO);
  if (!Number.isFinite(corrDoc) || corrDoc <= 0) {
    throw new Error('No se pudo identificar el número de corte del documento');
  }

  const codcajaDoc = meta?.CODCAJA != null && meta.CODCAJA !== '' ? Number(meta.CODCAJA) : null;

  const corteRes = await transaction
    .request()
    .input('EMPNIT', sql.VarChar, empnit)
    .input('CORRELATIVO', sql.Int, corrDoc)
    .query(`
      SELECT TOP 1 c.ID, c.CORRELATIVO, c.CODCAJA
      FROM dbo.CORTES c
      WHERE c.EMPNIT = @EMPNIT AND c.CORRELATIVO = @CORRELATIVO
      ORDER BY c.ID DESC
    `);

  const corteRow = corteRes.recordset[0];
  if (corteRow) {
    return {
      nocorte: Number(corteRow.CORRELATIVO) || corrDoc,
      codcaja: corteRow.CODCAJA != null ? Number(corteRow.CODCAJA) : codcajaDoc,
      corteId: corteRow.ID != null ? Number(corteRow.ID) : null,
    };
  }

  const nocorteMeta = Number(meta?.NOCORTE);
  const nocorte = Number.isFinite(nocorteMeta) && nocorteMeta > 0 ? nocorteMeta : corrDoc;

  return {
    nocorte,
    codcaja: Number.isFinite(codcajaDoc) && codcajaDoc > 0 ? codcajaDoc : null,
    corteId: null,
  };
}

/**
 * Desmarca facturas/documentos, retiros y vales del corte; elimina registro en CORTES.
 */
async function liberarMarcacionCorteCaja(transaction, empnit, nocorte, opts = {}) {
  const nocorteNum = Number(nocorte);
  if (!Number.isFinite(nocorteNum) || nocorteNum <= 0) return { documentos: 0, banco: 0, vales: 0, cortes: 0 };

  const exclCod = opts.excluirCoddoc != null ? String(opts.excluirCoddoc).trim() : '';
  const exclCorr = opts.excluirCorrelativo != null ? Number(opts.excluirCorrelativo) : null;

  const reqDocs = transaction.request().input('EMPNIT', sql.VarChar, empnit).input('NOCORTE', sql.Int, nocorteNum);
  let excluirDocsSql = '';
  if (exclCod && Number.isFinite(exclCorr)) {
    reqDocs.input('EXCL_CODDOC', sql.VarChar, exclCod).input('EXCL_CORR', sql.Decimal(18, 0), exclCorr);
    excluirDocsSql = ' AND NOT (d.CODDOC = @EXCL_CODDOC AND d.CORRELATIVO = @EXCL_CORR)';
  }

  const docsRes = await reqDocs.query(`
    UPDATE d
    SET d.CORTE = 'NO', d.NOCORTE = NULL
    FROM dbo.DOCUMENTOS d
    WHERE d.EMPNIT = @EMPNIT
      AND ISNULL(d.NOCORTE, 0) = @NOCORTE
      ${excluirDocsSql}
  `);

  const bancoRes = await transaction
    .request()
    .input('EMPNIT', sql.VarChar, empnit)
    .input('NOCORTE', sql.Int, nocorteNum)
    .query(`
      UPDATE dbo.DOCUMENTOS_BANCO
      SET CORTE = 'NO', NOCORTE = NULL
      WHERE EMPNIT = @EMPNIT AND ISNULL(NOCORTE, 0) = @NOCORTE
    `);

  const valesRes = await transaction
    .request()
    .input('EMPNIT', sql.VarChar, empnit)
    .input('NOCORTE', sql.Float, nocorteNum)
    .query(`
      UPDATE dbo.DOCUMENTOS_VALES_CAJA
      SET CORTE = 'NO', NOCORTE = NULL
      WHERE EMPNIT = @EMPNIT AND ISNULL(NOCORTE, 0) = @NOCORTE
    `);

  let nominaVales = 0;
  let nominaPagos = 0;
  try {
    const nv = await transaction
      .request()
      .input('EMPNIT', sql.VarChar, empnit)
      .input('NOCORTE', sql.Int, nocorteNum)
      .query(`
        IF COL_LENGTH('dbo.NOMINA_VALES_EMPLEADOS', 'NOCORTE') IS NOT NULL
        BEGIN
          UPDATE dbo.NOMINA_VALES_EMPLEADOS
          SET CORTE = 'NO', NOCORTE = NULL
          WHERE EMPNIT = @EMPNIT AND ISNULL(NOCORTE, 0) = @NOCORTE
        END
      `);
    nominaVales = nv.rowsAffected.reduce((a, b) => a + b, 0);
  } catch (_) {
    /* tabla/columna ausente en cliente antiguo */
  }

  try {
    const np = await transaction
      .request()
      .input('EMPNIT', sql.VarChar, empnit)
      .input('NOCORTE', sql.Int, nocorteNum)
      .query(`
        IF COL_LENGTH('dbo.NOMINA_VALES_EMPLEADOS_PAGOS', 'NOCORTE') IS NOT NULL
        BEGIN
          UPDATE dbo.NOMINA_VALES_EMPLEADOS_PAGOS
          SET CORTE = 'NO', NOCORTE = NULL
          WHERE EMPNIT = @EMPNIT AND ISNULL(NOCORTE, 0) = @NOCORTE
        END
      `);
    nominaPagos = np.rowsAffected.reduce((a, b) => a + b, 0);
  } catch (_) {
    /* noop */
  }

  const delReq = transaction
    .request()
    .input('EMPNIT', sql.VarChar, empnit)
    .input('CORRELATIVO', sql.Int, nocorteNum);
  let deleteCortesSql = `
    DELETE FROM dbo.CORTES
    WHERE EMPNIT = @EMPNIT AND CORRELATIVO = @CORRELATIVO
  `;
  const codcaja = opts.codcaja != null ? Number(opts.codcaja) : null;
  if (Number.isFinite(codcaja) && codcaja > 0) {
    delReq.input('CODCAJA', sql.Int, codcaja);
    deleteCortesSql += ' AND CODCAJA = @CODCAJA';
  }
  if (opts.corteId != null && Number(opts.corteId) > 0) {
    delReq.input('CORTE_ID', sql.Int, Number(opts.corteId));
    deleteCortesSql = `
      DELETE FROM dbo.CORTES
      WHERE EMPNIT = @EMPNIT AND ID = @CORTE_ID
    `;
  }

  const cortesRes = await delReq.query(deleteCortesSql);

  return {
    documentos: docsRes.rowsAffected[0] || 0,
    banco: bancoRes.rowsAffected[0] || 0,
    vales: valesRes.rowsAffected[0] || 0,
    nominaVales,
    nominaPagos,
    cortes: cortesRes.rowsAffected[0] || 0,
  };
}

module.exports = {
  TIPODOC_DOCUMENTO_CORTE_CAJA,
  isTipodocDocumentoCorteCaja,
  resolveCorteCajaDesdeDocumento,
  liberarMarcacionCorteCaja,
};