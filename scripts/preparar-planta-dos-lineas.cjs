// Prepara la planta de la demo (tenant 100) para el modelo de dos líneas (T-202).
// Se lanza una vez, con la migración 047 aplicada y antes del simulador nuevo.
//
//   node preparar-planta-dos-lineas.cjs             -> catálogos y plantilla; no borra nada
//   node preparar-planta-dos-lineas.cjs --rehacer   -> además BORRA el histórico simulado anterior
//
// --rehacer es irreversible: antes hay que sacar una copia de la base. Quita las
// órdenes con sus partes y las incidencias que no sean de un usuario público de la demo.
'use strict';
const { randomBytes, scryptSync } = require('node:crypto');
const { getClient } = require('./db.cjs');
const { LINEAS } = require('./planta-dos-lineas.cjs');

const TENANT = 100;
const PUBLICOS = ['1094', '047', 'admin'];

const NUEVOS = [
  ['op12', 'Antonio', 'Pascual'], ['op13', 'Nuria', 'Esteve'], ['op14', 'Raúl', 'Climent'], ['op15', 'Lucía', 'Ferrer'],
  ['op16', 'Sergio', 'Molina'], ['op17', 'Amparo', 'Soler'], ['op18', 'Iván', 'Cortés'], ['op19', 'Teresa', 'Vidal'],
  ['op20', 'Óscar', 'Benítez'], ['op21', 'Rosa', 'Marín'], ['op22', 'Hugo', 'Serrano'], ['op23', 'Patricia', 'Gil'],
  ['op24', 'Andrés', 'Tomás'], ['op25', 'Silvia', 'Roca'], ['op26', 'Joan', 'Peris'], ['op27', 'Carmen', 'Lozano'],
];

/** Nadie entra con estos usuarios: la contraseña es aleatoria y no se guarda. */
function claveInservible() {
  const sal = randomBytes(16).toString('hex');
  return `scrypt:${sal}:${scryptSync(randomBytes(32).toString('hex'), sal, 64).toString('hex')}`;
}

async function prepararPlanta(c, { rehacer = false } = {}) {
  const hecho = {};
  await c.query('BEGIN');
  try {
    if (rehacer) {
      const publicos = (await c.query('SELECT id FROM users WHERE tenant_id = $1 AND username = ANY($2)', [TENANT, PUBLICOS])).rows.map((r) => r.id);
      hecho.partesBorrados = (await c.query(
        `DELETE FROM production_work_blocks b USING orders o
          WHERE b.tenant_id = $1 AND o.tenant_id = b.tenant_id AND o.id = b.order_id AND NOT (o.created_by = ANY($2::text[]))`, [TENANT, publicos])).rowCount;
      hecho.ordenesBorradas = (await c.query('DELETE FROM orders WHERE tenant_id = $1 AND NOT (created_by = ANY($2::text[]))', [TENANT, publicos])).rowCount;
      hecho.incidenciasBorradas = (await c.query('DELETE FROM incidencias WHERE tenant_id = $1 AND NOT (reported_by = ANY($2::uuid[]))', [TENANT, publicos])).rowCount;
    }

    hecho.modelos = 0;
    for (const linea of LINEAS) {
      for (const m of linea.modelos) {
        const r = await c.query(
          `UPDATE manufacturing_models SET target_rate = $3, unit_of_measure = 'piezas/h',
                  workstation_id = (SELECT id FROM workstations WHERE tenant_id = $1 AND code = $4)
            WHERE tenant_id = $1 AND name = $2`, [TENANT, m.nombre, m.velocidad, linea.puestos[2]]);
        if (r.rowCount !== 1) throw new Error(`Modelo «${m.nombre}»: se esperaba uno y hay ${r.rowCount}`);
        hecho.modelos += 1;
      }
    }
    await c.query(`UPDATE workstations SET counts_output = (code LIKE 'PES-%') WHERE tenant_id = $1`, [TENANT]);
    // El laboratorio analiza muestras, no produce: fuera de los puestos en marcha, sin borrarlo.
    await c.query(`UPDATE workstations SET status = 'inactive' WHERE tenant_id = $1 AND code = 'LAB-01'`, [TENANT]);

    // Con fecha de alta antigua: la limpieza de visitantes borra a los usuarios de los últimos 14 días.
    hecho.operarios = 0;
    for (const [usuario, nombre, apellido] of NUEVOS) {
      const r = await c.query(
        `INSERT INTO users (tenant_id, username, password_hash, role, first_name, last_name, employee_number, is_active, created_at)
         SELECT $1::bigint, $2::text, $3, 'operario', $4, $5, $6, true, '2026-10-06T10:00:00Z'
          WHERE NOT EXISTS (SELECT 1 FROM users WHERE tenant_id = $1::bigint AND username = $2::text)`,
        [TENANT, usuario, claveInservible(), nombre, apellido, 1100 + Number(usuario.slice(2))]);
      hecho.operarios += r.rowCount;
    }
    // El operario público entra en una envasadora: es donde se cuentan las bolsas.
    await c.query(
      `UPDATE users SET default_workstation_id = (SELECT id FROM workstations WHERE tenant_id = $1 AND code = 'PES-01')
        WHERE tenant_id = $1 AND username = '1094'`, [TENANT]);
    await c.query('COMMIT');
    return hecho;
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  }
}

module.exports = { prepararPlanta };

if (require.main === module) {
  const c = getClient();
  c.connect()
    .then(() => prepararPlanta(c, { rehacer: process.argv.includes('--rehacer') }))
    .then((r) => { console.log('✅ Planta preparada:', JSON.stringify(r)); return c.end(); })
    .catch((e) => { console.error('FATAL:', e.message.slice(0, 300)); process.exit(1); });
}
