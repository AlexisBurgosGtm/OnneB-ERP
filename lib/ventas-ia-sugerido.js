/**
 * Sugerencias de productos complementarios (Grok) en documentos de venta.
 */
const { STATUS_ANULADO, SQL_TIPODOC_REPORTES_SI } = require('./documento-status');
const { SQL_TIPODOC_VENTA_IN, SQL_SIGNO_LINEA_IMPORTE } = require('./reportes-ventas-neto');
const { loadEmpresaGiro } = require('./empresa-giro');

const SYSTEM = `Eres asesor comercial de un ERP en Guatemala (OnneB).
Recibirás: giro comercial de la empresa, líneas del pedido actual (puede estar vacío), uso previsto de la mercadería (si el usuario lo indicó), historial reciente del cliente (si aplica) y una muestra del catálogo.
Objetivo: sugerir 5 a 8 productos del catálogo que complementen el pedido o cubran el uso indicado (upsell/cross-sell), alineados al giro del negocio, al uso y al historial del cliente.
Reglas:
- Solo códigos que existan en catalogoMuestra.
- No repetir productos ya en el pedido.
- Ignora existencias (puede sugerir aunque stock sea 0).
- Si pedidoActual está vacío pero hay usoMercaderia, prioriza productos del catálogo adecuados para ese uso.
- Si no hay historial de cliente (consumidor final), basa solo en pedido + uso + giro + catálogo.
- Markdown en español: ## Sugerencias iA, luego lista numerada con **código — descripción**: motivo breve (1 línea).
Al final del texto, agrega exactamente un bloque JSON (en fence \`\`\`json) con todos los códigos sugeridos:
{"codigosSugeridos":["COD1","COD2"]}
Sé práctico, sin párrafos largos.`;

function isConsumidorFinal({ codcliente, nit, nombre } = {}) {
  const cod = Number(codcliente);
  if (Number.isFinite(cod) && cod === 1) return true;
  const n = String(nit || '').trim().toUpperCase().replace(/\s/g, '');
  if (n === 'CF' || n === 'C/F') return true;
  const nom = String(nombre || '').trim().toUpperCase();
  if (nom.includes('CONSUMIDOR FINAL')) return true;
  return false;
}

async function fetchCatalogoMuestra(pool, sql, empnit, limit = 120) {
  const result = await pool
    .request()
    .input('EMPNIT', sql.VarChar, empnit)
    .input('LIM', sql.Int, limit)
    .query(`
      SELECT TOP (@LIM)
        LTRIM(RTRIM(p.CODPROD)) AS codprod,
        LTRIM(RTRIM(ISNULL(p.DESPROD, ''))) AS desprod,
        LTRIM(RTRIM(ISNULL(m.DESMARCA, ''))) AS desmarca,
        ISNULL(px.PRECIO, 0) AS precio
      FROM dbo.PRODUCTOS p
      LEFT JOIN dbo.Marcas m ON p.EMPNIT = m.EMPNIT AND p.CODMARCA = m.CODMARCA
      OUTER APPLY (
        SELECT TOP 1 ISNULL(pr.PRECIO, 0) AS PRECIO
        FROM dbo.PRECIOS pr
        WHERE pr.EMPNIT = p.EMPNIT
          AND pr.CODPROD = p.CODPROD
          AND UPPER(RTRIM(ISNULL(pr.HABILITADO, 'SI'))) = 'SI'
        ORDER BY
          CASE WHEN UPPER(LTRIM(RTRIM(ISNULL(pr.CODMEDIDA, '')))) IN ('UN', 'UND', 'U') THEN 0 ELSE 1 END,
          pr.CODMEDIDA
      ) px
      LEFT JOIN (
        SELECT
          LTRIM(RTRIM(dp.CODPROD)) AS codprod,
          ISNULL(SUM(${SQL_SIGNO_LINEA_IMPORTE}), 0) AS venta120
        FROM dbo.DOCPRODUCTOS dp
        INNER JOIN dbo.DOCUMENTOS d ON dp.EMPNIT = d.EMPNIT AND dp.CODDOC = d.CODDOC AND dp.CORRELATIVO = d.CORRELATIVO
        INNER JOIN dbo.TIPODOCUMENTOS t ON t.EMPNIT = d.EMPNIT AND t.CODDOC = d.CODDOC
        WHERE d.EMPNIT = @EMPNIT
          AND CAST(d.FECHA AS DATE) >= DATEADD(DAY, -120, CAST(GETDATE() AS DATE))
          AND ISNULL(d.STATUS, '') <> '${STATUS_ANULADO}'
          AND t.TIPODOC IN (${SQL_TIPODOC_VENTA_IN})
          AND ${SQL_TIPODOC_REPORTES_SI}
        GROUP BY LTRIM(RTRIM(dp.CODPROD))
      ) v ON v.codprod = LTRIM(RTRIM(p.CODPROD))
      WHERE p.EMPNIT = @EMPNIT
        AND LTRIM(RTRIM(ISNULL(p.CODPROD, ''))) <> ''
        AND UPPER(RTRIM(ISNULL(p.HABILITADO, 'SI'))) = 'SI'
      ORDER BY ISNULL(v.venta120, 0) DESC, LTRIM(RTRIM(p.CODPROD))
    `);
  return (result.recordset || []).map((r) => ({
    codprod: r.codprod,
    desprod: r.desprod,
    desmarca: r.desmarca || null,
    precio: Math.round((Number(r.precio) || 0) * 100) / 100,
  }));
}

