-- Backfill de una sola vez de DOCPRODUCTOS.ENTREGADOS_* (inventario físico), todas las empresas.
-- Misma regla que lib/inventario-recalc.js (backfillEntregadosParaFisico):
--   * tipodocs SIN entrega parcial              → ENTREGADOS_* = TOTAL*
--   * tipodocs CON entrega y DOCUMENTOS.ENTREGADO = 1 → ENTREGADOS_* = TOTAL*
-- Tipodocs con entrega parcial = TIPODOC_ENTREGA_PARCIAL (lib/documentos-entregado.js):
--   'FAC', 'FPC', 'FEF', 'FEC', 'FES', 'FEL'  (mantener sincronizado).
-- Por lotes cortos (autocommit por lote) y con tope de tiempo (~45 s) para no exceder el timeout
-- del Actualizador BD. Si queda trabajo pendiente se puede volver a correr; y de todos modos el
-- recálculo de inventario completa lo que falte (también por lotes). Idempotente.

IF OBJECT_ID('dbo.DOCPRODUCTOS', 'U') IS NOT NULL
  AND OBJECT_ID('dbo.TIPODOCUMENTOS', 'U') IS NOT NULL
  AND COL_LENGTH('dbo.DOCPRODUCTOS', 'ENTREGADOS_TOTALUNIDADES') IS NOT NULL
  AND COL_LENGTH('dbo.DOCPRODUCTOS', 'ENTREGADOS_TOTALCOSTO') IS NOT NULL
  AND COL_LENGTH('dbo.DOCPRODUCTOS', 'ENTREGADOS_TOTALPRECIO') IS NOT NULL
BEGIN
  DECLARE @inicio DATETIME2 = SYSDATETIME();
  DECLARE @lote INT = 10000;
  DECLARE @n INT = 1;
  DECLARE @sql NVARCHAR(MAX);

  SET @sql = N'
    UPDATE TOP (@lote) l
    SET
      l.ENTREGADOS_TOTALUNIDADES = ISNULL(l.TOTALUNIDADES, 0),
      l.ENTREGADOS_TOTALCOSTO = ISNULL(l.TOTALCOSTO, 0),
      l.ENTREGADOS_TOTALPRECIO = ISNULL(l.TOTALPRECIO, 0)
    FROM dbo.DOCPRODUCTOS l
    INNER JOIN dbo.TIPODOCUMENTOS t
      ON t.EMPNIT = l.EMPNIT AND t.CODDOC = l.CODDOC
    WHERE UPPER(LTRIM(RTRIM(ISNULL(t.TIPODOC, l.CODDOC)))) NOT IN (''FAC'', ''FPC'', ''FEF'', ''FEC'', ''FES'', ''FEL'')
      AND (
        ISNULL(l.ENTREGADOS_TOTALUNIDADES, 0) <> ISNULL(l.TOTALUNIDADES, 0)
        OR ISNULL(l.ENTREGADOS_TOTALCOSTO, 0) <> ISNULL(l.TOTALCOSTO, 0)
        OR ISNULL(l.ENTREGADOS_TOTALPRECIO, 0) <> ISNULL(l.TOTALPRECIO, 0)
      );
    SET @n = @@ROWCOUNT;';

  WHILE @n > 0 AND DATEDIFF(SECOND, @inicio, SYSDATETIME()) < 45
  BEGIN
    EXEC sp_executesql @sql, N'@lote INT, @n INT OUTPUT', @lote = @lote, @n = @n OUTPUT;
    IF @n > 0 WAITFOR DELAY '00:00:00.050';
  END;

  IF COL_LENGTH('dbo.DOCUMENTOS', 'ENTREGADO') IS NOT NULL
  BEGIN
    SET @n = 1;
    SET @sql = N'
      UPDATE TOP (@lote) l
      SET
        l.ENTREGADOS_TOTALUNIDADES = ISNULL(l.TOTALUNIDADES, 0),
        l.ENTREGADOS_TOTALCOSTO = ISNULL(l.TOTALCOSTO, 0),
        l.ENTREGADOS_TOTALPRECIO = ISNULL(l.TOTALPRECIO, 0)
      FROM dbo.DOCPRODUCTOS l
      INNER JOIN dbo.DOCUMENTOS d
        ON d.EMPNIT = l.EMPNIT AND d.CODDOC = l.CODDOC AND d.CORRELATIVO = l.CORRELATIVO
      INNER JOIN dbo.TIPODOCUMENTOS t
        ON t.EMPNIT = l.EMPNIT AND t.CODDOC = l.CODDOC
      WHERE UPPER(LTRIM(RTRIM(ISNULL(t.TIPODOC, l.CODDOC)))) IN (''FAC'', ''FPC'', ''FEF'', ''FEC'', ''FES'', ''FEL'')
        AND ISNULL(TRY_CAST(d.ENTREGADO AS INT), 0) = 1
        AND (
          ISNULL(l.ENTREGADOS_TOTALUNIDADES, 0) <> ISNULL(l.TOTALUNIDADES, 0)
          OR ISNULL(l.ENTREGADOS_TOTALCOSTO, 0) <> ISNULL(l.TOTALCOSTO, 0)
          OR ISNULL(l.ENTREGADOS_TOTALPRECIO, 0) <> ISNULL(l.TOTALPRECIO, 0)
        );
      SET @n = @@ROWCOUNT;';

    WHILE @n > 0 AND DATEDIFF(SECOND, @inicio, SYSDATETIME()) < 45
    BEGIN
      EXEC sp_executesql @sql, N'@lote INT, @n INT OUTPUT', @lote = @lote, @n = @n OUTPUT;
      IF @n > 0 WAITFOR DELAY '00:00:00.050';
    END;
  END;
END;
