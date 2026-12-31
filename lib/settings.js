const sql = require('mssql');

/** Nombres en dbo.SETTINGS.OPCION (coinciden con la base de datos). */
const SETTING_OPCION = {
  CLAVE_ADMIN: 'CLAVE ADMIN',
  CLAVE_OPERADOR: 'CLAVE OPERADOR',
  INVENTARIO_NEGATIVO: 'INVENTARIO NEGATIVO',
  SOLICITA_CLAVE_VENDEDOR: 'SOLICITA CLAVE VENDEDOR',
  IMPRIME_TICKET: 'IMPRIME TICKET AL GUARDAR VENTA',
  COBRO_PREDETERMINADO: 'COBRO PREDETERMINADO',
  URL_FEL: 'URL FEL',
  MUESTRA_DATOS_CORTE: 'MUESTRA DATOS EN CORTE DE CAJA',
  CONFIGURACION_IVA: 'CONFIGURACION IVA',
  PORCENTAJE_RETENCION_IVA: 'PORCENTAJE RETENCION IVA',
  PORCENTAJE_RETENCION_ISR: 'PORCENTAJE RETENCION ISR',
  PERMITE_CAMBIAR_PRECIO_PEDIDOS: 'PERMITE CAMBIAR PRECIO EN PEDIDOS',
  PERMITE_VENTAS_MENORES_AL_COSTO: 'PERMITE VENTAS MENORES AL COSTO',
  SOLICITA_CLAVE_CAMBIAR_PRECIOS: 'SOLICITA CLAVE AL CAMBIAR PRECIOS',
  /** @deprecated fila SETTINGS con nombre anterior */
  NO_SOLICITA_CLAVE_CAMBIAR_PRECIOS_LEGACY: 'NO SOLICITA CLAVE AL CAMBIAR PRECIOS',
  PERMITE_MODIFICAR_DESCRIPCION_VENTAS: 'PERMITE MODIFICAR DESCR VENTAS',
  SOLICITA_AUTORIZACIONES: 'SOLICITA AUTORIZACIONES',
  SOLICITA_CLAVE_EDITAR_DOCUMENTOS: 'SOLICITA CLAVE AL EDITAR DOCUMENTOS',
  FORMATO_IMPRESION: 'FORMATO IMPRESION C O T',
  GUARDADO_FOTOS: 'GUARDADO DE FOTOS',
  CERTIFICA_AL_FINALIZAR: 'CERTIFICA AL FINALIZAR',
  MUESTRA_FORMATO_FEL_ONLINE: 'MUESTRA FORMATO FEL ONLINE',
  MAXIMO_FRACCIONAMIENTO_FACTURAS: 'MAXIMO FRACCIONAMIENTO FACTURAS',
  MUESTRA_DESPROD2_EN_DOCS_Y_PRODS: 'MUESTRA DESPROD2 EN DOCS Y PRODS',
  MUESTRA_PESO_EN_DOCUMENTOS: 'MUESTRA PESO EN DOCUMENTOS',
  MUESTRA_MARCAS_EN_DOCUMENTOS: 'MUESTRA MARCAS EN DOCUMENTOS',
  MUESTRA_MARCAS_EN_DOCUMENTOS_DE_VENTAS: 'MUESTRA MARCAS EN DOCUMENTOS DE VENTAS',
  MUESTRA_MEDIDA_EN_DOCUMENTOS_DE_VENTAS: 'MUESTRA MEDIDA EN DOCUMENTOS DE VENTAS',
  VISTAS_EN_PESTANAS: 'VISTAS EN PESTAÑAS',
  PERMITE_BIOMETRICO_EN_LOGIN: 'PERMITE BIOMETRICO EN LOGIN',
  PERMITE_FRACCIONAMIENTO_FACTURAS: 'PERMITE FRACCIONAMIENTO FACTURAS',
  FACTURA_SE_PASA_A_FRACCIONAMIENTO_AUTOM: 'FACTURA SE PASA A FRACCIONAMIENTO AUTOM',
  DEFAULT_TIPO_DOCUMENTO_FINALIZADO: 'DEFAULT TIPO DOCUMENTO FINALIZADO',
  DEFAULT_TOMAR_DATOS_TIPODOC_VENTAS: 'DEFAULT EN TOMAR DATOS TIPODOC VENTAS',
  DEFAULT_TOMAR_DATOS_TIPODOC_COMPRAS: 'DEFAULT EN TOMAR DATOS TIPODOC COMPRAS',
  LIMITA_EFECTIVO_DISPONIBLE_EN_VALES_CAJA: 'LIMITA EFECTIVO DISPONIBLE EN VALES CAJA',
  CONTROL_ASISTENCIA_ALMUERZO: 'CONTROL ASISTENCIA ALMUERZO',
  DICE_LA_HORA_EN_VOZ_ALTA: 'DICE LA HORA EN VOZ ALTA',
  ESTILO_DEL_LOGIN: 'ESTILO DEL LOGIN',
  OBLIGA_FECHA_SERVIDOR_FACTURAS: 'OBLIGA FECHA SERVIDOR EN FAC FEL NC',
  PERMITE_MOVER_BOTON_FINALIZAR_EN_DOCUMENTOS: 'PERMITE MOVER BOTON FINALIZAR EN DOCS',
  BLOQUEA_CONTADO_CREDITO_EN_VENTAS: 'BLOQUEA CONTADO CREDITO EN VENTAS',
  PERMITE_VENTAS_SIN_CAJA_ABIERTA: 'PERMITE DOCUMENTOS DE VENTAS SIN CAJA ABIERTA',
  ORDEN_DOCUMENTOS_VENTA: 'ORDEN EN DOCUMENTOS DE VENTA',
  ORDEN_DOCUMENTOS_INVENTARIO: 'ORDEN EN DOCUMENTOS INVENTARIO',
};