async function fetchHistorialCliente(pool, sql, empnit, codcliente, maxLineas = 24) {
  const cod = Number(codcliente);
  if (!Number.isFinite(cod) || cod <= 0) return [];
  const result = await pool
    .request()
    .input('EMPNIT', sql.VarChar, empnit)
    .input('CODCLIENTE', sql.Int, cod)
    .input('MAXL', sql.Int, maxLineas)
    .query(`
      SELECT TOP (@MAXL)
        CAST(d.FECHA AS DATE) AS fecha,
        LTRIM(RTRIM(dp.CODPROD)) AS codprod,
        LTRIM(RTRIM(ISNULL(dp.DESPROD, ''))) AS desprod,
        ABS(ISNULL(dp.TOTALUNIDADES, 0)) AS unidades
      FROM dbo.DOCPRODUCTOS dp
      INNER JOIN dbo.DOCUMENTOS d ON dp.EMPNIT = d.EMPNIT AND dp.CODDOC = d.CODDOC AND dp.CORRELATIVO = d.CORRELATIVO
      INNER JOIN dbo.TIPODOCUMENTOS t ON t.EMPNIT = d.EMPNIT AND t.CODDOC = d.CODDOC
      WHERE d.EMPNIT = @EMPNIT
        AND d.CODCLIENTE = @CODCLIENTE
        AND ISNULL(d.STATUS, '') <> '${STATUS_ANULADO}'
        AND t.TIPODOC IN (${SQL_TIPODOC_VENTA_IN})
        AND ${SQL_TIPODOC_REPORTES_SI}
        AND (${SQL_SIGNO_LINEA_IMPORTE}) > 0
      ORDER BY d.FECHA DESC, dp.ID DESC
    `);
  return (result.recordset || []).map((r) => ({
    fecha: r.fecha,
    codprod: r.codprod,
    desprod: r.desprod,
    unidades: Number(r.unidades) || 0,
  }));
}

async function buildSugeridoPayload(pool, sql, empnit, body) {
  const lineas = Array.isArray(body.lineas) ? body.lineas : [];
  const pedidoActual = lineas
    .map((l) => ({
      codprod: String(l.codprod || l.CODPROD || '').trim(),
      desprod: String(l.desprod || l.DESPROD || '').trim(),
      cantidad: Number(l.cantidad ?? l.TOTALUNIDADES) || null,
    }))
    .filter((l) => l.codprod || l.desprod);

  const cliente = {
    codcliente: body.codcliente ?? body.CODCLIENTE,
    nit: body.nit ?? body.DOC_NIT,
    nombre: body.nombreCliente ?? body.DOC_NOMCLIE,
  };

  const [giro, catalogoMuestra] = await Promise.all([
    loadEmpresaGiro(pool, empnit),
    fetchCatalogoMuestra(pool, sql, empnit),
  ]);

  let historialCliente = [];
  if (!isConsumidorFinal(cliente) && cliente.codcliente) {
    historialCliente = await fetchHistorialCliente(pool, sql, empnit, cliente.codcliente);
  }

  const usoMercaderia = String(body.usoMercaderia || body.uso || '').trim() || null;

  return {
    tipo: 'ventas_sugerido_ia',
    empresa: empnit,
    empresaGiro: giro,
    pedidoActual,
    pedidoVacio: pedidoActual.length === 0,
    usoMercaderia,
    cliente: isConsumidorFinal(cliente)
      ? { tipo: 'consumidor_final', nota: 'Sin historial de compras enviado' }
      : {
          codcliente: cliente.codcliente,
          nit: cliente.nit,
          nombre: cliente.nombre,
        },
    historialComprasCliente: historialCliente,
    catalogoMuestra,
    notas:
      'Catálogo truncado para optimizar tokens; sugerir solo códigos del catálogo. Si pedidoVacio es true, basa sugerencias en usoMercaderia + giro + catálogo.',
  };
}

