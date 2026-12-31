const { FEL_NS, CFC_NS, CNO_NS, FEL_ANULACION_NS } = require('./constants');
const { fechaIsoFromRow, fechaIsoFromFelFecha } = require('../documento-fecha');
const { satTipoFromTipodoc, normalizeTipodoc } = require('./tipo-documento');
const {
  isTipodocFelPequenoCertificable,
  normalizeRegimenFel,
  REGIMEN_FEL_PEQ,
} = require('../tipodoc-fpc');
const { buildAdendaXml } = require('./adendas');
const {
  escapeXml,
  cleanNit,
  normalizeReceptorIdFel,
  formatFelDateTime,
  formatFelDateOnly,
  splitIvaFromTotal,
  roundMoney,
  buildNumeroAcceso,
} = require('./utils');

const MEDIDA_FEL_MAP = {
  UNIDAD: 'UNI',
  UNIDADES: 'UNI',
  UNID: 'UNI',
  LIBRA: 'LB',
  LIBRAS: 'LB',
  KILO: 'KG',
  KILOS: 'KG',
  KILOGRAMO: 'KG',
  GRAMO: 'GR',
  GRAMOS: 'GR',
  CAJA: 'CAJ',
  CAJAS: 'CAJ',
  DOCENA: 'DOC',
  METRO: 'M',
  METROS: 'M',
  LITRO: 'L',
  LITROS: 'L',
  GALON: 'GAL',
  GALONES: 'GAL',
  PAR: 'PAR',
  PARES: 'PAR',
  BOLSA: 'BOL',
  BOLSAS: 'BOL',
  TABLETA: 'TAB',
  TABLETAS: 'TAB',
  CAPSULA: 'CAP',
  CAPSULAS: 'CAP',
};

function lineUnidad(line) {
  const raw = String(line.CODMEDIDA || 'UNI').trim().toUpperCase();
  if (!raw) return 'UNI';
  if (raw.length <= 3) return raw;
  if (MEDIDA_FEL_MAP[raw]) return MEDIDA_FEL_MAP[raw];
  return raw.slice(0, 3);
}

function lineIsExempt(line) {
  return Number(line.EXENTO) > 0;
}

function lineBienServicio(line) {
  return String(line.TIPOPROD || 'P').trim().toUpperCase() === 'S' ? 'S' : 'B';
}

/**
 * Frases/escenarios desde dbo.FEL_CREDENCIALES (por EMPNIT).
 * Cada par con TipoFrase y CodigoEscenario en 0 se omite (solo una o dos frases según cliente).
 */
function fraseFelPair(fraseRaw, escenarioRaw) {
  const frase = Number(fraseRaw);
  const escenario = Number(escenarioRaw);
  if (!Number.isFinite(frase) || !Number.isFinite(escenario)) return null;
  if (frase <= 0 || escenario <= 0) return null;
  return { frase, escenario };
}

/** Identificador de revisión del generador XML (diagnóstico / preview). */
const FEL_XML_BUILD_ID = '2026-03-exento-gen-v5';

/** TipoFrase 4 — SAT: exento / no afecto al IVA (solo si hay líneas con EXENTO en catálogo). */
const FRASE_FEL_EXENTO_IVA = 4;
/** Escenario 9 — Art. 7 num. 15 (medicamentos genéricos o alternativos de origen natural). */
const ESCENARIO_FEL_EXENTO_MEDICAMENTOS = 9;

/** Toda frase tipo 4 en FACT local usa el escenario de medicamentos genéricos (sin config por empresa). */
function normalizeFrasePairsForSat(pairs) {
  return pairs.map((p) => {
    if (p.frase === FRASE_FEL_EXENTO_IVA) {
      return { frase: FRASE_FEL_EXENTO_IVA, escenario: ESCENARIO_FEL_EXENTO_MEDICAMENTOS };
    }
    return p;
  });
}

