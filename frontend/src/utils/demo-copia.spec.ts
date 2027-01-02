import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { localDb } from '../db/local-db.js';
import { demoLlena, entrarEnDemo } from './demo-copia.js';
import { limpiarSesionLocal } from './session.js';

const COPIA = '1000000005';
const responder = (cuerpo: unknown, status = 200) =>
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: status < 400, status, json: async () => cuerpo }));
const entrada = (tenantId: string, pase: string | null) =>
  ({ token: 't', tenantId, userId: 'u', role: 'operario', tenantName: 'SnackPro', workstation_name: null, demo: { pase } });
const enviado = () => JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string);

describe('entrar en la demo', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.spyOn(console, 'error').mockImplementation(() => undefined); // jsdom no navega
  });

  it('guarda el pase, sobrevive a salir y se manda al entrar con otro papel', async () => {
    responder(entrada(COPIA, 'datos.firma'));
    await entrarEnDemo('operario');
    expect(enviado()).toEqual({ role: 'operario' });
    expect(localStorage.getItem('kavana_tenant_id')).toBe(COPIA);

    limpiarSesionLocal();
    expect(localStorage.getItem('kavana_dev_token')).toBeNull();
    responder(entrada(COPIA, 'datos.firma'));
    await entrarEnDemo('supervisor');
    expect(enviado()).toEqual({ role: 'supervisor', pase: 'datos.firma' });
  });

  it('sin sitio para una copia lo recuerda hasta salir, y el pase viejo ya no vale', async () => {
    localStorage.setItem('kavana_demo_pase', 'viejo');
    responder(entrada('100', null));
    await entrarEnDemo('operario');
    expect([demoLlena(), localStorage.getItem('kavana_demo_pase')]).toEqual([true, null]);
    limpiarSesionLocal();
    expect(demoLlena()).toBe(false);
  });

  it('con un servidor que aún no da copias, entra igual y no dice que esté llena', async () => {
    const { demo: _sinDemo, ...antigua } = entrada('100', null);
    responder(antigua);
    await entrarEnDemo('operario');
    expect([localStorage.getItem('kavana_dev_token'), demoLlena()]).toEqual(['t', false]);
  });

  it.each([
    [404, 'Acceso demo desactivado'],
    [429, 'Demasiados intentos'],
    [500, 'No se pudo entrar en la demo'],
  ])('un %i se explica en español y no toca la sesión', async (status, texto) => {
    responder(null, status);
    await expect(entrarEnDemo('operario')).rejects.toThrow(texto);
    expect(localStorage.getItem('kavana_dev_token')).toBeNull();
  });

  it('sin red lo dice claro', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    await expect(entrarEnDemo('operario')).rejects.toThrow('No se pudo conectar con el servidor');
  });

  it('olvida lo que quedó sin enviar de copias anteriores, y nada más', async () => {
    const plantas = ['1000000001', COPIA, '7'];
    await localDb.offlineBlocks.bulkAdd(plantas.map((tenant_id) => ({ id: `b${tenant_id}`, tenant_id, start_time: 'x' }) as never));
    await localDb.failedBlocks.bulkAdd(plantas.map((tenant_id) => ({ id: `f${tenant_id}`, tenant_id, start_time: 'x' }) as never));
    await localDb.offlineChecks.bulkAdd(plantas.map((tenant_id) => ({ id: `c${tenant_id}`, tenant_id, checked_at: 'x' }) as never));
    await localDb.openStops.bulkAdd(plantas.map((tenant_id) => ({ operator_id: `o${tenant_id}`, tenant_id }) as never));
    await localDb.snapshots.bulkAdd(plantas.map((tenantId) => ({ id: `s${tenantId}`, tenantId, payload: 1, updatedAt: 'x' })));
    responder(entrada(COPIA, 'datos.firma'));

    await entrarEnDemo('operario');

    const quedan = [COPIA, '7'];
    for (const tabla of [localDb.offlineBlocks, localDb.failedBlocks, localDb.offlineChecks, localDb.openStops]) {
      expect((await tabla.toArray()).map((f) => f.tenant_id).sort(), tabla.name).toEqual(quedan);
    }
    expect((await localDb.snapshots.toArray()).map((f) => f.tenantId).sort()).toEqual(quedan);
  });
});
