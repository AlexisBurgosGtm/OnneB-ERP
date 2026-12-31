'use strict';
// ---------------------------------------------------------------------------
// Logger sencillo: escribe a consola y a un archivo diario en LOG_DIR.
// Sin dependencias externas.
// ---------------------------------------------------------------------------
const fs = require('fs');
const path = require('path');

let logDir = './logs';

function init(dir) {
  logDir = dir || './logs';
  fs.mkdirSync(logDir, { recursive: true });
}

function ts() {
  return new Date().toISOString();
}

function write(level, args) {
  const line = `[${ts()}] [${level}] ` +
    args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ');
  // Consola
  if (level === 'ERROR') console.error(line);
  else console.log(line);
  // Archivo (un archivo por día)
  try {
    const file = path.join(logDir, `agent-${new Date().toISOString().slice(0, 10)}.log`);
    fs.appendFileSync(file, line + '\n');
  } catch (e) {
    // Si falla el log a archivo no queremos tumbar el proceso.
    console.error('[logger] no se pudo escribir log a archivo:', e.message);
  }
}

module.exports = {
  init,
  info: (...a) => write('INFO', a),
  warn: (...a) => write('WARN', a),
  error: (...a) => write('ERROR', a),
};
