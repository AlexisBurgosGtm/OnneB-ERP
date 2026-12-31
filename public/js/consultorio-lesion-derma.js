/**
 * Lesiones dermatológicas en consulta — historial, IA opcional y guardado manual.
 */
const ConsultorioLesionDerma = {
  _lastPrint: null,
  _iaDisponible: false,

  SINTOMAS: [
    { key: 'DOLOR', label: 'Dolor' },
    { key: 'PRURITO', label: 'Prurito (picazón)' },
    { key: 'SECRECION', label: 'Secreción' },
    { key: 'ERITEMA', label: 'Eritema' },
    { key: 'ESCAMAS', label: 'Escamas' },
    { key: 'FIEBRE', label: 'Fiebre' },
    { key: 'HINCHAZON', label: 'Hinchazón' },
    { key: 'SANGRADO', label: 'Sangrado' },
    { key: 'ULCERACION', label: 'Ulceración' },
    { key: 'CAMBIOS_COLOR', label: 'Cambios de color' },
  ],

  escapeHtml: (v) =>
    v == null
      ? ''
      : String(v)
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;'),

  codempleado(view) {
    if (view?.sessionCodempleado) {
      const c = view.sessionCodempleado();
      if (c != null && String(c).trim() !== '') return c;
    }
    if (typeof F.sessionCodEmpleado === 'function') {
      const c = F.sessionCodEmpleado();
      if (c != null && String(c).trim() !== '') return c;
    }
    const u = F.session('user') || {};
    return u.codempleado ?? u.CODEMPLEADO ?? null;
  },

  withCodempleado(view, url) {
    const c = this.codempleado(view);
    return c == null || c === '' ? url : `${url}&codempleado=${encodeURIComponent(c)}`;
  },

  resolveCodpaciente(view, container) {
    const fromState = view._paciente?.CODPACIENTE;
    if (fromState != null && Number(fromState) > 0) return Number(fromState);
    const raw = container?.querySelector('#cons-cons-pac-cod')?.value;
    const n = parseInt(String(raw || '').trim(), 10);
    return Number.isFinite(n) && n > 0 ? n : null;
  },

  apiLesionesUrl(view, codpaciente, suffix = '') {
    return this.withCodempleado(
      view,
      view.apiResource(`/pacientes/${encodeURIComponent(codpaciente)}/lesiones${suffix}`)
    );
  },

  docArchivoUrl(codpaciente, coddocumento, view) {
    const empnit = F.getEmpNit();
    let url = `/api/consultorio/pacientes/${encodeURIComponent(codpaciente)}/documentos/${encodeURIComponent(coddocumento)}/archivo?empnit=${encodeURIComponent(empnit)}&disposicion=inline`;
    const c = this.codempleado(view || {});
    if (c != null && c !== '') url += `&codempleado=${encodeURIComponent(c)}`;
    return `${url}&_=${Date.now()}`;
  },

  formatMarkdownLite(text) {
    const lines = this.escapeHtml(text || '')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .split(/\n/);
    const out = [];
    let inUl = false;
    for (const raw of lines) {
      const trimmed = raw.trim();
      if (/^#{1,3}\s+/.test(trimmed)) {
        if (inUl) {
          out.push('</ul>');
          inUl = false;
        }
        out.push(`<h6 class="mb-1 mt-2">${trimmed.replace(/^#+\s*/, '')}</h6>`);
        continue;
      }
      if (/^[-*]\s+/.test(trimmed)) {
        if (!inUl) {
          out.push('<ul class="mb-2 ps-3 small">');
          inUl = true;
        }
        out.push(`<li>${trimmed.replace(/^[-*]\s+/, '')}</li>`);
        continue;
      }
      if (inUl) {
        out.push('</ul>');
        inUl = false;
      }
      if (trimmed) out.push(`<p class="mb-1 small">${raw}</p>`);
    }
    if (inUl) out.push('</ul>');
    return out.join('\n');
  },

  mountDiagnosticoPrintBtn(container) {
    if (!container || container.querySelector('#btn-cons-derma-imprimir-lesion')) return;
    const label = container.querySelector('label[for="cons-cons-impresion"]');
    if (!label?.parentElement) return;
    if (label.parentElement.classList.contains('cons-derma-impresion-header')) return;
    const wrap = document.createElement('div');
    wrap.className =
      'cons-derma-impresion-header d-flex flex-wrap justify-content-between align-items-center gap-1 mb-0';
    label.parentNode.insertBefore(wrap, label);
    wrap.appendChild(label);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.id = 'btn-cons-derma-imprimir-lesion';
    btn.className = 'btn btn-sm btn-outline-secondary d-none';
    btn.title = 'Imprimir informe de lesión (foto + opinión IA)';
    btn.innerHTML =
      '<i class="fa-solid fa-print me-1" aria-hidden="true"></i>Imprimir lesión';
    btn.addEventListener('click', () => this.openLastPrint());
    wrap.appendChild(btn);
  },

  showPrintBtn(show) {
    document.querySelector('#btn-cons-derma-imprimir-lesion')?.classList.toggle('d-none', !show);
  },

  openPrintUrl(view, codpaciente, codlesion) {
    const url = this.apiLesionesUrl(view, codpaciente, `/${encodeURIComponent(codlesion)}/imprimir`);
    window.open(url, '_blank', 'noopener,noreferrer');
  },

  openLastPrint() {
    const p = this._lastPrint;
    if (p?.codpaciente && p?.codlesion && p?.view) {
      this.openPrintUrl(p.view, p.codpaciente, p.codlesion);
    } else {
      F.toast('No hay lesión guardada para imprimir', 'warning');
    }
  },

  async fetchIaDisponible(view) {
    try {
      const r = await F.fetchJson(view.apiUrl('/ia-disponible'), { cache: 'no-store' });
      return Boolean(r?.disponible);
    } catch {
      return false;
    }
  },

  renderPanelHost() {
    return `
      <div class="card shadow-sm mb-2 cons-cons-compact" id="cons-cons-derma-lesiones-card">
        <div class="card-header py-1 d-flex flex-wrap justify-content-between align-items-center gap-1">
          <strong class="small">
            <i class="fa-solid fa-images me-1 text-secondary" aria-hidden="true"></i>
            Historial de fotos (lesiones)
          </strong>
          <button type="button" class="btn btn-sm btn-primary" id="btn-cons-derma-nueva-lesion" disabled>
            <i class="fa-solid fa-plus me-1" aria-hidden="true"></i>Nueva lesión
          </button>
        </div>
        <div class="card-body py-2" id="cons-cons-derma-lesiones-body">
          <p class="small text-muted mb-0">Seleccione un paciente para ver o registrar lesiones.</p>
        </div>
      </div>`;
  },

  renderLesionesList(rows, view, codpaciente, iaDisponible) {
    if (!rows.length) {
      return '<p class="small text-muted mb-0">Sin lesiones en el historial de este paciente.</p>';
    }
    return rows
      .map((row) => {
        const thumb =
          row.CODDOCUMENTO && codpaciente
            ? `<img src="${this.escapeHtml(this.docArchivoUrl(codpaciente, row.CODDOCUMENTO, view))}" alt="" class="rounded border" style="width:56px;height:56px;object-fit:cover;">`
            : '<span class="text-muted small">Sin foto</span>';
        const loc = this.escapeHtml(row.LOCALIZACION || row.TITULO || '—');
        const evo = this.escapeHtml((row.EVOLUCION || '').slice(0, 120));
        const evoSuffix = (row.EVOLUCION || '').length > 120 ? '…' : '';
        const iaBtn = iaDisponible
          ? `<button type="button" class="btn btn-sm btn-outline-primary btn-cons-derma-ia-row" data-codlesion="${this.escapeHtml(row.CODLESION)}" title="Analizar con iA">
              <i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i>
              <span class="d-none d-md-inline ms-1">Analizar con iA</span>
            </button>`
          : '';
        return `<div class="d-flex gap-2 align-items-start border-bottom py-2 cons-derma-lesion-row" data-codlesion="${this.escapeHtml(row.CODLESION)}">
          <div class="flex-shrink-0">${thumb}</div>
          <div class="flex-grow-1 small">
            <strong class="fw-semibold">#${this.escapeHtml(row.CODLESION)}</strong> — ${loc}
            ${row.IA_OPINION ? '<span class="badge text-bg-info ms-1">IA</span>' : ''}
            <div class="text-muted">${evo}${evoSuffix}</div>
          </div>
          <div class="d-flex gap-1 flex-shrink-0 align-items-center">
            ${iaBtn}
            <button type="button" class="btn btn-sm btn-outline-secondary btn-cons-derma-print-row" data-codlesion="${this.escapeHtml(row.CODLESION)}" title="Imprimir">
              <i class="fa-solid fa-print" aria-hidden="true"></i>
            </button>
            <button type="button" class="btn btn-sm btn-outline-danger btn-cons-derma-delete-row" data-codlesion="${this.escapeHtml(row.CODLESION)}" title="Eliminar registro">
              <i class="fa-solid fa-trash" aria-hidden="true"></i>
            </button>
          </div>
        </div>`;
      })
      .join('');
  },

  async loadLesiones(view, container) {
    const body = container.querySelector('#cons-cons-derma-lesiones-body');
    const btnNew = container.querySelector('#btn-cons-derma-nueva-lesion');
    if (!body) return;
    const codpaciente = this.resolveCodpaciente(view, container);
    if (!codpaciente) {
      body.innerHTML =
        '<p class="small text-muted mb-0">Seleccione un paciente para ver o registrar lesiones en su historial de fotos.</p>';
      if (btnNew) btnNew.disabled = true;
      return;
    }
    body.innerHTML = '<p class="small text-muted mb-0">Cargando…</p>';
    if (btnNew) btnNew.disabled = true;
    try {
      this._iaDisponible = await this.fetchIaDisponible(view);
      const data = await F.fetchJson(this.apiLesionesUrl(view, codpaciente), { cache: 'no-store' });
      const rows = data.rows || [];
      body.innerHTML = this.renderLesionesList(rows, view, codpaciente, this._iaDisponible);
      if (btnNew) btnNew.disabled = false;
    } catch (err) {
      body.innerHTML = `<p class="small text-danger mb-0">${this.escapeHtml(err.message || 'No se pudo cargar el historial')}</p>`;
      if (btnNew) btnNew.disabled = false;
    }
  },

  TIPOS_CON_LESIONES: ['GENERAL', 'GINECOLOGICA', 'DERMATOLOGIA'],

  usaLesiones(view) {
    const tipo = String(view?._editorTipo || '').toUpperCase();
    return this.TIPOS_CON_LESIONES.includes(tipo);
  },

  refreshForPaciente(view, container) {
    if (this.usaLesiones(view)) {
      return this.loadLesiones(view, container);
    }
  },

  sintomasChecklistHtml() {
    return this.SINTOMAS.map(
      (s) => `<label class="form-check form-check-inline small mb-1 me-2">
        <input class="form-check-input cons-derma-sintoma" type="checkbox" value="${this.escapeHtml(s.key)}">
        <span class="form-check-label">${this.escapeHtml(s.label)}</span>
      </label>`
    ).join('');
  },

  readSintomasFromModal() {
    const out = {};
    document.querySelectorAll('.cons-derma-sintoma:checked').forEach((el) => {
      const k = String(el.value || '').trim();
      if (k) out[k] = true;
    });
    return out;
  },

  buildLesionFormData(file, meta) {
    const fd = new FormData();
    fd.append('localizacion', meta.localizacion || '');
    fd.append('evolucion', meta.evolucion || '');
    fd.append('notas', meta.notas || '');
    fd.append('sintomas', JSON.stringify(meta.sintomas || {}));
    fd.append('archivo', file, file.name || 'lesion.jpg');
    return fd;
  },

  async postMultipart(view, codpaciente, suffix, formData) {
    const url = this.withCodempleado(
      view,
      view.apiResource(`/pacientes/${encodeURIComponent(codpaciente)}/lesiones${suffix}`)
    );
    const codemp = this.codempleado(view);
    if (codemp != null && String(codemp).trim() !== '' && !formData.has('codempleado')) {
      formData.append('codempleado', String(codemp));
    }
    return F.fetchJson(url, { method: 'POST', body: formData, cache: 'no-store' });
  },

  async postReanalizarIa(view, codpaciente, codlesion) {
    const url = this.withCodempleado(
      view,
      view.apiResource(
        `/pacientes/${encodeURIComponent(codpaciente)}/lesiones/${encodeURIComponent(codlesion)}/analizar-ia`
      )
    );
    return F.fetchJson(url, { method: 'POST', cache: 'no-store' });
  },

  bindFotoQrCapture() {
    const input = document.getElementById('derma-lesion-foto');
    const btn = document.getElementById('derma-lesion-foto-qr');
    if (typeof MobilePhotoCaptureHost === 'undefined') {
      F.toast('Captura por QR no disponible (recargue la página)', 'warning');
      return;
    }
    MobilePhotoCaptureHost.wireQrButton({
      button: btn,
      input,
      purpose: 'consultorio-lesion',
      title: 'Foto de lesión — teléfono',
      hint: 'Escanee el QR, tome la foto de la lesión y pulse Enviar en el teléfono.',
    });
  },

  bindFotoPreview() {
    const input = document.getElementById('derma-lesion-foto');
    const wrap = document.getElementById('derma-lesion-preview-wrap');
    input?.addEventListener('change', () => {
      if (!wrap) return;
      wrap.innerHTML = '';
      const file = input.files?.[0];
      if (file) {
        wrap.innerHTML = `<img src="${URL.createObjectURL(file)}" alt="" class="img-fluid rounded border" style="max-height:160px;">`;
      }
    });
  },

  decorateSoloGuardarBtn() {
    const deny = Swal.getDenyButton?.();
    if (deny) {
      deny.classList.add('cons-derma-btn-solo-guardar', 'btn', 'btn-outline-primary');
      if (!deny.querySelector('.fa-floppy-disk')) {
        deny.innerHTML =
          '<i class="fa-solid fa-floppy-disk me-1" aria-hidden="true"></i>Solo Guardar';
      }
    }
    const confirm = Swal.getConfirmButton?.();
    if (confirm && !confirm.querySelector('.fa-floppy-disk') && confirm.textContent.includes('Solo Guardar')) {
      confirm.classList.add('cons-derma-btn-solo-guardar', 'btn', 'btn-outline-primary');
      confirm.innerHTML =
        '<i class="fa-solid fa-floppy-disk me-1" aria-hidden="true"></i>Solo Guardar';
    }
  },

  readModalForm(iaDisponible) {
    const file = document.getElementById('derma-lesion-foto')?.files?.[0];
    if (!iaDisponible) {
      const desc = document.getElementById('derma-lesion-descripcion')?.value?.trim() || '';
      return {
        file,
        meta: {
          localizacion: desc.slice(0, 500),
          evolucion: '',
          notas: '',
          sintomas: {},
        },
      };
    }
    return {
      file,
      meta: {
        localizacion: document.getElementById('derma-lesion-local')?.value?.trim() || '',
        evolucion: document.getElementById('derma-lesion-evol')?.value?.trim() || '',
        notas: document.getElementById('derma-lesion-notas')?.value?.trim() || '',
        sintomas: this.readSintomasFromModal(),
      },
    };
  },

  validateModalForm(iaDisponible) {
    const file = document.getElementById('derma-lesion-foto')?.files?.[0];
    if (!file) {
      Swal.showValidationMessage('La foto es obligatoria');
      return false;
    }
    if (!iaDisponible) {
      const desc = document.getElementById('derma-lesion-descripcion')?.value?.trim() || '';
      if (!desc) {
        Swal.showValidationMessage('Indique la descripción');
        return false;
      }
    }
    return true;
  },

  modalHtml(iaDisponible) {
    const fotoBlock = `
      <label class="form-label mb-0" for="derma-lesion-foto">Foto de la lesión</label>
      <div class="input-group input-group-sm mb-2">
        <input type="file" class="form-control" id="derma-lesion-foto" accept="image/*" required>
        <button type="button" class="btn btn-outline-secondary" id="derma-lesion-foto-qr" title="Tomar foto con el teléfono" aria-label="Tomar foto con el teléfono">
          <i class="fa-solid fa-qrcode" aria-hidden="true"></i>
        </button>
      </div>
      <div class="mb-2" id="derma-lesion-preview-wrap"></div>`;
    if (!iaDisponible) {
      return `
        <div class="text-start small">
          <p class="text-muted mb-2">Sin clave de IA: registre la foto y una descripción. Podrá analizar después si configura Grok.</p>
          ${fotoBlock}
          <label class="form-label mb-0" for="derma-lesion-descripcion">Descripción</label>
          <textarea class="form-control form-control-sm" id="derma-lesion-descripcion" rows="3" maxlength="500" placeholder="Descripción de la lesión"></textarea>
        </div>`;
    }
    return `
      <div class="text-start small">
        <p class="text-muted mb-2">Puede guardar solo la foto y datos, o analizar con Grok antes de guardar.</p>
        ${fotoBlock}
        <label class="form-label mb-0">Síntomas</label>
        <div class="mb-2">${this.sintomasChecklistHtml()}</div>
        <label class="form-label mb-0" for="derma-lesion-local">Localización</label>
        <input type="text" class="form-control form-control-sm mb-2" id="derma-lesion-local" maxlength="500" placeholder="Ej. antebrazo derecho">
        <label class="form-label mb-0" for="derma-lesion-evol">Evolución</label>
        <textarea class="form-control form-control-sm mb-2" id="derma-lesion-evol" rows="2"></textarea>
        <label class="form-label mb-0" for="derma-lesion-notas">Notas</label>
        <textarea class="form-control form-control-sm" id="derma-lesion-notas" rows="2"></textarea>
      </div>`;
  },

  async showIaOpinionResult(plano) {
    const { isConfirmed } = await Swal.fire({
      ...CatalogosUI.modalBase({ customClass: { popup: 'modal-catalogo cons-derma-ia-modal' } }),
      title: 'Opinión dermatológica (referencia)',
      width: 'min(720px, 96vw)',
      html: `<div class="text-start cons-derma-ia-result">${this.formatMarkdownLite(plano)}</div>
        <p class="small text-muted mt-2 mb-0">Solo orientación; el médico define el diagnóstico definitivo.</p>`,
      showCancelButton: true,
      confirmButtonText: 'Entendido',
      cancelButtonText: 'Cerrar',
    });
    return isConfirmed;
  },

  async runAnalizarAndMaybeSave(view, container, codpaciente, file, meta) {
    const fd = this.buildLesionFormData(file, meta);
    Swal.fire({
      ...CatalogosUI.modalBase(),
      title: 'Analizando lesión…',
      html: '<p class="small mb-0">Consultando opinión dermatológica con Grok. Puede tardar unos segundos.</p>',
      allowOutsideClick: false,
      showConfirmButton: false,
      didOpen: () => Swal.showLoading(),
    });
    let opinion = null;
    let opinionPlano = null;
    try {
      const analisis = await this.postMultipart(view, codpaciente, '/analizar-ia', fd);
      Swal.close();
      opinion = analisis.opinion || null;
      opinionPlano = analisis.opinionPlano || analisis.opinion || null;
      if (analisis.iaGenerada && opinionPlano) {
        const ok = await Swal.fire({
          ...CatalogosUI.modalBase({ customClass: { popup: 'modal-catalogo cons-derma-ia-modal' } }),
          title: 'Opinión dermatológica (referencia)',
          width: 'min(720px, 96vw)',
          html: `<div class="text-start cons-derma-ia-result">${this.formatMarkdownLite(opinionPlano)}</div>
            <p class="small text-muted mt-2 mb-0">Solo orientación; el médico define el diagnóstico definitivo.</p>`,
          showCancelButton: true,
          confirmButtonText: 'Guardar en historial del paciente',
          cancelButtonText: 'Descartar',
        });
        if (!ok.isConfirmed) return false;
      } else {
        const ok = await Swal.fire({
          ...CatalogosUI.modalBase(),
          icon: 'warning',
          title: 'Sin opinión de IA',
          text: analisis.motivo || 'No se obtuvo respuesta de Grok. ¿Guardar solo foto y datos?',
          showCancelButton: true,
          confirmButtonText: 'Guardar igual',
          cancelButtonText: 'Cancelar',
        });
        if (!ok.isConfirmed) return false;
        opinion = null;
      }
    } catch (err) {
      Swal.close();
      F.toast(err.message || 'Error al consultar Grok', 'error');
      return false;
    }
    return this.guardarLesion(view, container, codpaciente, file, meta, opinion);
  },

  async guardarLesion(view, container, codpaciente, file, meta, iaOpinion) {
    Swal.fire({
      ...CatalogosUI.modalBase(),
      title: 'Guardando lesión…',
      allowOutsideClick: false,
      showConfirmButton: false,
      didOpen: () => Swal.showLoading(),
    });
    try {
      const fd = this.buildLesionFormData(file, meta);
      if (iaOpinion) fd.append('iaOpinion', iaOpinion);
      const saved = await this.postMultipart(view, codpaciente, '', fd);
      Swal.close();
      if (saved.CODLESION) {
        this._lastPrint = { view, codpaciente, codlesion: saved.CODLESION };
        this.showPrintBtn(true);
      }
      let msg = 'Lesión guardada en el historial de fotos del paciente';
      if (saved.iaGenerada) msg += ' con opinión de IA en el registro';
      F.toast(msg, 'success');
      return true;
    } catch (err) {
      Swal.close();
      F.toast(err.message || 'Error al guardar', 'error');
      return false;
    }
  },

  async openNuevaLesionModal(view, container) {
    const codpaciente = this.resolveCodpaciente(view, container);
    if (!codpaciente) {
      F.toast('Seleccione un paciente primero', 'warning');
      return;
    }
    const iaDisponible = await this.fetchIaDisponible(view);

    const result = await Swal.fire({
      ...CatalogosUI.modalBase({
        customClass: {
          popup: 'modal-catalogo cons-derma-lesion-modal',
          denyButton: 'cons-derma-btn-solo-guardar',
        },
      }),
      title: 'Nueva lesión dermatológica',
      width: 'min(920px, 98vw)',
      html: this.modalHtml(iaDisponible),
      showCancelButton: true,
      showDenyButton: iaDisponible,
      showConfirmButton: true,
      cancelButtonText: 'Cancelar',
      denyButtonText: 'Solo Guardar',
      confirmButtonText: iaDisponible ? 'Analizar con Grok' : 'Solo Guardar',
      focusConfirm: false,
      reverseButtons: false,
      didOpen: () => {
        this.bindFotoPreview();
        this.bindFotoQrCapture();
        this.decorateSoloGuardarBtn();
      },
      preConfirm: () => (this.validateModalForm(iaDisponible) ? true : false),
      preDeny: () => (this.validateModalForm(iaDisponible) ? true : false),
    });

    if (result.isDismissed) return;
    const { file, meta } = this.readModalForm(iaDisponible);
    if (!file) return;

    const soloGuardar = iaDisponible ? result.isDenied : result.isConfirmed;
    const analizar = iaDisponible && result.isConfirmed;

    if (soloGuardar) {
      await this.guardarLesion(view, container, codpaciente, file, meta, null);
      return;
    }
    if (analizar) {
      await this.runAnalizarAndMaybeSave(view, container, codpaciente, file, meta);
    }
  },

  async reanalizarLesion(view, container, codpaciente, codlesion) {
    Swal.fire({
      ...CatalogosUI.modalBase(),
      title: 'Analizando lesión…',
      html: '<p class="small mb-0">Consultando Grok con la foto almacenada.</p>',
      allowOutsideClick: false,
      showConfirmButton: false,
      didOpen: () => Swal.showLoading(),
    });
    try {
      const r = await this.postReanalizarIa(view, codpaciente, codlesion);
      Swal.close();
      if (r.iaGenerada && r.opinionPlano) {
        await this.showIaOpinionResult(r.opinionPlano);
        F.toast('Análisis actualizado en el registro de la lesión', 'success');
        this._lastPrint = { view, codpaciente, codlesion };
        this.showPrintBtn(true);
      } else {
        F.toast(r.motivo || 'No se generó opinión de IA', 'warning');
      }
    } catch (err) {
      Swal.close();
      F.toast(err.message || 'Error al analizar', 'error');
    }
  },

  async deleteLesion(view, container, codpaciente, codlesion) {
    const row = container?.querySelector(`.cons-derma-lesion-row[data-codlesion="${codlesion}"]`);
    const label =
      row?.querySelector('.flex-grow-1 strong')?.textContent || `#${codlesion}`;
    const { isConfirmed } = await Swal.fire({
      ...CatalogosUI.modalBase(),
      icon: 'warning',
      title: 'Eliminar lesión',
      html: `¿Eliminar el registro <strong>${this.escapeHtml(label)}</strong>?<br><span class="small text-muted">Se quita del historial y la foto del expediente del paciente.</span>`,
      showCancelButton: true,
      confirmButtonText: 'Eliminar',
      cancelButtonText: 'Cancelar',
      confirmButtonColor: '#dc3545',
    });
    if (!isConfirmed) return;
    try {
      const url = this.apiLesionesUrl(view, codpaciente, `/${encodeURIComponent(codlesion)}`);
      await F.fetchJson(url, { method: 'DELETE', cache: 'no-store' });
      if (this._lastPrint?.codlesion === codlesion && this._lastPrint?.codpaciente === codpaciente) {
        this._lastPrint = null;
        this.showPrintBtn(false);
      }
      F.toast('Lesión eliminada', 'success');
      await this.loadLesiones(view, container);
    } catch (err) {
      F.toast(err.message || 'Error al eliminar', 'error');
    }
  },

  async syncEditor(view, container) {
    if (!container) return;
    if (!this.usaLesiones(view)) return;
    const host = container.querySelector('#cons-cons-derma-lesiones-host');
    if (!host) return;
    if (!host.querySelector('#cons-cons-derma-lesiones-card')) {
      host.innerHTML = this.renderPanelHost();
    }
    this.mountDiagnosticoPrintBtn(container);
    await this.loadLesiones(view, container);
    if (container.dataset.consDermaLesionBound === '1') return;
    container.dataset.consDermaLesionBound = '1';
    container.addEventListener('click', (ev) => {
      if (ev.target.closest('#btn-cons-derma-nueva-lesion')) {
        ev.preventDefault();
        this.openNuevaLesionModal(view, container).then(() => this.loadLesiones(view, container));
        return;
      }
      const btnPrint = ev.target.closest('.btn-cons-derma-print-row');
      if (btnPrint) {
        ev.preventDefault();
        const codp = this.resolveCodpaciente(view, container);
        const codl = btnPrint.getAttribute('data-codlesion');
        if (codp && codl) this.openPrintUrl(view, codp, codl);
        return;
      }
      const btnIa = ev.target.closest('.btn-cons-derma-ia-row');
      if (btnIa) {
        ev.preventDefault();
        const codp = this.resolveCodpaciente(view, container);
        const codl = btnIa.getAttribute('data-codlesion');
        if (codp && codl) {
          this.reanalizarLesion(view, container, codp, codl).then(() =>
            this.loadLesiones(view, container)
          );
        }
        return;
      }
      const btnDel = ev.target.closest('.btn-cons-derma-delete-row');
      if (btnDel) {
        ev.preventDefault();
        const codp = this.resolveCodpaciente(view, container);
        const codl = btnDel.getAttribute('data-codlesion');
        if (codp && codl) this.deleteLesion(view, container, codp, codl);
      }
    });
  },
};