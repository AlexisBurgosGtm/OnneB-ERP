/** Campos FEL en DOCUMENTOS que deben estar llenos para considerar certificado ante SAT. */
const FEL_CAMPOS_CERTIFICADO = Object.freeze([
  'FEL_UUDI',
  'FEL_SERIE',
  'FEL_NUMERO',
  'FEL_FECHA',
]);

function felCampoTrim(row, key) {
  return String(row?.[key] ?? '').trim();
}

function isDocumentoFelCertificado(row) {
  if (!row || typeof row !== 'object') return false;
  return FEL_CAMPOS_CERTIFICADO.every((key) => felCampoTrim(row, key) !== '');
}

module.exports = {
  FEL_CAMPOS_CERTIFICADO,
  felCampoTrim,
  isDocumentoFelCertificado,
};