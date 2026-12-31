const fs = require('fs');

function patch(path, replacements) {
  let s = fs.readFileSync(path, 'utf8');
  for (const [oldStr, newStr] of replacements) {
    if (!s.includes(oldStr)) {
      console.error('MISSING in', path, oldStr.slice(0, 80));
      process.exit(1);
    }
    s = s.replace(oldStr, newStr);
  }
  fs.writeFileSync(path, s);
  console.log('OK', path);
}

patch('D:/IA PROYECTOS/OnneB-ERP/public/js/doc-print.js', [
  [
    'body:JSON.stringify({coddoc:String(t),correlativo:Number(e),papel:s,title:n||void 0,logoUrl:i||void 0,nombrePlantilla:l||void 0})',
    'body:JSON.stringify({coddoc:String(t),correlativo:Number(e),papel:s,title:n||void 0,nombrePlantilla:l||void 0})',
  ],
]);

patch('D:/IA PROYECTOS/OnneB-ERP/public/js/views/configuraciones/formatos-impresion.js', [
  [
    '_previewHtml:null,_screen:"list"',
    '_previewHtml:null,_previewBlobUrl:null,_screen:"list"',
  ],
  [
    'body:JSON.stringify({HTML:t.HTML,CSS:t.CSS,papel:t.PAPEL,logoUrl:PrintReport.getLogoDataUrl()||void 0})',
    'body:JSON.stringify({HTML:t.HTML,CSS:t.CSS,papel:t.PAPEL,tipodoc:t.TIPODOC||void 0})',
  ],
  [
    'n.onload=()=>e(),window.setTimeout(e,800),n.srcdoc=t',
    'n.onload=()=>e(),window.setTimeout(e,800),this._previewBlobUrl&&URL.revokeObjectURL(this._previewBlobUrl),this._previewBlobUrl=URL.createObjectURL(new Blob([t],{type:"text/html;charset=utf-8"})),n.src=this._previewBlobUrl',
  ],
  [
    'closePreviewModal(){const t=this._container?.querySelector("#fi-preview-modal-root");t&&(t.innerHTML="",this._previewHtml=null)}',
    'closePreviewModal(){const t=this._container?.querySelector("#fi-preview-modal-root");this._previewBlobUrl&&(URL.revokeObjectURL(this._previewBlobUrl),this._previewBlobUrl=null),t&&(t.innerHTML="",this._previewHtml=null)}',
  ],
]);

patch('D:/IA PROYECTOS/OnneB-ERP/public/js/print-report.js', [
  [
    'const t=Array.from(o.images||[]).filter(t=>!!String(t.getAttribute("src")||t.src||"").trim()&&!t.complete);',
    'const t=Array.from(o.images||[]).filter(t=>{const s=String(t.getAttribute("src")||t.src||"").trim();return!!s&&!t.complete&&!(s.startsWith("data:")&&s.length>12e4)});',
  ],
  [
    't.forEach(t=>{t.addEventListener("load",r,{once:!0}),t.addEventListener("error",r,{once:!0})})',
    't.forEach(t=>{t.addEventListener("load",r,{once:!0}),t.addEventListener("error",r,{once:!0}),window.setTimeout(r,Math.min(n-400,2800))})',
  ],
]);