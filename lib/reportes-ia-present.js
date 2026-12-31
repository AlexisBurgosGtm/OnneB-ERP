/**
 * Datos de presentación para Reportes iA (gráficas, KPIs, lookup de productos).
 */

function roundMoney(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function walkProductRows(dataset, add) {
  if (!dataset || typeof dataset !== 'object') return;
  const lists = [
    dataset.productosTopHoy,
    dataset.clientesTopHoy,
    dataset.productosTopMes,
    dataset.productosTopAnio,
    dataset.precioTop5Productos,
    dataset.productosBajaRotacionYDetenidos,
    dataset.productosAltaRotacionParaCombos,
    dataset.productosMediaRotacionParaCombos,
  ];
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const row of list) {
      add(row?.codprod, row?.desprod);
    }
  }
}

function buildProductosLookup(dataset) {
  const map = {};
  const add = (cod, des) => {
    const c = String(cod ?? '').trim();
    const d = String(des ?? '').trim();
    if (!c || !d) return;
    map[c.toUpperCase()] = { codprod: c, desprod: d };
  };
  walkProductRows(dataset, add);
  return map;
}

function buildKpis(dataset, kind) {
  const kpis = [];
  if (!dataset) return kpis;

  if (kind === 'dia' && dataset.ventasHoy) {
    const v = dataset.ventasHoy;
    kpis.push({ label: 'Ventas del día', value: v.importe, format: 'money' });
    kpis.push({ label: 'Documentos', value: v.documentos, format: 'number' });
    const bench = dataset.benchmarkMismoDiaSemana;
    if (bench?.ventaPromedio != null) {
      kpis.push({ label: 'Prom. mismo día semana', value: bench.ventaPromedio, format: 'money' });
    }
    if (bench?.variacionPct != null) {
      kpis.push({ label: 'Vs promedio histórico', value: bench.variacionPct, format: 'pct' });
    }
  }

  if (kind === 'mes' && dataset.ventasMes) {
    const v = dataset.ventasMes;
    kpis.push({ label: 'Ventas del mes', value: v.importe, format: 'money' });
    kpis.push({ label: 'Vs mes anterior', value: v.variacionPct, format: 'pct' });
    kpis.push({ label: 'Documentos', value: v.documentos, format: 'number' });
  }

  if (kind === 'anio' && dataset.ventasAnio) {
    const v = dataset.ventasAnio;
    kpis.push({ label: 'Ventas del año', value: v.importe, format: 'money' });
    kpis.push({ label: 'Vs año anterior', value: v.variacionVsAnioAnteriorPct, format: 'pct' });
    if (dataset.canalVentaAnual?.pctCredito != null) {
      kpis.push({ label: '% venta a crédito', value: dataset.canalVentaAnual.pctCredito, format: 'pct' });
    }
  }

  if (kind === 'inventario' && dataset.resumenCapital) {
    const r = dataset.resumenCapital;
    kpis.push({ label: 'Capital lento (costo)', value: r.capitalInmovilizadoLento, format: 'money' });
    kpis.push({ label: 'Capital detenido', value: r.capitalDetenido, format: 'money' });
    kpis.push({ label: 'SKUs lentos', value: r.skusLentos, format: 'number' });
  }

  return kpis;
}

function buildCharts(dataset, kind) {
  const charts = [];
  if (!dataset) return charts;

  if (kind === 'mes' && Array.isArray(dataset.ventasPorDia) && dataset.ventasPorDia.length) {
    charts.push({
      id: 'mes-por-dia',
      title: 'Ventas por día del mes',
      type: 'line',
      labels: dataset.ventasPorDia.map((r) => String(r.dia || '').slice(0, 10)),
      datasets: [{ label: 'Importe GTQ', data: dataset.ventasPorDia.map((r) => roundMoney(r.importe)) }],
    });
  }

  if (kind === 'anio' && Array.isArray(dataset.ventasPorMes) && dataset.ventasPorMes.length) {
    charts.push({
      id: 'anio-por-mes',
      title: 'Ventas por mes',
      type: 'bar',
      labels: dataset.ventasPorMes.map((r) => r.nombreMes || `Mes ${r.mes}`),
      datasets: [{ label: 'Importe GTQ', data: dataset.ventasPorMes.map((r) => roundMoney(r.importe)) }],
    });
    const canal = dataset.ventasPorMes.filter((m) => (m.ventaContado || 0) + (m.ventaCredito || 0) > 0);
    if (canal.length) {
      charts.push({
        id: 'anio-contado-credito',
        title: 'Contado vs crédito por mes',
        type: 'bar',
        labels: canal.map((r) => r.nombreMes || `Mes ${r.mes}`),
        datasets: [
          { label: 'Contado', data: canal.map((r) => roundMoney(r.ventaContado)) },
          { label: 'Crédito', data: canal.map((r) => roundMoney(r.ventaCredito)) },
        ],
        stacked: true,
      });
    }
  }

  if (kind === 'dia' && Array.isArray(dataset.benchmarkMismoDiaSemana?.ultimasFechas)) {
    const rows = [...dataset.benchmarkMismoDiaSemana.ultimasFechas].reverse();
    if (!rows.length) return charts;
    charts.push({
      id: 'dia-historico',
      title: 'Histórico mismo día de la semana',
      type: 'bar',
      labels: rows.map((r) => String(r.fecha || '').slice(0, 10)),
      datasets: [{ label: 'Importe GTQ', data: rows.map((r) => roundMoney(r.importe)) }],
    });
  }

  if (kind === 'inventario' && dataset.resumenCapital) {
    const r = dataset.resumenCapital;
    charts.push({
      id: 'inv-capital',
      title: 'Capital en inventario lento / detenido',
      type: 'doughnut',
      labels: ['Rotación lenta', 'Detenido'],
      datasets: [{ data: [roundMoney(r.capitalInmovilizadoLento), roundMoney(r.capitalDetenido)] }],
    });
  }

  return charts;
}

module.exports = {
  buildProductosLookup,
  buildKpis,
  buildCharts,
};