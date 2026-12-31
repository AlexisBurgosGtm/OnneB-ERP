const { getSettingSino, SETTING_OPCION } = require('./settings');

function roundMoney3(n) {
  return Math.round((Number(n) || 0) * 1000) / 1000;
}

function validarPrecioVentaVsCosto(precio, costo, permiteVentasMenoresAlCostoSino) {
  if (String(permiteVentasMenoresAlCostoSino || 'NO').trim().toUpperCase() !== 'NO') {
    return null;
  }
  const p = roundMoney3(precio);
  const c = roundMoney3(costo);
  if (p + 0.0001 < c) {
    return `El precio no puede ser menor al costo de la medida (mínimo ${c})`;
  }
  return null;
}

async function getPermiteVentasMenoresAlCosto(pool) {
  return getSettingSino(pool, SETTING_OPCION.PERMITE_VENTAS_MENORES_AL_COSTO);
}

async function assertPrecioVentaNoMenorAlCosto(pool, precio, costo) {
  const permite = await getPermiteVentasMenoresAlCosto(pool);
  const msg = validarPrecioVentaVsCosto(precio, costo, permite);
  if (msg) {
    const err = new Error(msg);
    err.statusCode = 400;
    throw err;
  }
}

module.exports = {
  validarPrecioVentaVsCosto,
  getPermiteVentasMenoresAlCosto,
  assertPrecioVentaNoMenorAlCosto,
};