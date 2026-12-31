/**
 * Edad del paciente (años y meses) — misma lógica que public/js/consultorio-edad.js
 */

function parseDateOnly(raw) {
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    const y = raw.getFullYear();
    const m = raw.getMonth() + 1;
    const d = raw.getDate();
    return new Date(y, m - 1, d);
  }
  const s = String(raw ?? '').trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const [y, m, d] = s.split('-').map((x) => parseInt(x, 10));
  const dt = new Date(y, m - 1, d);
  if (Number.isNaN(dt.getTime())) return null;
  if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return null;
  return dt;
}

function referenciaDate(refIso) {
  if (refIso) {
    const parsed = parseDateOnly(refIso);
    if (parsed) return parsed;
  }
  const t = new Date();
  return new Date(t.getFullYear(), t.getMonth(), t.getDate());
}

/**
 * @returns {{ years: number, months: number, label: string } | null}
 */
function calcEdadPaciente(fechaNacimiento, refFechaIso) {
  const birth = parseDateOnly(fechaNacimiento);
  if (!birth) return null;
  const ref = referenciaDate(refFechaIso);
  if (ref < birth) return null;
  let years = ref.getFullYear() - birth.getFullYear();
  let months = ref.getMonth() - birth.getMonth();
  const days = ref.getDate() - birth.getDate();
  if (days < 0) {
    months -= 1;
  }
  if (months < 0) {
    years -= 1;
    months += 12;
  }
  if (years < 0) return null;
  const yLabel = years === 1 ? '1 año' : `${years} años`;
  const mPart =
    months > 0 ? ` y ${months === 1 ? '1 mes' : `${months} meses`}` : years === 0 ? '0 meses' : '';
  const label = years === 0 && months === 0 ? 'Menor de 1 mes' : `${yLabel}${mPart}`;
  return { years, months, label };
}

function edadPacienteLabel(fechaNacimiento, refFechaIso) {
  return calcEdadPaciente(fechaNacimiento, refFechaIso)?.label || '—';
}

function consultaFechaRefIso(consulta) {
  const raw = consulta?.FECHA;
  if (!raw) return null;
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    const y = raw.getFullYear();
    const m = String(raw.getMonth() + 1).padStart(2, '0');
    const d = String(raw.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  const s = String(raw).trim();
  const m = s.match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : null;
}

module.exports = {
  calcEdadPaciente,
  edadPacienteLabel,
  consultaFechaRefIso,
  parseDateOnly,
};