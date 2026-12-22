import { type INestApplication, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { tenantContextStorage } from '../auth/tenant-context.storage.js';
import { QualityController } from './quality.controller.js';
import { QualityService } from './quality.service.js';

// Por HTTP, para que actúen los filtros de los parámetros: los puestos de la planta de la
// demo tienen identificadores como este, que no llevan versión de UUID (T-205).
const PUESTO = '00000000-0000-0000-0000-000000000012';
const ORDEN = 'f911f202-d807-577c-93a4-372f62562d15';

describe('GET /quality/orders/:orderId/plan', () => {
  let app: INestApplication;
  let url: string;
  const servicio = { getStationPlan: vi.fn(async () => ({ plan: null, nominal_g: null, checks: [] })) };

  beforeAll(async () => {
    // vitest no emite los tipos del constructor, que es de donde Nest saca qué inyectar.
    Reflect.defineMetadata('design:paramtypes', [QualityService], QualityController);
    class ModuloDePrueba {}
    Module({ controllers: [QualityController], providers: [{ provide: QualityService, useValue: servicio }] })(ModuloDePrueba);
    app = await NestFactory.create(ModuloDePrueba, { logger: false });
    app.use((_req: unknown, _res: unknown, next: () => void) =>
      tenantContextStorage.run({ tenantId: 100n, userId: 'op', role: 'operario' }, next));
    await app.listen(0, '127.0.0.1');
    url = await app.getUrl();
  });
  afterAll(() => app.close());

  it('acepta los identificadores de puesto de la planta de la demo', async () => {
    const r = await fetch(`${url}/quality/orders/${ORDEN}/plan?workstation_id=${PUESTO}`);
    expect(r.status).toBe(200);
    expect(servicio.getStationPlan).toHaveBeenCalledWith(ORDEN, PUESTO);
  });

  it('sin puesto, o con uno que no es un identificador, responde 400', async () => {
    expect((await fetch(`${url}/quality/orders/${ORDEN}/plan`)).status).toBe(400);
    expect((await fetch(`${url}/quality/orders/${ORDEN}/plan?workstation_id=PES-01`)).status).toBe(400);
  });
});
