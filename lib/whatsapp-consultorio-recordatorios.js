/**
 * Recordatorios WhatsApp de próxima cita (consultorio) — N días antes (configurable 1–30).
 */
const sql = require('mssql');
const { sendText } = require('./whatsapp-baileys');
const { normalizeTelefono } = require('./whatsapp-programacion');
const { tableHasColumn } = require('./consultorio-codemp');

const DEFAULT_MENSAJE =
  'Estimado/a {paciente}, le recordamos su cita el {fecha}. Gracias por preferirnos.';

const DDL = `
IF NOT EXISTS (SELECT 1 FROM sys.tables WHERE name = 'whatsapp_consultorio_config' AND schema_id = SCHEMA_ID('dbo'))
BEGIN
  CREATE TABLE dbo.whatsapp_consultorio_config (
    EMPNIT VARCHAR(20) NOT NULL PRIMARY KEY,
    RECORDATORIO_CITA_ACTIVO VARCHAR(2) NOT NULL CONSTRAINT DF_wa_cons_rec_activo DEFAULT ('NO'),
    RECORDATORIO_CITA_MENSAJE NVARCHAR(MAX) NULL,
    RECORDATORIO_CITA_HORA CHAR(5) NOT NULL CONSTRAINT DF_wa_cons_rec_hora DEFAULT ('08:00'),
    RECORDATORIO_CITA_DIAS INT NOT NULL CONSTRAINT DF_wa_cons_rec_dias DEFAULT (7),
    RECORDATORIO_CITA_ULTIMO_DIA DATE NULL
  );
END;
`.trim();

const DDL_DIAS = `
IF COL_LENGTH('dbo.whatsapp_consultorio_config', 'RECORDATORIO_CITA_DIAS') IS NULL
BEGIN
  ALTER TABLE dbo.whatsapp_consultorio_config
    ADD RECORDATORIO_CITA_DIAS INT NOT NULL CONSTRAINT DF_wa_cons_rec_dias DEFAULT (7);
END;
`.trim();

let schemaOk = false;

async function ensureSchema(pool) {
  if (schemaOk) return;
  await pool.request().query(DDL);
  await pool.request().query(DDL_DIAS);
  schemaOk = true;
}

function normalizeActivo(value) {
  const s = String(value ?? 'NO').trim().toUpperCase();
  return s === 'SI' ? 'SI' : 'NO';
}

function normalizeHora(value) {
  const s = String(value || '').trim();
  const m = s.match(/^(\d{1,2}):(\d{2})/);
  if (!m) return '08:00';
  return `${String(Number(m[1])).padStart(2, '0')}:${m[2]}`;
}

function normalizeDias(value) {
  const n = parseInt(value, 10);
  if (!Number.isFinite(n)) return 7;
  if (n < 1) return 1;
  if (n > 30) return 30;
  return n;
}

function formatFechaGt(iso) {
  const s = String(iso || '').slice(0, 10);
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return s;
  return `${m[3]}/${m[2]}/${m[1]}`;
}

function renderMensaje(template, ctx) {
  let t = String(template || DEFAULT_MENSAJE);
  const map = {
    paciente: ctx.paciente || '',
    fecha: ctx.fecha || '',
    doctor: ctx.doctor || '',
    clinica: ctx.clinica || '',
  };
  for (const [k, v] of Object.entries(map)) {
    t = t.replace(new RegExp(`\\{${k}\\}`, 'gi'), v);
  }
  return t.trim();
}

