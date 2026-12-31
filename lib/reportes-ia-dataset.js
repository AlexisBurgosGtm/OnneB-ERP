/**
 * Paquetes de datos ERP para análisis con IA (ventas, créditos, inventario).
 */
const {
  SQL_TIPODOC_REPORTE_IN,
  SQL_TIPODOC_VENTA_IN,
  SQL_DOC_IMPORTE_REPORTE,
  SQL_SIGNO_LINEA_IMPORTE,
} = require('./reportes-ventas-neto');
const { STATUS_ANULADO, SQL_TIPODOC_REPORTES_SI } = require('./documento-status');
const {
  SQL_TIPODOC_CUENTAS_COBRAR_IN,
  SQL_DOC_SALDO_PENDIENTE_POSITIVO,
} = require('./cuentas-docs');
const { SQL_TIPODOC_CUENTAS_PAGAR_IN } = require('./cuentas-pagar-docs');

function roundMoney(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function isoDate(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function weekdayLabelEs(date) {
  const labels = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
  return labels[date.getDay()] || 'día';
}

const MESES_ES = [
  'enero',
  'febrero',
  'marzo',
  'abril',
  'mayo',
  'junio',
  'julio',
  'agosto',
  'septiembre',
  'octubre',
  'noviembre',
  'diciembre',
];

function lastDayOfMonth(anio, mes) {
  return new Date(anio, mes, 0).getDate();
}

function normalizePeriodo(anioIn, mesIn) {
  const now = new Date();
  let anio = Number(anioIn);
  let mes = Number(mesIn);
  if (!Number.isFinite(anio) || anio < 1990 || anio > 2100) anio = now.getFullYear();
  if (!Number.isFinite(mes) || mes < 1 || mes > 12) mes = now.getMonth() + 1;
  return { anio, mes };
}

/** Contexto comercial / clima Guatemala (superficial, para la IA). */
function estacionMesGuatemala(mes) {
  const m = Number(mes) || 1;
  if (m === 12 || m <= 2) {
    return {
      etiqueta: 'fin de año e inicio (época seca)',
      notas: 'Navidad, fin de año, inicio escolar en enero; clima seco, noches frescas en altiplano.',
    };
  }
  if (m <= 5) {
    return {
      etiqueta: 'época seca / pre-lluvias',
      notas: 'Semana Santa, vacaciones escolares; demanda variable en Semana Santa.',
    };
  }
  if (m <= 8) {
    return {
      etiqueta: 'temporada de lluvias',
      notas: 'Mayo–octubre lluvias; verano húmedo, tráfico y visitas a tienda pueden variar.',
    };
  }
  return {
    etiqueta: 'post-lluvias / cierre de año escolar',
    notas: 'Septiembre–noviembre: retorno a rutina, preparación fin de año.',
  };
}

function buildCalendarioEstacional12() {
  return MESES_ES.map((nombre, i) => {
    const mes = i + 1;
    const est = estacionMesGuatemala(mes);
    return { mes, nombre, estacion: est.etiqueta, notas: est.notas };
  });
}

async function buildDatasetDia(pool, sql, empnit, fechaIso = isoDate()) {
  const refDate = new Date(`${fechaIso}T12:00:00`);
  const diaSemana = weekdayLabelEs(refDate);

  const base = pool.request().input('EMPNIT', sql.VarChar, empnit).input('FECHA', sql.Date, fechaIso);

  const [hoy, histDias, topProd, topCli, cxcTop, cxpTop] = await Promise.all([
    base.query(`
      SELECT
        ISNULL(SUM(${SQL_DOC_IMPORTE_REPORTE}), 0) AS importe,
        ISNULL(SUM(CASE WHEN UPPER(LTRIM(RTRIM(ISNULL(d.CONCRE, 'CON')))) = 'CRE' THEN ${SQL_DOC_IMPORTE_REPORTE} ELSE 0 END), 0) AS credito,
        ISNULL(SUM(CASE WHEN UPPER(LTRIM(RTRIM(ISNULL(d.CONCRE, 'CON')))) <> 'CRE' THEN ${SQL_DOC_IMPORTE_REPORTE} ELSE 0 END), 0) AS contado,
        COUNT(*) AS documentos
      FROM dbo.DOCUMENTOS d
      INNER JOIN dbo.TIPODOCUMENTOS t ON t.EMPNIT = d.EMPNIT AND t.CODDOC = d.CODDOC
      WHERE d.EMPNIT = @EMPNIT
        AND CAST(d.FECHA AS DATE) = @FECHA
        AND ISNULL(d.STATUS, '') <> '${STATUS_ANULADO}'
        AND t.TIPODOC IN (${SQL_TIPODOC_REPORTE_IN})
        AND ${SQL_TIPODOC_REPORTES_SI}
    `),
    base.query(`
      SELECT CAST(d.FECHA AS DATE) AS fecha,
        ISNULL(SUM(${SQL_DOC_IMPORTE_REPORTE}), 0) AS importe,
        COUNT(*) AS docs
      FROM dbo.DOCUMENTOS d
      INNER JOIN dbo.TIPODOCUMENTOS t ON t.EMPNIT = d.EMPNIT AND t.CODDOC = d.CODDOC
      WHERE d.EMPNIT = @EMPNIT
        AND CAST(d.FECHA AS DATE) < @FECHA
        AND DATEPART(WEEKDAY, d.FECHA) = DATEPART(WEEKDAY, @FECHA)
        AND CAST(d.FECHA AS DATE) >= DATEADD(WEEK, -16, @FECHA)
        AND ISNULL(d.STATUS, '') <> '${STATUS_ANULADO}'
        AND t.TIPODOC IN (${SQL_TIPODOC_REPORTE_IN})
        AND ${SQL_TIPODOC_REPORTES_SI}
      GROUP BY CAST(d.FECHA AS DATE)
      ORDER BY fecha DESC
    `),
    base.query(`
      SELECT TOP 12
        LTRIM(RTRIM(dp.CODPROD)) AS codprod,
        LTRIM(RTRIM(ISNULL(dp.DESPROD, ''))) AS desprod,
        ISNULL(SUM(${SQL_SIGNO_LINEA_IMPORTE}), 0) AS importe,
        ISNULL(SUM(ABS(dp.TOTALUNIDADES)), 0) AS unidades
      FROM dbo.DOCPRODUCTOS dp
      INNER JOIN dbo.DOCUMENTOS d ON dp.EMPNIT = d.EMPNIT AND dp.CODDOC = d.CODDOC AND dp.CORRELATIVO = d.CORRELATIVO
      INNER JOIN dbo.TIPODOCUMENTOS t ON t.EMPNIT = d.EMPNIT AND t.CODDOC = d.CODDOC
      WHERE d.EMPNIT = @EMPNIT AND CAST(d.FECHA AS DATE) = @FECHA
        AND ISNULL(d.STATUS, '') <> '${STATUS_ANULADO}'
        AND t.TIPODOC IN (${SQL_TIPODOC_VENTA_IN})
        AND ${SQL_TIPODOC_REPORTES_SI}
      GROUP BY LTRIM(RTRIM(dp.CODPROD)), LTRIM(RTRIM(ISNULL(dp.DESPROD, '')))
      HAVING ISNULL(SUM(${SQL_SIGNO_LINEA_IMPORTE}), 0) > 0
      ORDER BY importe DESC
    `),
    base.query(`
      SELECT TOP 12
        LTRIM(RTRIM(ISNULL(d.DOC_NOMCLIE, ''))) AS cliente,
        LTRIM(RTRIM(ISNULL(d.DOC_NIT, ''))) AS nit,
        ISNULL(SUM(${SQL_DOC_IMPORTE_REPORTE}), 0) AS importe
      FROM dbo.DOCUMENTOS d
      INNER JOIN dbo.TIPODOCUMENTOS t ON t.EMPNIT = d.EMPNIT AND t.CODDOC = d.CODDOC
      WHERE d.EMPNIT = @EMPNIT AND CAST(d.FECHA AS DATE) = @FECHA
        AND ISNULL(d.STATUS, '') <> '${STATUS_ANULADO}'
        AND t.TIPODOC IN (${SQL_TIPODOC_VENTA_IN})
        AND ${SQL_TIPODOC_REPORTES_SI}
      GROUP BY LTRIM(RTRIM(ISNULL(d.DOC_NOMCLIE, ''))), LTRIM(RTRIM(ISNULL(d.DOC_NIT, '')))
      HAVING LTRIM(RTRIM(ISNULL(d.DOC_NOMCLIE, ''))) <> ''
      ORDER BY importe DESC
    `),
    pool
      .request()
      .input('EMPNIT', sql.VarChar, empnit)
      .query(`
        SELECT TOP 15
          LTRIM(RTRIM(ISNULL(d.DOC_NOMCLIE, ''))) AS nombre,
          LTRIM(RTRIM(ISNULL(d.DOC_NIT, ''))) AS nit,
          ISNULL(SUM(ISNULL(d.DOC_SALDO, 0)), 0) AS saldo,
          MAX(DATEDIFF(day, CAST(d.FECHA AS date), CAST(GETDATE() AS date))) AS dias_antiguo
        FROM dbo.DOCUMENTOS d
        INNER JOIN dbo.TIPODOCUMENTOS t ON t.EMPNIT = d.EMPNIT AND t.CODDOC = d.CODDOC
        WHERE d.EMPNIT = @EMPNIT
          AND ISNULL(d.CONCRE, 'CON') = 'CRE'
          AND t.TIPODOC IN (${SQL_TIPODOC_CUENTAS_COBRAR_IN})
          AND d.STATUS = 'O'
          AND ${SQL_TIPODOC_REPORTES_SI}
          AND ${SQL_DOC_SALDO_PENDIENTE_POSITIVO}
        GROUP BY LTRIM(RTRIM(ISNULL(d.DOC_NOMCLIE, ''))), LTRIM(RTRIM(ISNULL(d.DOC_NIT, '')))
        HAVING ISNULL(SUM(ISNULL(d.DOC_SALDO, 0)), 0) > 0
        ORDER BY saldo DESC
      `),
    pool
      .request()
      .input('EMPNIT', sql.VarChar, empnit)
      .query(`
        SELECT TOP 12
          LTRIM(RTRIM(ISNULL(d.DOC_NOMCLIE, ''))) AS proveedor,
          LTRIM(RTRIM(ISNULL(d.DOC_NIT, ''))) AS nit,
          ISNULL(SUM(ISNULL(d.DOC_SALDO, 0)), 0) AS saldo,
          MAX(DATEDIFF(day, CAST(d.FECHA AS date), CAST(GETDATE() AS date))) AS dias_antiguo
        FROM dbo.DOCUMENTOS d
        INNER JOIN dbo.TIPODOCUMENTOS t ON t.EMPNIT = d.EMPNIT AND t.CODDOC = d.CODDOC
        WHERE d.EMPNIT = @EMPNIT
          AND ISNULL(d.CONCRE, 'CON') = 'CRE'
          AND t.TIPODOC IN (${SQL_TIPODOC_CUENTAS_PAGAR_IN})
          AND d.STATUS = 'O'
          AND ${SQL_TIPODOC_REPORTES_SI}
          AND ${SQL_DOC_SALDO_PENDIENTE_POSITIVO}
        GROUP BY LTRIM(RTRIM(ISNULL(d.DOC_NOMCLIE, ''))), LTRIM(RTRIM(ISNULL(d.DOC_NIT, '')))
        ORDER BY saldo DESC
      `),
  ]);

  const h = hoy.recordset[0] || {};
  const hist = histDias.recordset || [];
  const histImportes = hist.map((r) => Number(r.importe) || 0);
  const promHist =
    histImportes.length > 0 ? histImportes.reduce((a, b) => a + b, 0) / histImportes.length : 0;
  const importeHoy = roundMoney(h.importe);

  return {
    tipo: 'analisis_dia',
    empresa: empnit,
    fecha: fechaIso,
    diaSemana,
    ventasHoy: {
      importe: importeHoy,
      contado: roundMoney(h.contado),
      credito: roundMoney(h.credito),
      documentos: Number(h.documentos) || 0,
    },
    benchmarkMismoDiaSemana: {
      muestras: hist.length,
      ventaPromedio: roundMoney(promHist),
      variacionPct:
        promHist > 0 ? roundMoney(((importeHoy - promHist) / Math.abs(promHist)) * 100) : null,
      ultimasFechas: hist.slice(0, 8).map((r) => ({
        fecha: r.fecha,
        importe: roundMoney(r.importe),
        docs: Number(r.docs) || 0,
      })),
    },
    productosTopHoy: (topProd.recordset || []).map((r) => ({
      codprod: r.codprod,
      desprod: r.desprod,
      importe: roundMoney(r.importe),
      unidades: roundMoney(r.unidades),
    })),
    clientesTopHoy: (topCli.recordset || []).map((r) => ({
      cliente: r.cliente,
      nit: r.nit,
      importe: roundMoney(r.importe),
    })),
    cxcPendienteTop: (cxcTop.recordset || []).map((r) => ({
      nombre: r.nombre,
      nit: r.nit,
      saldo: roundMoney(r.saldo),
      diasAntiguo: Number(r.dias_antiguo) || 0,
    })),
    cxpPendienteTop: (cxpTop.recordset || []).map((r) => ({
      proveedor: r.proveedor,
      nit: r.nit,
      saldo: roundMoney(r.saldo),
      diasAntiguo: Number(r.dias_antiguo) || 0,
    })),
    moneda: 'GTQ',
    notas: 'Ventas netas (facturas menos devoluciones). Créditos: saldos DOC_SALDO en documentos abiertos.',
  };
}

function semanaRangoRequest(pool, sql, empnit, desde, hasta) {
  return pool
    .request()
    .input('EMPNIT', sql.VarChar, empnit)
    .input('DESDE', sql.Date, desde)
    .input('HASTA', sql.Date, hasta);
}

async function buildDatasetSemana(pool, sql, empnit, desdeIso, hastaIso, fechaReferenciaIso) {
  const desde = String(desdeIso || '').trim().slice(0, 10);
  const hasta = String(hastaIso || '').trim().slice(0, 10);
  const fechaRef = String(fechaReferenciaIso || hastaIso || isoDate()).trim().slice(0, 10);

  const reqRango = () => semanaRangoRequest(pool, sql, empnit, desde, hasta);

  const prevDesde = (() => {
    const d = new Date(`${desde}T12:00:00`);
    d.setDate(d.getDate() - 7);
    return isoDate(d);
  })();
  const prevHasta = (() => {
    const d = new Date(`${desde}T12:00:00`);
    d.setDate(d.getDate() - 1);
    return isoDate(d);
  })();

  const [totalSem, porDia, prevSem, topProd, topCli, cxcTop, cxpTop] = await Promise.all([
    reqRango().query(`
      SELECT
        ISNULL(SUM(${SQL_DOC_IMPORTE_REPORTE}), 0) AS importe,
        ISNULL(SUM(CASE WHEN UPPER(LTRIM(RTRIM(ISNULL(d.CONCRE, 'CON')))) = 'CRE' THEN ${SQL_DOC_IMPORTE_REPORTE} ELSE 0 END), 0) AS credito,
        ISNULL(SUM(CASE WHEN UPPER(LTRIM(RTRIM(ISNULL(d.CONCRE, 'CON')))) <> 'CRE' THEN ${SQL_DOC_IMPORTE_REPORTE} ELSE 0 END), 0) AS contado,
        COUNT(*) AS documentos
      FROM dbo.DOCUMENTOS d
      INNER JOIN dbo.TIPODOCUMENTOS t ON t.EMPNIT = d.EMPNIT AND t.CODDOC = d.CODDOC
      WHERE d.EMPNIT = @EMPNIT
        AND CAST(d.FECHA AS DATE) BETWEEN @DESDE AND @HASTA
        AND ISNULL(d.STATUS, '') <> '${STATUS_ANULADO}'
        AND t.TIPODOC IN (${SQL_TIPODOC_REPORTE_IN})
        AND ${SQL_TIPODOC_REPORTES_SI}
    `),
    reqRango().query(`
      SELECT CAST(d.FECHA AS DATE) AS fecha,
        ISNULL(SUM(${SQL_DOC_IMPORTE_REPORTE}), 0) AS importe,
        COUNT(*) AS docs
      FROM dbo.DOCUMENTOS d
      INNER JOIN dbo.TIPODOCUMENTOS t ON t.EMPNIT = d.EMPNIT AND t.CODDOC = d.CODDOC
      WHERE d.EMPNIT = @EMPNIT
        AND CAST(d.FECHA AS DATE) BETWEEN @DESDE AND @HASTA
        AND ISNULL(d.STATUS, '') <> '${STATUS_ANULADO}'
        AND t.TIPODOC IN (${SQL_TIPODOC_REPORTE_IN})
        AND ${SQL_TIPODOC_REPORTES_SI}
      GROUP BY CAST(d.FECHA AS DATE)
      ORDER BY fecha
    `),
    pool
      .request()
      .input('EMPNIT', sql.VarChar, empnit)
      .input('DESDE', sql.Date, prevDesde)
      .input('HASTA', sql.Date, prevHasta)
      .query(`
        SELECT ISNULL(SUM(${SQL_DOC_IMPORTE_REPORTE}), 0) AS importe
        FROM dbo.DOCUMENTOS d
        INNER JOIN dbo.TIPODOCUMENTOS t ON t.EMPNIT = d.EMPNIT AND t.CODDOC = d.CODDOC
        WHERE d.EMPNIT = @EMPNIT
          AND CAST(d.FECHA AS DATE) BETWEEN @DESDE AND @HASTA
          AND ISNULL(d.STATUS, '') <> '${STATUS_ANULADO}'
          AND t.TIPODOC IN (${SQL_TIPODOC_REPORTE_IN})
          AND ${SQL_TIPODOC_REPORTES_SI}
      `),
    reqRango().query(`
      SELECT TOP 15
        LTRIM(RTRIM(dp.CODPROD)) AS codprod,
        LTRIM(RTRIM(ISNULL(dp.DESPROD, ''))) AS desprod,
        ISNULL(SUM(${SQL_SIGNO_LINEA_IMPORTE}), 0) AS importe,
        ISNULL(SUM(ABS(dp.TOTALUNIDADES)), 0) AS unidades
      FROM dbo.DOCPRODUCTOS dp
      INNER JOIN dbo.DOCUMENTOS d ON dp.EMPNIT = d.EMPNIT AND dp.CODDOC = d.CODDOC AND dp.CORRELATIVO = d.CORRELATIVO
      INNER JOIN dbo.TIPODOCUMENTOS t ON t.EMPNIT = d.EMPNIT AND t.CODDOC = d.CODDOC
      WHERE d.EMPNIT = @EMPNIT
        AND CAST(d.FECHA AS DATE) BETWEEN @DESDE AND @HASTA
        AND ISNULL(d.STATUS, '') <> '${STATUS_ANULADO}'
        AND t.TIPODOC IN (${SQL_TIPODOC_VENTA_IN})
        AND ${SQL_TIPODOC_REPORTES_SI}
      GROUP BY LTRIM(RTRIM(dp.CODPROD)), LTRIM(RTRIM(ISNULL(dp.DESPROD, '')))
      HAVING ISNULL(SUM(${SQL_SIGNO_LINEA_IMPORTE}), 0) > 0
      ORDER BY importe DESC
    `),
    reqRango().query(`
      SELECT TOP 15
        LTRIM(RTRIM(ISNULL(d.DOC_NOMCLIE, ''))) AS cliente,
        LTRIM(RTRIM(ISNULL(d.DOC_NIT, ''))) AS nit,
        ISNULL(SUM(${SQL_DOC_IMPORTE_REPORTE}), 0) AS importe
      FROM dbo.DOCUMENTOS d
      INNER JOIN dbo.TIPODOCUMENTOS t ON t.EMPNIT = d.EMPNIT AND t.CODDOC = d.CODDOC
      WHERE d.EMPNIT = @EMPNIT
        AND CAST(d.FECHA AS DATE) BETWEEN @DESDE AND @HASTA
        AND ISNULL(d.STATUS, '') <> '${STATUS_ANULADO}'
        AND t.TIPODOC IN (${SQL_TIPODOC_VENTA_IN})
        AND ${SQL_TIPODOC_REPORTES_SI}
      GROUP BY LTRIM(RTRIM(ISNULL(d.DOC_NOMCLIE, ''))), LTRIM(RTRIM(ISNULL(d.DOC_NIT, '')))
      HAVING LTRIM(RTRIM(ISNULL(d.DOC_NOMCLIE, ''))) <> ''
      ORDER BY importe DESC
    `),
    pool
      .request()
      .input('EMPNIT', sql.VarChar, empnit)
      .query(`
        SELECT TOP 15
          LTRIM(RTRIM(ISNULL(d.DOC_NOMCLIE, ''))) AS nombre,
          LTRIM(RTRIM(ISNULL(d.DOC_NIT, ''))) AS nit,
          ISNULL(SUM(ISNULL(d.DOC_SALDO, 0)), 0) AS saldo,
          MAX(DATEDIFF(day, CAST(d.FECHA AS date), CAST(GETDATE() AS date))) AS dias_antiguo
        FROM dbo.DOCUMENTOS d
        INNER JOIN dbo.TIPODOCUMENTOS t ON t.EMPNIT = d.EMPNIT AND t.CODDOC = d.CODDOC
        WHERE d.EMPNIT = @EMPNIT
          AND ISNULL(d.CONCRE, 'CON') = 'CRE'
          AND t.TIPODOC IN (${SQL_TIPODOC_CUENTAS_COBRAR_IN})
          AND d.STATUS = 'O'
          AND ${SQL_TIPODOC_REPORTES_SI}
          AND ${SQL_DOC_SALDO_PENDIENTE_POSITIVO}
        GROUP BY LTRIM(RTRIM(ISNULL(d.DOC_NOMCLIE, ''))), LTRIM(RTRIM(ISNULL(d.DOC_NIT, '')))
        HAVING ISNULL(SUM(ISNULL(d.DOC_SALDO, 0)), 0) > 0
        ORDER BY saldo DESC
      `),
    pool
      .request()
      .input('EMPNIT', sql.VarChar, empnit)
      .query(`
        SELECT TOP 12
          LTRIM(RTRIM(ISNULL(d.DOC_NOMCLIE, ''))) AS proveedor,
          LTRIM(RTRIM(ISNULL(d.DOC_NIT, ''))) AS nit,
          ISNULL(SUM(ISNULL(d.DOC_SALDO, 0)), 0) AS saldo,
          MAX(DATEDIFF(day, CAST(d.FECHA AS date), CAST(GETDATE() AS date))) AS dias_antiguo
        FROM dbo.DOCUMENTOS d
        INNER JOIN dbo.TIPODOCUMENTOS t ON t.EMPNIT = d.EMPNIT AND t.CODDOC = d.CODDOC
        WHERE d.EMPNIT = @EMPNIT
          AND ISNULL(d.CONCRE, 'CON') = 'CRE'
          AND t.TIPODOC IN (${SQL_TIPODOC_CUENTAS_PAGAR_IN})
          AND d.STATUS = 'O'
          AND ${SQL_TIPODOC_REPORTES_SI}
          AND ${SQL_DOC_SALDO_PENDIENTE_POSITIVO}
        GROUP BY LTRIM(RTRIM(ISNULL(d.DOC_NOMCLIE, ''))), LTRIM(RTRIM(ISNULL(d.DOC_NIT, '')))
        ORDER BY saldo DESC
      `),
  ]);

  const t = totalSem.recordset[0] || {};
  const importeSem = roundMoney(t.importe);
  const importePrev = roundMoney(prevSem.recordset[0]?.importe);

  return {
    tipo: 'analisis_semana',
    empresa: empnit,
    fechaReferencia: fechaRef,
    periodo: { desde, hasta, dias: 7 },
    ventasSemana: {
      importe: importeSem,
      contado: roundMoney(t.contado),
      credito: roundMoney(t.credito),
      documentos: Number(t.documentos) || 0,
      promedioDiario: roundMoney(importeSem / 7),
    },
    benchmarkSemanaAnterior: {
      desde: prevDesde,
      hasta: prevHasta,
      importe: importePrev,
      variacionPct:
        importePrev > 0 ? roundMoney(((importeSem - importePrev) / Math.abs(importePrev)) * 100) : null,
    },
    ventasPorDia: (porDia.recordset || []).map((r) => ({
      fecha: r.fecha,
      importe: roundMoney(r.importe),
      docs: Number(r.docs) || 0,
    })),
    productosTopSemana: (topProd.recordset || []).map((r) => ({
      codprod: r.codprod,
      desprod: r.desprod,
      importe: roundMoney(r.importe),
      unidades: roundMoney(r.unidades),
    })),
    clientesTopSemana: (topCli.recordset || []).map((r) => ({
      cliente: r.cliente,
      nit: r.nit,
      importe: roundMoney(r.importe),
    })),
    cxcPendienteTop: (cxcTop.recordset || []).map((r) => ({
      nombre: r.nombre,
      nit: r.nit,
      saldo: roundMoney(r.saldo),
      diasAntiguo: Number(r.dias_antiguo) || 0,
    })),
    cxpPendienteTop: (cxpTop.recordset || []).map((r) => ({
      proveedor: r.proveedor,
      nit: r.nit,
      saldo: roundMoney(r.saldo),
      diasAntiguo: Number(r.dias_antiguo) || 0,
    })),
    moneda: 'GTQ',
    notas:
      'Ventana: los 7 días calendario anteriores a fechaReferencia (sin incluir el día de envío). Ventas netas en reportes.',
  };
}

async function buildDatasetMes(pool, sql, empnit, anioIn, mesIn) {
  const { anio, mes } = normalizePeriodo(anioIn, mesIn);
  const prev = mes === 1 ? { anio: anio - 1, mes: 12 } : { anio, mes: mes - 1 };

  const base = pool
    .request()
    .input('EMPNIT', sql.VarChar, empnit)
    .input('ANIO', sql.Int, anio)
    .input('MES', sql.Int, mes)
    .input('PANIO', sql.Int, prev.anio)
    .input('PMES', sql.Int, prev.mes);

  const [kpiMes, kpiPrev, porDia, topCli, topProd, cxcRes, cxpRes] = await Promise.all([
    base.query(`
      SELECT
        ISNULL(SUM(${SQL_DOC_IMPORTE_REPORTE}), 0) AS importe,
        COUNT(*) AS documentos
      FROM dbo.DOCUMENTOS d
      INNER JOIN dbo.TIPODOCUMENTOS t ON t.EMPNIT = d.EMPNIT AND t.CODDOC = d.CODDOC
      WHERE d.EMPNIT = @EMPNIT AND d.ANIO = @ANIO AND d.MES = @MES
        AND ISNULL(d.STATUS, '') <> '${STATUS_ANULADO}'
        AND t.TIPODOC IN (${SQL_TIPODOC_REPORTE_IN})
        AND ${SQL_TIPODOC_REPORTES_SI}
    `),
    base.query(`
      SELECT ISNULL(SUM(${SQL_DOC_IMPORTE_REPORTE}), 0) AS importe
      FROM dbo.DOCUMENTOS d
      INNER JOIN dbo.TIPODOCUMENTOS t ON t.EMPNIT = d.EMPNIT AND t.CODDOC = d.CODDOC
      WHERE d.EMPNIT = @EMPNIT AND d.ANIO = @PANIO AND d.MES = @PMES
        AND ISNULL(d.STATUS, '') <> '${STATUS_ANULADO}'
        AND t.TIPODOC IN (${SQL_TIPODOC_REPORTE_IN})
        AND ${SQL_TIPODOC_REPORTES_SI}
    `),
    base.query(`
      SELECT CAST(d.FECHA AS DATE) AS dia,
        ISNULL(SUM(${SQL_DOC_IMPORTE_REPORTE}), 0) AS importe
      FROM dbo.DOCUMENTOS d
      INNER JOIN dbo.TIPODOCUMENTOS t ON t.EMPNIT = d.EMPNIT AND t.CODDOC = d.CODDOC
      WHERE d.EMPNIT = @EMPNIT AND d.ANIO = @ANIO AND d.MES = @MES
        AND ISNULL(d.STATUS, '') <> '${STATUS_ANULADO}'
        AND t.TIPODOC IN (${SQL_TIPODOC_REPORTE_IN})
        AND ${SQL_TIPODOC_REPORTES_SI}
      GROUP BY CAST(d.FECHA AS DATE)
      ORDER BY dia
    `),
    base.query(`
      SELECT TOP 15
        LTRIM(RTRIM(ISNULL(d.DOC_NOMCLIE, ''))) AS cliente,
        ISNULL(SUM(${SQL_DOC_IMPORTE_REPORTE}), 0) AS importe
      FROM dbo.DOCUMENTOS d
      INNER JOIN dbo.TIPODOCUMENTOS t ON t.EMPNIT = d.EMPNIT AND t.CODDOC = d.CODDOC
      WHERE d.EMPNIT = @EMPNIT AND d.ANIO = @ANIO AND d.MES = @MES
        AND ISNULL(d.STATUS, '') <> '${STATUS_ANULADO}'
        AND t.TIPODOC IN (${SQL_TIPODOC_VENTA_IN})
        AND ${SQL_TIPODOC_REPORTES_SI}
      GROUP BY LTRIM(RTRIM(ISNULL(d.DOC_NOMCLIE, '')))
      HAVING LTRIM(RTRIM(ISNULL(d.DOC_NOMCLIE, ''))) <> ''
      ORDER BY importe DESC
    `),
    base.query(`
      SELECT TOP 15
        LTRIM(RTRIM(dp.CODPROD)) AS codprod,
        LTRIM(RTRIM(ISNULL(dp.DESPROD, ''))) AS desprod,
        ISNULL(SUM(${SQL_SIGNO_LINEA_IMPORTE}), 0) AS importe
      FROM dbo.DOCPRODUCTOS dp
      INNER JOIN dbo.DOCUMENTOS d ON dp.EMPNIT = d.EMPNIT AND dp.CODDOC = d.CODDOC AND dp.CORRELATIVO = d.CORRELATIVO
      INNER JOIN dbo.TIPODOCUMENTOS t ON t.EMPNIT = d.EMPNIT AND t.CODDOC = d.CODDOC
      WHERE d.EMPNIT = @EMPNIT AND d.ANIO = @ANIO AND d.MES = @MES
        AND ISNULL(d.STATUS, '') <> '${STATUS_ANULADO}'
        AND t.TIPODOC IN (${SQL_TIPODOC_VENTA_IN})
        AND ${SQL_TIPODOC_REPORTES_SI}
      GROUP BY LTRIM(RTRIM(dp.CODPROD)), LTRIM(RTRIM(ISNULL(dp.DESPROD, '')))
      ORDER BY importe DESC
    `),
    pool.request().input('EMPNIT', sql.VarChar, empnit).query(`
      SELECT
        ISNULL(SUM(ISNULL(d.DOC_SALDO, 0)), 0) AS total,
        COUNT(*) AS docs
      FROM dbo.DOCUMENTOS d
      INNER JOIN dbo.TIPODOCUMENTOS t ON t.EMPNIT = d.EMPNIT AND t.CODDOC = d.CODDOC
      WHERE d.EMPNIT = @EMPNIT AND ISNULL(d.CONCRE, 'CON') = 'CRE'
        AND t.TIPODOC IN (${SQL_TIPODOC_CUENTAS_COBRAR_IN})
        AND d.STATUS = 'O' AND ${SQL_TIPODOC_REPORTES_SI}
        AND ${SQL_DOC_SALDO_PENDIENTE_POSITIVO}
    `),
    pool.request().input('EMPNIT', sql.VarChar, empnit).query(`
      SELECT ISNULL(SUM(ISNULL(d.DOC_SALDO, 0)), 0) AS total
      FROM dbo.DOCUMENTOS d
      INNER JOIN dbo.TIPODOCUMENTOS t ON t.EMPNIT = d.EMPNIT AND t.CODDOC = d.CODDOC
      WHERE d.EMPNIT = @EMPNIT AND ISNULL(d.CONCRE, 'CON') = 'CRE'
        AND t.TIPODOC IN (${SQL_TIPODOC_CUENTAS_PAGAR_IN})
        AND d.STATUS = 'O' AND ${SQL_TIPODOC_REPORTES_SI}
        AND ${SQL_DOC_SALDO_PENDIENTE_POSITIVO}
    `),
  ]);

  const km = kpiMes.recordset[0] || {};
  const kp = kpiPrev.recordset[0] || {};
  const importeMes = roundMoney(km.importe);
  const importePrev = roundMoney(kp.importe);

  return {
    tipo: 'analisis_mes',
    empresa: empnit,
    periodo: { anio, mes, nombreMes: MESES_ES[mes - 1] || String(mes) },
    estacionalidad: estacionMesGuatemala(mes),
    periodoAnterior: prev,
    ventasMes: {
      importe: importeMes,
      documentos: Number(km.documentos) || 0,
      mesAnterior: importePrev,
      variacionPct:
        importePrev > 0 ? roundMoney(((importeMes - importePrev) / Math.abs(importePrev)) * 100) : null,
    },
    ventasPorDia: (porDia.recordset || []).map((r) => ({
      dia: r.dia,
      importe: roundMoney(r.importe),
    })),
    clientesTopMes: (topCli.recordset || []).map((r) => ({
      cliente: r.cliente,
      importe: roundMoney(r.importe),
    })),
    productosTopMes: (topProd.recordset || []).map((r) => ({
      codprod: r.codprod,
      desprod: r.desprod,
      importe: roundMoney(r.importe),
    })),
    cartera: {
      cxcTotal: roundMoney(cxcRes.recordset[0]?.total),
      cxcDocs: Number(cxcRes.recordset[0]?.docs) || 0,
      cxpTotal: roundMoney(cxpRes.recordset[0]?.total),
    },
    moneda: 'GTQ',
  };
}

function mapProductoRotacionRow(r, { compact = false } = {}) {
  const costo = Number(r.costo_promedio) || Number(r.costo) || 0;
  const precio = Number(r.precio) || 0;
  const existencia = Number(r.existencia) || 0;
  const unidades90d = Number(r.unidades_90d) || 0;
  const margen = precio > 0 ? roundMoney(((precio - costo) / precio) * 100) : null;
  const valorInventario = roundMoney(existencia * costo);
  const ventaDiaria = unidades90d > 0 ? unidades90d / 90 : 0;
  const diasCobertura =
    ventaDiaria > 0 ? roundMoney(existencia / ventaDiaria) : existencia > 0 ? 999 : 0;
  let diasSinVenta = Number(r.dias_sin_venta);
  if (!Number.isFinite(diasSinVenta) || diasSinVenta < 0) {
    diasSinVenta = unidades90d > 0 ? null : 120;
  }
  const descuentoParaCostoPct =
    precio > 0 && costo > 0 ? roundMoney(Math.max(0, (1 - costo / precio) * 100)) : null;

  if (compact) {
    return {
      codprod: r.codprod,
      desprod: String(r.desprod || '').slice(0, 72),
      marca: r.desmarca || null,
      clase: r.clase_rotacion,
      precio: roundMoney(precio),
      costo: roundMoney(costo),
      existencia: roundMoney(existencia),
      u120d: roundMoney(unidades90d),
      valorCosto: valorInventario,
      diasSinVenta,
      margenPct: margen,
      descPctAlCosto: descuentoParaCostoPct,
      precioUtil8: roundMoney(costo * 1.08),
      precioPromo15: roundMoney(costo * 1.15),
      precioLiquida: roundMoney(costo * 0.95),
    };
  }

  return {
    codprod: r.codprod,
    desprod: r.desprod,
    marca: r.desmarca || null,
    codmedida: r.codmedida,
    claseRotacion: r.clase_rotacion,
    precio: roundMoney(precio),
    costo: roundMoney(costo),
    existencia: roundMoney(existencia),
    unidades120d: roundMoney(unidades90d),
    importe120d: roundMoney(r.importe_90d),
    ultimaVenta: r.ultima_venta,
    diasSinVenta,
    diasCoberturaEstimada: diasCobertura >= 999 ? null : diasCobertura,
    margenPct: margen,
    valorInventarioCosto: valorInventario,
    referenciaPrecios: {
      pisoRecuperarCosto: roundMoney(costo),
      minimoConUtilidad8: roundMoney(costo * 1.08),
      promocion15: roundMoney(costo * 1.15),
      liquidaBreakEven: roundMoney(costo),
      liquidaPerdida5: roundMoney(costo * 0.95),
    },
    descuentoDesdePrecioActualParaCubrirCostoPct: descuentoParaCostoPct,
  };
}

async function buildDatasetInventario(pool, sql, empnit) {
  const request = pool.request();
  request.timeout = 180000;
  const result = await request.input('EMPNIT', sql.VarChar, empnit).query(`
    WITH VentasProd AS (
      SELECT
        LTRIM(RTRIM(dp.CODPROD)) AS codprod,
        ISNULL(SUM(CASE WHEN t.TIPODOC IN (${SQL_TIPODOC_VENTA_IN}) THEN ABS(dp.TOTALUNIDADES) ELSE 0 END), 0) AS unidades_90d,
        ISNULL(SUM(${SQL_SIGNO_LINEA_IMPORTE}), 0) AS importe_90d,
        MAX(CASE WHEN t.TIPODOC IN (${SQL_TIPODOC_VENTA_IN}) THEN CAST(d.FECHA AS DATE) END) AS ultima_venta
      FROM dbo.DOCPRODUCTOS dp
      INNER JOIN dbo.DOCUMENTOS d
        ON dp.EMPNIT = d.EMPNIT AND dp.CODDOC = d.CODDOC AND dp.CORRELATIVO = d.CORRELATIVO
      INNER JOIN dbo.TIPODOCUMENTOS t ON t.EMPNIT = d.EMPNIT AND t.CODDOC = d.CODDOC
      WHERE dp.EMPNIT = @EMPNIT
        AND CAST(d.FECHA AS DATE) >= DATEADD(day, -120, CAST(GETDATE() AS DATE))
        AND ISNULL(d.STATUS, '') <> '${STATUS_ANULADO}'
        AND t.TIPODOC IN (${SQL_TIPODOC_REPORTE_IN})
        AND ${SQL_TIPODOC_REPORTES_SI}
      GROUP BY LTRIM(RTRIM(dp.CODPROD))
    ),
    PrecioBase AS (
      SELECT
        LTRIM(RTRIM(pr.CODPROD)) AS codprod,
        pr.PRECIO,
        pr.CODMEDIDA,
        ROW_NUMBER() OVER (
          PARTITION BY LTRIM(RTRIM(pr.CODPROD))
          ORDER BY ISNULL(pr.EQUIVALE, 1) ASC, LTRIM(RTRIM(pr.CODMEDIDA))
        ) AS rn
      FROM dbo.PRECIOS pr
      WHERE pr.EMPNIT = @EMPNIT
        AND UPPER(LTRIM(RTRIM(ISNULL(pr.HABILITADO, 'SI')))) = 'SI'
    ),
    Base AS (
      SELECT
        LTRIM(RTRIM(p.CODPROD)) AS codprod,
        LTRIM(RTRIM(p.DESPROD)) AS desprod,
        ISNULL(NULLIF(LTRIM(RTRIM(m.DESMARCA)), ''), 'Sin marca') AS desmarca,
        ISNULL(pb.PRECIO, 0) AS precio,
        LTRIM(RTRIM(ISNULL(pb.CODMEDIDA, ''))) AS codmedida,
        ISNULL(p.COSTO, 0) AS costo,
        ISNULL(p.COSTO_PROMEDIO, ISNULL(p.COSTO, 0)) AS costo_promedio,
        ISNULL(p.EXISTENCIA, 0) AS existencia,
        ISNULL(v.unidades_90d, 0) AS unidades_90d,
        ISNULL(v.importe_90d, 0) AS importe_90d,
        v.ultima_venta,
        CASE
          WHEN v.ultima_venta IS NULL THEN DATEDIFF(day, DATEADD(day, -120, CAST(GETDATE() AS DATE)), CAST(GETDATE() AS DATE))
          ELSE DATEDIFF(day, v.ultima_venta, CAST(GETDATE() AS DATE))
        END AS dias_sin_venta,
        CASE
          WHEN ISNULL(v.unidades_90d, 0) >= 20 THEN 'alta'
          WHEN ISNULL(v.unidades_90d, 0) >= 5 THEN 'media'
          WHEN ISNULL(v.unidades_90d, 0) >= 1 THEN 'baja'
          ELSE 'detenido'
        END AS clase_rotacion,
        (ISNULL(p.EXISTENCIA, 0) * ISNULL(p.COSTO_PROMEDIO, ISNULL(p.COSTO, 0))) AS valor_inv_costo
      FROM dbo.PRODUCTOS p
      LEFT JOIN VentasProd v ON v.codprod = LTRIM(RTRIM(p.CODPROD))
      LEFT JOIN PrecioBase pb ON pb.codprod = LTRIM(RTRIM(p.CODPROD)) AND pb.rn = 1
      LEFT JOIN dbo.Marcas m ON p.EMPNIT = m.EMPNIT AND p.CODMARCA = m.CODMARCA
      WHERE p.EMPNIT = @EMPNIT
        AND ISNULL(p.FACTURAR, 'SI') = 'SI'
        AND ISNULL(p.EXISTENCIA, 0) > 0
    )
    SELECT
      codprod,
      desprod,
      desmarca,
      precio,
      codmedida,
      costo,
      costo_promedio,
      existencia,
      unidades_90d,
      importe_90d,
      ultima_venta,
      dias_sin_venta,
      clase_rotacion,
      valor_inv_costo
    FROM Base
  `);

  const allRows = result.recordset || [];

  const byClase = (c) => allRows.filter((r) => r.clase_rotacion === c);
  const sortLentos = [...byClase('detenido'), ...byClase('baja')].sort((a, b) => {
    const va = Number(a.valor_inv_costo) || 0;
    const vb = Number(b.valor_inv_costo) || 0;
    if (vb !== va) return vb - va;
    const da = Number(a.dias_sin_venta) || 0;
    const db = Number(b.dias_sin_venta) || 0;
    if (db !== da) return db - da;
    return (Number(a.unidades_90d) || 0) - (Number(b.unidades_90d) || 0);
  });
  const sortAlta = byClase('alta').sort((a, b) => {
    const ua = Number(a.unidades_90d) || 0;
    const ub = Number(b.unidades_90d) || 0;
    if (ub !== ua) return ub - ua;
    return (Number(b.importe_90d) || 0) - (Number(a.importe_90d) || 0);
  });
  const sortMedia = byClase('media').sort((a, b) => {
    const ua = Number(a.unidades_90d) || 0;
    const ub = Number(b.unidades_90d) || 0;
    if (ub !== ua) return ub - ua;
    return (Number(b.importe_90d) || 0) - (Number(a.importe_90d) || 0);
  });

  let capitalLento = 0;
  let skusLentos = 0;
  let capitalDetenido = 0;
  let skusDetenidos = 0;
  for (const r of allRows) {
    const v = Number(r.valor_inv_costo) || 0;
    const cls = String(r.clase_rotacion || '');
    if (cls === 'detenido' || cls === 'baja') {
      capitalLento += v;
      skusLentos += 1;
    }
    if (cls === 'detenido') {
      capitalDetenido += v;
      skusDetenidos += 1;
    }
  }
  capitalLento = roundMoney(capitalLento);
  capitalDetenido = roundMoney(capitalDetenido);

  const compactOpt = { compact: true };
  const lentos = sortLentos.slice(0, 18).map((r) => mapProductoRotacionRow(r, compactOpt));
  const alta = sortAlta.slice(0, 10).map((r) => mapProductoRotacionRow(r, compactOpt));
  const media = sortMedia.slice(0, 8).map((r) => mapProductoRotacionRow(r, compactOpt));

  return {
    tipo: 'analisis_inventario',
    empresa: empnit,
    ventanaDias: 120,
    moneda: 'GTQ',
    reglasClasificacion: {
      alta: '≥ 20 u en 120d',
      media: '5–19 u en 120d',
      baja: '1–4 u en 120d',
      detenido: '0 u en 120d con existencia',
    },
    resumenCapital: {
      capitalInmovilizadoLento: capitalLento,
      skusLentos,
      capitalDetenido,
      skusDetenidos,
      skusEnMuestra: lentos.length + alta.length + media.length,
      nota: 'Montos a costo. Campos: u120d, valorCosto, descPctAlCosto, precioUtil8/promo15/liquida.',
    },
    productosBajaRotacionYDetenidos: lentos,
    productosAltaRotacionParaCombos: alta,
    productosMediaRotacionParaCombos: media,
  };
}

async function buildDatasetAnio(pool, sql, empnit, anioIn) {
  const now = new Date();
  let anio = Number(anioIn);
  if (!Number.isFinite(anio) || anio < 1990 || anio > 2100) anio = now.getFullYear();
  const anioPrev = anio - 1;

  const base = pool.request().input('EMPNIT', sql.VarChar, empnit).input('ANIO', sql.Int, anio);
  const basePrev = pool
    .request()
    .input('EMPNIT', sql.VarChar, empnit)
    .input('ANIO', sql.Int, anioPrev);

  const [kpiAnio, kpiAnioPrev, porMes, canalMes, topProd, topCli, preciosTop] = await Promise.all([
    base.query(`
      SELECT
        ISNULL(SUM(${SQL_DOC_IMPORTE_REPORTE}), 0) AS importe,
        COUNT(*) AS documentos,
        ISNULL(SUM(CASE WHEN UPPER(LTRIM(RTRIM(ISNULL(d.CONCRE, 'CON')))) = 'CRE' THEN ${SQL_DOC_IMPORTE_REPORTE} ELSE 0 END), 0) AS ventaCredito,
        ISNULL(SUM(CASE WHEN UPPER(LTRIM(RTRIM(ISNULL(d.CONCRE, 'CON')))) <> 'CRE' THEN ${SQL_DOC_IMPORTE_REPORTE} ELSE 0 END), 0) AS ventaContado
      FROM dbo.DOCUMENTOS d
      INNER JOIN dbo.TIPODOCUMENTOS t ON t.EMPNIT = d.EMPNIT AND t.CODDOC = d.CODDOC
      WHERE d.EMPNIT = @EMPNIT AND d.ANIO = @ANIO
        AND ISNULL(d.STATUS, '') <> '${STATUS_ANULADO}'
        AND t.TIPODOC IN (${SQL_TIPODOC_REPORTE_IN})
        AND ${SQL_TIPODOC_REPORTES_SI}
    `),
    basePrev.query(`
      SELECT ISNULL(SUM(${SQL_DOC_IMPORTE_REPORTE}), 0) AS importe
      FROM dbo.DOCUMENTOS d
      INNER JOIN dbo.TIPODOCUMENTOS t ON t.EMPNIT = d.EMPNIT AND t.CODDOC = d.CODDOC
      WHERE d.EMPNIT = @EMPNIT AND d.ANIO = @ANIO
        AND ISNULL(d.STATUS, '') <> '${STATUS_ANULADO}'
        AND t.TIPODOC IN (${SQL_TIPODOC_REPORTE_IN})
        AND ${SQL_TIPODOC_REPORTES_SI}
    `),
    base.query(`
      SELECT d.MES AS mes,
        ISNULL(SUM(${SQL_DOC_IMPORTE_REPORTE}), 0) AS importe,
        COUNT(*) AS documentos
      FROM dbo.DOCUMENTOS d
      INNER JOIN dbo.TIPODOCUMENTOS t ON t.EMPNIT = d.EMPNIT AND t.CODDOC = d.CODDOC
      WHERE d.EMPNIT = @EMPNIT AND d.ANIO = @ANIO
        AND ISNULL(d.STATUS, '') <> '${STATUS_ANULADO}'
        AND t.TIPODOC IN (${SQL_TIPODOC_REPORTE_IN})
        AND ${SQL_TIPODOC_REPORTES_SI}
      GROUP BY d.MES
      ORDER BY d.MES
    `),
    base.query(`
      SELECT d.MES AS mes,
        ISNULL(SUM(CASE WHEN UPPER(LTRIM(RTRIM(ISNULL(d.CONCRE, 'CON')))) = 'CRE' THEN ${SQL_DOC_IMPORTE_REPORTE} ELSE 0 END), 0) AS credito,
        ISNULL(SUM(CASE WHEN UPPER(LTRIM(RTRIM(ISNULL(d.CONCRE, 'CON')))) <> 'CRE' THEN ${SQL_DOC_IMPORTE_REPORTE} ELSE 0 END), 0) AS contado
      FROM dbo.DOCUMENTOS d
      INNER JOIN dbo.TIPODOCUMENTOS t ON t.EMPNIT = d.EMPNIT AND t.CODDOC = d.CODDOC
      WHERE d.EMPNIT = @EMPNIT AND d.ANIO = @ANIO
        AND ISNULL(d.STATUS, '') <> '${STATUS_ANULADO}'
        AND t.TIPODOC IN (${SQL_TIPODOC_VENTA_IN})
        AND ${SQL_TIPODOC_REPORTES_SI}
      GROUP BY d.MES
      ORDER BY d.MES
    `),
    base.query(`
      SELECT TOP 10
        LTRIM(RTRIM(dp.CODPROD)) AS codprod,
        LTRIM(RTRIM(ISNULL(dp.DESPROD, ''))) AS desprod,
        ISNULL(SUM(${SQL_SIGNO_LINEA_IMPORTE}), 0) AS importe,
        ISNULL(SUM(ABS(dp.TOTALUNIDADES)), 0) AS unidades
      FROM dbo.DOCPRODUCTOS dp
      INNER JOIN dbo.DOCUMENTOS d ON dp.EMPNIT = d.EMPNIT AND dp.CODDOC = d.CODDOC AND dp.CORRELATIVO = d.CORRELATIVO
      INNER JOIN dbo.TIPODOCUMENTOS t ON t.EMPNIT = d.EMPNIT AND t.CODDOC = d.CODDOC
      WHERE d.EMPNIT = @EMPNIT AND d.ANIO = @ANIO
        AND ISNULL(d.STATUS, '') <> '${STATUS_ANULADO}'
        AND t.TIPODOC IN (${SQL_TIPODOC_VENTA_IN})
        AND ${SQL_TIPODOC_REPORTES_SI}
      GROUP BY LTRIM(RTRIM(dp.CODPROD)), LTRIM(RTRIM(ISNULL(dp.DESPROD, '')))
      HAVING ISNULL(SUM(${SQL_SIGNO_LINEA_IMPORTE}), 0) > 0
      ORDER BY importe DESC
    `),
    base.query(`
      SELECT TOP 8
        LTRIM(RTRIM(ISNULL(d.DOC_NOMCLIE, ''))) AS cliente,
        ISNULL(SUM(${SQL_DOC_IMPORTE_REPORTE}), 0) AS importe
      FROM dbo.DOCUMENTOS d
      INNER JOIN dbo.TIPODOCUMENTOS t ON t.EMPNIT = d.EMPNIT AND t.CODDOC = d.CODDOC
      WHERE d.EMPNIT = @EMPNIT AND d.ANIO = @ANIO
        AND ISNULL(d.STATUS, '') <> '${STATUS_ANULADO}'
        AND t.TIPODOC IN (${SQL_TIPODOC_VENTA_IN})
        AND ${SQL_TIPODOC_REPORTES_SI}
      GROUP BY LTRIM(RTRIM(ISNULL(d.DOC_NOMCLIE, '')))
      HAVING LTRIM(RTRIM(ISNULL(d.DOC_NOMCLIE, ''))) <> ''
      ORDER BY importe DESC
    `),
    base.query(`
      WITH top5 AS (
        SELECT TOP 5 LTRIM(RTRIM(dp.CODPROD)) AS codprod
        FROM dbo.DOCPRODUCTOS dp
        INNER JOIN dbo.DOCUMENTOS d ON dp.EMPNIT = d.EMPNIT AND dp.CODDOC = d.CODDOC AND dp.CORRELATIVO = d.CORRELATIVO
        INNER JOIN dbo.TIPODOCUMENTOS t ON t.EMPNIT = d.EMPNIT AND t.CODDOC = d.CODDOC
        WHERE d.EMPNIT = @EMPNIT AND d.ANIO = @ANIO
          AND ISNULL(d.STATUS, '') <> '${STATUS_ANULADO}'
          AND t.TIPODOC IN (${SQL_TIPODOC_VENTA_IN})
          AND ${SQL_TIPODOC_REPORTES_SI}
        GROUP BY LTRIM(RTRIM(dp.CODPROD))
        ORDER BY ISNULL(SUM(${SQL_SIGNO_LINEA_IMPORTE}), 0) DESC
      )
      SELECT
        LTRIM(RTRIM(dp.CODPROD)) AS codprod,
        LTRIM(RTRIM(MAX(ISNULL(dp.DESPROD, '')))) AS desprod,
        ISNULL(SUM(CASE WHEN d.MES BETWEEN 1 AND 3 THEN ABS(ISNULL(dp.TOTALPRECIO, 0)) ELSE 0 END), 0) AS importeQ1,
        ISNULL(SUM(CASE WHEN d.MES BETWEEN 1 AND 3 THEN ABS(ISNULL(dp.TOTALUNIDADES, 0)) ELSE 0 END), 0) AS unidQ1,
        ISNULL(SUM(CASE WHEN d.MES BETWEEN 10 AND 12 THEN ABS(ISNULL(dp.TOTALPRECIO, 0)) ELSE 0 END), 0) AS importeQ4,
        ISNULL(SUM(CASE WHEN d.MES BETWEEN 10 AND 12 THEN ABS(ISNULL(dp.TOTALUNIDADES, 0)) ELSE 0 END), 0) AS unidQ4
      FROM dbo.DOCPRODUCTOS dp
      INNER JOIN dbo.DOCUMENTOS d ON dp.EMPNIT = d.EMPNIT AND dp.CODDOC = d.CODDOC AND dp.CORRELATIVO = d.CORRELATIVO
      INNER JOIN dbo.TIPODOCUMENTOS t ON t.EMPNIT = d.EMPNIT AND t.CODDOC = d.CODDOC
      INNER JOIN top5 ON top5.codprod = LTRIM(RTRIM(dp.CODPROD))
      WHERE d.EMPNIT = @EMPNIT AND d.ANIO = @ANIO
        AND ISNULL(d.STATUS, '') <> '${STATUS_ANULADO}'
        AND t.TIPODOC IN (${SQL_TIPODOC_VENTA_IN})
        AND ${SQL_TIPODOC_REPORTES_SI}
      GROUP BY LTRIM(RTRIM(dp.CODPROD))
    `),
  ]);

  const ka = kpiAnio.recordset[0] || {};
  const kp = kpiAnioPrev.recordset[0] || {};
  const importeAnio = roundMoney(ka.importe);
  const importePrev = roundMoney(kp.importe);

  const canalByMes = new Map((canalMes.recordset || []).map((r) => [Number(r.mes), r]));
  const ventasPorMes = (porMes.recordset || []).map((r) => {
    const mes = Number(r.mes);
    const canal = canalByMes.get(mes) || {};
    return {
      mes,
      nombreMes: MESES_ES[mes - 1] || String(mes),
      estacionalidad: estacionMesGuatemala(mes).etiqueta,
      importe: roundMoney(r.importe),
      documentos: Number(r.documentos) || 0,
      ventaContado: roundMoney(canal.contado),
      ventaCredito: roundMoney(canal.credito),
    };
  });

  const mesesConVenta = ventasPorMes.filter((m) => m.importe > 0);
  let mesMejor = null;
  let mesPeor = null;
  for (const m of mesesConVenta) {
    if (!mesMejor || m.importe > mesMejor.importe) mesMejor = m;
    if (!mesPeor || m.importe < mesPeor.importe) mesPeor = m;
  }

  const precioTop5 = (preciosTop.recordset || []).map((r) => {
    const u1 = Number(r.unidQ1) || 0;
    const u4 = Number(r.unidQ4) || 0;
    const p1 = u1 > 0 ? roundMoney(Number(r.importeQ1) / u1) : null;
    const p4 = u4 > 0 ? roundMoney(Number(r.importeQ4) / u4) : null;
    let tendencia = 'sin_datos';
    let variacionPct = null;
    if (p1 != null && p4 != null && p1 > 0) {
      variacionPct = roundMoney(((p4 - p1) / p1) * 100);
      if (variacionPct > 1.5) tendencia = 'subida';
      else if (variacionPct < -1.5) tendencia = 'bajada';
      else tendencia = 'estable';
    } else if (p1 != null && p4 == null) tendencia = 'solo_inicio_ano';
    else if (p1 == null && p4 != null) tendencia = 'solo_fin_ano';
    return {
      codprod: r.codprod,
      desprod: r.desprod,
      precioPromedioEneMar: p1,
      precioPromedioOctDic: p4,
      variacionPct,
      tendencia,
      nota: 'Precio unitario aproximado (TOTALPRECIO/unidades) Q1 vs Q4 del año.',
    };
  });

  const ventaCredito = roundMoney(ka.ventaCredito);
  const ventaContado = roundMoney(ka.ventaContado);
  const totalCanal = ventaCredito + ventaContado;

  return {
    tipo: 'analisis_anio',
    empresa: empnit,
    anio,
    anioAnterior: anioPrev,
    ventasAnio: {
      importe: importeAnio,
      documentos: Number(ka.documentos) || 0,
      anioAnterior: importePrev,
      variacionVsAnioAnteriorPct:
        importePrev > 0 ? roundMoney(((importeAnio - importePrev) / Math.abs(importePrev)) * 100) : null,
    },
    canalVentaAnual: {
      contado: ventaContado,
      credito: ventaCredito,
      pctCredito: totalCanal > 0 ? roundMoney((ventaCredito / totalCanal) * 100) : null,
      nota: 'Crédito/contado según forma de venta del documento; no es análisis de cartera CXC/CXP.',
    },
    ventasPorMes,
    tendenciaMeses: {
      mejorMes: mesMejor,
      peorMes: mesPeor,
      mesesConVenta: mesesConVenta.length,
    },
    contextoEstacionalGuatemala: buildCalendarioEstacional12(),
    productosTopAnio: (topProd.recordset || []).map((r) => ({
      codprod: r.codprod,
      desprod: r.desprod,
      importe: roundMoney(r.importe),
      unidades: roundMoney(r.unidades),
    })),
    clientesTopAnio: (topCli.recordset || []).map((r) => ({
      cliente: r.cliente,
      importe: roundMoney(r.importe),
    })),
    precioTop5Productos: precioTop5,
    moneda: 'GTQ',
  };
}

const PROMPTS = {
  dia: `Eres un analista senior de ventas y créditos en Guatemala (ERP OnneB).
Recibirás un JSON con ventas del día, histórico del mismo día de la semana, top productos/clientes y cartera CXC/CXP.
Si viene empresaGiro o contextoNegocio.giroComercial, adapta el enfoque a ese tipo de negocio.
Redacta un informe en español (markdown) con secciones ## claras (estilo ejecutivo) con:
1) Resumen ejecutivo del día vs otros mismos días de la semana.
2) Hallazgos de productos y clientes (quién compró más, qué falta impulsar).
3) Acciones de cobranza (clientes a llamar por CXC) y pagos a proveedores (CXP).
4) 3-5 recomendaciones concretas para mañana.
Sé específico con nombres y montos del JSON. No inventes datos que no estén en el paquete.`,

  semana: `Eres un analista senior de ventas y créditos en Guatemala (ERP OnneB).
Recibirás un JSON con ventas de los últimos 7 días (periodo.desde–periodo.hasta), ventas por día, comparación con la semana anterior inmediata, top productos/clientes y cartera CXC/CXP al momento del envío.
Si viene empresaGiro o contextoNegocio.giroComercial, adapta el enfoque a ese tipo de negocio.
Redacta un informe en español (markdown) titulado conceptualmente como análisis de la semana, con secciones ## claras:
1) Resumen ejecutivo de la semana (totales, promedio diario, vs semana anterior si hay dato).
2) Tendencia día a día (mejor y peor día; patrones).
3) Productos y clientes destacados en el periodo.
4) Cobranza (CXC) y pagos a proveedores (CXP) prioritarios.
5) 4-6 recomendaciones concretas para la semana entrante.
Sé específico con nombres, fechas y montos del JSON. No inventes datos.`,

  mes: `Eres un analista de ventas y créditos en Guatemala (ERP OnneB).
Analiza el mes en curso vs el mes anterior, tendencia diaria, tops y cartera.
Si viene empresaGiro, orienta recomendaciones a ese giro comercial.
Informe en español (markdown) con ## por sección: resumen ejecutivo, tendencia, clientes/productos clave, riesgos de cartera y plan de acción del resto del mes. Cita códigos de producto cuando refieras tops.`,

  anio: `Eres consultor de ventas en Guatemala (ERP OnneB).
Recibirás ventas netas del año por mes, comparación con el año anterior, top productos/clientes, mix contado vs crédito (solo como modalidad de venta) y precio aproximado Q1 vs Q4 del top 5 productos.
Si viene empresaGiro, interpreta tendencias según ese giro (retail, servicios, distribución, etc.).
NO profundices en cobranza, CXC, CXP ni antigüedad de saldos.

Informe en español (markdown), revelador y práctico para el dueño del negocio:
## 1. Panorama del año (totales, vs año anterior si hay dato)
## 2. Tendencia mensual (mejor/peor mes, meses fuertes y débiles, posibles causas)
## 3. Estacionalidad Guatemala (usa contextoEstacionalGuatemala y ventasPorMes; relaciona sin exagerar)
## 4. Productos y clientes (top del JSON)
## 5. Precios top 5 (subida/bajada/estable según precioTop5Productos)
## 6. Recomendaciones para el próximo año (5–7 acciones concretas: surtido, temporadas, crédito vs contado)

Montos en GTQ; nombres del JSON; no inventar meses sin venta.`,

  inventario: `Eres analista senior de rotación de inventarios (ERP OnneB, Guatemala).
JSON compacto: resumenCapital y listas productos (clase=alta|media|baja|detenido). Por SKU: costo, precio, valorCosto, u120d, diasSinVenta, precioUtil8, precioPromo15, precioLiquida.
Si viene empresaGiro, prioriza recomendaciones de surtido acordes a ese negocio.

Informe en español (markdown), conciso y accionable:
## 1. Resumen ejecutivo
## 2. Diagnóstico de rotación (solo datos del JSON)
## 3. Precios — hasta 8 SKUs críticos por valorCosto (precio, costo, objetivo con precioUtil8/promo15/liquida)
## 4. Combos — al menos 4 (lento/detenido + alta/media), con números
## 5. Liquidación — candidatos detenidos
## 6. Plan 30 días (4 semanas)

Solo códigos del JSON; montos GTQ; no inventar productos.`,
};

function promptForKind(kind) {
  if (kind === 'dia') return PROMPTS.dia;
  if (kind === 'semana') return PROMPTS.semana;
  if (kind === 'mes') return PROMPTS.mes;
  if (kind === 'anio') return PROMPTS.anio;
  if (kind === 'inventario') return PROMPTS.inventario;
  return PROMPTS.dia;
}

module.exports = {
  buildDatasetDia,
  buildDatasetSemana,
  buildDatasetMes,
  buildDatasetAnio,
  buildDatasetInventario,
  promptForKind,
  isoDate,
  lastDayOfMonth,
  normalizePeriodo,
};