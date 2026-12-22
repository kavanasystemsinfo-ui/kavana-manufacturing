import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { postgresPool } from '../db/postgres.provider.js';
import { tenantContextStorage } from '../auth/tenant-context.storage.js';
import { AnalyticsService } from './analytics.service.js';

// La gráfica diaria contra una base real: qué día le toca a cada parte, qué puestos
// suman y con qué objetivo se compara. Con el pool simulado nada de esto se ve.
const HAS_DATABASE = Boolean(process.env.DATABASE_URL);
const TENANT = 900011n;
const envasadora = randomUUID();
const extrusora = randomUUID();
const operario = randomUUID();
const modelo = randomUUID();
const orden = randomUUID();

const sql = (texto: string, params: unknown[] = []) => postgresPool.query(texto, params);
const comoPlanta = <T>(fn: () => Promise<T>): Promise<T> =>
  tenantContextStorage.run({ tenantId: TENANT, userId: operario, role: 'supervisor' }, fn);

describe.skipIf(!HAS_DATABASE)('AnalyticsService.getProductionDaily contra base de datos real', () => {
  let jornada = '';
  // Las órdenes no caen con el tenant: sin esto la prueba choca consigo misma al repetirse.
  const limpiar = async () => {
    for (const tabla of ['production_work_blocks', 'orders', 'manufacturing_models']) {
      await sql(`DELETE FROM ${tabla} WHERE tenant_id = $1`, [String(TENANT)]);
    }
    await sql('DELETE FROM tenants WHERE id = $1', [String(TENANT)]);
  };

  beforeAll(async () => {
    if (!HAS_DATABASE) return;
    await limpiar();
    await sql(`INSERT INTO tenants (id, name, subdomain, status) VALUES ($1, 'Spec jornada', 'spec-jornada', 'active')`, [String(TENANT)]);
    await sql(`INSERT INTO users (tenant_id, id, username, password_hash, role) VALUES ($1, $2, 'spec-op', 'x', 'operario')`, [String(TENANT), operario]);
    await sql(`INSERT INTO workstations (tenant_id, id, code, name, counts_output) VALUES ($1, $2, 'PES', 'Envasadora', true), ($1, $3, 'EXT', 'Extrusora', false)`, [String(TENANT), envasadora, extrusora]);
    await sql(`INSERT INTO manufacturing_models (id, tenant_id, name, unit_of_measure, target_rate) VALUES ($1, $2, 'Curls', 'piezas/h', 1000)`, [modelo, String(TENANT)]);
    await sql(`INSERT INTO orders (id, tenant_id, model_id, workstation_id, quantity, created_by, code) VALUES ($1, $2, $3, $4, 9000, 'spec', 'J-1')`, [orden, String(TENANT), modelo, envasadora]);
    // Hace cinco días, a las 23:00 de Madrid: pertenece a la jornada del día siguiente.
    const r = await sql(`SELECT to_char((now() AT TIME ZONE 'Europe/Madrid')::date - 4, 'YYYY-MM-DD') AS jornada`);
    jornada = r.rows[0].jornada;
    const parte = (puesto: string, tipo: string, desde: string, hasta: string, piezas: number, motivo: string | null) =>
      sql(
        `INSERT INTO production_work_blocks (tenant_id, id, order_id, workstation_id, operator_id, client_event_id, type, start_time, end_time, produced_quantity, defect_quantity, downtime_reason)
         VALUES ($1, gen_random_uuid(), $2, $3, $4, gen_random_uuid(), $5,
                 ($6::date - 1 + $7::time) AT TIME ZONE 'Europe/Madrid', ($6::date - 1 + $8::time) AT TIME ZONE 'Europe/Madrid', $9, 10, $10)`,
        [String(TENANT), orden, puesto, operario, tipo, jornada, desde, hasta, piezas, motivo],
      );
    await parte(envasadora, 'produccion', '22:00', '23:00', 800, null);
    await parte(envasadora, 'parada', '23:00', '23:30', 0, 'averia_menor');
    await parte(extrusora, 'produccion', '23:30', '23:59', 5000, null);
  });

  afterAll(async () => {
    if (!HAS_DATABASE) return;
    await limpiar();
    await postgresPool.end();
  });

  it('apunta la noche en la jornada siguiente, solo con el puesto final y el objetivo del tiempo registrado', async () => {
    const serie = await comoPlanta(() => new AnalyticsService().getProductionDaily(7));
    expect(serie).toHaveLength(1);
    expect(serie[0].date).toBe(jornada);
    expect(serie[0].produced).toBe(800);
    expect(serie[0].defects).toBe(10);
    // 1,5 h registradas a 1.000 piezas/h al 85 % de OEE.
    expect(serie[0].target).toBeCloseTo(1275, 3);
  });

  it('el OEE diario usa la misma jornada', async () => {
    const serie = await comoPlanta(() => new AnalyticsService().getOeeDaily(7));
    expect(serie.map((d) => d.date)).toEqual([jornada]);
  });
});
