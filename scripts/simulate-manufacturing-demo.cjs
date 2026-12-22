// Simulador de la demo (SnackPro Alimentación, tenant 100, base kavana_mes): escribe en
// la base lo que la planta de dos líneas (scripts/planta-dos-lineas.cjs) lleva hecho
// hasta ahora. Lo lanza el cron del VPS cada hora.
//
//   node simulate-manufacturing-demo.cjs            -> los últimos 3 días, hasta ahora
//   node simulate-manufacturing-demo.cjs --todo     -> todo desde la época del modelo
//
// Cada orden, parte, incidencia y control de calidad tiene un identificador fijo: relanzarlo reescribe las
// mismas filas y de paso repone lo que un visitante haya cambiado en ellas. La base tiene
// que estar preparada con scripts/preparar-planta-dos-lineas.cjs.
'use strict';
const { getClient } = require('./db.cjs');
const { simularPlanta } = require('./planta-dos-lineas.cjs');

const TENANT = 100;
const DIAS = 3;
const LOTE = 500;
const PUBLICOS = ['1094', '047', 'admin'];

async function porLotes(c, filas, sql) {
  let tocadas = 0;
  for (let i = 0; i < filas.length; i += LOTE) {
    const r = await c.query(sql, [TENANT, JSON.stringify(filas.slice(i, i + LOTE))]);
    tocadas += r.rowCount;
  }
  return tocadas;
}