async function getConfig(pool, empnit) {
  await ensureSchema(pool);
  const result = await pool
    .request()
    .input('EMPNIT', sql.VarChar, empnit)
    .query(`
      SELECT RECORDATORIO_CITA_ACTIVO, RECORDATORIO_CITA_MENSAJE, RECORDATORIO_CITA_HORA,
        RECORDATORIO_CITA_DIAS, RECORDATORIO_CITA_ULTIMO_DIA
      FROM dbo.whatsapp_consultorio_config
      WHERE EMPNIT = @EMPNIT
    `);
  const row = result.recordset?.[0];
  if (!row) {
    return {
      RECORDATORIO_CITA_ACTIVO: 'NO',
      RECORDATORIO_CITA_MENSAJE: DEFAULT_MENSAJE,
      RECORDATORIO_CITA_HORA: '08:00',
      RECORDATORIO_CITA_DIAS: 7,
    };
  }
  return {
    RECORDATORIO_CITA_ACTIVO: normalizeActivo(row.RECORDATORIO_CITA_ACTIVO),
    RECORDATORIO_CITA_MENSAJE: row.RECORDATORIO_CITA_MENSAJE || DEFAULT_MENSAJE,
    RECORDATORIO_CITA_HORA: normalizeHora(row.RECORDATORIO_CITA_HORA),
    RECORDATORIO_CITA_DIAS: normalizeDias(row.RECORDATORIO_CITA_DIAS),
    RECORDATORIO_CITA_ULTIMO_DIA: row.RECORDATORIO_CITA_ULTIMO_DIA
      ? String(row.RECORDATORIO_CITA_ULTIMO_DIA).slice(0, 10)
      : null,
  };
}

async function saveConfig(pool, empnit, data) {
  await ensureSchema(pool);
  const activo = normalizeActivo(data.RECORDATORIO_CITA_ACTIVO ?? data.activo);
  const mensaje = String(data.RECORDATORIO_CITA_MENSAJE ?? data.mensaje ?? DEFAULT_MENSAJE).trim() || DEFAULT_MENSAJE;
  const hora = normalizeHora(data.RECORDATORIO_CITA_HORA ?? data.hora);
  const dias = normalizeDias(data.RECORDATORIO_CITA_DIAS ?? data.dias);
  await pool
    .request()
    .input('EMPNIT', sql.VarChar, empnit)
    .input('ACTIVO', sql.VarChar, activo)
    .input('MENSAJE', sql.NVarChar(sql.MAX), mensaje)
    .input('HORA', sql.Char(5), hora)
    .input('DIAS', sql.Int, dias)
    .query(`
      MERGE dbo.whatsapp_consultorio_config AS t
      USING (SELECT @EMPNIT AS EMPNIT) AS s ON t.EMPNIT = s.EMPNIT
      WHEN MATCHED THEN
        UPDATE SET
          RECORDATORIO_CITA_ACTIVO = @ACTIVO,
          RECORDATORIO_CITA_MENSAJE = @MENSAJE,
          RECORDATORIO_CITA_HORA = @HORA,
          RECORDATORIO_CITA_DIAS = @DIAS
      WHEN NOT MATCHED THEN
        INSERT (EMPNIT, RECORDATORIO_CITA_ACTIVO, RECORDATORIO_CITA_MENSAJE, RECORDATORIO_CITA_HORA, RECORDATORIO_CITA_DIAS)
        VALUES (@EMPNIT, @ACTIVO, @MENSAJE, @HORA, @DIAS);
    `);
  return getConfig(pool, empnit);
}

async function listEmpresasActivas(pool) {
  await ensureSchema(pool);
  const result = await pool.request().query(`
    SELECT EMPNIT, RECORDATORIO_CITA_HORA, RECORDATORIO_CITA_MENSAJE, RECORDATORIO_CITA_DIAS,
      RECORDATORIO_CITA_ULTIMO_DIA
    FROM dbo.whatsapp_consultorio_config
    WHERE RECORDATORIO_CITA_ACTIVO = 'SI'
  `);
  return result.recordset || [];
}

async function marcarUltimoDia(pool, empnit, ymd) {
  await pool
    .request()
    .input('EMPNIT', sql.VarChar, empnit)
    .input('DIA', sql.Date, new Date(`${ymd}T12:00:00`))
    .query(`
      UPDATE dbo.whatsapp_consultorio_config
      SET RECORDATORIO_CITA_ULTIMO_DIA = @DIA
      WHERE EMPNIT = @EMPNIT
    `);
}

