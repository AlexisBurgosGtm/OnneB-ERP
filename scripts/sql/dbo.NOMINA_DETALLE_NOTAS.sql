-- Notas por línea de planilla (comentarios al trabajar nómina interna)
-- @UPDATER_CHUNK NOMINA_DETALLE_NOTAS

IF COL_LENGTH('dbo.NOMINA_DETALLE', 'NOTAS') IS NULL
  ALTER TABLE dbo.NOMINA_DETALLE ADD NOTAS VARCHAR(250) NULL;