async function escribirPlanta(c, ahora, { todo = false } = {}) {
  const desde = todo ? new Date(0) : new Date(ahora.getTime() - DIAS * 86400000);
  const mapa = async (sql) => new Map((await c.query(sql, [TENANT])).rows.map((r) => [r.clave, r.id]));
  const puestos = await mapa('SELECT code AS clave, id FROM workstations WHERE tenant_id = $1');
  const modelos = await mapa('SELECT name AS clave, id FROM manufacturing_models WHERE tenant_id = $1');
  const usuarios = await mapa('SELECT username AS clave, id FROM users WHERE tenant_id = $1');
  const id = (m, clave) => {
    if (!m.has(clave)) throw new Error(`Falta «${clave}» en la planta: lanza antes preparar-planta-dos-lineas.cjs`);
    return m.get(clave);
  };

  const planta = simularPlanta(ahora);
  const ordenes = planta.ordenes
    .filter((o) => o.actualizada >= desde || o.estado === 'pending' || o.estado === 'in_progress')
    .map((o) => ({
      id: o.id, code: o.codigo, model_id: id(modelos, o.modelo), workstation_id: id(puestos, o.puesto), quantity: o.cantidad,
      status: o.estado, produced_quantity: o.producido, defect_quantity: o.defectos, created_at: o.creada, updated_at: o.actualizada,
    }));
  const partes = planta.partes.filter((p) => p.fin >= desde).map((p) => ({
    id: p.id, order_id: p.ordenId, workstation_id: id(puestos, p.puesto), operator_id: id(usuarios, p.operario), type: p.tipo,
    start_time: p.inicio, end_time: p.fin, downtime_reason: p.motivo, produced_quantity: p.producido, defect_quantity: p.defectos,
  }));
  const incidencias = planta.incidencias.filter((i) => i.actualizada >= desde || i.creada >= desde).map((i) => ({
    id: i.id, workstation_id: id(puestos, i.puesto), order_id: i.ordenId, reported_by: id(usuarios, i.operario), type: i.tipo,
    title: i.titulo, description: i.descripcion, status: i.estado, assigned_to: i.asignada ? id(usuarios, i.asignada) : null,
    resolved_at: i.resuelta, created_at: i.creada, updated_at: i.actualizada,
  }));

  const controles = planta.controles.filter((q) => q.hora >= desde).map((q) => ({
    id: q.id, order_id: q.ordenId, workstation_id: id(puestos, q.puesto), inspector_id: id(usuarios, q.operario), result: q.resultado,
    defect_count: q.fallo ? 1 : 0, defect_type: q.fallo, measurements: q.medidas, checked_at: q.hora,
  }));

  await c.query('BEGIN');
  try {
    // Lo que un visitante apuntó ayer en una orden de la planta: su limpieza solo quita las órdenes que crea él.
    const visitantes = await c.query(
      `DELETE FROM production_work_blocks b USING orders o, users u
        WHERE b.tenant_id = $1 AND o.tenant_id = b.tenant_id AND o.id = b.order_id AND o.created_by = 'system'
          AND u.tenant_id = b.tenant_id AND u.id = b.operator_id AND u.username = ANY($2) AND b.registered_at < $3`,
      [TENANT, PUBLICOS, new Date(ahora.getTime() - 86400000)],
    );
    const controlesVisitantes = await c.query(
      `DELETE FROM quality_checks q USING users u
        WHERE q.tenant_id = $1 AND u.tenant_id = q.tenant_id AND u.id::text = q.inspector_id AND u.username = ANY($2) AND q.created_at < $3`,
      [TENANT, PUBLICOS, new Date(ahora.getTime() - 86400000)],
    );
    // Sus órdenes sin partes caducan al día. Las de hace más de 14 días son histórico de la demo.
    const caducadas = await c.query(
      `DELETE FROM orders o USING users u
        WHERE o.tenant_id = $1 AND u.tenant_id = o.tenant_id AND o.created_by = u.id::text AND u.username = ANY($2)
          AND o.created_at < $3 AND o.created_at > $3::timestamptz - interval '14 days'
          AND NOT EXISTS (SELECT 1 FROM production_work_blocks b WHERE b.tenant_id = o.tenant_id AND b.order_id = o.id)`,
      [TENANT, PUBLICOS, new Date(ahora.getTime() - 86400000)],
    );
    // El código es único: si un visitante ya usó el de una orden de la planta, el suyo cambia.
    await c.query(
      `UPDATE orders SET code = code || '-V' || left(id::text, 4) WHERE tenant_id = $1 AND code = ANY($2::text[]) AND NOT (id = ANY($3::uuid[]))`,
      [TENANT, ordenes.map((o) => o.code), ordenes.map((o) => o.id)],
    );
    const nOrdenes = await porLotes(c, ordenes, `
      INSERT INTO orders (id, tenant_id, code, model_id, workstation_id, quantity, status, created_by, custom_fields,
                          produced_quantity, defect_quantity, created_at, updated_at)
      SELECT x.id, $1::bigint, x.code, x.model_id, x.workstation_id, x.quantity, x.status, 'system', '{}'::jsonb,
             x.produced_quantity, x.defect_quantity, x.created_at, x.updated_at
        FROM jsonb_to_recordset($2::jsonb) AS x(id uuid, code text, model_id uuid, workstation_id uuid, quantity int, status text,
             produced_quantity numeric, defect_quantity numeric, created_at timestamptz, updated_at timestamptz)
      ON CONFLICT (id) DO UPDATE SET code = EXCLUDED.code, model_id = EXCLUDED.model_id, workstation_id = EXCLUDED.workstation_id,
             quantity = EXCLUDED.quantity, status = EXCLUDED.status, produced_quantity = EXCLUDED.produced_quantity,
             defect_quantity = EXCLUDED.defect_quantity
       WHERE (orders.code, orders.model_id, orders.workstation_id, orders.quantity, orders.status, orders.produced_quantity, orders.defect_quantity)
             IS DISTINCT FROM (EXCLUDED.code, EXCLUDED.model_id, EXCLUDED.workstation_id, EXCLUDED.quantity, EXCLUDED.status,
                               EXCLUDED.produced_quantity, EXCLUDED.defect_quantity)`);
    const nPartes = await porLotes(c, partes, `
      INSERT INTO production_work_blocks (id, tenant_id, order_id, workstation_id, operator_id, client_event_id, type, start_time, end_time,
             downtime_reason, produced_quantity, defect_quantity, synced_at, registered_at, is_offline_event, version)
      SELECT x.id, $1::bigint, x.order_id, x.workstation_id, x.operator_id, x.id, x.type, x.start_time, x.end_time,
             x.downtime_reason, x.produced_quantity, x.defect_quantity, x.end_time, x.end_time, false, 1
        FROM jsonb_to_recordset($2::jsonb) AS x(id uuid, order_id uuid, workstation_id uuid, operator_id uuid, type text,
             start_time timestamptz, end_time timestamptz, downtime_reason text, produced_quantity numeric, defect_quantity numeric)
      ON CONFLICT (tenant_id, id) DO UPDATE SET end_time = EXCLUDED.end_time, produced_quantity = EXCLUDED.produced_quantity,
             defect_quantity = EXCLUDED.defect_quantity, synced_at = EXCLUDED.synced_at, registered_at = EXCLUDED.registered_at
       WHERE (production_work_blocks.end_time, production_work_blocks.produced_quantity, production_work_blocks.defect_quantity)
             IS DISTINCT FROM (EXCLUDED.end_time, EXCLUDED.produced_quantity, EXCLUDED.defect_quantity)`);
    const nIncidencias = await porLotes(c, incidencias, `
      INSERT INTO incidencias (id, tenant_id, workstation_id, order_id, reported_by, type, title, description, status, assigned_to,
             resolved_at, created_at, updated_at)
      SELECT x.id, $1::bigint, x.workstation_id, x.order_id, x.reported_by, x.type, x.title, x.description, x.status, x.assigned_to,
             x.resolved_at, x.created_at, x.updated_at
        FROM jsonb_to_recordset($2::jsonb) AS x(id uuid, workstation_id uuid, order_id uuid, reported_by uuid, type text, title text,
             description text, status text, assigned_to uuid, resolved_at timestamptz, created_at timestamptz, updated_at timestamptz)
      ON CONFLICT (tenant_id, id) DO UPDATE SET status = EXCLUDED.status, assigned_to = EXCLUDED.assigned_to,
             resolved_at = EXCLUDED.resolved_at, updated_at = EXCLUDED.updated_at
       WHERE incidencias.status IS DISTINCT FROM EXCLUDED.status`);
    // Un control no cambia una vez hecho: si ya está, se deja.
    const nControles = await porLotes(c, controles, `
      INSERT INTO quality_checks (id, tenant_id, order_id, workstation_id, inspector_id, result, defect_count, defect_type, measurements,
             checked_at, created_at)
      SELECT x.id, $1::int, x.order_id, x.workstation_id, x.inspector_id, x.result, x.defect_count, x.defect_type, x.measurements,
             x.checked_at, x.checked_at
        FROM jsonb_to_recordset($2::jsonb) AS x(id uuid, order_id uuid, workstation_id uuid, inspector_id text, result text,
             defect_count int, defect_type text, measurements jsonb, checked_at timestamptz)
      ON CONFLICT (id) DO NOTHING`);
    await c.query('COMMIT');
    return {
      ordenes: nOrdenes, partes: nPartes, incidencias: nIncidencias, controles: nControles,
      visitantes: visitantes.rowCount + controlesVisitantes.rowCount + caducadas.rowCount,
    };
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  }
}

module.exports = { escribirPlanta };

if (require.main === module) {
  const c = getClient();
  c.connect()
    .then(() => escribirPlanta(c, new Date(), { todo: process.argv.includes('--todo') }))
    .then((r) => {
      console.log(`✅ Simulación completada: ${r.ordenes} órdenes, ${r.partes} partes, ${r.incidencias} incidencias y ${r.controles} controles escritos; ${r.visitantes} partes, controles u órdenes de visitantes retirados`);
      return c.end();
    })
    .catch((e) => { console.error('FATAL:', e.message.slice(0, 300)); process.exit(1); });
}
