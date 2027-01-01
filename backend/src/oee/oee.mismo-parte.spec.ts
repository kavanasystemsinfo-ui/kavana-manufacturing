import { describe, expect, it } from 'vitest';
import { calcularOeeDia } from '../analytics/analytics.calculo.js';
import { calcularOee, type BloqueDeTrabajo } from './oee.calculo.js';

/**
 * T-230. La tablet pide «Producción buena» y «Defectos», y así se guardan:
 * `produced_quantity` son las piezas buenas y `defect_quantity` las defectuosas,
 * aparte. El servidor las leía como total y defectos incluidos en él, y el mismo
 * parte daba una calidad al operario y otra al supervisor.
 */
const parte = (buenas: number, defectos: number): BloqueDeTrabajo => ({
  type: 'produccion',
  start_time: '2026-07-04T08:00:00.000Z',
  end_time: '2026-07-04T09:00:00.000Z',
  produced_quantity: buenas,
  defect_quantity: defectos,
});

describe('el mismo parte en las dos fórmulas del servidor', () => {
  it.each([
    [80, 20, 80],
    [0, 20, 0],
    [100, 0, 100],
  ])('%i buenas y %i defectuosas: calidad %i', (buenas, defectos, esperada) => {
    const porPuesto = calcularOee({ bloques: [parte(buenas, defectos)], targetRate: 200 });
    const porDia = calcularOeeDia({ date: '2026-07-04', prodSec: 3600, stopSec: 0, produced: buenas, defects: defectos, expected: 200 });

    expect(porPuesto.quality).toBe(esperada);
    expect(porDia.quality).toBe(esperada);
    expect(porPuesto).toEqual({ availability: porDia.availability, performance: porDia.performance, quality: porDia.quality, oee: porDia.oee });
  });

  it('el rendimiento cuenta todo lo fabricado: los defectos no penalizan dos veces', () => {
    // 100 piezas en una hora frente a 200: la mitad del ritmo, salgan como salgan.
    const r = calcularOee({ bloques: [parte(80, 20)], targetRate: 200 });

    expect(r.performance).toBe(50);
    expect(r.oee).toBe(40);
  });
});
