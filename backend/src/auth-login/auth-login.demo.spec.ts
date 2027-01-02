import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { AuthLoginService } from './auth-login.service.js';
import { postgresPool } from '../db/postgres.provider.js';

vi.mock('../db/postgres.provider.js', () => ({
  postgresPool: { query: vi.fn(), connect: vi.fn(async () => ({ query: vi.fn(async () => ({ rows: [] })), release: vi.fn() })) },
}));

const query = postgresPool.query as ReturnType<typeof vi.fn>;
const service = new AuthLoginService();

const COPIA = '1000000000';

function fila(tenantId: string, role: string, caduca: Date | null) {
  return { id: 'u1', role, tenant_id: tenantId, tenant_name: 'SnackPro Alimentación SL', default_workstation_id: null, workstation_name: null, caduca };
}

/** La base reserva una copia y devuelve la cuenta que se le pide en ella. El ciclo de verdad, en demo-copias.db.spec.ts. */
function conCopia(role: string, quedaMs = 2 * 3_600_000): void {
  query.mockImplementation(async (sql: string) => {
    if (sql.includes('reservar')) return { rows: [{ copia: COPIA }] };
    if (sql.includes('usuario')) return { rows: [fila(COPIA, role, new Date(Date.now() + quedaMs))] };
    return { rows: [] };
  });
}

describe('AuthLoginService.demoLogin', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.DEMO_LOGIN_ENABLED = 'true';
  });
  afterEach(() => {
    delete process.env.DEMO_LOGIN_ENABLED;
  });

  it('desactivado responde 404', async () => {
    delete process.env.DEMO_LOGIN_ENABLED;
    await expect(service.demoLogin('operario')).rejects.toMatchObject({ status: 404 });
    expect(query).not.toHaveBeenCalled();
  });

  it('rol fuera de la lista da 400 sin consultar la base', async () => {
    await expect(service.demoLogin('superadmin')).rejects.toMatchObject({ status: 400 });
    await expect(service.demoLogin('toString')).rejects.toMatchObject({ status: 400 });
    expect(query).not.toHaveBeenCalled();
  });

  it.each([
    ['operario', '1094'],
    ['supervisor', '047'],
    ['administrador', 'admin'],
  ])('%s entra en su copia con la cuenta %s', async (papel, cuenta) => {
    conCopia(papel);
    const r = await service.demoLogin(papel);
    expect(query).toHaveBeenCalledWith('SELECT * FROM demo_copia_usuario($1, $2)', [COPIA, cuenta]);
    expect(r.tenantId).toBe(COPIA);
    expect(r.demo.pase).toBeTruthy();
  });

  it('sin sitio para otra copia entra en la original, con 2 horas de sesión y sin pase', async () => {
    query.mockImplementation(async (sql: string) => ({ rows: sql.includes('usuario') ? [fila('100', 'operario', null)] : [] }));
    const r = await service.demoLogin('operario');
    expect([r.tenantId, r.demo.pase]).toEqual(['100', null]);
    const { iat, exp } = JSON.parse(Buffer.from(r.token.split('.')[1], 'base64url').toString());
    expect(exp - iat).toBe(2 * 60 * 60);
  });

  it('la sesión en la copia dura lo que le quede a la copia, no 24 horas', async () => {
    conCopia('operario', 30 * 60_000);
    const r = await service.demoLogin('operario');
    const { iat, exp } = JSON.parse(Buffer.from(r.token.split('.')[1], 'base64url').toString());
    expect(exp - iat).toBeGreaterThan(29 * 60);
    expect(exp - iat).toBeLessThanOrEqual(30 * 60);
  });

  it('si la planta demo no tiene esa cuenta, 400', async () => {
    query.mockResolvedValue({ rows: [] });
    await expect(service.demoLogin('administrador')).rejects.toMatchObject({ status: 400 });
  });
});
