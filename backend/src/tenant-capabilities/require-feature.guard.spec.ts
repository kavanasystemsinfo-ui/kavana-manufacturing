import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { RequireFeatureGuard } from './require-feature.guard.js';
import { TenantCapabilitiesService } from './tenant-capabilities.service.js';
import { OeeController } from '../oee/oee.controller.js';
import { QualityController } from '../quality/quality.controller.js';
import { CostController } from '../cost/cost.controller.js';

// Mock del storage de contexto (AsyncLocalStorage)
vi.mock('../auth/tenant-context.storage.js', () => ({
  getTenantContext: vi.fn().mockReturnValue({ tenantId: 'tenant-1' }),
}));

describe('RequireFeatureGuard', () => {
  let guard: RequireFeatureGuard;
  let reflectorMock: { getAllAndOverride: any };
  let capabilitiesMock: { isModuleEnabled: any };
  let contextMock: ExecutionContext;

  beforeEach(() => {
    reflectorMock = {
      getAllAndOverride: vi.fn(),
    };
    capabilitiesMock = {
      isModuleEnabled: vi.fn(),
    };
    guard = new RequireFeatureGuard(
      reflectorMock as unknown as Reflector,
      capabilitiesMock as unknown as TenantCapabilitiesService,
    );

    contextMock = {
      getHandler: vi.fn(),
      getClass: vi.fn(),
    } as unknown as ExecutionContext;
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('debería permitir el acceso si el controlador no tiene el decorador @RequireFeature (Fase Roja: forzamos fallo temporal)', async () => {
    reflectorMock.getAllAndOverride.mockReturnValue(undefined);

    const result = await guard.canActivate(contextMock);

    // FASE VERDE: El guard permite el acceso si no hay decorador
    expect(result).toBe(true); 
  });

  it('debería lanzar ForbiddenException si el módulo está desactivado para el tenant', async () => {
    reflectorMock.getAllAndOverride.mockReturnValue('oee_module');
    capabilitiesMock.isModuleEnabled.mockResolvedValue(false);

    await expect(guard.canActivate(contextMock)).rejects.toThrow(ForbiddenException);
    await expect(guard.canActivate(contextMock)).rejects.toThrow(
      "Module 'oee_module' is not enabled for this tenant."
    );
  });

  it('debería permitir el acceso si el módulo está activado', async () => {
    reflectorMock.getAllAndOverride.mockReturnValue('oee_module');
    capabilitiesMock.isModuleEnabled.mockResolvedValue(true);

    const result = await guard.canActivate(contextMock);
    expect(result).toBe(true);
  });
});

// El decorador está puesto en la CLASE y el guard solo miraba el método: con
// simulaciones salía verde y en producción no se aplicaba nunca (T-201).
describe('RequireFeatureGuard sobre los controladores reales', () => {
  const isModuleEnabled = vi.fn();
  const guard = new RequireFeatureGuard(
    new Reflector(),
    { isModuleEnabled } as unknown as TenantCapabilitiesService,
  );
  const contexto = (clase: { prototype: object }, metodo: string) => ({
    getClass: () => clase,
    getHandler: () => (clase.prototype as Record<string, unknown>)[metodo],
  }) as unknown as ExecutionContext;

  beforeEach(() => {
    isModuleEnabled.mockReset();
    isModuleEnabled.mockImplementation(async (_t: unknown, modulo: string) => modulo === 'core_mes');
  });

  it.each([
    [OeeController, 'getOeeSummary'],
    [OeeController, 'getDowntimeBreakdown'],
    [QualityController, 'createCheck'],
    [CostController, 'createEntry'],
  ])('con el módulo apagado, %o.%s no responde', async (clase, metodo) => {
    expect((clase.prototype as unknown as Record<string, unknown>)[metodo]).toBeTypeOf('function');
    await expect(guard.canActivate(contexto(clase, metodo))).rejects.toThrow(ForbiddenException);
  });

  it.each(['getOeeByWorkstation', 'getLiveTimeline'])(
    '%s es del núcleo: alimenta Resumen y Línea en vivo aunque OEE esté apagado',
    async (metodo) => {
      await expect(guard.canActivate(contexto(OeeController, metodo))).resolves.toBe(true);
    },
  );
});
