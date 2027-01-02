import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextFunction, Request, Response } from 'express';
import { DemoReadOnlyMiddleware, parteBloqueadoEnDemo } from './demo-readonly.middleware.js';
import * as storage from './tenant-context.storage.js';
import type { KavanaRole } from './tenant-context.interface.js';

const UUID = '3f1b0f9e-9d1a-4a2b-8c3d-5e6f7a8b9c0d';

function makeReq(method: string, path = '/api/v1/orders', body?: unknown): Request {
  return { method, originalUrl: path, url: path, body } as Request;
}

function makeRes() {
  const res: Partial<Response> = {
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
  };
  return res as Response;
}

function asDemoTenant(role: KavanaRole = 'supervisor'): void {
  vi.spyOn(storage, 'getTenantContext').mockReturnValue({
    tenantId: 1n,
    userId: 'u1',
    role,
  });
}

describe('DemoReadOnlyMiddleware', () => {
  const next: NextFunction = vi.fn();
  const middleware = new DemoReadOnlyMiddleware();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.restoreAllMocks();
  });

  it('bloquea DELETE en el tenant demo real (id=100, SnackPro) con 403', () => {
    vi.spyOn(storage, 'getTenantContext').mockReturnValue({ tenantId: 100n, userId: 'u1', role: 'tenant_admin' });
    const res = makeRes();
    middleware.use(makeReq('DELETE', `/api/v1/orders/${UUID}`), res, next);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(next).not.toHaveBeenCalled();
  });

  it('bloquea DELETE en el tenant demo (id=1) con 403', () => {
    asDemoTenant();
    const req = makeReq('DELETE', `/api/v1/orders/${UUID}`);
    const res = makeRes();
    middleware.use(req, res, next);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
  });

  it('bloquea el borrado de incidencias del histórico (el comentario de app.module lo prometía)', () => {
    asDemoTenant('tenant_admin');
    const req = makeReq('DELETE', `/api/v1/incidencias/${UUID}`);
    const res = makeRes();
    middleware.use(req, res, next);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(next).not.toHaveBeenCalled();
  });

  it('bloquea DELETE aunque la URL lleve query string', () => {
    asDemoTenant();
    const req = makeReq('DELETE', `/api/v1/orders/${UUID}?force=1`);
    const res = makeRes();
    middleware.use(req, res, next);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(next).not.toHaveBeenCalled();
  });

  it('permite mover el ESTADO de una orden (PUT y PATCH)', () => {
    asDemoTenant();
    for (const m of ['PUT', 'PATCH']) {
      const req = makeReq(m, `/api/v1/orders/${UUID}`, { status: 'in_progress' });
      const res = makeRes();
      middleware.use(req, res, next);
      expect(next).toHaveBeenCalled();
    }
  });

  it('permite mover el ESTADO de una incidencia (PUT)', () => {
    asDemoTenant();
    const req = makeReq('PUT', `/api/v1/incidencias/${UUID}`, { status: 'resuelto' });
    const res = makeRes();
    middleware.use(req, res, next);
    expect(next).toHaveBeenCalled();
  });

  it('sigue bloqueando la edición de catálogos, usuarios y utillajes', () => {
    asDemoTenant('tenant_admin');
    const rutas = [
      `/api/v1/workstations/${UUID}`,
      `/api/v1/users/${UUID}`,
      `/api/v1/manufacturing-models/${UUID}`,
      `/api/v1/toolings/${UUID}`,
      `/api/v1/materials/${UUID}`,
      `/api/v1/tenant/capabilities`,
      `/api/v1/production/work-blocks/${UUID}`,
    ];
    for (const ruta of rutas) {
      const req = makeReq('PUT', ruta);
      const res = makeRes();
      middleware.use(req, res, next);
      expect(res.status).toHaveBeenCalledWith(403);
      expect(next).not.toHaveBeenCalled();
    }
  });

  it('no deja pasar por la puerta del estado a un subpath que no es un id', () => {
    asDemoTenant();
    const req = makeReq('PUT', '/api/v1/orders/available');
    const res = makeRes();
    middleware.use(req, res, next);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(next).not.toHaveBeenCalled();
  });

  it('deja pasar corregir y anular un parte, y ninguna otra ruta de partes (T-231)', () => {
    asDemoTenant();
    const pasa = (metodo: string, ruta: string) => {
      const res = makeRes();
      const seguir = vi.fn();
      middleware.use(makeReq(metodo, ruta, { version: 1, reason: 'x' }), res, seguir);
      return seguir.mock.calls.length === 1;
    };
    expect(pasa('PATCH', `/api/v1/production/time-logs/${UUID}`)).toBe(true);
    expect(pasa('POST', `/api/v1/production/time-logs/${UUID}/void`)).toBe(true);
    expect(pasa('PUT', `/api/v1/production/time-logs/${UUID}`)).toBe(false);
    expect(pasa('DELETE', `/api/v1/production/time-logs/${UUID}`)).toBe(false);
    expect(pasa('POST', `/api/v1/production/time-logs/${UUID}`)).toBe(false);
    expect(pasa('PATCH', `/api/v1/production/time-logs/${UUID}/void`)).toBe(false);
    expect(pasa('PATCH', `/api/v1/production/orders/${UUID}/custom-fields`)).toBe(false);
  });

  it('en la demo solo se cambian los partes de las cuentas públicas; en una planta real, todos (T-231)', () => {
    const demo = { tenantId: 1_000_000_000n, userId: 'u1', role: 'supervisor' as const };
    expect(['1094', '047', 'admin'].map((u) => parteBloqueadoEnDemo(demo, u))).toEqual([false, false, false]);
    expect(['op08', 'op12', null].map((u) => parteBloqueadoEnDemo(demo, u))).toEqual([true, true, true]);
    expect(parteBloqueadoEnDemo({ ...demo, owner: true }, 'op08')).toBe(false);
    expect(parteBloqueadoEnDemo({ ...demo, tenantId: 7n }, 'op08')).toBe(false);
  });

  it('en la planta original no se cambia ningún parte, salvo la cuenta propia', () => {
    const original = { tenantId: 100n, userId: 'u1', role: 'supervisor' as const };
    expect(['1094', '047', 'admin', 'op08'].map((u) => parteBloqueadoEnDemo(original, u))).toEqual([true, true, true, true]);
    expect(parteBloqueadoEnDemo({ ...original, owner: true }, '1094')).toBe(false);
  });

  it.each([
    ['la original', 100n, false],
    ['una copia', 1_000_000_000n, true],
    ['la última copia posible', 2_147_483_647n, true],
  ])('lo que un visitante puede hacer en %s', (_n, tenantId, puede) => {
    vi.spyOn(storage, 'getTenantContext').mockReturnValue({ tenantId, userId: 'u1', role: 'tenant_admin' });
    const pasa = (metodo: string, ruta: string, body?: unknown) => {
      const seguir = vi.fn();
      middleware.use(makeReq(metodo, ruta, body), makeRes(), seguir);
      return seguir.mock.calls.length === 1;
    };
    expect(pasa('GET', '/api/v1/orders')).toBe(true);
    expect(pasa('POST', '/api/v1/orders')).toBe(puede);
    expect(pasa('POST', '/api/v1/production/time-logs/sync')).toBe(puede);
    expect(pasa('PUT', `/api/v1/orders/${UUID}`, { status: 'completed' })).toBe(puede);
    expect(pasa('PATCH', `/api/v1/production/time-logs/${UUID}`, { version: 1, reason: 'x' })).toBe(puede);
    // Lo que ya estaba cerrado en la demo lo sigue estando también en la copia.
    expect(pasa('DELETE', `/api/v1/orders/${UUID}`)).toBe(false);
    expect(pasa('POST', '/api/v1/workstations')).toBe(false);
    expect(pasa('PUT', `/api/v1/users/${UUID}`)).toBe(false);
  });

  it('por la puerta del estado no se cuela ningún otro campo (T-201)', () => {
    asDemoTenant();
    for (const [ruta, body] of [
      [`/api/v1/incidencias/${UUID}`, { status: 'resuelto', title: 'pintada' }],
      [`/api/v1/incidencias/${UUID}`, { title: 'pintada' }],
      [`/api/v1/orders/${UUID}`, { workstation_id: UUID }],
      [`/api/v1/orders/${UUID}`, {}],
      [`/api/v1/orders/${UUID}`, undefined],
    ] as const) {
      const res = makeRes();
      middleware.use(makeReq('PUT', ruta, body), res, next);
      expect(res.status).toHaveBeenCalledWith(403);
    }
    expect(next).not.toHaveBeenCalled();
  });

  it('bloquea crear en catálogos que ninguna limpieza borra (T-201)', () => {
    asDemoTenant('tenant_admin');
    for (const ruta of [
      '/api/v1/workstations',
      '/api/v1/manufacturing-models',
      '/api/v1/materials',
      '/api/v1/materials/bom',
      '/api/v1/toolings',
      `/api/v1/toolings/${UUID}/cycles`,
      '/api/v1/production/calculators',
      '/api/v1/costs/entries',
    ]) {
      const res = makeRes();
      middleware.use(makeReq('POST', ruta), res, next);
      expect(res.status, ruta).toHaveBeenCalledWith(403);
    }
    expect(next).not.toHaveBeenCalled();
  });

  it('deja crear lo que sí se limpia: órdenes, incidencias, fotos, usuarios, partes y controles', () => {
    asDemoTenant('tenant_admin');
    for (const ruta of [
      '/api/v1/orders',
      '/api/v1/production/orders',
      `/api/v1/production/orders/${UUID}/transition`,
      '/api/v1/production/time-logs/sync',
      '/api/v1/quality/checks',
      '/api/v1/incidencias',
      '/api/v1/incidencias/upload-session',
      '/api/v1/users',
      '/api/v1/orders/?x=1',
    ]) {
      const res = makeRes();
      const nextFn = vi.fn();
      middleware.use(makeReq('POST', ruta), res, nextFn);
      expect(nextFn, ruta).toHaveBeenCalled();
    }
  });

  it('permite GET y POST en el tenant demo (crear caduca a las 24h)', () => {
    asDemoTenant('operario');
    for (const m of ['GET', 'POST']) {
      const req = makeReq(m, '/api/v1/orders');
      const res = makeRes();
      middleware.use(req, res, next);
      expect(next).toHaveBeenCalled();
    }
  });

  it('NO bloquea a tenants reales (id != 1)', () => {
    vi.spyOn(storage, 'getTenantContext').mockReturnValue({
      tenantId: 42n,
      userId: 'u1',
      role: 'tenant_admin',
    });
    for (const m of ['DELETE', 'PATCH', 'PUT']) {
      const req = makeReq(m, `/api/v1/orders/${UUID}`);
      const res = makeRes();
      middleware.use(req, res, next);
      expect(next).toHaveBeenCalled();
    }
  });

  it('deja pasar si no hay contexto de tenant (rutas públicas)', () => {
    vi.spyOn(storage, 'getTenantContext').mockImplementation(() => {
      throw new Error('No operational tenant context found.');
    });
    const req = makeReq('DELETE', `/api/v1/orders/${UUID}`);
    const res = makeRes();
    middleware.use(req, res, next);
    expect(next).toHaveBeenCalled();
  });

  describe('cuenta propia (token owner)', () => {
    it('deja borrar y editar a la sesión owner en el tenant demo', () => {
      vi.spyOn(storage, 'getTenantContext').mockReturnValue({ tenantId: 100n, userId: 'u1', role: 'tenant_admin', owner: true });
      for (const [method, path] of [
        ['DELETE', `/api/v1/incidencias/${UUID}`],
        ['PUT', '/api/v1/workstations/algo'],
      ]) {
        const res = makeRes();
        const nextFn = vi.fn();
        middleware.use(makeReq(method, path), res, nextFn);
        expect(res.status).not.toHaveBeenCalled();
        expect(nextFn).toHaveBeenCalled();
      }
    });

    it('el mismo usuario sin owner (botón de la demo) sigue bloqueado', () => {
      vi.spyOn(storage, 'getTenantContext').mockReturnValue({ tenantId: 100n, userId: 'u1', role: 'tenant_admin' });
      const res = makeRes();
      middleware.use(makeReq('DELETE', `/api/v1/orders/${UUID}`), res, next);
      expect(res.status).toHaveBeenCalledWith(403);
    });
  });
});