async function runRecordatoriosCitas(pool, now) {
  const tieneProxima = await tableHasColumn(pool, 'CONSULTORIO_CONSULTAS', 'FECHA_PROXIMA_CITA');
  if (!tieneProxima) return { skipped: 'sin columna FECHA_PROXIMA_CITA' };

  const configs = await listEmpresasActivas(pool);
  if (!configs.length) return { enviados: 0 };

  let total = 0;
  for (const cfg of configs) {
    const horaCfg = normalizeHora(cfg.RECORDATORIO_CITA_HORA);
    if (now.hm < horaCfg) continue;
    const ultimo = cfg.RECORDATORIO_CITA_ULTIMO_DIA
      ? String(cfg.RECORDATORIO_CITA_ULTIMO_DIA).slice(0, 10)
      : null;
    if (ultimo === now.ymd) continue;

    const empnit = String(cfg.EMPNIT || '').trim();
    const diasAntes = normalizeDias(cfg.RECORDATORIO_CITA_DIAS);
    const tieneRecord = await tableHasColumn(pool, 'CONSULTORIO_CONSULTAS', 'RECORDATORIO_CITA_ENVIADO');
    const recFilter = tieneRecord
      ? `AND (c.RECORDATORIO_CITA_ENVIADO IS NULL OR UPPER(RTRIM(c.RECORDATORIO_CITA_ENVIADO)) <> 'SI')`
      : '';

    const result = await pool
      .request()
      .input('EMPNIT', sql.VarChar, empnit)
      .input('DIAS', sql.Int, diasAntes)
      .query(`
        SELECT
          c.CODCONSULTA,
          c.FECHA_PROXIMA_CITA,
          LTRIM(RTRIM(ISNULL(p.NOMBRE, ''))) AS PACIENTE,
          LTRIM(RTRIM(ISNULL(p.TELEFONOS, ''))) AS TELEFONOS,
          LTRIM(RTRIM(ISNULL(e.NOMEMPLEADO, ''))) AS MEDICO
        FROM dbo.CONSULTORIO_CONSULTAS c
        INNER JOIN dbo.CONSULTORIO_PACIENTES p
          ON p.EMPNIT = c.EMPNIT AND p.CODPACIENTE = c.CODPACIENTE
        LEFT JOIN dbo.Empleados e
          ON e.EMPNIT = c.EMPNIT AND e.CODEMPLEADO = c.CODEMPLEADO
        WHERE c.EMPNIT = @EMPNIT
          AND c.FECHA_PROXIMA_CITA IS NOT NULL
          AND CAST(c.FECHA_PROXIMA_CITA AS DATE) = DATEADD(DAY, @DIAS, CAST(GETDATE() AS DATE))
          AND LTRIM(RTRIM(ISNULL(p.TELEFONOS, ''))) <> ''
          ${recFilter}
      `);

    const rows = result.recordset || [];
    for (const row of rows) {
      const tel = normalizeTelefono(row.TELEFONOS);
      if (!tel) continue;
      const fechaLabel = formatFechaGt(row.FECHA_PROXIMA_CITA);
      const texto = renderMensaje(cfg.RECORDATORIO_CITA_MENSAJE, {
        paciente: row.PACIENTE || 'paciente',
        fecha: fechaLabel,
        doctor: row.MEDICO || '',
        clinica: empnit,
      });
      try {
        await sendText(tel, texto);
        total += 1;
        if (tieneRecord) {
          await pool
            .request()
            .input('EMPNIT', sql.VarChar, empnit)
            .input('CODCONSULTA', sql.Int, row.CODCONSULTA)
            .query(`
              UPDATE dbo.CONSULTORIO_CONSULTAS
              SET RECORDATORIO_CITA_ENVIADO = 'SI'
              WHERE EMPNIT = @EMPNIT AND CODCONSULTA = @CODCONSULTA
            `);
        }
        await new Promise((r) => setTimeout(r, 1200));
      } catch (err) {
        console.warn('[WhatsApp cita]', empnit, row.CODCONSULTA, err.message);
      }
    }
    await marcarUltimoDia(pool, empnit, now.ymd);
  }
  return { enviados: total };
}

module.exports = {
  DEFAULT_MENSAJE,
  ensureSchema,
  getConfig,
  saveConfig,
  runRecordatoriosCitas,
};