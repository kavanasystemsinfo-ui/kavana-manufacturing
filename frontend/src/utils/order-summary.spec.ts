import { describe, expect, it } from 'vitest';
import type { OpenStop } from '../db/local-db.js';
import { describeBlock, formatMinutes, humanizeReason, logsDePuesto, minutesSince, statusLabel, summarizeOrder, type SummaryLog } from './order-summary.js';

const log = (id: string, type: SummaryLog['type'], start: string, end: string, extra: Partial<SummaryLog> = {}): SummaryLog => ({
  id,
  type,
  downtime_reason: null,
  start_time: start,
  end_time: end,
  ...extra,
});

describe('summarizeOrder', () => {
  it('calcula avance, restante y tasa de defectos con los números del servidor (que llegan como texto)', () => {
    const s = summarizeOrder({ quantity: 357120, produced_quantity: '42132.0000', defect_quantity: '320.0000' }, []);
    expect(s.pct).toBe(12);
    expect(s.remaining).toBe(357120 - 42132);
    expect(s.defectRate).toBe(0.8);
  });

  it('limita el avance a 100 y no da restante negativo', () => {
    const s = summarizeOrder({ quantity: 1000, produced_quantity: 1500 }, []);
    expect(s.pct).toBe(100);
    expect(s.remaining).toBe(0);
  });

  it('sin cantidad prevista el avance es 0', () => {
    expect(summarizeOrder({ quantity: 0, produced_quantity: 5 }, []).pct).toBe(0);
  });

  const abierta: OpenStop = {
    operator_id: 'op', id: 'abierta', tenant_id: '1', order_id: 'A', workstation_id: 'PES',
    downtime_reason: 'Faltan piezas', start_time: '2026-11-02T10:20:00Z', retrasada: false,
  };
  const ahora = new Date('2026-11-02T10:35:00Z');

  it('está parada si hay una parada en curso, con su motivo, y cuenta hasta ahora', () => {
    const s = summarizeOrder({ id: 'A', quantity: 100 }, [log('1', 'produccion', '2026-11-02T08:00:00Z', '2026-11-02T10:00:00Z')], ahora, abierta);
    expect(s).toMatchObject({ stopped: true, stopReason: 'Faltan piezas', stoppedSince: '2026-11-02T10:20:00Z', stopsCount: 1, stopMinutes: 15 });
  });

  it('tras reanudar, el último parte es una parada cerrada y la orden está produciendo', () => {
    const s = summarizeOrder({ id: 'A', quantity: 100 }, [
      log('1', 'produccion', '2026-11-02T08:00:00Z', '2026-11-02T10:00:00Z'),
      log('2', 'parada', '2026-11-02T10:20:00Z', '2026-11-02T10:30:00Z', { downtime_reason: 'Faltan piezas' }),
    ], ahora);
    expect(s).toMatchObject({ stopped: false, stopReason: null, stoppedSince: null, stopsCount: 1, stopMinutes: 10 });
  });

  it('con otra orden abierta se sigue viendo parado, pero el tiempo es de la orden donde paró', () => {
    const s = summarizeOrder({ id: 'B', quantity: 100 }, [], ahora, abierta);
    expect(s).toMatchObject({ stopped: true, stopReason: 'Faltan piezas', stopsCount: 0, stopMinutes: 0 });
  });

  it('una parada dura lo que va de su inicio a su fin, y los recientes van de nuevo a viejo', () => {
    const s = summarizeOrder({ quantity: 100 }, [
      log('a', 'parada', '2026-11-02T08:00:00Z', '2026-11-02T08:20:00Z'),
      log('b', 'parada', '2026-11-02T09:00:00Z', '2026-11-02T09:25:00Z'),
      log('c', 'produccion', '2026-11-02T10:00:00Z', '2026-11-02T11:00:00Z'),
    ]);
    expect(s.stopMinutes).toBe(45);
    expect(s.recent.map((l) => l.id)).toEqual(['c', 'b', 'a']);
  });

  it('enseña como mucho 5 bloques recientes', () => {
    const logs = Array.from({ length: 8 }, (_, i) =>
      log(`l${i}`, 'produccion', `2026-11-02T0${i}:00:00Z`, `2026-11-02T0${i}:30:00Z`),
    );
    expect(summarizeOrder({ quantity: 100 }, logs).recent).toHaveLength(5);
  });
});

describe('formatMinutes', () => {
  it('escribe minutos y horas', () => {
    expect(formatMinutes(45)).toBe('45 min');
    expect(formatMinutes(65)).toBe('1 h 05 min');
    expect(formatMinutes(120)).toBe('2 h');
    expect(formatMinutes(-3)).toBe('0 min');
  });
});

