const fs = require('fs');
const s = fs.readFileSync('public/js/views/rh/empleados.js', 'utf8');
const j = s.indexOf('bindFotoEvents');
console.log(s.slice(j, j + 2500));