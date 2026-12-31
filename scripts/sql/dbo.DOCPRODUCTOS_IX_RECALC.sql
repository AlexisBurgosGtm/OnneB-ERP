-- Índice de apoyo para «Actualización de inventario» (recálculo global de existencias).
-- Cubre la pasada DOCPRODUCTOS ⋈ DOCUMENTOS por (EMPNIT, CODDOC, CORRELATIVO) sin leer la tabla completa.
-- Medido en un cliente con ~2.9M líneas: preview de 81 s a 37 s con el código anterior; índice ≈ 218 MB.
-- Idempotente. OPCIONAL: el recálculo funciona igual sin él (solo más lento).
-- Ejecutar vía Actualizador BD (UPDATE_QUERIES) fuera de horario: en SQL Express la creación
-- bloquea escrituras en DOCPRODUCTOS mientras dura (decenas de segundos en tablas grandes).

IF OBJECT_ID('dbo.DOCPRODUCTOS', 'U') IS NOT NULL
  AND COL_LENGTH('dbo.DOCPRODUCTOS', 'TIPOPROD') IS NOT NULL
  AND COL_LENGTH('dbo.DOCPRODUCTOS', 'TIPOM') IS NOT NULL
  AND COL_LENGTH('dbo.DOCPRODUCTOS', 'ENTREGADOS_TOTALUNIDADES') IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM sys.indexes
    WHERE object_id = OBJECT_ID('dbo.DOCPRODUCTOS') AND name = 'IX_DOCPRODUCTOS_RECALC'
  )
BEGIN
  EXEC sp_executesql N'
    CREATE NONCLUSTERED INDEX IX_DOCPRODUCTOS_RECALC
      ON dbo.DOCPRODUCTOS (EMPNIT, CODDOC, CORRELATIVO)
      INCLUDE (CODPROD, TIPOM, TIPOPROD, TOTALUNIDADES, ENTREGADOS_TOTALUNIDADES);
  ';
END;
