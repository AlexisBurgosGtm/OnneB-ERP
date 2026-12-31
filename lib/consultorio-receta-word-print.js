const fs = require('fs');
const path = require('path');
const Docxtemplater = require('docxtemplater');
const PizZip = require('pizzip');
const { convertDocxBufferToPdf } = require('./docx-to-pdf');
const { mergeDocxBuffers } = require('./docx-merge-buffers');
const { edadPacienteLabel, consultaFechaRefIso } = require('./consultorio-edad');
const {
  bundleFormatosRecetaDir,
  formatosRecetaSearchDirs,
  writableFormatosRecetaDir,
} = require('./app-paths');

/** @type {Map<string, { mtimeMs: number, binary: string }>} */
const templateBinaryCache = new Map();

/** Carpeta principal de plantillas (instalación; ver formatosRecetaSearchDirs). */
const FORMATOS_DIR = writableFormatosRecetaDir();

const PLANTILLA_SISTEMA = 'PLANTILLA-RECETA.docx';

/** Líneas de medicamentos por “hoja” al replicar la plantilla de una página. */
function recetaLineasPorPagina() {
  const n = parseInt(String(process.env.RECETA_LINEAS_POR_PAGINA || '10').trim(), 10);
  if (!Number.isFinite(n) || n < 1) return 10;
  return Math.min(n, 50);
}

function chunkMedicamentos(medicamentos, size) {
  const chunks = [];
  for (let i = 0; i < medicamentos.length; i += size) {
    chunks.push(medicamentos.slice(i, i + size));
  }
  return chunks.length ? chunks : [[]];
}

function withPageMeta(baseData, pageIndex, totalPages, medicamentosSlice, lineOffset) {
  const meds = medicamentosSlice.map((m, j) => ({
    ...m,
    NUM: String(lineOffset + j + 1),
  }));
  const multi = totalPages > 1;
  return {
    ...baseData,
    MEDICAMENTOS: meds,
    PAGINA_NUM: String(pageIndex + 1),
    PAGINA_TOTAL: String(totalPages),
    RECETA_PAGINA: multi ? `Pág. ${pageIndex + 1} de ${totalPages}` : '',
    ES_PRIMERA_PAGINA: pageIndex === 0,
    ES_ULTIMA_PAGINA: pageIndex === totalPages - 1,
    ES_CONTINUACION: pageIndex > 0,
  };
}

function textoFrase(value) {
  const s = String(value ?? '').trim();
  if (!s || s.toUpperCase() === 'SN') return '';
  return s;
}

function dosisFromLine(ln) {
  const v = String(ln?.NOSERIE ?? ln?.DOSIS ?? '').trim();
  return v && v.toUpperCase() !== 'SN' ? v : '—';
}

function duracionFromLine(ln) {
  const v = String(ln?.OBS ?? ln?.DURACION ?? '').trim();
  return v && v.toUpperCase() !== 'SN' ? v : '—';
}

function cantidadFromLine(ln) {
  const n = Number(ln?.CANTIDAD);
  if (!Number.isFinite(n) || n <= 0) return '—';
  if (Number.isInteger(n)) return String(n);
  const rounded = Math.round(n * 1000) / 1000;
  return String(rounded);
}

