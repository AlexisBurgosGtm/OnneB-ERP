const express = require('express');
const multer = require('multer');
const { createCatalogoRouter } = require('./lib/catalogo-empresa');
const {
  catalogFieldDefs,
  PACIENTE_GINECO_ALL,
  normalizeGinecoInts,
} = require('../lib/consultorio-paciente-gineco-fields');
const {
  handleListPacienteDocumentos,
  handleUploadPacienteDocumento,
  handleDownloadPacienteDocumento,
  handleDeletePacienteDocumento,
} = require('../lib/consultorio-paciente-documentos-handlers');
const { MAX_BYTES } = require('../lib/consultorio-paciente-documentos');
const {
  parseCodempleadoFromReq,
  parseCodempleadoMedicoContext,
  pacientesTieneCodempCol,
} = require('../lib/consultorio-codemp');

const SINO_FIELDS = [
  'HIPERTENSION',
  'HIPOTENSION',
  'DIABETES',
  'INSUFICIENCIA_RENAL',
  'CARDIOPATIAS',
  'TAQUICARDIAS',
  'HIGADOGRASO',
  'HISTERECTOMIA',
  'COLESISTECTOMIA',
  'ALERGIAS',
  'APENDICITIS',
  'ENFERMEDAD_HEREDOFAM',
  'TRAUMATISMOS',
  'PROTESIS',
];

function normalizeSino(value) {
  return String(value ?? 'NO').trim().toUpperCase() === 'SI' ? 'SI' : 'NO';
}

function applySinoDefaults(data) {
  for (const key of SINO_FIELDS) {
    data[key] = normalizeSino(data[key]);
  }
}

function applyPacienteDefaults(data) {
  applySinoDefaults(data);
  normalizeGinecoInts(data);
}

const GINECO_FIELDS = catalogFieldDefs();
const PACIENTE_BASE_FIELDS = [
  'NOMBRE',
  'DIRECCION',
  'TELEFONOS',
  'EMAIL',
  'FECHA_NACIMIENTO',
  'NOTAS',
  ...SINO_FIELDS,
  ...PACIENTE_GINECO_ALL,
];

const pacientesRouter = createCatalogoRouter({
  logName: 'consultorio/pacientes',
  entityLabel: 'Paciente',
  table: 'CONSULTORIO_PACIENTES',
  orderBy: 'NOMBRE',
  idColumn: 'CODPACIENTE',
  idType: 'int',
  idRouteParam: 'codpaciente',
  autoId: true,
  listColumns: [
    'CODPACIENTE',
    'NOMBRE',
    'DIRECCION',
    'TELEFONOS',
    'EMAIL',
    'FECHA_NACIMIENTO',
    'NOTAS',
    ...SINO_FIELDS,
    ...PACIENTE_GINECO_ALL,
  ],
  fields: [
    { name: 'NOMBRE', type: 'varchar', required: true },
    { name: 'DIRECCION', type: 'varchar' },
    { name: 'TELEFONOS', type: 'varchar' },
    { name: 'EMAIL', type: 'varchar' },
    { name: 'FECHA_NACIMIENTO', type: 'date' },
    { name: 'NOTAS', type: 'varcharmax' },
    ...SINO_FIELDS.map((name) => ({ name, type: 'varchar' })),
    ...GINECO_FIELDS,
    { name: 'CODEMP', type: 'int' },
  ],
  insertFields: [...PACIENTE_BASE_FIELDS, 'CODEMP'],
  updateFields: PACIENTE_BASE_FIELDS,
  buildListFilter: async (req, pool) => {
    const tiene = await pacientesTieneCodempCol(pool);
    if (!tiene) return null;
    const cod = parseCodempleadoFromReq(req);
    if (!Number.isFinite(cod) || cod <= 0) {
      return { sql: 'AND 1=0', bind: () => {} };
    }
    return {
      sql: 'AND CODEMP = @CODEMP',
      bind: (request, sql) => request.input('CODEMP', sql.Int, cod),
    };
  },
  validateInsert: async (pool, _empnit, data, req) => {
    applyPacienteDefaults(data);
    const tiene = await pacientesTieneCodempCol(pool);
    if (!tiene) {
      return 'Ejecute Actualizador BD (2026 / P): script CONSULTORIO_PACIENTES_CODEMP';
    }
    let cod = parseCodempleadoMedicoContext(req);
    if (!Number.isFinite(cod) || cod <= 0) {
      const hdr = parseInt(String(req.headers['x-medico-codempleado'] || '').trim(), 10);
      if (Number.isFinite(hdr) && hdr > 0) cod = hdr;
    }
    if (!Number.isFinite(cod) || cod <= 0) {
      return 'codempleado del médico requerido (selector de turnos)';
    }
    data.CODEMP = cod;
    return null;
  },
  validateUpdate: async (_pool, _empnit, data) => {
    applyPacienteDefaults(data);
    return null;
  },
});