const SETTING_DEFAULTS = {
  [SETTING_OPCION.CONFIGURACION_IVA]: '1.12',
  [SETTING_OPCION.PORCENTAJE_RETENCION_IVA]: '15',
  [SETTING_OPCION.PORCENTAJE_RETENCION_ISR]: '5',
  [SETTING_OPCION.FORMATO_IMPRESION]: 'CARTA',
  [SETTING_OPCION.GUARDADO_FOTOS]: 'LOCAL',
  [SETTING_OPCION.CERTIFICA_AL_FINALIZAR]: 'NO',
  [SETTING_OPCION.MUESTRA_FORMATO_FEL_ONLINE]: 'NO',
  [SETTING_OPCION.MAXIMO_FRACCIONAMIENTO_FACTURAS]: '2500',
  [SETTING_OPCION.SOLICITA_AUTORIZACIONES]: 'NO',
  [SETTING_OPCION.SOLICITA_CLAVE_EDITAR_DOCUMENTOS]: 'NO',
  [SETTING_OPCION.SOLICITA_CLAVE_CAMBIAR_PRECIOS]: 'SI',
  [SETTING_OPCION.PERMITE_MODIFICAR_DESCRIPCION_VENTAS]: 'NO',
  [SETTING_OPCION.MUESTRA_DESPROD2_EN_DOCS_Y_PRODS]: 'NO',
  [SETTING_OPCION.MUESTRA_PESO_EN_DOCUMENTOS]: 'NO',
  [SETTING_OPCION.MUESTRA_MARCAS_EN_DOCUMENTOS]: 'NO',
  [SETTING_OPCION.MUESTRA_MARCAS_EN_DOCUMENTOS_DE_VENTAS]: 'NO',
  [SETTING_OPCION.MUESTRA_MEDIDA_EN_DOCUMENTOS_DE_VENTAS]: 'NO',
  [SETTING_OPCION.VISTAS_EN_PESTANAS]: 'NO',
  [SETTING_OPCION.PERMITE_BIOMETRICO_EN_LOGIN]: 'NO',
  [SETTING_OPCION.PERMITE_FRACCIONAMIENTO_FACTURAS]: 'SI',
  [SETTING_OPCION.FACTURA_SE_PASA_A_FRACCIONAMIENTO_AUTOM]: 'NO',
  [SETTING_OPCION.DEFAULT_TIPO_DOCUMENTO_FINALIZADO]: 'FEF',
  [SETTING_OPCION.DEFAULT_TOMAR_DATOS_TIPODOC_VENTAS]: 'TODOS',
  [SETTING_OPCION.DEFAULT_TOMAR_DATOS_TIPODOC_COMPRAS]: 'TODOS',
  [SETTING_OPCION.LIMITA_EFECTIVO_DISPONIBLE_EN_VALES_CAJA]: 'NO',
  [SETTING_OPCION.CONTROL_ASISTENCIA_ALMUERZO]: 'NO',
  [SETTING_OPCION.DICE_LA_HORA_EN_VOZ_ALTA]: 'NO',
  [SETTING_OPCION.ESTILO_DEL_LOGIN]: 'TEMA',
  [SETTING_OPCION.OBLIGA_FECHA_SERVIDOR_FACTURAS]: 'NO',
  [SETTING_OPCION.PERMITE_MOVER_BOTON_FINALIZAR_EN_DOCUMENTOS]: 'NO',
  [SETTING_OPCION.BLOQUEA_CONTADO_CREDITO_EN_VENTAS]: 'NO',
  [SETTING_OPCION.PERMITE_VENTAS_SIN_CAJA_ABIERTA]: 'SI',
  [SETTING_OPCION.ORDEN_DOCUMENTOS_VENTA]: 'POR INGRESO',
  [SETTING_OPCION.ORDEN_DOCUMENTOS_INVENTARIO]: 'POR INGRESO',
  [SETTING_OPCION.PERMITE_VENTAS_MENORES_AL_COSTO]: 'NO',
  [SETTING_OPCION.COBRO_PREDETERMINADO]: 'CON',
  [SETTING_OPCION.URL_FEL]: 'https://report.feel.com.gt/ingfacereport/ingfacereport_documento?uuid=',
};

