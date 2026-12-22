// Prepara la planta de la demo (tenant 100) para el modelo de dos líneas (T-202).
// Se lanza una vez, con la migración 047 aplicada y antes del simulador nuevo.
//
//   node preparar-planta-dos-lineas.cjs             -> catálogos y plantilla; no borra nada
//   node preparar-planta-dos-lineas.cjs --calidad   -> solo el control de calidad (T-205, migración 048); no borra nada
//   node preparar-planta-dos-lineas.cjs --nombres   -> solo los nombres de mezcladoras y sazonadores; no borra nada
//   node preparar-planta-dos-lineas.cjs --mezclas   -> una mezcladora por línea (T-213): BORRA los partes simulados de MEZ-01 y
//                                                      MEZ-02; después hay que lanzar el simulador con --todo
//   node preparar-planta-dos-lineas.cjs --rehacer   -> además BORRA el histórico simulado anterior
//
// --rehacer es irreversible: antes hay que sacar una copia de la base. Quita las órdenes
// del simulador y las pendientes de hace más de 3 días, con sus partes, y las incidencias
// que no sean de un usuario público. Las órdenes cerradas a mano se quedan: de ellas
// cuelgan los costes y los controles de calidad de la demo.
'use strict';
const { randomBytes, scryptSync } = require('node:crypto');
const { getClient } = require('./db.cjs');
const { LINEAS, PLAN_CALIDAD } = require('./planta-dos-lineas.cjs');

const TENANT = 100;
const PUBLICOS = ['1094', '047', 'admin'];

const NUEVOS = [
  ['op12', 'Antonio', 'Pascual'], ['op13', 'Nuria', 'Esteve'], ['op14', 'Raúl', 'Climent'], ['op15', 'Lucía', 'Ferrer'],
  ['op16', 'Sergio', 'Molina'], ['op17', 'Amparo', 'Soler'], ['op18', 'Iván', 'Cortés'], ['op19', 'Teresa', 'Vidal'],
  ['op20', 'Óscar', 'Benítez'], ['op21', 'Rosa', 'Marín'], ['op22', 'Hugo', 'Serrano'], ['op23', 'Patricia', 'Gil'],
  ['op24', 'Andrés', 'Tomás'], ['op25', 'Silvia', 'Roca'], ['op26', 'Joan', 'Peris'], ['op27', 'Carmen', 'Lozano'],
  ['op28', 'Marcos', 'Navarro'], ['op29', 'Elena', 'Cuenca'], ['op30', 'Vicent', 'Sanchis'],
];

const NOMBRES = [
  ['MEZ-01', 'Mezcladora línea 1'], ['MEZ-02', 'Mezcladora línea 2'],
  ['SAZ-01', 'Tambor sazonador + aplicador aceite'], ['SAZ-02', 'Tambor sazonador secundario'],
];

/** Nadie entra con estos usuarios: la contraseña es aleatoria y no se guarda. */
function claveInservible() {
  const sal = randomBytes(16).toString('hex');
  return `scrypt:${sal}:${scryptSync(randomBytes(32).toString('hex'), sal, 64).toString('hex')}`;
}

/** Enciende el módulo de calidad, da el plan a las envasadoras y el peso neto a cada modelo. Repetible. */
async function prepararCalidad(c) {
  for (const linea of LINEAS) {
    for (const m of linea.modelos) {
      const r = await c.query('UPDATE manufacturing_models SET net_weight_g = $3 WHERE tenant_id = $1 AND name = $2', [TENANT, m.nombre, m.gramos]);
      if (r.rowCount !== 1) throw new Error(`Modelo «${m.nombre}»: se esperaba uno y hay ${r.rowCount}`);
    }
  }
  const puestos = await c.query(
    `UPDATE workstations SET quality_plan = $2::jsonb WHERE tenant_id = $1 AND code LIKE 'PES-%'`, [TENANT, JSON.stringify(PLAN_CALIDAD)]);
  // La versión solo sube si cambia algo: la API la usa para saber que tiene que releer los módulos.
  await c.query(
    `UPDATE tenants SET governance_version = governance_version + 1, updated_at = NOW(),
            feature_matrix = jsonb_set(feature_matrix, '{modular_matrix,quality_assurance}',
              COALESCE(feature_matrix #> '{modular_matrix,quality_assurance}', '{}'::jsonb) || '{"enabled": true}'::jsonb)
      WHERE id = $1 AND feature_matrix #>> '{modular_matrix,quality_assurance,enabled}' IS DISTINCT FROM 'true'`, [TENANT]);
  const { rows } = await c.query(`SELECT feature_matrix #>> '{modular_matrix,quality_assurance,enabled}' AS activo FROM tenants WHERE id = $1`, [TENANT]);
  if (rows[0]?.activo !== 'true') throw new Error('El módulo de calidad no ha quedado encendido');
  return { envasadorasConPlan: puestos.rowCount };
}

async function prepararSoloCalidad(c) {
  await c.query('BEGIN');
  try {
    const hecho = await prepararCalidad(c);
    await c.query('COMMIT');
    return hecho;
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  }
}

