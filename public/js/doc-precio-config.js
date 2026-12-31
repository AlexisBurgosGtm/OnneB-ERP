const DocPrecioConfig = {
  isSi(i) {
    return 'SI' === String(i || 'NO').trim().toUpperCase();
  },
  omiteClaveAlCambiarPrecio(i) {
    return !this.isSi(i?.solicitaClaveCambiarPrecios);
  },
  puedeCambiarPrecio(i) {
    return (
      !!i &&
      (!!this.omiteClaveAlCambiarPrecio(i) || this.isSi(i.permiteCambiarPrecio))
    );
  },
  requiereAutorizacionPrecio(i) {
    return !(
      'undefined' != typeof F && F.isAdminOrSuperUser() || this.omiteClaveAlCambiarPrecio(i)
    );
  },
  permiteVentasMenoresAlCosto(i) {
    return this.isSi(i?.permiteVentasMenoresAlCosto ?? 'NO');
  },
  validacionPrecioMenorAlCosto(precio, costo, config) {
    if (this.permiteVentasMenoresAlCosto(config)) return null;
    const p = Number(precio);
    const c = Number(costo) || 0;
    if (!Number.isFinite(p)) return null;
    if (p + 1e-9 < c) {
      return `El precio no puede ser menor al costo de la medida (mínimo ${c.toFixed(3)})`;
    }
    return null;
  },
};
window.DocPrecioConfig = DocPrecioConfig;