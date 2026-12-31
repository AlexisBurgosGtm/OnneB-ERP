const PizZip = require('pizzip');

const PAGE_BREAK_XML = '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';

function extractBodyInner(documentXml) {
  const m = String(documentXml || '').match(/<w:body[^>]*>([\s\S]*)<\/w:body>/);
  if (!m) return '';
  return m[1].replace(/<w:sectPr[\s\S]*?<\/w:sectPr>/g, '').trim();
}

/**
 * Concatena varios .docx (mismo estilo base) con salto de página entre cada uno.
 * @param {Buffer[]} buffers
 * @returns {Buffer}
 */
function mergeDocxBuffers(buffers) {
  const list = (buffers || []).filter(Boolean);
  if (!list.length) {
    throw new Error('No hay documentos para unir');
  }
  if (list.length === 1) return list[0];

  const zip = new PizZip(list[0]);
  let docXml = zip.file('word/document.xml').asText();

  for (let i = 1; i < list.length; i++) {
    const otherXml = new PizZip(list[i]).file('word/document.xml').asText();
    const chunk = extractBodyInner(otherXml);
    if (!chunk) continue;
    const insertion = PAGE_BREAK_XML + chunk;
    const withSect = docXml.replace(/(<w:sectPr)/, `${insertion}$1`);
    if (withSect !== docXml) {
      docXml = withSect;
    } else {
      docXml = docXml.replace(/<\/w:body>/, `${insertion}</w:body>`);
    }
  }

  zip.file('word/document.xml', docXml);
  return zip.generate({ type: 'nodebuffer', compression: 'DEFLATE' });
}

module.exports = {
  mergeDocxBuffers,
  extractBodyInner,
};