/** Da de alta a los operarios que falten. Con fecha antigua: la limpieza de visitantes borra a los de los últimos 14 días. */
async function altaOperarios(c) {
  let altas = 0;
  for (const [usuario, nombre, apellido] of NUEVOS) {
    const r = await c.query(
      `INSERT INTO users (tenant_id, username, password_hash, role, first_name, last_name, employee_number, is_active, created_at)
       SELECT $1::bigint, $2::text, $3, 'operario', $4, $5, $6, true, '2026-10-06T10:00:00Z'
        WHERE NOT EXISTS (SELECT 1 FROM users WHERE tenant_id = $1::bigint AND username = $2::text)`,
      [TENANT, usuario, claveInservible(), nombre, apellido, 1100 + Number(usuario.slice(2))]);
    altas += r.rowCount;
  }
  return altas;
}

/** Cada mezcladora hace la masa entera de su línea: el nombre tiene que decirlo. Repetible. */
async function ponerNombres(c) {
  let cambiados = 0;
  for (const [codigo, nombre] of NOMBRES) {
    const r = await c.query(
      'UPDATE workstations SET name = $3 WHERE tenant_id = $1 AND code = $2 AND name IS DISTINCT FROM $3', [TENANT, codigo, nombre]);
    cambiados += r.rowCount;
  }
  return { nombresCambiados: cambiados };
}

/** Una mezcladora por línea: quita los partes simulados de antes, que se solaparían con los nuevos. Los de visitantes se quedan. */
async function prepararMezclas(c) {
  await c.query('BEGIN');
  try {
    const operarios = await altaOperarios(c);
    const nombres = await ponerNombres(c);
    const partes = await c.query(
      `DELETE FROM production_work_blocks b USING orders o, users u, workstations w
        WHERE b.tenant_id = $1 AND o.tenant_id = b.tenant_id AND o.id = b.order_id AND o.created_by = 'system'
          AND u.tenant_id = b.tenant_id AND u.id = b.operator_id AND NOT (u.username = ANY($2))
          AND w.tenant_id = b.tenant_id AND w.id = b.workstation_id AND w.code IN ('MEZ-01', 'MEZ-02')`, [TENANT, PUBLICOS]);
    await c.query('COMMIT');
    return { operarios, partesDeMezclaBorrados: partes.rowCount, ...nombres };
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  }
}

async function prepararPlanta(c, { rehacer = false } = {}) {
  const hecho = {};
  await c.query('BEGIN');
  try {
    if (rehacer) {
      // Los partes, y los costes si los hay, caen con su orden (ON DELETE CASCADE).
      hecho.ordenesBorradas = (await c.query(
        `DELETE FROM orders WHERE tenant_id = $1
            AND (created_by = 'system' OR (status = 'pending' AND created_at < now() - interval '3 days'))`, [TENANT])).rowCount;
      // La clave foránea de las fotos intenta vaciar también el tenant y falla: se desligan antes.
      hecho.fotosDesligadas = (await c.query(
        `UPDATE incidencia_uploads f SET incidencia_id = NULL FROM incidencias i, users u
          WHERE f.tenant_id = $1 AND i.tenant_id = f.tenant_id AND i.id = f.incidencia_id
            AND u.tenant_id = i.tenant_id AND u.id = i.reported_by AND NOT (u.username = ANY($2))`, [TENANT, PUBLICOS])).rowCount;
      hecho.incidenciasBorradas = (await c.query(
        `DELETE FROM incidencias i USING users u
          WHERE i.tenant_id = $1 AND u.tenant_id = i.tenant_id AND u.id = i.reported_by AND NOT (u.username = ANY($2))`, [TENANT, PUBLICOS])).rowCount;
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

    hecho.operarios = await altaOperarios(c);
    // El operario público entra en una envasadora: es donde se cuentan las bolsas.
    await c.query(
      `UPDATE users SET default_workstation_id = (SELECT id FROM workstations WHERE tenant_id = $1 AND code = 'PES-01')
        WHERE tenant_id = $1 AND username = '1094'`, [TENANT]);
    Object.assign(hecho, await ponerNombres(c), await prepararCalidad(c));
    await c.query('COMMIT');
    return hecho;
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  }
}

module.exports = { prepararPlanta, prepararSoloCalidad, prepararMezclas, ponerNombres };

if (require.main === module) {
  const c = getClient();
  c.connect()
    .then(() => {
      if (process.argv.includes('--nombres')) return ponerNombres(c);
      if (process.argv.includes('--mezclas')) return prepararMezclas(c);
      if (process.argv.includes('--calidad')) return prepararSoloCalidad(c);
      return prepararPlanta(c, { rehacer: process.argv.includes('--rehacer') });
    })
    .then((r) => { console.log('✅ Planta preparada:', JSON.stringify(r)); return c.end(); })
    .catch((e) => { console.error('FATAL:', e.message.slice(0, 300)); process.exit(1); });
}
