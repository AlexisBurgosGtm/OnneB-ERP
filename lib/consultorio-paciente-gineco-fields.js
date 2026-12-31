/** Campos CONSULTORIO_PACIENTES — pestaña Ginecología (catálogo + UI). */

const PACIENTE_GINECO_TEXT = [
  'ANT_MEDICOS',
  'ANT_QUIRURGICOS',
  'ANT_TRAUMATICOS',
  'ANT_ALERGICOS',
  'ANT_VICIOS_MANIAS',
  'MENARQUIA',
  'CICLOS',
  'METODOS_PF',
  'INICIO_VIDA_SEXUAL',
  'USG_INFORME',
  'PAP_RESULTADO',
  'COLPO_RESULTADO',
  'VPH_DOSIS',
  'HEPB_DOSIS',
  'TD_DOSIS',
  'TDA_DOSIS',
  'VACUNAS_OTRAS',
];

const PACIENTE_GINECO_INT = [
  'NUM_PAREJAS_SEXUALES',
  'GESTAS',
  'PARTOS',
  'CESAREAS',
  'HIJOS_VIVOS',
  'HIJOS_MUERTOS',
  'ABORTOS',
  'LEGRADOS',
];

const PACIENTE_GINECO_DATE = [
  'USG_FECHA',
  'PAP_FECHA',
  'COLPO_FECHA',
  'VPH_FECHA',
  'HEPB_FECHA',
  'TD_FECHA',
  'TDA_FECHA',
];

const PACIENTE_GINECO_ALL = [...PACIENTE_GINECO_TEXT, ...PACIENTE_GINECO_INT, ...PACIENTE_GINECO_DATE];

function catalogFieldDefs() {
  const text = PACIENTE_GINECO_TEXT.map((name) => ({
    name,
    type: name.endsWith('_INFORME') || name.startsWith('ANT_') || name === 'VACUNAS_OTRAS' ? 'varcharmax' : 'varchar',
  }));
  const ints = PACIENTE_GINECO_INT.map((name) => ({ name, type: 'int' }));
  const dates = PACIENTE_GINECO_DATE.map((name) => ({ name, type: 'date' }));
  return [...text, ...ints, ...dates];
}

function normalizeGinecoInts(data) {
  for (const key of PACIENTE_GINECO_INT) {
    if (data[key] === '' || data[key] === undefined) data[key] = null;
    else if (data[key] != null) {
      const n = parseInt(data[key], 10);
      data[key] = Number.isFinite(n) ? n : null;
    }
  }
}

module.exports = {
  PACIENTE_GINECO_TEXT,
  PACIENTE_GINECO_INT,
  PACIENTE_GINECO_DATE,
  PACIENTE_GINECO_ALL,
  catalogFieldDefs,
  normalizeGinecoInts,
};