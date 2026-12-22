import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { postgresPool } from '../db/postgres.provider.js';
import { tenantContextStorage } from '../auth/tenant-context.storage.js';
import { QualityService } from './quality.service.js';

// El control del puesto contra una base real: quién decide el resultado, qué avisa y qué
// pasa si el mismo control llega dos veces desde la cola sin red (T-205).
const HAS_DATABASE = Boolean(process.env.DATABASE_URL);
const TENANT = 900012n;
const envasadora = '00000000-0000-0000-0000-000000000912'; // como los puestos de la demo, sin versión de UUID
const sinPlan = randomUUID();
const operario = randomUUID();
const modelo = randomUUID();
const orden = randomUUID();

const sql = (texto: string, params: unknown[] = []) => postgresPool.query(texto, params);
const comoPlanta = <T>(fn: () => Promise<T>): Promise<T> =>
  tenantContextStorage.run({ tenantId: TENANT, userId: operario, role: 'operario' }, fn);

describe.skipIf(!HAS_DATABASE)('QualityService contra base de datos real', () => {
  const service = new QualityService();
  const control = (medidas: object, extra: object = {}) =>
    comoPlanta(() => service.createCheck({ order_id: orden, workstation_id: envasadora, client_event_id: randomUUID(), measurements: medidas, ...extra }));
  const incidencias = async () => (await sql('SELECT title, description, type, status FROM incidencias WHERE tenant_id = $1 ORDER BY created_at', [String(TENANT)])).rows;
  const limpiar = async () => {
    for (const tabla of ['quality_checks', 'incidencias', 'orders', 'manufacturing_models']) {
      await sql(`DELETE FROM ${tabla} WHERE tenant_id = $1`, [String(TENANT)]);
    }
    await sql('DELETE FROM tenants WHERE id = $1', [String(TENANT)]);
  };

  beforeAll(async () => {
    if (!HAS_DATABASE) return;
    await limpiar();
    await sql(`INSERT INTO tenants (id, name, subdomain, status) VALUES ($1, 'Spec calidad', 'spec-calidad', 'active')`, [String(TENANT)]);
    await sql(`INSERT INTO users (tenant_id, id, username, password_hash, role) VALUES ($1, $2, 'spec-q', 'x', 'operario')`, [String(TENANT), operario]);
    await sql(
      `INSERT INTO workstations (tenant_id, id, code, name, quality_plan) VALUES ($1, $2, 'PES', 'Envasadora', $4), ($1, $3, 'EXT', 'Extrusora', NULL)`,
      [String(TENANT), envasadora, sinPlan, JSON.stringify({ cada_min: 60, repetir_min: 15, muestras: 5, controles: ['peso', 'sellado', 'fecha_lote'] })],
    );
    await sql(`INSERT INTO manufacturing_models (id, tenant_id, name, unit_of_measure, target_rate, net_weight_g) VALUES ($1, $2, 'Curls', 'piezas/h', 1000, 40)`, [modelo, String(TENANT)]);
    await sql(`INSERT INTO orders (id, tenant_id, model_id, workstation_id, quantity, created_by, code) VALUES ($1, $2, $3, $4, 9000, 'spec', 'Q-1')`, [orden, String(TENANT), modelo, envasadora]);
  });

  afterAll(async () => {
    if (!HAS_DATABASE) return;
    await limpiar();
    await postgresPool.end();
  });

  it('da el plan del puesto con el peso del envase, y ninguno al puesto que no lo tiene', async () => {
    const plan = await comoPlanta(() => service.getStationPlan(orden, envasadora));
    expect(plan.plan?.muestras).toBe(5);
    expect(plan.nominal_g).toBe(40);
    expect((await comoPlanta(() => service.getStationPlan(orden, sinPlan))).plan).toBeNull();
  });

  it('decide el resultado con las medidas, diga lo que diga quien lo envía', async () => {
    const bueno = await control({ pesos: [40.2, 40.1, 40, 40.3, 39.9], sellado: true, fecha_lote: true });
    expect(bueno.result).toBe('pass');
    const justo = await control({ pesos: [39.5, 39.6, 39.7, 39.8, 40], sellado: true, fecha_lote: true });
    expect(justo.result).toBe('conditional');
    const trampa = await control({ pesos: [36.3, 41, 41, 41, 41], sellado: true, fecha_lote: true }, { result: 'pass' });
    expect(trampa.result).toBe('fail');
    expect(trampa.defect_type).toBe('peso');
  });

  it('un control no conforme avisa una vez, aunque se repita con el mismo fallo', async () => {
    await control({ pesos: [36.3, 41, 41, 41, 41], sellado: true, fecha_lote: true });
    const lista = await incidencias();
    expect(lista).toHaveLength(1);
    expect(lista[0]).toMatchObject({ type: 'calidad', status: 'abierto', title: 'Bolsas con poco peso en el control' });
    expect(lista[0].description).toContain('Mínimo por bolsa: 36,4 g');
    expect(lista[0].description).toContain('último control bueno');
    await control({ pesos: [40, 40, 40, 40, 41], sellado: true, fecha_lote: false });
    expect(await incidencias()).toHaveLength(2);
  });

  it('el mismo control enviado dos veces no se duplica', async () => {
    const client_event_id = randomUUID();
    const medidas = { pesos: [40, 40, 40, 40, 41], sellado: true, fecha_lote: true };
    const uno = await control(medidas, { client_event_id });
    const dos = await control(medidas, { client_event_id });
    expect(dos.id).toBe(uno.id);
  });

  it('un dispositivo con el reloj adelantado no deja controles en el futuro', async () => {
    const c = await control({ pesos: [40, 40, 40, 40, 41], sellado: true, fecha_lote: true }, { checked_at: new Date(Date.now() + 3600000).toISOString() });
    expect(new Date(c.checked_at).getTime()).toBeLessThanOrEqual(Date.now() + 1000);
  });

  it('rechaza un control incompleto, en un puesto sin plan o de una orden que no existe', async () => {
    await expect(control({ pesos: [40, 40], sellado: true, fecha_lote: true })).rejects.toThrow('Faltan medidas');
    await expect(control({ sellado: true, fecha_lote: true })).rejects.toThrow('peso');
    await expect(control({ sellado: true }, { workstation_id: sinPlan })).rejects.toThrow('no tiene plan');
    await expect(control({ sellado: true }, { order_id: randomUUID() })).rejects.toThrow('No existe');
  });

  it('el alta manual de administración sigue funcionando sin medidas', async () => {
    const c = await comoPlanta(() => service.createCheck({ order_id: orden, workstation_id: sinPlan, result: 'fail', defect_count: 3, defect_type: 'rotura' }));
    expect(c).toMatchObject({ result: 'fail', defect_count: 3, defect_type: 'rotura', measurements: null });
  });
});