/** Respaldo temporal: Config.ID → PASS o SINO si SETTINGS.VALOR aún está vacío. */
const LEGACY_CONFIG_PASS = {
  [SETTING_OPCION.CLAVE_ADMIN]: 2,
  [SETTING_OPCION.CLAVE_OPERADOR]: 21,
};

const LEGACY_CONFIG_SINO = {
  [SETTING_OPCION.INVENTARIO_NEGATIVO]: 3,
  [SETTING_OPCION.SOLICITA_CLAVE_VENDEDOR]: 17,
  [SETTING_OPCION.IMPRIME_TICKET]: 11,
  [SETTING_OPCION.COBRO_PREDETERMINADO]: 15,
};

function normalizeOpcion(raw) {
  return String(raw ?? '').trim();
}

function isEmptyValor(value) {
  return value === null || value === undefined || String(value).trim() === '';
}

function normalizeSino(value) {
  const sino = String(value ?? '')
    .trim()
    .toUpperCase();
  return sino === 'SI' ? 'SI' : 'NO';
}

/** CON = contado, CRE = crédito (acepta legado SI/NO). */
function normalizeConcre(value) {
  const s = String(value ?? 'CON')
    .trim()
    .toUpperCase();
  if (s === 'CRE' || s === 'SI') return 'CRE';
  return 'CON';
}

/** CARTA = impresora normal, TICKET = impresora térmica. */
function normalizeFormatoImpresion(value) {
  const s = String(value ?? 'CARTA')
    .trim()
    .toUpperCase();
  return s === 'TICKET' ? 'TICKET' : 'CARTA';
}

/** LOCAL = carpeta Fotos_productos del servidor, HOST = almacenamiento remoto. */
function normalizeGuardadoFotos(value) {
  const s = String(value ?? 'LOCAL')
    .trim()
    .toUpperCase();
  return s === 'HOST' ? 'HOST' : 'LOCAL';
}

/** NO = solo formato sistema, SI = solo FEL online, AMBOS = ambos. */
function normalizeMuestraFormatoFelOnline(value) {
  const s = String(value ?? 'NO')
    .trim()
    .toUpperCase();
  if (s === 'SI') return 'SI';
  if (s === 'AMBOS') return 'AMBOS';
  return 'NO';
}

/** TIPOFAC por defecto al finalizar (mismo catálogo del modal pedidos/cotizaciones). */
function normalizeTipofacFinalizado(value) {
  const s = String(value ?? 'FEF')
    .trim()
    .toUpperCase();
  if (s === 'FAC' || s === 'FEC' || s === 'FEF' || s === 'FPC') return s;
  return 'FEF';
}

const {
  normalizeTomarDatosTipodocVentas: normalizeTomarDatosTipodocVentasRaw,
  normalizeTomarDatosTipodocCompras: normalizeTomarDatosTipodocComprasRaw,
} = require('./tomar-datos-tipodoc');

function normalizeTomarDatosTipodocVentas(value) {
  return normalizeTomarDatosTipodocVentasRaw(value);
}

function normalizeTomarDatosTipodocCompras(value) {
  return normalizeTomarDatosTipodocComprasRaw(value);
}