function stripJsonFenceFromSuggestion(text) {
  const raw = String(text || '');
  return raw.replace(/```json\s*[\s\S]*?```/gi, '').trim();
}

function parseCodigosSugeridos(rawSuggestion) {
  const text = String(rawSuggestion || '');
  const fence = /```json\s*([\s\S]*?)```/i.exec(text);
  if (!fence) return [];
  try {
    const obj = JSON.parse(fence[1]);
    if (!Array.isArray(obj.codigosSugeridos)) return [];
    return [...new Set(obj.codigosSugeridos.map((c) => String(c).trim()).filter(Boolean))];
  } catch {
    return [];
  }
}

async function fetchProductosByCodigos(pool, sql, empnit, codigos) {
  const list = (codigos || []).map((c) => String(c).trim()).filter(Boolean);
  if (!list.length) return [];
  const req = pool.request().input('EMPNIT', sql.VarChar, empnit);
  const placeholders = list
    .slice(0, 40)
    .map((c, i) => {
      req.input(`C${i}`, sql.VarChar, c);
      return `@C${i}`;
    })
    .join(',');
  if (!placeholders) return [];
  const result = await req.query(`
    SELECT TOP 40
      LTRIM(RTRIM(p.CODPROD)) AS codprod,
      LTRIM(RTRIM(ISNULL(p.DESPROD, ''))) AS desprod,
      LTRIM(RTRIM(ISNULL(m.DESMARCA, ''))) AS desmarca,
      ISNULL(px.PRECIO, 0) AS precio,
      LTRIM(RTRIM(ISNULL(px.CODMEDIDA, ''))) AS codmedida
    FROM dbo.PRODUCTOS p
    LEFT JOIN dbo.Marcas m ON p.EMPNIT = m.EMPNIT AND p.CODMARCA = m.CODMARCA
    OUTER APPLY (
      SELECT TOP 1 ISNULL(pr.PRECIO, 0) AS PRECIO, LTRIM(RTRIM(ISNULL(pr.CODMEDIDA, ''))) AS CODMEDIDA
      FROM dbo.PRECIOS pr
      WHERE pr.EMPNIT = p.EMPNIT AND pr.CODPROD = p.CODPROD
        AND UPPER(RTRIM(ISNULL(pr.HABILITADO, 'SI'))) = 'SI'
      ORDER BY CASE WHEN UPPER(LTRIM(RTRIM(ISNULL(pr.CODMEDIDA, '')))) IN ('UN', 'UND', 'U') THEN 0 ELSE 1 END
    ) px
    WHERE p.EMPNIT = @EMPNIT
      AND LTRIM(RTRIM(p.CODPROD)) IN (${placeholders})
      AND UPPER(RTRIM(ISNULL(p.HABILITADO, 'SI'))) = 'SI'
  `);
  return (result.recordset || []).map((r) => ({
    codprod: r.codprod,
    desprod: r.desprod,
    desmarca: r.desmarca || null,
    precio: Math.round((Number(r.precio) || 0) * 100) / 100,
    codmedida: r.CODMEDIDA || null,
  }));
}

async function resolveSugeridosEnCatalogo(pool, sql, empnit, rawSuggestion, catalogoMuestra) {
  const codigos = parseCodigosSugeridos(rawSuggestion);
  const catalogMap = new Map(
    (catalogoMuestra || []).map((p) => [String(p.codprod).trim().toUpperCase(), p])
  );
  const missing = codigos.filter((c) => !catalogMap.has(String(c).toUpperCase()));
  let extra = [];
  if (missing.length) {
    extra = await fetchProductosByCodigos(pool, sql, empnit, missing);
    for (const p of extra) {
      catalogMap.set(String(p.codprod).trim().toUpperCase(), p);
    }
  }
  return codigos.map((cod) => {
    const hit = catalogMap.get(String(cod).toUpperCase());
    if (hit) {
      return {
        codprod: hit.codprod || cod,
        desprod: hit.desprod || '',
        precio: hit.precio,
        codmedida: hit.codmedida || null,
        enCatalogo: true,
      };
    }
    return { codprod: cod, desprod: '', precio: null, codmedida: null, enCatalogo: false };
  });
}

module.exports = {
  SYSTEM,
  isConsumidorFinal,
  buildSugeridoPayload,
  stripJsonFenceFromSuggestion,
  parseCodigosSugeridos,
  resolveSugeridosEnCatalogo,
};