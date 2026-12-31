/**
 * Genera FORMATOS/PLANTILLA-RECETA.docx con todos los tags docxtemplater.
 * Ejecutar: node scripts/generate-plantilla-receta-docx.js
 */
const fs = require('fs');
const path = require('path');
const {
  Document,
  Packer,
  Paragraph,
  TextRun,
  HeadingLevel,
  Table,
  TableRow,
  TableCell,
  WidthType,
  BorderStyle,
} = require('docx');

const OUT_DIR = path.join(__dirname, '..', 'FORMATOS');
const OUT_FILE = path.join(OUT_DIR, 'PLANTILLA-RECETA.docx');

function p(text, opts = {}) {
  return new Paragraph({
    spacing: { after: 120 },
    children: [new TextRun({ text: String(text), ...opts })],
  });
}

function tagLine(label, tag) {
  return p(`${label}: {${tag}}`);
}

async function main() {
  if (!fs.existsSync(OUT_DIR)) fs.mkdirSync(OUT_DIR, { recursive: true });

  const doc = new Document({
    sections: [
      {
        properties: {
          page: {
            margin: { top: 720, right: 720, bottom: 720, left: 720 },
          },
        },
        children: [
          new Paragraph({
            heading: HeadingLevel.HEADING_1,
            children: [new TextRun('{TITULO}')],
          }),
          p('Plantilla sistema OnneB — edite el diseño y conserve los tags entre llaves {…}.'),
          p('Por médico: copie este archivo como {EMPNIT}-{CODEMPLEADO}.docx (ej. URIZAR01-1.docx).'),
          new Paragraph({ text: '', spacing: { after: 200 } }),

          new Paragraph({
            heading: HeadingLevel.HEADING_2,
            children: [new TextRun('Empresa (opcional)')],
          }),
          tagLine('Nombre empresa', 'EMPRESA_NOMBRE'),
          tagLine('NIT', 'EMPRESA_NIT'),
          tagLine('Dirección', 'EMPRESA_DIRECCION'),
          tagLine('Teléfono', 'EMPRESA_TELEFONO'),
          tagLine('EMPNIT', 'EMPNIT'),

          new Paragraph({
            heading: HeadingLevel.HEADING_2,
            children: [new TextRun('Consulta / documento')],
          }),
          tagLine('Fecha consulta', 'CONSULTA_FECHA'),
          tagLine('Hora', 'CONSULTA_HORA'),
          tagLine('Fecha y hora', 'CONSULTA_FECHA_HORA'),
          tagLine('Código consulta', 'CONSULTA_CODIGO'),
          tagLine('Documento receta', 'RECETA_DOCUMENTO'),
          tagLine('CODDOC receta', 'RECETA_CODDOC'),
          tagLine('Correlativo receta', 'RECETA_CORRELATIVO'),

          new Paragraph({
            heading: HeadingLevel.HEADING_2,
            children: [new TextRun('Paciente')],
          }),
          tagLine('Nombre', 'PACIENTE_NOMBRE'),
          tagLine('Teléfono', 'PACIENTE_TELEFONO'),
          tagLine('Dirección', 'PACIENTE_DIRECCION'),
          tagLine('Email', 'PACIENTE_EMAIL'),
          tagLine('Fecha nacimiento', 'PACIENTE_FECHA_NACIMIENTO'),
          tagLine('Edad (a la fecha de consulta)', 'PACIENTE_EDAD'),

          new Paragraph({
            heading: HeadingLevel.HEADING_2,
            children: [new TextRun('Diagnóstico e indicaciones')],
          }),
          tagLine('Impresión diagnóstica', 'IMPRESION_DIAGNOSTICA'),
          tagLine('Tratamiento / indicaciones adicionales', 'TRATAMIENTO'),
          tagLine('Alias indicaciones', 'INDICACIONES_ADICIONALES'),

          new Paragraph({
            heading: HeadingLevel.HEADING_2,
            children: [new TextRun('Prescripción (bucle)')],
          }),
          p('Lista de medicamentos:'),
          p(
            '{#MEDICAMENTOS}{NUM}. {DESCRIPCION} ({CODPROD}) — Cant: {CANTIDAD} {CODMEDIDA} — Dosis: {DOSIS} — {DURACION}{/MEDICAMENTOS}'
          ),
          p(
            'En Word puede usar una tabla: una sola fila de datos con {#MEDICAMENTOS} al inicio de la fila y {/MEDICAMENTOS} al final, y un tag por celda.'
          ),
          new Table({
            width: { size: 100, type: WidthType.PERCENTAGE },
            rows: [
              new TableRow({
                tableHeader: true,
                children: [
                  new TableCell({
                    children: [p('#', { bold: true })],
                    borders: cellBorders(),
                  }),
                  new TableCell({
                    children: [p('Medicamento', { bold: true })],
                    borders: cellBorders(),
                  }),
                  new TableCell({
                    children: [p('Cantidad', { bold: true })],
                    borders: cellBorders(),
                  }),
                  new TableCell({
                    children: [p('Medida', { bold: true })],
                    borders: cellBorders(),
                  }),
                  new TableCell({
                    children: [p('Dosis', { bold: true })],
                    borders: cellBorders(),
                  }),
                  new TableCell({
                    children: [p('Duración', { bold: true })],
                    borders: cellBorders(),
                  }),
                ],
              }),
              new TableRow({
                children: [
                  new TableCell({
                    children: [p('{#MEDICAMENTOS}{NUM}')],
                    borders: cellBorders(),
                  }),
                  new TableCell({
                    children: [p('{DESCRIPCION}')],
                    borders: cellBorders(),
                  }),
                  new TableCell({
                    children: [p('{CANTIDAD}')],
                    borders: cellBorders(),
                  }),
                  new TableCell({
                    children: [p('{CODMEDIDA}')],
                    borders: cellBorders(),
                  }),
                  new TableCell({
                    children: [p('{DOSIS}')],
                    borders: cellBorders(),
                  }),
                  new TableCell({
                    children: [p('{DURACION}{/MEDICAMENTOS}')],
                    borders: cellBorders(),
                  }),
                ],
              }),
            ],
          }),

          new Paragraph({ text: '', spacing: { before: 240, after: 120 } }),
          new Paragraph({
            heading: HeadingLevel.HEADING_2,
            children: [new TextRun('Médico / firma')],
          }),
          tagLine('Nombre médico', 'MEDICO_NOMBRE'),
          tagLine('Frase 1 (ej. colegiado)', 'MEDICO_FRASE1'),
          tagLine('Frase 2', 'MEDICO_FRASE2'),
          p('_________________________________'),
          p('Firma y sello del médico'),
        ],
      },
    ],
  });

  const buffer = await Packer.toBuffer(doc);
  fs.writeFileSync(OUT_FILE, buffer);
  console.log('Generado:', OUT_FILE);
}

function cellBorders() {
  const b = { style: BorderStyle.SINGLE, size: 1, color: 'CCCCCC' };
  return { top: b, bottom: b, left: b, right: b };
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});