const ESTILOS_LOGIN_VALIDOS = [
  'DEFAULT',
  'TEMA',
  'HALLOWEEN',
  'NAVIDAD',
  'DIA CARINO',
  'ANO NUEVO',
  'REGRESO A CLASES',
  'VACACIONES',
  'INVIERNO',
];

/** TEMA = tarjeta centrada (default) · DEFAULT = parallax OnneB Plus · festividades temáticas */
const ORDEN_DOC_LINEAS_VALIDOS = ['POR INGRESO', 'POR DESCRIPCION', 'POR MARCA'];

function normalizeDocLineasOrden(value) {
  let s = String(value ?? '')
    .trim()
    .toUpperCase()
    .replace(/Ñ/g, 'N');
  if (s === 'INGRESO' || s === 'POR INGRESO' || s === 'ID') return 'POR INGRESO';
  if (s === 'DESCRIPCION' || s === 'POR DESCRIPCION' || s === 'DESPROD') return 'POR DESCRIPCION';
  if (s === 'MARCA' || s === 'POR MARCA' || s === 'DESMARCA') return 'POR MARCA';
  if (ORDEN_DOC_LINEAS_VALIDOS.includes(s)) return s;
  return 'POR INGRESO';
}

function normalizeEstiloLogin(value) {
  let s = String(value ?? 'TEMA')
    .trim()
    .toUpperCase();
  if (s === 'DEFAUL') return 'DEFAULT';
  s = s.replace(/Ñ/g, 'N').replace(/Á/g, 'A').replace(/É/g, 'E').replace(/Í/g, 'I').replace(/Ó/g, 'O').replace(/Ú/g, 'U');
  if (s === 'DIA DEL CARINO' || s === 'DIA DEL CARIÑO') return 'DIA CARINO';
  if (s === 'AÑO NUEVO') return 'ANO NUEVO';
  if (s === 'REGRESO CLASES' || s === 'REGRESO-CLASES') return 'REGRESO A CLASES';
  if (s === 'VACACION') return 'VACACIONES';
  if (ESTILOS_LOGIN_VALIDOS.includes(s)) return s;
  return 'TEMA';
}

async function readLegacyConfigValue(pool, opcion) {
  const passId = LEGACY_CONFIG_PASS[opcion];
  if (passId) {
    const result = await pool
      .request()
      .input('ID', sql.Int, passId)
      .query('SELECT PASS FROM Config WHERE ID = @ID');
    if (result.recordset.length) {
      return String(result.recordset[0].PASS ?? '');
    }
  }
  const sinoId = LEGACY_CONFIG_SINO[opcion];
  if (sinoId) {
    const result = await pool
      .request()
      .input('ID', sql.Int, sinoId)
      .query('SELECT SINO FROM Config WHERE ID = @ID');
    if (result.recordset.length) {
      return normalizeSino(result.recordset[0].SINO);
    }
  }
  return null;
}

async function getSettingsRawMap(pool, opciones) {
  const keys = [...new Set((opciones || []).map(normalizeOpcion).filter(Boolean))];
  if (!keys.length) return {};
  const request = pool.request();
  keys.forEach((k, i) => {
    request.input(`k${i}`, sql.VarChar, k);
  });
  const inList = keys.map((_, i) => `@k${i}`).join(', ');
  const result = await request.query(
    `SELECT OPCION, VALOR FROM dbo.SETTINGS WHERE OPCION IN (${inList})`
  );
  const map = {};
  for (const row of result.recordset) {
    map[String(row.OPCION || '').trim()] = row.VALOR;
  }
  return map;
}

function resolveSettingRaw(opcion, rawMap) {
  const key = normalizeOpcion(opcion);
  let valor = rawMap[key];
  if (
    isEmptyValor(valor) &&
    key === SETTING_OPCION.SOLICITA_CLAVE_CAMBIAR_PRECIOS
  ) {
    valor = rawMap[SETTING_OPCION.NO_SOLICITA_CLAVE_CAMBIAR_PRECIOS_LEGACY];
  }
  if (isEmptyValor(valor)) {
    valor = SETTING_DEFAULTS[key] ?? '';
  }
  if (isEmptyValor(valor)) return '';
  return String(valor);
}

