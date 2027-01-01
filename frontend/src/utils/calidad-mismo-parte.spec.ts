import { describe, expect, it } from 'vitest';
import { calcularOeeDia } from '../../../backend/src/analytics/analytics.calculo.js';
import { calcularOee } from '../../../backend/src/oee/oee.calculo.js';
import { calculateShiftKPI, type ShiftBlock } from './shift-kpi.js';

/**
 * T-230: lo que ve el operario en su cierre de turno y lo que ve el supervisor
 * salen de fórmulas distintas, pero del mismo parte: tienen que coincidir.
 */
describe('operario y supervisor ven la misma calidad del mismo parte', () => {
  it.each([
    [80, 20, 80],
    [0, 20, 0],
    [100, 0, 100],
  ])('%i buenas y %i defectuosas: calidad %i', (buenas, defectos, esperada) => {
    const bloques: ShiftBlock[] = [
      { type: 'produccion', start_time: '2026-07-04T08:00:00.000Z', end_time: '2026-07-04T09:00:00.000Z', produced_quantity: buenas, defect_quantity: defectos },
    ];

    expect({
      operario: calculateShiftKPI(bloques).calidad,
      puesto: calcularOee({ bloques, targetRate: 200 }).quality,
      dia: calcularOeeDia({ date: '2026-07-04', prodSec: 3600, stopSec: 0, produced: buenas, defects: defectos, expected: 200 }).quality,
    }).toEqual({ operario: esperada, puesto: esperada, dia: esperada });
  });
});
