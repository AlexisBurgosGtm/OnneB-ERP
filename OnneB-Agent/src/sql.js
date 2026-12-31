'use strict';
// ---------------------------------------------------------------------------
// Ejecuta consultas SQL Server usando el paquete 'mssql'.
// Los datos de conexión salen de la lista de VPNs (archivo JSON).
// Cada entrada tiene: NOMBRE, ID_VPN, IP_VPN, IP_VPN_SQLSERVER,
//                     USUARIO_SQL, PASS_SQL, IP_CARPETA_COMPARTIDA.
// ---------------------------------------------------------------------------
const fs = require('fs');
const logger = require('./logger');

function loadVpnList(vpnListPath) {
  if (!fs.existsSync(vpnListPath)) {
    throw new Error(`No existe la lista de VPNs: ${vpnListPath}`);
  }
  const list = JSON.parse(fs.readFileSync(vpnListPath, 'utf8'));
  if (!Array.isArray(list)) throw new Error('La lista de VPNs debe ser un arreglo JSON.');
  return list;
}

// Busca una entrada por NOMBRE o ID_VPN.
function findVpn(list, ref) {
  return list.find(
    (e) => String(e.ID_VPN) === String(ref) || String(e.NOMBRE) === String(ref)
  );
}

// Ejecuta una consulta. Carga 'mssql' de forma perezosa para que el agente
// pueda arrancar aunque el paquete no esté instalado (hasta que se use SQL).
async function runSql({ vpnListPath, ref, query, database }) {
  const list = loadVpnList(vpnListPath);
  const vpn = findVpn(list, ref);
  if (!vpn) throw new Error(`No se encontró VPN con NOMBRE/ID_VPN = '${ref}'`);

  let mssql;
  try {
    mssql = require('mssql');
  } catch (e) {
    throw new Error("El paquete 'mssql' no está instalado. Ejecute: npm install");
  }

  // IP_VPN_SQLSERVER puede traer host o host\instancia.
  const sqlConfig = {
    user: vpn.USUARIO_SQL,
    password: vpn.PASS_SQL,
    server: vpn.IP_VPN_SQLSERVER,
    database: database || vpn.DATABASE || undefined,
    options: {
      encrypt: false, // red interna por VPN; ajuste según su entorno
      trustServerCertificate: true,
      enableArithAbort: true,
    },
    connectionTimeout: 15000,
    requestTimeout: 30000,
  };

  logger.info(`Conectando a SQL Server '${vpn.IP_VPN_SQLSERVER}' (VPN ${vpn.NOMBRE})...`);
  const pool = await mssql.connect(sqlConfig);
  try {
    const result = await pool.request().query(query);
    logger.info(`Consulta ejecutada. Filas: ${result.recordset ? result.recordset.length : 0}`);
    return {
      rowsAffected: result.rowsAffected,
      recordset: result.recordset || [],
    };
  } finally {
    await pool.close();
  }
}

module.exports = { loadVpnList, findVpn, runSql };
