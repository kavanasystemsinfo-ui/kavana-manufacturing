/**
 * La pestaña Auditoría devolvía 500 siempre: el recuento usaba el alias `a` sin
 * declararlo. Con el pool simulado no se veía, así que se prueba contra la base.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { postgresPool } from '../db/postgres.provider.js';
import { TenantCapabilitiesService } from './tenant-capabilities.service.js';

const HAY_BASE = Boolean(process.env.DATABASE_URL);
const PLANTA = 900005n;

describe.skipIf(!HAY_BASE)('Historial de configuración contra la base', () => {
  const service = new TenantCapabilitiesService();

  beforeAll(async () => {
    await postgresPool.query('DELETE FROM tenants WHERE id = $1', [String(PLANTA)]);
    await postgresPool.query(
      `INSERT INTO tenants (id, name, status, subdomain) VALUES ($1, 'Planta auditoría', 'active', 'auditoriaprueba')`,
      [String(PLANTA)],
    );
    await service.toggleModule(PLANTA, '', 'oee_monitoring', true);
  });

  afterAll(async () => {
    await postgresPool.query('DELETE FROM tenants WHERE id = $1', [String(PLANTA)]);
  });

  it('devuelve el cambio y el total', async () => {
    const r = await service.getConfigAudit(PLANTA, {});
    expect(r.total).toBe(1);
    expect(r.entries[0]).toMatchObject({ action: 'feature_matrix' });
  });

  it('respeta el periodo en la lista y en el total', async () => {
    const r = await service.getConfigAudit(PLANTA, { to: '2020-01-01T00:00:00.000Z' });
    expect(r).toEqual({ entries: [], total: 0 });
  });
});