function felXmlDiagnostics(xml) {
  const s = String(xml || '');
  const frases = [];
  const re = /CodigoEscenario="(\d+)"\s+TipoFrase="(\d+)"/g;
  let m;
  while ((m = re.exec(s))) {
    frases.push({ escenario: Number(m[1]), tipo: Number(m[2]) });
  }
  return {
    buildId: FEL_XML_BUILD_ID,
    idReceptor: (s.match(/\bIDReceptor="([^"]+)"/) || [])[1] || null,
    afiliacionIva: (s.match(/\bAfiliacionIVA="([^"]+)"/) || [])[1] || null,
    hasTotalImpuestos: s.includes('<dte:TotalImpuestos>'),
    totalIva: (s.match(/TotalMontoImpuesto="([^"]+)"/) || [])[1] || null,
    frases,
  };
}

function buildFrasesXml(cred, { tieneLineasExentas = false } = {}) {
  let pairs = [
    fraseFelPair(cred.EMISOR_FRASE, cred.EMISOR_ESCENARIO),
    fraseFelPair(cred.EMISOR_FRASE2, cred.EMISOR_ESCENARIO2),
  ].filter(Boolean);

  if (tieneLineasExentas && !pairs.some((p) => p.frase === FRASE_FEL_EXENTO_IVA)) {
    pairs.push({ frase: FRASE_FEL_EXENTO_IVA, escenario: ESCENARIO_FEL_EXENTO_MEDICAMENTOS });
  }

  pairs = normalizeFrasePairsForSat(pairs);

  if (!pairs.length) return '';
  return `<dte:Frases>${pairs
    .map(
      (p) => `<dte:Frase CodigoEscenario="${p.escenario}" TipoFrase="${p.frase}" />`
    )
    .join('')}</dte:Frases>`;
}

function buildItemsXml(lines, ivaFactor = 1.12, { regimenPeq = false } = {}) {
  let totalIva = 0;
  const items = lines
    .map((line, index) => {
      const numeroLinea = index + 1;
      const cantidad = roundMoney(line.TOTALUNIDADES || line.CANTIDAD || 0, 4);
      const total = roundMoney(line.TOTALPRECIO || 0);
      const unit = cantidad > 0 ? roundMoney(total / cantidad) : roundMoney(line.PRECIO || 0);
      const exempt = regimenPeq || lineIsExempt(line);
      const tax = splitIvaFromTotal(total, !exempt, ivaFactor);
      if (!exempt) totalIva += tax.iva;

      let impuestos = '';
      if (!regimenPeq) {
        if (exempt) {
          const montoExento = roundMoney(total);
          impuestos = `<dte:Impuestos>
            <dte:Impuesto>
              <dte:NombreCorto>IVA</dte:NombreCorto>
              <dte:CodigoUnidadGravable>2</dte:CodigoUnidadGravable>
              <dte:MontoGravable>${montoExento.toFixed(6)}</dte:MontoGravable>
              <dte:MontoImpuesto>0.000000</dte:MontoImpuesto>
            </dte:Impuesto>
          </dte:Impuestos>`;
        } else {
          impuestos = `<dte:Impuestos>
            <dte:Impuesto>
              <dte:NombreCorto>IVA</dte:NombreCorto>
              <dte:CodigoUnidadGravable>1</dte:CodigoUnidadGravable>
              <dte:MontoGravable>${tax.gravable.toFixed(6)}</dte:MontoGravable>
              <dte:MontoImpuesto>${tax.iva.toFixed(6)}</dte:MontoImpuesto>
            </dte:Impuesto>
          </dte:Impuestos>`;
        }
      }

      return `<dte:Item BienOServicio="${lineBienServicio(line)}" NumeroLinea="${numeroLinea}">
        <dte:Cantidad>${cantidad.toFixed(4)}</dte:Cantidad>
        <dte:UnidadMedida>${escapeXml(lineUnidad(line))}</dte:UnidadMedida>
        <dte:Descripcion>${escapeXml(line.DESPROD || line.CODPROD)}</dte:Descripcion>
        <dte:PrecioUnitario>${unit.toFixed(6)}</dte:PrecioUnitario>
        <dte:Precio>${total.toFixed(6)}</dte:Precio>
        <dte:Descuento>0.000000</dte:Descuento>
        ${impuestos}
        <dte:Total>${total.toFixed(6)}</dte:Total>
      </dte:Item>`;
    })
    .join('');

  return { itemsXml: items, totalIva: roundMoney(totalIva) };
}