async function buildConfigGeneralBootstrap(pool) {
  const { CONFIG_GENERAL_OPCIONES, allOpcionesUnique } = require('./config-general-bootstrap');
  const keys = allOpcionesUnique();
  const legacyClavePrecio = SETTING_OPCION.NO_SOLICITA_CLAVE_CAMBIAR_PRECIOS_LEGACY;
  if (!keys.includes(legacyClavePrecio)) keys.push(legacyClavePrecio);
  const raw = await getSettingsRawMap(pool, keys);

  const pass = {};
  CONFIG_GENERAL_OPCIONES.pass.forEach((op) => {
    pass[op] = { opcion: op, pass: resolveSettingRaw(op, raw) };
  });
  const text = {};
  CONFIG_GENERAL_OPCIONES.text.forEach((op) => {
    text[op] = { opcion: op, pass: resolveSettingRaw(op, raw) };
  });
  const sino = {};
  CONFIG_GENERAL_OPCIONES.sino.forEach((op) => {
    sino[op] = { opcion: op, sino: normalizeSino(resolveSettingRaw(op, raw) || 'NO') };
  });
  const concre = {};
  CONFIG_GENERAL_OPCIONES.concre.forEach((op) => {
    concre[op] = { opcion: op, concre: normalizeConcre(resolveSettingRaw(op, raw) || 'CON') };
  });
  const formato = {};
  CONFIG_GENERAL_OPCIONES.formato.forEach((op) => {
    formato[op] = {
      opcion: op,
      formato: normalizeFormatoImpresion(resolveSettingRaw(op, raw) || 'CARTA'),
    };
  });
  const foto = {};
  CONFIG_GENERAL_OPCIONES.foto.forEach((op) => {
    foto[op] = {
      opcion: op,
      modo: normalizeGuardadoFotos(resolveSettingRaw(op, raw) || 'LOCAL'),
    };
  });
  const felFormato = {};
  CONFIG_GENERAL_OPCIONES.felFormato.forEach((op) => {
    felFormato[op] = {
      opcion: op,
      modo: normalizeMuestraFormatoFelOnline(resolveSettingRaw(op, raw) || 'NO'),
    };
  });
  const tipofacFinalizado = {};
  CONFIG_GENERAL_OPCIONES.tipofacFinalizado.forEach((op) => {
    tipofacFinalizado[op] = {
      opcion: op,
      tipofac: normalizeTipofacFinalizado(resolveSettingRaw(op, raw) || 'FEF'),
    };
  });
  const loginEstilo = {};
  CONFIG_GENERAL_OPCIONES.loginEstilo.forEach((op) => {
    loginEstilo[op] = {
      opcion: op,
      estilo: normalizeEstiloLogin(resolveSettingRaw(op, raw) || 'TEMA'),
    };
  });
  const docLineasOrden = {};
  CONFIG_GENERAL_OPCIONES.docLineasOrden.forEach((op) => {
    docLineasOrden[op] = {
      opcion: op,
      orden: normalizeDocLineasOrden(resolveSettingRaw(op, raw) || 'POR INGRESO'),
    };
  });
  const tomarDatosTipodoc = {};
  CONFIG_GENERAL_OPCIONES.tomarDatosTipodoc.forEach((op) => {
    const isVentas = op === SETTING_OPCION.DEFAULT_TOMAR_DATOS_TIPODOC_VENTAS;
    tomarDatosTipodoc[op] = {
      opcion: op,
      tipodoc: isVentas
        ? normalizeTomarDatosTipodocVentas(resolveSettingRaw(op, raw) || 'TODOS')
        : normalizeTomarDatosTipodocCompras(resolveSettingRaw(op, raw) || 'TODOS'),
    };
  });

  return {
    pass,
    text,
    sino,
    concre,
    formato,
    foto,
    felFormato,
    tipofacFinalizado,
    loginEstilo,
    tomarDatosTipodoc,
    docLineasOrden,
  };
}

async function getSettingRow(pool, opcion) {
  const key = normalizeOpcion(opcion);
  if (!key) return null;
  const result = await pool
    .request()
    .input('OPCION', sql.VarChar, key)
    .query('SELECT OPCION, VALOR FROM dbo.SETTINGS WHERE OPCION = @OPCION');
  return result.recordset[0] || null;
}

