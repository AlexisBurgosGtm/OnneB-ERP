# FORMATOS — plantillas Word para recetas médicas

Solo **recetas del consultorio**. Los demás documentos del ERP siguen usando `FORMATOS_IMPRESION` (HTML).

## Archivos

| Archivo | Uso |
|---------|-----|
| `PLANTILLA-RECETA.docx` | Plantilla por defecto (incluye todos los tags). |
| `{EMPNIT}-{CODEMPLEADO}.docx` | Plantilla del médico (ej. `URIZAR01-1.docx`). |
| `{EMPNIT}-DEFAULT.docx` | Plantilla por empresa si no hay una por empleado. |

Orden de búsqueda: **empleado → DEFAULT empresa → PLANTILLA-RECETA**.

### Instalación cliente (.exe)

`npm run dist:client` copia esta carpeta **junto al ejecutable** (`dist-client/FORMATOS/`). El servidor busca primero ahí y, si falta un archivo, el embebido del `.exe`. **Conserve `FORMATOS/` al actualizar solo el .exe.**

## Tags (docxtemplater, llaves simples `{TAG}`)

### Empresa
- `{TITULO}`, `{EMPNIT}`, `{EMPRESA_NOMBRE}`, `{EMPRESA_NIT}`, `{EMPRESA_DIRECCION}`, `{EMPRESA_TELEFONO}`

### Consulta / receta
- `{CONSULTA_FECHA}`, `{CONSULTA_HORA}`, `{CONSULTA_FECHA_HORA}`, `{CONSULTA_CODIGO}`
- `{RECETA_DOCUMENTO}`, `{RECETA_CODDOC}`, `{RECETA_CORRELATIVO}`

### Paciente
- `{PACIENTE_NOMBRE}`, `{PACIENTE_TELEFONO}`, `{PACIENTE_DIRECCION}`, `{PACIENTE_EMAIL}`, `{PACIENTE_FECHA_NACIMIENTO}`, `{PACIENTE_EDAD}`

### Clínico
- `{IMPRESION_DIAGNOSTICA}`, `{TRATAMIENTO}`, `{INDICACIONES_ADICIONALES}`

### Médico (sesión / `codempleado` en la consulta)
- `{MEDICO_NOMBRE}`, `{MEDICO_FRASE1}`, `{MEDICO_FRASE2}`

### Medicamentos (bucle)
En un párrafo o fila de tabla:

```
{#MEDICAMENTOS}{NUM}. {DESCRIPCION} ({CODPROD}) — Cant: {CANTIDAD} {CODMEDIDA} — Dosis: {DOSIS} — {DURACION}{/MEDICAMENTOS}
```

Campos por ítem: `{NUM}`, `{CODPROD}`, `{DESCRIPCION}`, `{CODMEDIDA}`, `{CANTIDAD}`, `{DOSIS}`, `{DURACION}`.

## Regenerar plantilla base

```bash
npm run generate:plantilla-receta
```

## Varias páginas (replicar la misma hoja)

Diseñe la plantilla como **una sola página** (membrete, paciente, zona de medicamentos, firma). Si la receta tiene más ítems de los que caben en esa hoja, el servidor **vuelve a rellenar la misma plantilla** con el siguiente bloque de líneas y **concatena** las hojas en un solo PDF (salto de página entre cada una).

No hace falta un bucle `{#PAGINAS}` en Word: es automático en el ERP.

### Ajuste de líneas por hoja

En `.env` (opcional):

```env
RECETA_LINEAS_POR_PAGINA=10
```

Valor por defecto: **10** ítems por hoja (máx. 50). Ajuste según cuántas filas cupen en su diseño (tabla o lista en la plantilla de una página).

### Tags opcionales por hoja

| Tag | Uso |
|-----|-----|
| `{RECETA_PAGINA}` | Texto `Pág. 2 de 3` (vacío si solo hay una hoja) |
| `{PAGINA_NUM}` / `{PAGINA_TOTAL}` | Número de hoja y total |
| `{#ES_CONTINUACION}…{/ES_CONTINUACION}` | Solo en hojas 2, 3, … |
| `{#ES_PRIMERA_PAGINA}…{/ES_PRIMERA_PAGINA}` | Solo en la primera |
| `{#ES_ULTIMA_PAGINA}…{/ES_ULTIMA_PAGINA}` | Solo en la última (p. ej. firma) |

En hojas de continuación puede ocultar diagnóstico largo con `{#ES_PRIMERA_PAGINA}{IMPRESION_DIAGNOSTICA}{/ES_PRIMERA_PAGINA}` y dejar solo el detalle de medicamentos en todas.

### Diseño Word

- La zona de medicamentos debe admitir **como máximo** `RECETA_LINEAS_POR_PAGINA` filas visibles (el servidor no recorta: repite hoja).
- Evite **un solo cuadro de texto** de altura fija para toda la receta; use tabla o párrafos en el cuerpo del documento.

## PDF

El servidor rellena el `.docx` y convierte a PDF con **LibreOffice** (`soffice --headless`).

En Windows, instale [LibreOffice](https://www.libreoffice.org/) o defina la variable de entorno `LIBREOFFICE_PATH` apuntando a `soffice.exe`.

## Edición

Abra la copia del médico en Microsoft Word o LibreOffice. **No parta los tags** en varias partes de texto (mantenga cada `{TAG}` en una sola pieza).