describe('describeBlock', () => {
  it('describe una parada con su motivo', () => {
    const text = describeBlock(log('p', 'parada', '2026-11-02T10:20:00', '2026-11-02T10:20:00', { downtime_reason: ' Faltan piezas ' }));
    expect(text).toBe('10:20 · Parada: Faltan piezas');
    const clave = describeBlock(log('q', 'parada', '2026-11-02T07:07:00', '2026-11-02T07:07:00', { downtime_reason: 'mantenimiento_menor' }));
    expect(clave).toBe('07:07 · Parada: Mantenimiento menor');
  });

  it('describe producción con punto de miles y defectos solo si hay', () => {
    const a = describeBlock(log('x', 'produccion', '2026-11-02T10:00:00', '2026-11-02T12:00:00', { produced_quantity: 12000, defect_quantity: 40 }));
    expect(a).toBe('10:00–12:00 · 12.000 buenas · 40 defectos');
    const b = describeBlock(log('y', 'produccion', '2026-11-02T10:00:00', '2026-11-02T12:00:00', { produced_quantity: '800', defect_quantity: 0 }));
    expect(b).toBe('10:00–12:00 · 800 buenas');
  });
});

describe('humanizeReason', () => {
  it('convierte la clave en texto legible y respeta lo que ya lo es', () => {
    expect(humanizeReason('mantenimiento_menor')).toBe('Mantenimiento menor');
    expect(humanizeReason('Faltan piezas')).toBe('Faltan piezas');
    expect(humanizeReason('  ')).toBeNull();
    expect(humanizeReason(null)).toBeNull();
  });
});

describe('minutesSince', () => {
  it('cuenta minutos enteros desde el inicio de la parada', () => {
    const now = new Date('2026-11-02T10:30:30Z');
    expect(minutesSince('2026-11-02T10:20:00Z', now)).toBe(10);
    expect(minutesSince('2026-11-02T10:30:00Z', now)).toBe(0);
    expect(minutesSince('2026-11-02T11:00:00Z', now)).toBe(0);
    expect(minutesSince(null, now)).toBe(0);
  });
});

describe('statusLabel', () => {
  it('muestra el cronómetro de la parada en curso', () => {
    expect(statusLabel({ stopped: true, stopReason: 'Falta material' }, 12)).toBe('En parada: Falta material · 12 min');
    expect(statusLabel({ stopped: true, stopReason: null }, 75)).toBe('En parada · 1 h 15 min');
  });
  it('sin parada dice Produciendo', () => {
    expect(statusLabel({ stopped: false, stopReason: null }, 0)).toBe('Produciendo');
  });
});

describe('logsDePuesto (T-203)', () => {
  // Línea 1 de la demo el 22-12: tres puestos apuntan en la misma orden.
  const deLinea: SummaryLog[] = [
    log('ext-1', 'parada', '2026-12-22T11:55:00Z', '2026-12-22T12:10:00Z', { workstation_id: 'EXT' }),
    log('saz-1', 'parada', '2026-12-22T12:01:00Z', '2026-12-22T12:10:00Z', { workstation_id: 'SAZ' }),
    log('pes-1', 'parada', '2026-12-22T12:01:00Z', '2026-12-22T12:10:00Z', { workstation_id: 'PES' }),
    log('pes-2', 'produccion', '2026-12-22T12:10:00Z', '2026-12-22T13:00:00Z', { workstation_id: 'PES' }),
    log('ext-2', 'parada', '2026-12-22T13:00:00Z', '2026-12-22T13:07:00Z', { workstation_id: 'EXT' }),
  ];

  it('las paradas, el estado y los últimos partes son solo los del puesto', () => {
    const s = summarizeOrder({ quantity: 61000, produced_quantity: 19517 }, logsDePuesto(deLinea, 'PES'));
    expect(s.stopsCount).toBe(1);
    expect(s.stopMinutes).toBe(9);
    expect(s.stopped).toBe(false); // la extrusora está parada; la envasadora, no
    expect(s.recent.map((l) => l.id)).toEqual(['pes-2', 'pes-1']);
    expect(s.produced).toBe(19517); // el avance sigue siendo el de la orden
  });

  it('sin puesto asignado se ven todos, y los partes sin puesto no se pierden', () => {
    expect(logsDePuesto(deLinea, null)).toHaveLength(5);
    expect(logsDePuesto([log('viejo', 'produccion', '2026-12-22T08:00:00Z', '2026-12-22T09:00:00Z')], 'PES')).toHaveLength(1);
  });
});

describe('describeBlock con una parada que ya acabó (T-203)', () => {
  it('enseña desde cuándo hasta cuándo', () => {
    const texto = describeBlock(log('p', 'parada', '2026-12-22T12:01:00Z', '2026-12-22T12:10:00Z', { downtime_reason: 'falta_material' }));
    expect(texto).toMatch(/^\d\d:01–\d\d:10 · Parada: Falta material$/);
  });
});