function buildTotalesXml(granTotal, totalIva, { regimenPeq = false } = {}) {
  if (regimenPeq) {
    return `<dte:Totales>
    <dte:GranTotal>${roundMoney(granTotal).toFixed(6)}</dte:GranTotal>
  </dte:Totales>`;
  }
  const ivaHdr = roundMoney(totalIva);
  return `<dte:Totales>
      <dte:TotalImpuestos>
        <dte:TotalImpuesto NombreCorto="IVA" TotalMontoImpuesto="${ivaHdr.toFixed(6)}" />
      </dte:TotalImpuestos>
      <dte:GranTotal>${roundMoney(granTotal).toFixed(6)}</dte:GranTotal>
    </dte:Totales>`;
}

function buildComplementoAbonosCambiaria(header, numeroAbono = 1, idComplemento = '1') {
  const total = roundMoney(header.TOTALPRECIO || 0);
  const venc = formatFelDateOnly(header.VENCIMIENTO || header.FECHA);
  const numAbono = Math.max(1, Math.min(999, Math.trunc(Number(numeroAbono) || 1)));
  return `<dte:Complementos>
    <dte:Complemento IDComplemento="${escapeXml(String(idComplemento))}" NombreComplemento="Cambiaria" URIComplemento="${CFC_NS}">
      <cfc:AbonosFacturaCambiaria xmlns:cfc="${CFC_NS}" Version="1">
        <cfc:Abono>
          <cfc:NumeroAbono>${numAbono}</cfc:NumeroAbono>
          <cfc:FechaVencimiento>${escapeXml(venc)}</cfc:FechaVencimiento>
          <cfc:MontoAbono>${total.toFixed(6)}</cfc:MontoAbono>
        </cfc:Abono>
      </cfc:AbonosFacturaCambiaria>
    </dte:Complemento>
  </dte:Complementos>`;
}

function buildComplementoCambiaria(header) {
  return buildComplementoAbonosCambiaria(header, 1, '1');
}

function felDocumentoOrigenFecha(referencia) {
  // Prioridad: fecha leída del XML certificado en Infile/SAT; luego FEL_FECHA; no FECHA contable.
  const fromSat = String(referencia?.FEL_FECHA_EMISION_SAT || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(fromSat)) return fromSat;

  const fecha = fechaIsoFromFelFecha(referencia?.FEL_FECHA);
  if (fecha) return fecha;
  const err = new Error(
    'La factura origen no tiene FEL_FECHA de SAT; no se puede armar FechaEmisionDocumentoOrigen'
  );
  err.statusCode = 400;
  throw err;
}

function buildComplementoReferenciasNota(header, referencia) {
  const uuid = String(referencia.FEL_UUDI || '').trim();
  const serie = String(referencia.FEL_SERIE || '').trim();
  const numero = String(referencia.FEL_NUMERO || '').trim();
  if (!serie || !numero) {
    const err = new Error(
      'La factura origen no tiene FEL_SERIE/FEL_NUMERO de SAT; no se puede armar la nota de crédito'
    );
    err.statusCode = 400;
    throw err;
  }
  const fecha = felDocumentoOrigenFecha(referencia);
  const motivo = String(header.OBS || 'Anulación / ajuste').trim() || 'Ajuste';
  console.info(
    '[FEL NCRE] FechaEmisionDocumentoOrigen=',
    fecha,
    'FEL_FECHA=',
    String(referencia?.FEL_FECHA || '').trim()
  );
  return `<dte:Complementos>
    <dte:Complemento IDComplemento="ReferenciasNota" NombreComplemento="ReferenciasNota" URIComplemento="${CNO_NS}">
      <cno:ReferenciasNota xmlns:cno="${CNO_NS}" Version="1"
        NumeroAutorizacionDocumentoOrigen="${escapeXml(uuid)}"
        FechaEmisionDocumentoOrigen="${escapeXml(fecha)}"
        MotivoAjuste="${escapeXml(motivo)}"
        SerieDocumentoOrigen="${escapeXml(serie)}"
        NumeroDocumentoOrigen="${escapeXml(numero)}" />
    </dte:Complemento>
  </dte:Complementos>`;
}