async function getSettingValue(pool, opcion, { migrateLegacy = true } = {}) {
  const key = normalizeOpcion(opcion);
  if (!key) return null;

  const row = await getSettingRow(pool, key);
  if (!row) return null;

  let valor = row.VALOR;
  if (isEmptyValor(valor) && migrateLegacy) {
    const legacy = await readLegacyConfigValue(pool, key);
    if (!isEmptyValor(legacy)) {
      valor = legacy;
      if (key === SETTING_OPCION.COBRO_PREDETERMINADO) {
        valor = normalizeConcre(legacy);
      }
      await setSettingValue(pool, key, valor, { skipExistsCheck: true });
    }
  }

  if (isEmptyValor(valor)) return null;
  if (key === SETTING_OPCION.COBRO_PREDETERMINADO) {
    return normalizeConcre(valor);
  }
  if (key === SETTING_OPCION.FORMATO_IMPRESION) {
    return normalizeFormatoImpresion(valor);
  }
  if (key === SETTING_OPCION.GUARDADO_FOTOS) {
    return normalizeGuardadoFotos(valor);
  }
  if (key === SETTING_OPCION.MUESTRA_FORMATO_FEL_ONLINE) {
    return normalizeMuestraFormatoFelOnline(valor);
  }
  if (key === SETTING_OPCION.DEFAULT_TIPO_DOCUMENTO_FINALIZADO) {
    return normalizeTipofacFinalizado(valor);
  }
  if (key === SETTING_OPCION.DEFAULT_TOMAR_DATOS_TIPODOC_VENTAS) {
    return normalizeTomarDatosTipodocVentas(valor);
  }
  if (key === SETTING_OPCION.DEFAULT_TOMAR_DATOS_TIPODOC_COMPRAS) {
    return normalizeTomarDatosTipodocCompras(valor);
  }
  if (key === SETTING_OPCION.CERTIFICA_AL_FINALIZAR) {
    return normalizeSino(valor);
  }
  if (key === SETTING_OPCION.PERMITE_FRACCIONAMIENTO_FACTURAS) {
    return normalizeSino(valor);
  }
  if (key === SETTING_OPCION.FACTURA_SE_PASA_A_FRACCIONAMIENTO_AUTOM) {
    return normalizeSino(valor);
  }
  return String(valor);
}

async function ensureSettingDefault(pool, opcion) {
  const key = normalizeOpcion(opcion);
  const defaultValue = SETTING_DEFAULTS[key];
  if (!defaultValue) return defaultValue ?? null;

  const row = await getSettingRow(pool, key);
  if (!row) {
    await pool
      .request()
      .input('OPCION', sql.VarChar, key)
      .input('VALOR', sql.NVarChar(sql.MAX), defaultValue)
      .query('INSERT INTO dbo.SETTINGS (OPCION, VALOR) VALUES (@OPCION, @VALOR)');
    return defaultValue;
  }
  if (isEmptyValor(row.VALOR)) {
    await setSettingValue(pool, key, defaultValue, { skipExistsCheck: true });
    return defaultValue;
  }
  return String(row.VALOR);
}

async function setSettingValue(pool, opcion, valor, { skipExistsCheck = false } = {}) {
  const key = normalizeOpcion(opcion);
  if (!key) {
    const err = new Error('OPCION requerida');
    err.statusCode = 400;
    throw err;
  }

  const existing = await getSettingRow(pool, key);
  const valueToStore = valor === null || valor === undefined ? null : String(valor);

  if (existing) {
    const result = await pool
      .request()
      .input('OPCION', sql.VarChar, key)
      .input('VALOR', sql.NVarChar(sql.MAX), valueToStore)
      .query('UPDATE dbo.SETTINGS SET VALOR = @VALOR WHERE OPCION = @OPCION');
    if (result.rowsAffected[0] > 0) return valueToStore;
  }

  if (!existing && !skipExistsCheck) {
    await pool
      .request()
      .input('OPCION', sql.VarChar, key)
      .input('VALOR', sql.NVarChar(sql.MAX), valueToStore)
      .query('INSERT INTO dbo.SETTINGS (OPCION, VALOR) VALUES (@OPCION, @VALOR)');
    return valueToStore;
  }

  if (skipExistsCheck) {
    const result = await pool
      .request()
      .input('OPCION', sql.VarChar, key)
      .input('VALOR', sql.NVarChar(sql.MAX), valueToStore)
      .query('UPDATE dbo.SETTINGS SET VALOR = @VALOR WHERE OPCION = @OPCION');
    if (result.rowsAffected[0] === 0) {
      const err = new Error(`Configuración no encontrada: ${key}`);
      err.statusCode = 404;
      throw err;
    }
    return valueToStore;
  }

  const err = new Error(`Configuración no encontrada: ${key}`);
  err.statusCode = 404;
  throw err;
}