const uploadDoc = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_BYTES },
});

const {
  handleListConsultas,
  handleCreateConsulta,
  handleUpdateConsulta,
  handleDeleteConsulta,
  handleBuscarPacientes,
  handleHistorialPaciente,
  handleGetConsultaDetalle,
  handleImprimirRecetaPdf,
  handleGetConsultaReceta,
  handleRecetaProductos,
  handleGetPaciente,
} = require('../lib/consultorio-consultas-handlers');
const {
  handleIaDisponible,
  handleDiagnosticoReferencia,
  handleSaveDiagnosticoIaRef,
} = require('../lib/consultorio-diagnostico-ia');
const {
  handleListPacienteLesiones,
  handleAnalizarPacienteLesionIa,
  handleReanalizarPacienteLesionIa,
  handleCreatePacienteLesion,
  handleDeletePacienteLesion,
  handleImprimirPacienteLesion,
} = require('../lib/consultorio-lesiones-handlers');
const { handleMedicoDashboard } = require('../lib/consultorio-medico-dashboard');

const router = express.Router();
router.get('/dashboard/medico', handleMedicoDashboard);
router.get('/ia-disponible', handleIaDisponible);
router.post('/diagnostico-ia', handleDiagnosticoReferencia);
router.put('/consultas/:codconsulta/diagnostico-ia-ref', handleSaveDiagnosticoIaRef);
router.get('/consultas/historial-paciente', handleHistorialPaciente);
router.get('/consultas/:codconsulta/detalle', handleGetConsultaDetalle);
router.get('/pacientes/:codpaciente/lesiones', handleListPacienteLesiones);
router.get('/pacientes/:codpaciente/lesiones/:codlesion/imprimir', handleImprimirPacienteLesion);
router.delete('/pacientes/:codpaciente/lesiones/:codlesion', handleDeletePacienteLesion);
router.post('/pacientes/:codpaciente/lesiones/:codlesion/analizar-ia', handleReanalizarPacienteLesionIa);
router.post('/pacientes/:codpaciente/lesiones/analizar-ia', (req, res, next) => {
  uploadDoc.single('archivo')(req, res, (err) => {
    if (err) return res.status(400).json({ error: err.message || 'Error al subir imagen' });
    next();
  });
}, handleAnalizarPacienteLesionIa);
router.post('/pacientes/:codpaciente/lesiones', (req, res, next) => {
  uploadDoc.single('archivo')(req, res, (err) => {
    if (err) return res.status(400).json({ error: err.message || 'Error al subir imagen' });
    next();
  });
}, handleCreatePacienteLesion);
router.get('/consultas/:codconsulta/receta/imprimir-pdf', handleImprimirRecetaPdf);
router.get('/consultas/:codconsulta/receta', handleGetConsultaReceta);
router.get('/consultas', handleListConsultas);
router.post('/consultas', handleCreateConsulta);
router.put('/consultas/:codconsulta', handleUpdateConsulta);
router.delete('/consultas/:codconsulta', handleDeleteConsulta);
router.get('/recetas/productos', handleRecetaProductos);
router.get('/pacientes/buscar', handleBuscarPacientes);
router.get('/pacientes/:codpaciente', handleGetPaciente);
router.get('/pacientes/:codpaciente/documentos', handleListPacienteDocumentos);
router.post('/pacientes/:codpaciente/documentos', (req, res, next) => {
  uploadDoc.single('archivo')(req, res, (err) => {
    if (err) return res.status(400).json({ error: err.message || 'Error al subir archivo' });
    next();
  });
}, handleUploadPacienteDocumento);
router.get('/pacientes/:codpaciente/documentos/:coddocumento/archivo', handleDownloadPacienteDocumento);
router.delete('/pacientes/:codpaciente/documentos/:coddocumento', handleDeletePacienteDocumento);
router.use('/pacientes', pacientesRouter);

const {
  handleListMedicos,
  handleListTurnos,
  handleCreateTurno,
  handleUpdateTurnoEstado,
  handleDeleteTurno,
} = require('../lib/consultorio-turnos-handlers');

router.get('/medicos', handleListMedicos);
router.get('/turnos', handleListTurnos);
router.post('/turnos', handleCreateTurno);
router.patch('/turnos/:codturno', handleUpdateTurnoEstado);
router.delete('/turnos/:codturno', handleDeleteTurno);

module.exports = router;