function afiliacionIva(regimenFel, tipodoc) {
  if (isTipodocFelPequenoCertificable(tipodoc)) return 'PEQ';
  if (normalizeRegimenFel(regimenFel) === REGIMEN_FEL_PEQ) return 'PEQ';
  return 'GEN';
}

function felEmisionDateTime(header) {
  const felFecha = String(header.FEL_FECHA || '').trim();
  if (felFecha.includes('T')) return felFecha;

  const iso = fechaIsoFromRow(header);
  const now = new Date();
  let hora = Number(header.HORA);
  let minuto = Number(header.MINUTO);
  if (!Number.isFinite(hora) || hora < 0 || hora > 23) hora = now.getHours();
  if (!Number.isFinite(minuto) || minuto < 0 || minuto > 59) minuto = now.getMinutes();
  const pad = (n) => String(n).padStart(2, '0');

  if (iso) {
    // Guatemala sin DST: -06:00. Evita desfase al construir desde DATE UTC.
    return `${iso}T${pad(hora)}:${pad(minuto)}:00-06:00`;
  }

  return formatFelDateTime(now);
}

function buildAnulacionXml({ cred, header, motivo }) {
  const uuid = String(header.FEL_UUDI || '').trim();
  const nitEmisor = cleanNit(cred.EMISOR_NIT);
  const receptorId = normalizeReceptorIdFel(header.DOC_NIT);
  const fechaEmision = felEmisionDateTime(header);
  const fechaAnulacion = formatFelDateTime(new Date());
  const motivoAnulacion = String(motivo ?? '').trim().slice(0, 255) || 'Anulacion de documento';

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<dte:GTAnulacionDocumento xmlns:dte="${FEL_ANULACION_NS}" Version="0.1">
  <dte:SAT>
    <dte:AnulacionDTE ID="DatosCertificados">
      <dte:DatosGenerales
        ID="DatosAnulacion"
        NumeroDocumentoAAnular="${escapeXml(uuid)}"
        NITEmisor="${escapeXml(nitEmisor)}"
        IDReceptor="${escapeXml(receptorId)}"
        FechaEmisionDocumentoAnular="${escapeXml(fechaEmision)}"
        FechaHoraAnulacion="${escapeXml(fechaAnulacion)}"
        MotivoAnulacion="${escapeXml(motivoAnulacion)}" />
    </dte:AnulacionDTE>
  </dte:SAT>
</dte:GTAnulacionDocumento>`;

  return { xml, uuid, fechaAnulacion };
}

function buildFelXml({
  empnit,
  cred,
  header,
  lines,
  referencia,
  ivaFactor = 1.12,
  adendaContext,
  adendaSlots,
  regimenFel,
}) {
  const tipodoc = normalizeTipodoc(header.TIPODOC);
  const headerFel = {
    ...header,
    DOC_NIT: normalizeReceptorIdFel(header.DOC_NIT),
  };
  /** Solo FPC: DTE FPEQ, AfiliacionIVA PEQ y líneas sin IVA (coherencia validada con régimen empresa al certificar). */
  const regimenPeq = isTipodocFelPequenoCertificable(tipodoc);
  const satTipo = satTipoFromTipodoc(header.TIPODOC);
  const fechaEmision = felEmisionDateTime(headerFel);
  const numeroAcceso = buildNumeroAcceso(empnit, headerFel.CODDOC, headerFel.CORRELATIVO);
  const itemOpts = { regimenPeq };
  const tieneLineasExentas =
    !regimenPeq && lines.some((ln) => lineIsExempt(ln));
  const { itemsXml, totalIva } = buildItemsXml(lines, ivaFactor, itemOpts);
  const granTotal = roundMoney(headerFel.TOTALPRECIO || 0);
  const receptorId = normalizeReceptorIdFel(headerFel.DOC_NIT);
  const receptorNombre = String(headerFel.DOC_NOMCLIE || 'CONSUMIDOR FINAL').trim() || 'CONSUMIDOR FINAL';
  const receptorDir = String(headerFel.DOC_DIRCLIE || headerFel.CLI_DIR || 'CIUDAD').trim() || 'CIUDAD';
  const municipio = String(cred.EMISOR_MUNICIPIO || 'GUATEMALA').trim();
  const departamento = String(cred.EMISOR_DEPARTAMENTO || 'GUATEMALA').trim();
  const postal = String(cred.EMISOR_CODIGOPOSTAL || '01001').trim();

  let extraBlocks = '';
  if (satTipo === 'FCAM') extraBlocks += buildComplementoCambiaria(headerFel);
  if (satTipo === 'NCRE' && referencia) extraBlocks += buildComplementoReferenciasNota(headerFel, referencia);

  let afiliacion = afiliacionIva(regimenFel, tipodoc);
  if (afiliacion === 'EXE') afiliacion = 'GEN';
  const adendaXml = buildAdendaXml(headerFel, adendaContext, adendaSlots);

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<dte:GTDocumento xmlns:dte="${FEL_NS}" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" Version="0.1" xsi:schemaLocation="${FEL_NS} GT_Documento-0.2.1.xsd">
  <dte:SAT ClaseDocumento="dte">
    <dte:DTE ID="DatosCertificados">
      <dte:DatosEmision ID="DatosEmision">
        <dte:DatosGenerales CodigoMoneda="GTQ" FechaHoraEmision="${fechaEmision}" NumeroAcceso="${escapeXml(numeroAcceso)}" Tipo="${satTipo}" />
        <dte:Emisor AfiliacionIVA="${afiliacion}" CodigoEstablecimiento="${escapeXml(cred.EMISOR_CODIGOESTABLECIMIENTO || '1')}" CorreoEmisor="" NITEmisor="${escapeXml(cleanNit(cred.EMISOR_NIT))}" NombreComercial="${escapeXml(cred.EMISOR_NOMBRECOMECIAL || cred.EMISOR_NOMBRE)}" NombreEmisor="${escapeXml(cred.EMISOR_NOMBRE)}">
          <dte:DireccionEmisor>
            <dte:Direccion>${escapeXml(cred.EMISOR_DIRECCION || 'CIUDAD')}</dte:Direccion>
            <dte:CodigoPostal>${escapeXml(postal)}</dte:CodigoPostal>
            <dte:Municipio>${escapeXml(municipio)}</dte:Municipio>
            <dte:Departamento>${escapeXml(departamento)}</dte:Departamento>
            <dte:Pais>GT</dte:Pais>
          </dte:DireccionEmisor>
        </dte:Emisor>
        <dte:Receptor IDReceptor="${escapeXml(receptorId)}" NombreReceptor="${escapeXml(receptorNombre)}" CorreoReceptor="">
          <dte:DireccionReceptor>
            <dte:Direccion>${escapeXml(receptorDir)}</dte:Direccion>
            <dte:CodigoPostal>${escapeXml(postal)}</dte:CodigoPostal>
            <dte:Municipio>${escapeXml(municipio)}</dte:Municipio>
            <dte:Departamento>${escapeXml(departamento)}</dte:Departamento>
            <dte:Pais>GT</dte:Pais>
          </dte:DireccionReceptor>
        </dte:Receptor>
        ${buildFrasesXml(cred, { tieneLineasExentas })}
        <dte:Items>${itemsXml}</dte:Items>
        ${buildTotalesXml(granTotal, totalIva, itemOpts)}
        ${extraBlocks}
      </dte:DatosEmision>
    </dte:DTE>
    ${adendaXml}
  </dte:SAT>
</dte:GTDocumento>`;

  return { xml, numeroAcceso, satTipo };
}

module.exports = {
  buildFelXml,
  buildAnulacionXml,
  FEL_XML_BUILD_ID,
  felXmlDiagnostics,
};