async function getSettingSino(pool, opcion, options) {
  const raw = await getSettingValue(pool, opcion, options);
  return normalizeSino(raw ?? 'NO');
}

async function getSettingSolicitaClaveCambiarPrecios(pool, options) {
  let raw = await getSettingValue(pool, SETTING_OPCION.SOLICITA_CLAVE_CAMBIAR_PRECIOS, options);
  if (raw == null) {
    raw = await getSettingValue(
      pool,
      SETTING_OPCION.NO_SOLICITA_CLAVE_CAMBIAR_PRECIOS_LEGACY,
      options
    );
  }
  return normalizeSino(raw ?? SETTING_DEFAULTS[SETTING_OPCION.SOLICITA_CLAVE_CAMBIAR_PRECIOS] ?? 'SI');
}

/** UI/API: PRECIO custom si PERMITE CAMBIAR = SI o «Solicita clave…» = NO. */
async function effectivePermiteCambiarPrecioPedidos(pool) {
  const [permite, solicitaClave] = await Promise.all([
    getSettingSino(pool, SETTING_OPCION.PERMITE_CAMBIAR_PRECIO_PEDIDOS),
    getSettingSolicitaClaveCambiarPrecios(pool),
  ]);
  if (permite === 'SI' || solicitaClave === 'NO') return 'SI';
  return 'NO';
}

async function getSettingConcre(pool, opcion, options) {
  const raw = await getSettingValue(pool, opcion, options);
  return normalizeConcre(raw ?? 'CON');
}

async function getSettingFormatoImpresion(pool, opcion, options) {
  await ensureSettingDefault(pool, opcion || SETTING_OPCION.FORMATO_IMPRESION);
  const raw = await getSettingValue(pool, opcion || SETTING_OPCION.FORMATO_IMPRESION, options);
  return normalizeFormatoImpresion(raw ?? 'CARTA');
}

async function getSettingGuardadoFotos(pool, opcion, options) {
  await ensureSettingDefault(pool, opcion || SETTING_OPCION.GUARDADO_FOTOS);
  const raw = await getSettingValue(pool, opcion || SETTING_OPCION.GUARDADO_FOTOS, options);
  return normalizeGuardadoFotos(raw ?? 'LOCAL');
}

async function getSettingMuestraFormatoFelOnline(pool, opcion, options) {
  await ensureSettingDefault(pool, opcion || SETTING_OPCION.MUESTRA_FORMATO_FEL_ONLINE);
  const raw = await getSettingValue(pool, opcion || SETTING_OPCION.MUESTRA_FORMATO_FEL_ONLINE, options);
  return normalizeMuestraFormatoFelOnline(raw ?? 'NO');
}

async function getSettingCertificaAlFinalizar(pool, opcion, options) {
  await ensureSettingDefault(pool, opcion || SETTING_OPCION.CERTIFICA_AL_FINALIZAR);
  const raw = await getSettingValue(pool, opcion || SETTING_OPCION.CERTIFICA_AL_FINALIZAR, options);
  return normalizeSino(raw ?? 'NO');
}

async function getSettingPermiteFraccionamientoFacturas(pool, opcion, options) {
  await ensureSettingDefault(pool, opcion || SETTING_OPCION.PERMITE_FRACCIONAMIENTO_FACTURAS);
  const raw = await getSettingValue(
    pool,
    opcion || SETTING_OPCION.PERMITE_FRACCIONAMIENTO_FACTURAS,
    options
  );
  return normalizeSino(raw ?? 'SI');
}

async function getSettingFacturaSePasaAFraccionamientoAutom(pool, opcion, options) {
  await ensureSettingDefault(pool, opcion || SETTING_OPCION.FACTURA_SE_PASA_A_FRACCIONAMIENTO_AUTOM);
  const raw = await getSettingValue(
    pool,
    opcion || SETTING_OPCION.FACTURA_SE_PASA_A_FRACCIONAMIENTO_AUTOM,
    options
  );
  return normalizeSino(raw ?? 'NO');
}

async function getSettingControlAsistenciaAlmuerzo(pool, opcion, options) {
  await ensureSettingDefault(pool, opcion || SETTING_OPCION.CONTROL_ASISTENCIA_ALMUERZO);
  const raw = await getSettingValue(pool, opcion || SETTING_OPCION.CONTROL_ASISTENCIA_ALMUERZO, options);
  return normalizeSino(raw ?? 'NO');
}

