import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AiAdvisorService } from './ai-advisor.service.js';
import type { OeeService } from '../oee/oee.service.js';
import * as tenantContext from '../auth/tenant-context.storage.js';
import * as tenantQueryModule from '../db/tenant-query.js';

vi.mock('../db/tenant-query.js', () => ({
  tenantQuery: vi.fn(),
}));

vi.mock('../telemetry/metrics.js', () => ({
  tracePrompt: vi.fn(() => ({ ok: vi.fn(), error: vi.fn() })),
}));

// Estos tests comprueban el comportamiento cuando el modelo NO responde, así que
// la llamada se mockea para que falle: sin esto dependían de la red y de si el
// entorno tenía clave, y con la suite en paralelo tardaban más que el margen de
// vitest (fallaba uno u otro según la carga de la máquina).
vi.mock('openai', () => {
  class OpenAIMock {
    chat = { completions: { create: vi.fn().mockRejectedValue(new Error('sin modelo en el test')) } };
  }
  return { default: { OpenAI: OpenAIMock } };
});

describe('AiAdvisorService', () => {
  let service: AiAdvisorService;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(tenantContext, 'getTenantContext').mockReturnValue({
      tenantId: 1n,
      userId: 'test-user',
      role: 'tenant_admin',
    });
    // El asistente calcula el OEE en vivo con el mismo servicio que el panel:
    // en la prueba se le pasa un doble que devuelve una jornada conocida.
    const oeeService = {
      getOeeByWorkstation: vi.fn().mockResolvedValue([
        {
          workstation_id: 'ws-1',
          workstation_name: 'Línea 1',
          availability: 80,
          performance: 80,
          quality: 97.5,
          oee: 62.4,
        },
      ]),
    } as unknown as OeeService;
    service = new AiAdvisorService(oeeService);
  });

  it('returns offline fallback when LLM call fails', async () => {
    // Mock DB queries to return empty results
    (tenantQueryModule.tenantQuery as any).mockResolvedValue({ rows: [] });

    const result = await service.ask('¿cómo va la producción?');

    expect(result.engine).toBe('offline');
    expect(result.answer).toContain('No pude consultar');
    expect(result.contextVersion.hash).toBeDefined();
    expect(result.contextVersion.hash.length).toBe(12);
  });

  it('generates a context version hash', async () => {
    (tenantQueryModule.tenantQuery as any).mockResolvedValue({ rows: [] });

    const result = await service.ask('¿qué órdenes están activas?');

    expect(result.contextVersion.tenantId).toBe('1');
    expect(result.contextVersion.orderCount).toBe(0);
    expect(result.contextVersion.hash).toMatch(/^[a-f0-9]{12}$/);
  });

  it('builds prompt with production context', async () => {
    const mockOrder = {
      id: 'ord-1', code: 'ORD-001', status: 'active',
      quantity: 100, produced_quantity: 45, defect_quantity: 2,
      created_at: '2026-07-01T10:00:00Z', updated_at: '2026-07-01T10:00:00Z',
      model_name: 'Modelo A', workstation_name: 'Línea 1',
    };
    (tenantQueryModule.tenantQuery as any).mockResolvedValue({ rows: [mockOrder] });

    const result = await service.ask('¿cómo va la orden ORD-001?');

    // Should have attempted LLM call (which fails -> offline)
    expect(result.engine).toBe('offline');
    expect(result.contextVersion.orderCount).toBe(1);
  });

  it('la respuesta guardada de una planta no se sirve en otra', async () => {
    (tenantQueryModule.tenantQuery as any).mockResolvedValue({ rows: [] });
    const llm = vi.spyOn(service as any, 'callLLM').mockResolvedValueOnce('de la primera').mockResolvedValueOnce('de la segunda');
    const pregunta = '¿cómo va la producción?';
    const desde = (tenantId: bigint) => {
      vi.spyOn(tenantContext, 'getTenantContext').mockReturnValue({ tenantId, userId: 'u', role: 'supervisor' });
      return service.ask(pregunta);
    };

    expect((await desde(1_000_000_000n)).answer).toBe('de la primera');
    expect((await desde(1_000_000_001n)).answer).toBe('de la segunda');
    expect((await desde(1_000_000_000n)).answer).toBe('de la primera');
    expect(llm).toHaveBeenCalledTimes(2);
  });
});
