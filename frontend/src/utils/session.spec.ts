import { beforeEach, describe, expect, it, vi } from 'vitest';

const { offline, failed, purge } = vi.hoisted(() => ({ offline: vi.fn(), failed: vi.fn(), purge: vi.fn() }));
vi.mock('../db/local-db.js', () => ({
  localDb: { offlineBlocks: { count: offline }, failedBlocks: { count: failed }, offlineChecks: { count: async () => 0 }, openStops: { count: async () => 0 } },
  purgeLocalData: purge,
}));

// Salir con una parada abierta se prueba con la base de verdad en store/pausa.spec.ts.
vi.mock('../store/hmi-store.js', () => ({ cerrarParadaAlSalir: async () => null }));

import { cerrarSesion } from './session.js';

describe('cerrarSesion', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    offline.mockResolvedValue(0);
    failed.mockResolvedValue(0);
    purge.mockReset();
    localStorage.setItem('kavana_dev_token', 't');
    vi.spyOn(console, 'error').mockImplementation(() => undefined); // jsdom no recarga
  });

  it('con partes sin enviar pregunta, y si se cancela no borra nada', async () => {
    offline.mockResolvedValue(2);
    const confirmar = vi.spyOn(window, 'confirm').mockReturnValue(false);
    await cerrarSesion();
    expect(confirmar).toHaveBeenCalledWith(expect.stringContaining('Quedan 2 registros sin enviar'));
    expect(purge).not.toHaveBeenCalled();
    expect(localStorage.getItem('kavana_dev_token')).toBe('t');
  });

  it('sin nada pendiente sale sin preguntar y quita ?demo= de la dirección', async () => {
    window.history.replaceState({}, '', '/demo?demo=operario');
    const confirmar = vi.spyOn(window, 'confirm');
    await cerrarSesion();
    expect(confirmar).not.toHaveBeenCalled();
    expect(purge).toHaveBeenCalled();
    expect(localStorage.getItem('kavana_dev_token')).toBeNull();
    expect(window.location.search).toBe('');
  });
});