async function getSettingEstiloLogin(pool, opcion, options) {
  await ensureSettingDefault(pool, opcion || SETTING_OPCION.ESTILO_DEL_LOGIN);
  const raw = await getSettingValue(pool, opcion || SETTING_OPCION.ESTILO_DEL_LOGIN, options);
  return normalizeEstiloLogin(raw ?? 'TEMA');
}

async function getSettingTipofacFinalizado(pool, opcion, options) {
  await ensureSettingDefault(pool, opcion || SETTING_OPCION.DEFAULT_TIPO_DOCUMENTO_FINALIZADO);
  const raw = await getSettingValue(
    pool,
    opcion || SETTING_OPCION.DEFAULT_TIPO_DOCUMENTO_FINALIZADO,
    options
  );
  return normalizeTipofacFinalizado(raw ?? 'FEF');
}

async function getSettingTomarDatosTipodocVentas(pool, opcion, options) {
  await ensureSettingDefault(pool, opcion || SETTING_OPCION.DEFAULT_TOMAR_DATOS_TIPODOC_VENTAS);
  const raw = await getSettingValue(
    pool,
    opcion || SETTING_OPCION.DEFAULT_TOMAR_DATOS_TIPODOC_VENTAS,
    options
  );
  return normalizeTomarDatosTipodocVentas(raw ?? 'TODOS');
}

async function getSettingTomarDatosTipodocCompras(pool, opcion, options) {
  await ensureSettingDefault(pool, opcion || SETTING_OPCION.DEFAULT_TOMAR_DATOS_TIPODOC_COMPRAS);
  const raw = await getSettingValue(
    pool,
    opcion || SETTING_OPCION.DEFAULT_TOMAR_DATOS_TIPODOC_COMPRAS,
    options
  );
  return normalizeTomarDatosTipodocCompras(raw ?? 'TODOS');
}

function isDocLineasOrdenOpcion(opcion) {
  return (
    opcion === SETTING_OPCION.ORDEN_DOCUMENTOS_VENTA ||
    opcion === SETTING_OPCION.ORDEN_DOCUMENTOS_INVENTARIO
  );
}

async function getSettingDocLineasOrden(pool, opcion, options) {
  const key =
    opcion === SETTING_OPCION.ORDEN_DOCUMENTOS_INVENTARIO
      ? SETTING_OPCION.ORDEN_DOCUMENTOS_INVENTARIO
      : SETTING_OPCION.ORDEN_DOCUMENTOS_VENTA;
  await ensureSettingDefault(pool, key);
  const raw = await getSettingValue(pool, opcion || key, options);
  return normalizeDocLineasOrden(raw ?? 'POR INGRESO');
}

async function verifySettingPass(pool, pass, opcion = SETTING_OPCION.CLAVE_ADMIN) {
  const stored = await getSettingValue(pool, opcion);
  if (stored === null) return false;
  return String(pass ?? '') === stored;
}

module.exports = {
  SETTING_OPCION,
  SETTING_DEFAULTS,
  normalizeOpcion,
  normalizeSino,
  normalizeConcre,
  normalizeFormatoImpresion,
  normalizeGuardadoFotos,
  normalizeMuestraFormatoFelOnline,
  normalizeTipofacFinalizado,
  normalizeTomarDatosTipodocVentas,
  normalizeTomarDatosTipodocCompras,
  normalizeDocLineasOrden,
  ORDEN_DOC_LINEAS_VALIDOS,
  normalizeEstiloLogin,
  isDocLineasOrdenOpcion,
  getSettingDocLineasOrden,
  getSettingValue,
  getSettingSino,
  getSettingSolicitaClaveCambiarPrecios,
  effectivePermiteCambiarPrecioPedidos,
  getSettingConcre,
  getSettingFormatoImpresion,
  getSettingGuardadoFotos,
  getSettingMuestraFormatoFelOnline,
  getSettingCertificaAlFinalizar,
  getSettingPermiteFraccionamientoFacturas,
  getSettingFacturaSePasaAFraccionamientoAutom,
  getSettingTipofacFinalizado,
  getSettingTomarDatosTipodocVentas,
  getSettingTomarDatosTipodocCompras,
  getSettingControlAsistenciaAlmuerzo,
  getSettingEstiloLogin,
  setSettingValue,
  verifySettingPass,
  ensureSettingDefault,
  buildConfigGeneralBootstrap,
};
