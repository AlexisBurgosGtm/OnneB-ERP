'use strict';
// Frontend del agente OnneB (vanilla JS, sin dependencias).
(function () {
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const pad = (n) => String(n).padStart(2, '0');
  const hoyStr = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
  const fmtFecha = (iso) => { const d = new Date(iso); return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };
  const fmtHora = (iso) => { const d = new Date(iso); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
  function fmtDur(seg) {
    seg = Math.max(0, Math.round(seg || 0));
    const d = Math.floor(seg / 86400), h = Math.floor((seg % 86400) / 3600), m = Math.floor((seg % 3600) / 60);
    return d ? `${d} d ${h} h` : h ? `${h} h ${m} min` : `${m} min`;
  }

  // ---------- tema ----------
  const temaGuardado = localStorage.getItem('onneb-tema');
  if (temaGuardado) document.documentElement.dataset.tema = temaGuardado;
  $('btnTema').addEventListener('click', () => {
    const oscuroAhora = document.documentElement.dataset.tema === 'oscuro' ||
      (!document.documentElement.dataset.tema && matchMedia('(prefers-color-scheme: dark)').matches);
    const t = oscuroAhora ? 'claro' : 'oscuro';
    document.documentElement.dataset.tema = t;
    localStorage.setItem('onneb-tema', t);
    dibujarChart();
  });

  // ---------- API ----------
  class NoAuth extends Error {}
  async function api(path, opts) {
    const r = await fetch(path, Object.assign({ credentials: 'same-origin', headers: { 'Content-Type': 'application/json' } }, opts || {}));
    if (r.status === 401) { mostrarLogin(); throw new NoAuth('sesión'); }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
    return j;
  }

  // ---------- login ----------
  let timer = null;
  function mostrarLogin(msg) {
    $('app').hidden = true;
    $('login').hidden = false;
    $('loginErr').textContent = msg || '';
    $('pin').value = '';
    setTimeout(() => $('pin').focus(), 50);
    if (timer) { clearInterval(timer); timer = null; }
  }
  $('loginForm').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const pin = $('pin').value.trim();
    if (!pin) return;
    $('btnEntrar').disabled = true;
    $('loginErr').textContent = '';
    try {
      const r = await fetch('/api/login', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.ok) {
        $('loginErr').textContent = (j.error || 'PIN incorrecto.') + (j.restantes ? ` Le quedan ${j.restantes} intento(s).` : '');
        $('pin').value = ''; $('pin').focus();
      } else {
        await entrar(j.super);
      }
    } catch (e) { $('loginErr').textContent = 'No se pudo conectar con el agente.'; }
    $('btnEntrar').disabled = false;
  });
  $('btnSalir').addEventListener('click', async () => {
    try { await fetch('/api/logout', { method: 'POST', credentials: 'same-origin' }); } catch (_) {}
    mostrarLogin();
  });

  async function entrar(esSuper) {
    $('login').hidden = true;
    $('app').hidden = false;
    $('superBadge').hidden = !esSuper;
    initFiltros();
    await refrescar(true);
    if (timer) clearInterval(timer);
    timer = setInterval(() => refrescar(false), 60000);
  }

  // ---------- info / tarjetas ----------
  let INFO = null;
  function badge(txt, cls, title) { return `<span class="badge ${cls}" title="${esc(title || '')}">${esc(txt)}</span>`; }
  function pintarInfo(i) {
    INFO = i;
    document.title = `${i.clientId || 'Agente'} · Diagnóstico`;
    $('cliente').textContent = i.clientId || 'Agente OnneB';
    $('loginEquipo').textContent = i.clientId || 'Bitácora de diagnóstico';
    $('equipo').textContent = i.equipo || '';
    $('version').textContent = i.version || '?';
    $('uptime').textContent = fmtDur(i.uptimeSec);
    $('superBadge').hidden = !(i.sesion && i.sesion.super);
    // badges de servicios
    const lista = (i.servicios && i.servicios.lista) || [];
    let h = '';
    const app = lista.find((s) => s.tipo === 'app');
    h += app ? badge(`${i.app}: ${app.state === 'Running' ? 'en línea' : 'detenido'}`, app.state === 'Running' ? 'ok' : 'bad', `${app.name} · ${app.state} · inicio ${app.startMode}${app.uptimeSec != null ? ' · hace ' + fmtDur(app.uptimeSec) : ''}`)
      : badge(`${i.app}: no encontrado`, 'bad', i.servicioApp);
    for (const s of lista.filter((x) => x.tipo === 'sql')) {
      const inst = s.name.includes('$') ? s.name.split('$')[1] : s.name;
      h += badge(`SQL ${inst}: ${s.state === 'Running' ? 'en línea' : 'detenido'}`, s.state === 'Running' ? 'ok' : (s.startMode === 'Disabled' ? 'warn' : 'bad'), `${s.name} · ${s.state} · inicio ${s.startMode}`);
    }
    if (i.servicios && !i.servicios.ok) h += badge('servicios: sin datos', 'warn', i.servicios.error);
    $('badges').innerHTML = h;

    // disco
    const dk = i.disco, dd = (dk && dk.data) || {};
    const salud = dd.salud || (dk ? (/Salud del disco: (\w+)/.exec(dk.msg) || [])[1] : null);
    $('discoBadge').className = 'badge-big ' + (salud || 'gris');
    $('discoBadge').textContent = salud || 'SIN DATOS';
    $('discoHora').textContent = dk ? `revisado ${fmtFecha(dk.ts)}` : '';
    $('discoDiag').textContent = dd.diagnostico || (dk ? '' : 'Todavía no hay una revisión del disco.');
    $('discoRec').textContent = dd.recomendacion || '';
    $('discoVols').innerHTML = (dd.volumenes || []).map((v) => {
      const cls = v.usadoPct > 90 ? 'bad' : v.usadoPct > 80 ? 'warn' : '';
      return `<div class="vol"><b>${esc(v.letra)}${v.nombre ? ' ' + esc(v.nombre) : ''}</b><div class="barra"><div class="${cls}" style="width:${Math.min(100, v.usadoPct)}%"></div></div><span class="muted">${v.usadoPct} % · ${v.libreGB} GB libres</span></div>`;
    }).join('');
    const discos = dd.discos || [];
    $('discoDet').hidden = !discos.length && !(dk && dk.msg);
    $('discoLista').innerHTML = discos.length ? discos.map((k) => `<div class="disco-it"><b>${esc(k.modelo)}</b> — ${esc(k.media || '?')}${k.bus ? ', ' + esc(k.bus) : ''}, ${k.tamGB} GB<br>
      Estado: ${esc(k.salud)} / ${esc(k.operativo)}${k.tempC != null ? ` · ${k.tempC} °C` : ''}${k.desgastePct != null ? ` · desgaste ${k.desgastePct} %` : ''}${k.horas != null ? ` · ${k.horas.toLocaleString('es')} h encendido` : ''}${k.erroresNoCorregidos ? ` · <b>${k.erroresNoCorregidos} errores no corregidos</b>` : ''}</div>`).join('')
      + `<div class="disco-it muted">SMART: ${dd.smart === 'ok' ? 'sin alerta' : dd.smart === 'falla' ? '<b>¡anuncia falla!</b>' : 'no disponible'} · eventos de disco (7 días): ${(dd.eventos || []).length ? dd.eventos.map((e) => `${e.n7d}× ${esc(e.desc)}`).join('; ') : 'ninguno'}</div>`
      : (dk ? `<pre>${esc(dk.msg)}</pre>` : '');

    // recursos
    const rc = i.recursos, rd = (rc && rc.data) || {};
    const setBar = (id, v) => { const el = $(id); el.style.width = `${Math.min(100, v || 0)}%`; el.className = v > 90 ? 'bad' : v > 75 ? 'warn' : ''; };
    $('ramPct').textContent = rd.ramPct != null ? Math.round(rd.ramPct) : '—';
    $('cpuPct').textContent = rd.cpuPct != null ? Math.round(rd.cpuPct) : '—';
    setBar('ramBar', rd.ramPct); setBar('cpuBar', rd.cpuPct);
    $('ramTot').textContent = rd.ramTotalGB ? `de ${rd.ramTotalGB} GB en total` : '—';
    $('recHora').textContent = rc ? `medido ${fmtFecha(rc.ts)}` : 'sin mediciones todavía';
    $('ramTop').innerHTML = rd.topRam ? `Más RAM: <b>${esc(rd.topRam.name)}</b> (PID ${rd.topRam.pid}, ${rd.topRam.mb} MB)` : '—';
    $('cpuTop').innerHTML = rd.topCpu ? `Más CPU: <b>${esc(rd.topCpu.name)}</b> (PID ${rd.topCpu.pid}, ${rd.topCpu.pct} %)` : '—';
    const ap = rd.app;
    $('appMem').textContent = ap ? (ap.corriendo ? `${ap.name}: ${ap.mb} MB` : `${ap.name}: no está corriendo`) : '';
  }

  // ---------- gráfico ----------
  let SERIE = [], FECHA_CHART = hoyStr();
  const chart = $('chart');
  function colores() {
    const cs = getComputedStyle(document.documentElement);
    return { ram: cs.getPropertyValue('--ram').trim(), cpu: cs.getPropertyValue('--cpu').trim(), bd: cs.getPropertyValue('--bd').trim(), mut: cs.getPropertyValue('--mut').trim() };
  }
  let PTS = [];
  function dibujarChart() {
    const dpr = window.devicePixelRatio || 1;
    const W = chart.clientWidth || 600, H = 220;
    chart.width = W * dpr; chart.height = H * dpr; chart.style.height = H + 'px';
    const g = chart.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    const c = colores();
    const L = 36, R = 10, T = 10, B = 24, w = W - L - R, h = H - T - B;
    const [y, m, d] = FECHA_CHART.split('-').map(Number);
    const t0 = new Date(y, m - 1, d).getTime(), t1 = t0 + 86400000;
    g.font = '11px system-ui, sans-serif'; g.fillStyle = c.mut; g.strokeStyle = c.bd; g.lineWidth = 1;
    for (let p = 0; p <= 100; p += 25) {
      const yy = T + h - (p / 100) * h;
      g.beginPath(); g.moveTo(L, yy); g.lineTo(L + w, yy); g.stroke();
      g.fillText(p + '%', 4, yy + 4);
    }
    for (let hr = 0; hr <= 24; hr += 3) {
      const xx = L + (hr / 24) * w;
      g.fillText(pad(hr) + ':00', Math.min(xx - 14, W - 34), H - 6);
    }
    PTS = [];
    if (!SERIE.length) { g.fillText('Sin mediciones para este día', L + w / 2 - 80, T + h / 2); return; }
    const X = (ts) => L + ((Date.parse(ts) - t0) / (t1 - t0)) * w;
    const Y = (v) => T + h - (Math.max(0, Math.min(100, v)) / 100) * h;
    for (const [k, col] of [['ram', c.ram], ['cpu', c.cpu]]) {
      g.strokeStyle = col; g.lineWidth = 2; g.beginPath();
      SERIE.forEach((p, i) => { const xx = X(p.ts), yy = Y(p[k]); if (i) g.lineTo(xx, yy); else g.moveTo(xx, yy); });
      g.stroke();
      g.fillStyle = col;
      SERIE.forEach((p) => { g.beginPath(); g.arc(X(p.ts), Y(p[k]), 2.5, 0, 7); g.fill(); });
    }
    PTS = SERIE.map((p) => ({ x: X(p.ts), p }));
  }
  chart.addEventListener('mousemove', (ev) => {
    if (!PTS.length) return;
    const r = chart.getBoundingClientRect(), x = ev.clientX - r.left;
    let best = PTS[0];
    for (const q of PTS) if (Math.abs(q.x - x) < Math.abs(best.x - x)) best = q;
    const tip = $('chartTip');
    tip.hidden = false;
    tip.textContent = `${fmtHora(best.p.ts)} · RAM ${Math.round(best.p.ram)} % · CPU ${Math.round(best.p.cpu)} %${best.p.appMB != null ? ` · app ${best.p.appMB} MB` : ''}`;
    tip.style.left = Math.min(best.x + 8, r.width - 220) + 'px';
    tip.style.top = '6px';
  });
  chart.addEventListener('mouseleave', () => { $('chartTip').hidden = true; });
  window.addEventListener('resize', () => dibujarChart());

  async function cargarDias() {
    const { dias } = await api('/api/dias');
    const hoy = hoyStr();
    const lista = dias.includes(hoy) ? dias : [hoy].concat(dias);
    const sel = $('selDia'), prev = sel.value || FECHA_CHART;
    sel.innerHTML = lista.map((d) => `<option value="${d}">${d === hoy ? 'Hoy (' + d + ')' : d}</option>`).join('');
    sel.value = lista.includes(prev) ? prev : hoy;
    FECHA_CHART = sel.value;
  }
  $('selDia').addEventListener('change', async () => { FECHA_CHART = $('selDia').value; await cargarSerie(); });
  async function cargarSerie() {
    const r = await api('/api/recursos?fecha=' + encodeURIComponent(FECHA_CHART));
    SERIE = r.serie || [];
    dibujarChart();
  }

  // ---------- eventos ----------
  const CHIPS = [
    { id: 'disco', txt: 'Disco', cats: () => ['DISCO'] },
    { id: 'rec', txt: 'RAM/CPU', cats: () => ['RECURSOS'] },
    { id: 'pc', txt: 'Apagados/PC', cats: () => ['PC'] },
    { id: 'app', txt: 'App/ERP', cats: () => { const a = (INFO && INFO.app) || 'ERP'; return [a, a + '-WEB']; } },
    { id: 'sql', txt: 'SQL', cats: () => ['SQL'] },
    { id: 'vpn', txt: 'VPN/Conexión', cats: () => ['VPN', 'CONEXION'] },
    { id: 'alerta', txt: 'Alertas', cats: () => ['ALERTA'] },
    { id: 'agente', txt: 'Agente/Resumen', cats: () => ['AGENTE', 'DIAG', 'RESUMEN'] },
  ];
  const activos = new Set();
  let filtrosListos = false, OFFSET = 0, PAGINA = 200, qTimer = null;
  function initFiltros() {
    if (filtrosListos) return;
    filtrosListos = true;
    $('desde').value = hoyStr(); $('hasta').value = hoyStr();
    $('chips').innerHTML = `<button type="button" class="chip on" data-id="todos">Todos</button>` +
      CHIPS.map((c) => `<button type="button" class="chip" data-id="${c.id}">${esc(c.txt)}</button>`).join('');
    $('chips').addEventListener('click', (ev) => {
      const b = ev.target.closest('.chip'); if (!b) return;
      const id = b.dataset.id;
      if (id === 'todos') activos.clear(); else if (activos.has(id)) activos.delete(id); else activos.add(id);
      for (const el of $('chips').querySelectorAll('.chip')) el.classList.toggle('on', el.dataset.id === 'todos' ? !activos.size : activos.has(el.dataset.id));
      cargarEventos(true);
    });
    for (const id of ['desde', 'hasta', 'nivel']) $(id).addEventListener('change', () => cargarEventos(true));
    $('q').addEventListener('input', () => { clearTimeout(qTimer); qTimer = setTimeout(() => cargarEventos(true), 300); });
    $('btnMas').addEventListener('click', () => cargarEventos(false));
  }
  function catLabel(cat) {
    const a = (INFO && INFO.app) || 'ERP';
    const map = { DISCO: 'Disco', RECURSOS: 'RAM/CPU', PC: 'PC', SQL: 'SQL', VPN: 'VPN', CONEXION: 'Conexión', ALERTA: 'Alerta', AGENTE: 'Agente', DIAG: 'Diagnóstico', RESUMEN: 'Resumen' };
    if (cat === a) return a; if (cat === a + '-WEB') return a + ' web';
    return map[cat] || cat;
  }
  async function cargarEventos(reset) {
    if (reset) OFFSET = 0;
    const cats = [...activos].flatMap((id) => CHIPS.find((c) => c.id === id).cats());
    const qs = new URLSearchParams({ desde: $('desde').value || hoyStr(), hasta: $('hasta').value || hoyStr(), limit: PAGINA, offset: OFFSET });
    if (cats.length) qs.set('cat', cats.join(','));
    if ($('nivel').value) qs.set('nivel', $('nivel').value);
    if ($('q').value.trim()) qs.set('q', $('q').value.trim());
    const r = await api('/api/eventos?' + qs);
    const filas = r.eventos.map((e) => `<tr class="${esc(e.nivel)}"><td class="c-fecha">${fmtFecha(e.ts)}</td><td><span class="cat">${esc(catLabel(e.cat))}</span></td><td class="msg">${esc(e.msg)}</td></tr>`).join('');
    const tb = $('tbody');
    if (reset) tb.innerHTML = filas || '<tr><td colspan="3" class="muted">No hay eventos con esos filtros.</td></tr>';
    else tb.insertAdjacentHTML('beforeend', filas);
    OFFSET += r.eventos.length;
    $('conteo').textContent = `${Math.min(OFFSET, r.total)} de ${r.total} eventos (${r.desde}${r.hasta !== r.desde ? ' a ' + r.hasta : ''})`;
    $('btnMas').hidden = OFFSET >= r.total;
  }

  // ---------- refresco ----------
  async function refrescar(todo) {
    try {
      const i = await api('/api/info');
      pintarInfo(i);
      if (todo) await cargarDias();
      await cargarSerie();
      // al refrescar no perder la página cargada: recargar solo si se está en la primera página
      if (todo || OFFSET <= PAGINA) await cargarEventos(true);
      $('actualizado').textContent = 'actualizado ' + fmtFecha(new Date().toISOString());
    } catch (e) {
      if (!(e instanceof NoAuth)) $('actualizado').textContent = 'error al actualizar: ' + e.message;
    }
  }

  // ---------- diagnosticar ahora ----------
  $('btnDiag').addEventListener('click', async () => {
    const b = $('btnDiag');
    b.disabled = true; b.textContent = 'Diagnosticando…';
    try {
      const r = await api('/api/diag-now', { method: 'POST', body: '{}' });
      $('diagTxt').textContent = r.texto || '';
      $('diagOut').hidden = false;
      await refrescar(false);
    } catch (e) { if (!(e instanceof NoAuth)) alert('No se pudo diagnosticar: ' + e.message); }
    b.disabled = false; b.textContent = 'Diagnosticar ahora';
  });
  $('btnCerrarDiag').addEventListener('click', () => { $('diagOut').hidden = true; });

  // ---------- inicio ----------
  (async () => {
    try {
      const r = await fetch('/api/sesion', { credentials: 'same-origin' });
      if (r.ok) { const j = await r.json(); await entrar(j.super); } else mostrarLogin();
    } catch (_) { mostrarLogin('No se pudo conectar con el agente.'); }
  })();
})();