function formatFechaConsulta(consulta) {
  const raw = consulta?.FECHA;
  if (!raw) return '—';
  const s = String(raw).trim();
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[3]}/${m[2]}/${m[1]}`;
  return s.slice(0, 10);
}

/**
 * Orden de búsqueda: {EMPNIT}-{CODEMPLEADO}.docx → {EMPNIT}-DEFAULT.docx → PLANTILLA-RECETA.docx
 */
function resolveRecetaTemplatePath(empnit, codempleado) {
  const emp = String(empnit || '').trim();
  if (!emp) return null;
  const cod = parseInt(String(codempleado || '').trim(), 10);
  const candidates = [];
  if (Number.isFinite(cod) && cod > 0) {
    candidates.push(`${emp}-${cod}.docx`);
  }
  candidates.push(`${emp}-DEFAULT.docx`, PLANTILLA_SISTEMA);
  for (const dir of formatosRecetaSearchDirs()) {
    for (const name of candidates) {
      const full = path.join(dir, name);
      if (fs.existsSync(full)) return full;
    }
  }
  return null;
}

function buildDocxTemplateData({ consulta, paciente, receta, medico, empresa, empnit }) {
  const lines = receta?.lines || [];
  const medicamentos = lines.map((ln, i) => ({
    NUM: String(i + 1),
    CODPROD: String(ln.CODPROD || '').trim(),
    DESCRIPCION: String(ln.DESPROD || ln.CODPROD || '').trim(),
    CODMEDIDA: String(ln.CODMEDIDA || '').trim(),
    CANTIDAD: cantidadFromLine(ln),
    DOSIS: dosisFromLine(ln),
    DURACION: duracionFromLine(ln),
  }));

  const recetaDoc =
    receta?.CODDOC != null && receta?.CORRELATIVO != null
      ? `${receta.CODDOC} #${receta.CORRELATIVO}`
      : '';

  const fechaConsulta = formatFechaConsulta(consulta);
  const hora = String(consulta?.HORA || '').trim();
  const refIso = consultaFechaRefIso(consulta);
  const pacienteEdad = edadPacienteLabel(paciente?.FECHA_NACIMIENTO, refIso);

  return {
    TITULO: 'Receta médica',
    EMPNIT: String(empnit || '').trim(),
    EMPRESA_NOMBRE: textoFrase(empresa?.NOMBRE || empresa?.EMPNOMBRE || empresa?.EMPRAZONSOCIAL),
    EMPRESA_DIRECCION: textoFrase(empresa?.DIRECCION || empresa?.EMPDIRECCION),
    EMPRESA_TELEFONO: textoFrase(empresa?.TELEFONO || empresa?.EMPTELEFONO),
    EMPRESA_NIT: textoFrase(empresa?.NIT || empresa?.EMPNIT),
    CONSULTA_FECHA: fechaConsulta,
    CONSULTA_HORA: hora,
    CONSULTA_FECHA_HORA: hora ? `${fechaConsulta} · ${hora}` : fechaConsulta,
    CONSULTA_CODIGO: consulta?.CODCONSULTA != null ? String(consulta.CODCONSULTA) : '',
    PACIENTE_NOMBRE: textoFrase(paciente?.NOMBRE || consulta?.PACIENTE) || '—',
    PACIENTE_TELEFONO: textoFrase(paciente?.TELEFONOS),
    PACIENTE_DIRECCION: textoFrase(paciente?.DIRECCION),
    PACIENTE_EMAIL: textoFrase(paciente?.EMAIL),
    PACIENTE_FECHA_NACIMIENTO: textoFrase(paciente?.FECHA_NACIMIENTO),
    PACIENTE_EDAD: pacienteEdad,
    RECETA_DOCUMENTO: recetaDoc,
    RECETA_CODDOC: receta?.CODDOC != null ? String(receta.CODDOC) : '',
    RECETA_CORRELATIVO: receta?.CORRELATIVO != null ? String(receta.CORRELATIVO) : '',
    IMPRESION_DIAGNOSTICA: textoFrase(consulta?.IMPRESION_DIAGNOSTICA),
    TRATAMIENTO: textoFrase(consulta?.TRATAMIENTO),
    INDICACIONES_ADICIONALES: textoFrase(consulta?.TRATAMIENTO),
    MEDICO_NOMBRE: textoFrase(medico?.NOMEMPLEADO),
    MEDICO_FRASE1: textoFrase(medico?.FRASE1),
    MEDICO_FRASE2: textoFrase(medico?.FRASE2),
    MEDICAMENTOS: medicamentos,
    TIENE_DIAGNOSTICO: Boolean(textoFrase(consulta?.IMPRESION_DIAGNOSTICA)),
    TIENE_TRATAMIENTO: Boolean(textoFrase(consulta?.TRATAMIENTO)),
    TIENE_MEDICO: Boolean(textoFrase(medico?.NOMEMPLEADO)),
  };
}

function readTemplateBinary(templatePath) {
  const stat = fs.statSync(templatePath);
  const cached = templateBinaryCache.get(templatePath);
  if (cached && cached.mtimeMs === stat.mtimeMs) return cached.binary;
  const binary = fs.readFileSync(templatePath, 'binary');
  templateBinaryCache.set(templatePath, { mtimeMs: stat.mtimeMs, binary });
  return binary;
}

function fillDocxTemplate(templatePath, data) {
  const content = readTemplateBinary(templatePath);
  const zip = new PizZip(content);
  const doc = new Docxtemplater(zip, {
    paragraphLoop: true,
    linebreaks: true,
    nullGetter: () => '',
  });
  doc.render(data);
  return doc.getZip().generate({ type: 'nodebuffer', compression: 'DEFLATE' });
}

/**
 * @returns {Promise<{ pdf: Buffer, templateUsed: string, templateFile: string }>}
 */
async function renderRecetaPdfFromWord(bundle, empnit, codempleado) {
  const templatePath = resolveRecetaTemplatePath(empnit, codempleado);
  if (!templatePath) {
    const err = new Error(
      `No hay plantilla Word en FORMATOS/. Coloque ${empnit}-${codempleado || 'N'}.docx o ${PLANTILLA_SISTEMA}`
    );
    err.code = 'TEMPLATE_MISSING';
    throw err;
  }
  const baseData = buildDocxTemplateData({ ...bundle, empnit });
  const lineasPorPagina = recetaLineasPorPagina();
  const chunks = chunkMedicamentos(baseData.MEDICAMENTOS, lineasPorPagina);
  const totalPages = chunks.length;
  const docxPages = chunks.map((slice, pageIndex) => {
    const pageData = withPageMeta(
      baseData,
      pageIndex,
      totalPages,
      slice,
      pageIndex * lineasPorPagina
    );
    return fillDocxTemplate(templatePath, pageData);
  });
  const docxBuffer = mergeDocxBuffers(docxPages);
  const pdf = await convertDocxBufferToPdf(docxBuffer);
  return {
    pdf,
    templateUsed: path.basename(templatePath),
    templateFile: templatePath,
  };
}

module.exports = {
  FORMATOS_DIR,
  bundleFormatosRecetaDir,
  formatosRecetaSearchDirs,
  PLANTILLA_SISTEMA,
  resolveRecetaTemplatePath,
  buildDocxTemplateData,
  fillDocxTemplate,
  renderRecetaPdfFromWord,
  recetaLineasPorPagina,
  textoFrase,
};