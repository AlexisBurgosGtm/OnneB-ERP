(function () {
  const params = new URLSearchParams(window.location.search);
  const token = String(params.get('t') || '').trim();

  const video = document.getElementById('captura-video');
  const preview = document.getElementById('captura-preview');
  const btnCancel = document.getElementById('captura-cancel');
  const btnSend = document.getElementById('captura-send');
  const btnTapCamera = document.getElementById('captura-tap-camera');
  const fileInput = document.getElementById('captura-file');
  const app = document.getElementById('captura-app');
  const actions = document.getElementById('captura-actions');
  const statusEl = document.getElementById('captura-status');

  let stream = null;
  let captureBlob = null;
  let mode = 'live'; // live | file

  function setStatus(text, isError) {
    if (!statusEl) return;
    statusEl.textContent = text || '';
    statusEl.classList.toggle('is-error', Boolean(isError));
  }

  function setSendEnabled(on) {
    if (btnSend) btnSend.disabled = !on;
  }

  function blankPage(message) {
    document.body.classList.add('is-blank');
    if (app) app.hidden = true;
    if (actions) actions.hidden = true;
    const msg = document.getElementById('captura-done-msg');
    if (msg) {
      if (message) msg.textContent = message;
      msg.hidden = false;
    }
  }

  function stopCamera() {
    if (stream) {
      stream.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {
          /* ignore */
        }
      });
      stream = null;
    }
    if (video) {
      video.srcObject = null;
      video.hidden = false;
    }
  }

  function showFileFallback(message) {
    mode = 'file';
    stopCamera();
    if (video) video.hidden = true;
    if (btnTapCamera) btnTapCamera.hidden = false;
    setStatus(
      message ||
        'Toque el recuadro para abrir la cámara del teléfono. Luego pulse Enviar.',
      Boolean(message && /https|permiso|segur/i.test(message))
    );
    setSendEnabled(false);
  }

  async function postJson(url, options) {
    const res = await fetch(url, {
      credentials: 'omit',
      cache: 'no-store',
      ...options,
    });
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    if (!res.ok) {
      throw new Error((data && data.error) || res.statusText || 'Error');
    }
    return data;
  }

  function cameraErrorMessage(err) {
    const name = String(err?.name || '');
    const msg = String(err?.message || err || '');
    if (/NotAllowedError|Permission|Denied|denied/i.test(name + msg)) {
      return 'Permiso de cámara denegado. Habilítelo en el navegador o use el botón para abrir la cámara.';
    }
    if (/NotFoundError|DevicesNotFound/i.test(name + msg)) {
      return 'No se encontró cámara. Use el botón para tomar foto con la app del teléfono.';
    }
    if (!window.isSecureContext) {
      return 'En HTTP la vista en vivo puede no funcionar. Use el botón para abrir la cámara nativa.';
    }
    return msg || 'No se pudo abrir la cámara en vivo.';
  }

  async function tryGetUserMedia(constraintsList) {
    let lastErr = null;
    for (const constraints of constraintsList) {
      try {
        return await navigator.mediaDevices.getUserMedia(constraints);
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr || new Error('No se pudo abrir la cámara');
  }

  function onFileSelected(file) {
    if (!file || !String(file.type || '').startsWith('image/')) {
      setStatus('Seleccione una imagen válida', true);
      return;
    }
    captureBlob = file;
    mode = 'file';
    stopCamera();
    if (video) video.hidden = true;
    if (btnTapCamera) btnTapCamera.hidden = true;
    if (preview) {
      preview.src = URL.createObjectURL(file);
      preview.hidden = false;
    }
    setStatus('Revise la foto y pulse Enviar.');
    setSendEnabled(true);
  }

  async function onCancel() {
    if (btnCancel) btnCancel.disabled = true;
    if (btnSend) btnSend.disabled = true;
    stopCamera();
    if (token) {
      try {
        await postJson(
          `/api/mobile-photo-capture/session/${encodeURIComponent(token)}/cancel`,
          { method: 'POST' }
        );
      } catch {
        /* ignore */
      }
    }
    blankPage();
  }

  async function blobFromLiveVideo() {
    if (!video) throw new Error('Sin cámara');
    const w = video.videoWidth;
    const h = video.videoHeight;
    if (!w || !h) throw new Error('La cámara no está lista; espere un momento o use Abrir cámara.');
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(video, 0, 0, w, h);
    return new Promise((resolve, reject) => {
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error('No se pudo generar la imagen'))),
        'image/jpeg',
        0.9
      );
    });
  }

  async function onSend() {
    if (!token) return;
    if (btnSend) btnSend.disabled = true;
    if (btnCancel) btnCancel.disabled = true;
    setStatus('Enviando foto al ERP…');
    try {
      let blob = captureBlob;
      if (mode === 'live') {
        blob = await blobFromLiveVideo();
      }
      if (!blob) throw new Error('No hay foto para enviar');
      const fd = new FormData();
      fd.append('foto', blob, 'foto.jpg');
      await postJson(
        `/api/mobile-photo-capture/session/${encodeURIComponent(token)}/upload`,
        { method: 'POST', body: fd }
      );
      stopCamera();
      blankPage('Foto enviada. Puede cerrar esta página.');
    } catch (err) {
      setStatus(err.message || 'No se pudo enviar la foto', true);
      if (btnSend) btnSend.disabled = false;
      if (btnCancel) btnCancel.disabled = false;
    }
  }

  async function validateSession() {
    if (!token) return false;
    try {
      const data = await postJson(
        `/api/mobile-photo-capture/session/${encodeURIComponent(token)}/status`,
        { method: 'GET' }
      );
      if (data.status === 'expired' || data.status === 'cancelled') {
        blankPage('Sesión expirada o cancelada. Escanee de nuevo el QR en el ERP.');
        return false;
      }
      return true;
    } catch {
      setStatus('No se pudo validar la sesión; intentando cámara…', true);
      return true;
    }
  }

  async function startLiveCamera() {
    mode = 'live';
    captureBlob = null;
    if (preview) {
      preview.hidden = true;
      preview.removeAttribute('src');
    }
    if (btnTapCamera) btnTapCamera.hidden = true;
    if (video) video.hidden = false;

    if (!navigator.mediaDevices?.getUserMedia) {
      showFileFallback(
        window.isSecureContext
          ? 'Este navegador no permite vista en vivo. Toque para abrir la cámara.'
          : 'Use conexión segura (HTTPS) o toque para abrir la cámara nativa del teléfono.'
      );
      return;
    }

    setStatus('Solicitando acceso a la cámara…');
    const constraintsList = [
      { video: { facingMode: { ideal: 'environment' } }, audio: false },
      { video: { facingMode: 'environment' }, audio: false },
      { video: { facingMode: 'user' }, audio: false },
      { video: true, audio: false },
    ];

    try {
      stream = await tryGetUserMedia(constraintsList);
      video.srcObject = stream;
      await new Promise((resolve, reject) => {
        const onReady = () => {
          video.removeEventListener('loadedmetadata', onReady);
          resolve();
        };
        video.addEventListener('loadedmetadata', onReady);
        video.play().catch(reject);
        setTimeout(resolve, 2500);
      });
      setStatus('Enfoca la lesión y pulse Enviar.');
      setSendEnabled(true);
    } catch (err) {
      console.warn('[captura-foto]', err);
      showFileFallback(cameraErrorMessage(err));
    }
  }

  btnCancel?.addEventListener('click', () => onCancel().catch(() => {}));
  btnSend?.addEventListener('click', () => onSend().catch(() => {}));
  btnTapCamera?.addEventListener('click', () => fileInput?.click());
  fileInput?.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (file) onFileSelected(file);
  });

  (async function init() {
    if (!token) {
      blankPage('Enlace inválido. Escanee de nuevo el QR desde el ERP.');
      return;
    }
    if (!(await validateSession())) return;
    await startLiveCamera();
  })().catch((err) => {
    console.warn('[captura-foto] init', err);
    showFileFallback(err?.message || 'Error al iniciar. Toque para abrir la cámara.');
  });
})();