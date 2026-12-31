-- Códigos de empleados jefes (médicos u otros), lista separada por comas
-- @UPDATER_CHUNK EMPLEADOS_JEFES
/* MODULO:RH:EMPLEADOS_JEFES */
IF COL_LENGTH('dbo.Empleados', 'JEFES') IS NULL
  ALTER TABLE dbo.Empleados ADD JEFES NVARCHAR(MAX) NULL;