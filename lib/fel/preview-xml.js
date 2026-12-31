const { loadFelCredenciales } = require('./credenciales');
const { loadDocumentoFel } = require('./documento');
const { buildFelXml, felXmlDiagnostics } = require('./build-xml');
const { getIvaFactor } = require('../impuestos');
const { loadAdendaContext, loadAdendasSlotsForEmpnit } = require('./adendas');
const { loadEmpresaRegimenFel } = require('../empresa-regimen-fel');
const { normalizeReceptorIdFel } = require('./utils');

/** Arma XML FEL sin llamar a Infile (diagnóstico). */
async function previewFelXml(pool, empnit, coddoc, correlativo) {
  const credenciales = await loadFelCredenciales(pool, empnit);
  const documento = await loadDocumentoFel(pool, empnit, coddoc, correlativo, { preview: true });
  const docNitOriginal = documento.header.DOC_NIT;
  documento.header.DOC_NIT = normalizeReceptorIdFel(documento.header.DOC_NIT);
  const built = buildFelXml({
    empnit,
    cred: credenciales,
    header: documento.header,
    lines: documento.lines,
    referencia: documento.referencia,
    ivaFactor: await getIvaFactor(pool),
    adendaContext: await loadAdendaContext(pool, empnit, documento.header),
    adendaSlots: await loadAdendasSlotsForEmpnit(pool, empnit),
    regimenFel: await loadEmpresaRegimenFel(pool, empnit),
  });
  return {
    diag: felXmlDiagnostics(built.xml),
    satTipo: built.satTipo,
    docNitOriginal,
    lineasExentas: documento.lines.filter((l) => Number(l.EXENTO) > 0).length,
  };
}

module.exports = { previewFelXml };