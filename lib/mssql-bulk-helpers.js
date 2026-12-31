/**
 * Orden y deduplicación para SqlBulkCopy / request.bulk (requiere filas en orden de PK/clustered).
 */

function rowValueMap(row) {
  const map = {};
  for (const key of Object.keys(row || {})) {
    map[String(key).toUpperCase()] = row[key];
  }
  return map;
}

function cellForKey(row, colName, extras) {
  const u = String(colName).toUpperCase();
  if (extras && Object.prototype.hasOwnProperty.call(extras, u)) return extras[u];
  const map = rowValueMap(row);
  if (Object.prototype.hasOwnProperty.call(map, u)) {
    const v = map[u];
    return v === undefined ? null : v;
  }
  return null;
}

function compareSortValues(a, b) {
  if (a == null && b == null) return 0;
  if (a == null) return -1;
  if (b == null) return 1;
  const sa = String(a).trim();
  const sb = String(b).trim();
  const na = Number(sa);
  const nb = Number(sb);
  if (Number.isFinite(na) && Number.isFinite(nb) && sa !== '' && sb !== '') {
    if (na < nb) return -1;
    if (na > nb) return 1;
    return 0;
  }
  return sa.localeCompare(sb, undefined, { numeric: true, sensitivity: 'base' });
}

function sortRowsByKeyColumns(rows, keyCols, extras) {
  if (!rows.length || !keyCols.length) return rows;
  return [...rows].sort((a, b) => {
    for (const col of keyCols) {
      const cmp = compareSortValues(cellForKey(a, col, extras), cellForKey(b, col, extras));
      if (cmp !== 0) return cmp;
    }
    return 0;
  });
}

function dedupeRowsByKeyColumns(rows, keyCols, extras) {
  if (!rows.length || !keyCols.length) return rows;
  const seen = new Map();
  const keyOf = (row) =>
    keyCols.map((col) => String(cellForKey(row, col, extras) ?? '').trim().toUpperCase()).join('\x1f');
  for (const row of rows) {
    seen.set(keyOf(row), row);
  }
  return [...seen.values()];
}

function safeIdent(name) {
  return String(name || '').replace(/[^A-Za-z0-9_]/g, '');
}

const pkCache = new Map();

async function getTableBulkKeyColumns(pool, tableName) {
  const cacheKey = String(tableName || '').toUpperCase();
  if (pkCache.has(cacheKey)) return pkCache.get(cacheKey);

  const safe = safeIdent(tableName);
  const res = await pool.request().query(`
    SELECT
      i.index_id AS IX_ID,
      i.is_primary_key AS IS_PK,
      i.type AS IX_TYPE,
      i.is_unique AS IS_UNIQUE,
      c.name AS COL_NAME,
      ic.key_ordinal AS ORD,
      c.is_identity AS IS_IDENTITY
    FROM sys.indexes i
    INNER JOIN sys.index_columns ic
      ON i.object_id = ic.object_id AND i.index_id = ic.index_id
    INNER JOIN sys.columns c
      ON ic.object_id = c.object_id AND ic.column_id = c.column_id
    WHERE i.object_id = OBJECT_ID(N'dbo.${safe}')
      AND i.type IN (1, 2)
      AND (i.is_primary_key = 1 OR i.is_unique = 1)
    ORDER BY i.index_id, ic.key_ordinal
  `);

  const indexMap = new Map();
  for (const r of res.recordset || []) {
    const id = r.IX_ID;
    if (!indexMap.has(id)) {
      indexMap.set(id, {
        is_primary_key: Boolean(r.IS_PK),
        index_type: Number(r.IX_TYPE),
        is_unique: Boolean(r.IS_UNIQUE),
        cols: [],
        has_identity: false,
      });
    }
    const ix = indexMap.get(id);
    ix.cols.push(String(r.COL_NAME));
    if (r.IS_IDENTITY) ix.has_identity = true;
  }

  const scoreIndex = (ix) => {
    let s = 0;
    if (ix.is_primary_key) s += 100;
    if (ix.index_type === 1) s += 40;
    if (ix.is_unique) s += 20;
    s += ix.cols.length * 8;
    if (String(ix.cols[0] || '').toUpperCase() === 'EMPNIT') s += 25;
    if (ix.cols.length === 1 && ix.has_identity) s -= 150;
    return s;
  };

  const candidates = [...indexMap.values()].sort((a, b) => scoreIndex(b) - scoreIndex(a));
  const cols = candidates[0]?.cols || [];
  pkCache.set(cacheKey, cols);
  return cols;
}

async function prepareRowsForMssqlBulk(pool, tableName, rows, extras = {}) {
  if (!rows?.length) return rows || [];
  const keyCols = await getTableBulkKeyColumns(pool, tableName);
  let out = dedupeRowsByKeyColumns(rows, keyCols, extras);
  out = sortRowsByKeyColumns(out, keyCols, extras);
  return out;
}

module.exports = {
  prepareRowsForMssqlBulk,
  sortRowsByKeyColumns,
  dedupeRowsByKeyColumns,
  getTableBulkKeyColumns,
  compareSortValues,
};