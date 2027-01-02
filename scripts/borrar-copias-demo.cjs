// Borra las copias caducadas de la demo (migración 050). Es el respaldo: lo normal es que
// las borre la API al entrar otro visitante. Solo llama a la función de la base, que es la
// que garantiza que ni una empresa real, ni la 1, ni la 100 pueden caer.
//
// Uso: PGHOST=... PGPASSWORD=... node scripts/borrar-copias-demo.cjs
'use strict';

async function borrarCopias(c) {
  let borradas = 0;
  while ((await c.query('SELECT demo_copia_borrar_caducada() AS copia')).rows[0].copia) borradas += 1;
  return borradas;
}

module.exports = { borrarCopias };

if (require.main === module) {
  const c = require('./db.cjs').getClient();
  c.connect()
    .then(() => borrarCopias(c))
    .then((n) => { console.log(`✅ Copias de la demo caducadas y borradas: ${n}`); return c.end(); })
    .catch((e) => { console.error('FATAL:', e.message.slice(0, 300)); process.exit(1); });
}
