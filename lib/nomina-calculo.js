const { roundMoney, toNumber } = require('./nomina-utils');

function empleadoAplicaIgss(line) {
  return String(line?.APLICA_IGSS || 'NO').trim().toUpperCase() === 'SI';
}

function igssMontoPeriodo(montoMensual, diasLaborados, diasMes) {
  const base = roundMoney(montoMensual);
  if (base <= 0) return 0;
  const dias = Math.max(0, toNumber(diasLaborados, diasMes));
  const dm = toNumber(diasMes, 30) || 30;
  return roundMoney(base * (dias / dm));
}

/**
 * @param {object} line
 * @param {object} config
 * @param {{ modoInterna?: boolean }} [opts] — nómina interna: IGSS desde montos fijos del empleado, no deduce del neto.
 */
function calcularLineaNomina(line, config, opts = {}) {
  const modoInterna = Boolean(opts.modoInterna);
  const diasMes = toNumber(config?.DIAS_MES, 30) || 30;
  const pctLab = toNumber(config?.PORC_IGSS_LABORAL, 4.83);
  const pctPat = toNumber(config?.PORC_IGSS_PATRONAL, 10.67);
  const pctIsr = toNumber(config?.PORC_ISR, 0);

  const salarioBase = roundMoney(line.SALARIO_BASE);
  const dias = Math.max(0, toNumber(line.DIAS_LABORADOS, diasMes));
  const factorDias = diasMes > 0 ? dias / diasMes : 1;
  const salarioPeriodo = roundMoney(salarioBase * factorDias);
  const salarioQ = salarioPeriodo;

  const bonoLey = roundMoney(
    line.BONO_LEY != null && line.BONO_LEY !== '' ? line.BONO_LEY : line.BONIFICACION
  );
  const bonoAdicional = roundMoney(line.BONO_ADICIONAL);
  const comision = roundMoney(line.COMISION ?? 0);
  const otrosIngresos = roundMoney(line.OTROS_INGRESOS ?? 0);
  const otrasDeducciones = roundMoney(line.OTRAS_DEDUCCIONES ?? 0);

  let igssLaboral = 0;
  let igssPatronal = 0;

  if (modoInterna) {
    if (empleadoAplicaIgss(line)) {
      igssLaboral = igssMontoPeriodo(line.IGSS_NOMINAL ?? 0, dias, diasMes);
      igssPatronal = igssMontoPeriodo(line.IGSS_PATRONAL_MONTO ?? 0, dias, diasMes);
    }
  } else {
    const baseIgss = roundMoney(salarioPeriodo + bonoLey + bonoAdicional + comision);
    igssLaboral = roundMoney(baseIgss * (pctLab / 100));
    igssPatronal = roundMoney(baseIgss * (pctPat / 100));
  }

  const totalIngresos = roundMoney(
    salarioPeriodo + bonoLey + bonoAdicional + comision + otrosIngresos
  );

  const baseIsr = Math.max(
    0,
    totalIngresos - (modoInterna ? 0 : igssLaboral)
  );
  const isr = roundMoney(baseIsr * (pctIsr / 100));

  const totalDeducciones = modoInterna
    ? roundMoney(isr + otrasDeducciones)
    : roundMoney(igssLaboral + isr + otrasDeducciones);
  const neto = roundMoney(totalIngresos - totalDeducciones);

  return {
    ...line,
    APLICA_IGSS: empleadoAplicaIgss(line) ? 'SI' : 'NO',
    SALARIO_BASE: salarioBase,
    DIAS_LABORADOS: dias,
    SALARIOQ: salarioQ,
    SALARIO_PERIODO: salarioPeriodo,
    DEPARTAMENTO: String(line.DEPARTAMENTO || '').trim() || null,
    BONO_LEY: bonoLey,
    BONO_ADICIONAL: bonoAdicional,
    BONIFICACION: bonoLey,
    COMISION: comision,
    OTROS_INGRESOS: otrosIngresos,
    OTRAS_DEDUCCIONES: otrasDeducciones,
    IGSS_NOMINAL: roundMoney(line.IGSS_NOMINAL ?? 0),
    IGSS_PATRONAL_MONTO: roundMoney(line.IGSS_PATRONAL_MONTO ?? 0),
    IGSS_LABORAL: igssLaboral,
    IGSS_PATRONAL: igssPatronal,
    ISR: isr,
    TOTAL_INGRESOS: totalIngresos,
    TOTAL_DEDUCCIONES: totalDeducciones,
    NETO_PAGAR: neto,
  };
}

function totalesPlanilla(lines) {
  const incluidas = (lines || []).filter((l) => String(l.INCLUIDO || 'SI').toUpperCase() === 'SI');
  const sum = (key) => roundMoney(incluidas.reduce((acc, l) => acc + toNumber(l[key]), 0));
  return {
    TOTAL_INGRESOS: sum('TOTAL_INGRESOS'),
    TOTAL_DEDUCCIONES: sum('TOTAL_DEDUCCIONES'),
    TOTAL_NETO: sum('NETO_PAGAR'),
    TOTAL_IGSS_LAB: sum('IGSS_LABORAL'),
    TOTAL_IGSS_PAT: sum('IGSS_PATRONAL'),
    CANTIDAD_EMPLEADOS: incluidas.length,
  };
}

module.exports = {
  calcularLineaNomina,
  totalesPlanilla,
  empleadoAplicaIgss,
  igssMontoPeriodo,
};