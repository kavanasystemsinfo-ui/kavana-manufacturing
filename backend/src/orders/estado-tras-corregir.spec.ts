import { describe, expect, it } from 'vitest';
import { estadoTrasCorregir, getAllowedTransitions } from './order-state-machine.js';

describe('estado de la orden al corregir o anular un parte (T-231)', () => {
  it.each([
    ['la completó la cantidad corregida y ya no llega', 'completed', 50_000, 400, 'in_progress'],
    ['sigue llegando después de corregir', 'completed', 50_000, 500, 'completed'],
    ['alguien la cerró a mano con menos piezas', 'completed', 300, 200, 'completed'],
    ['con la corrección llega', 'in_progress', 50, 500, 'completed'],
    ['sigue sin llegar', 'in_progress', 50, 60, 'in_progress'],
    ['está anulada', 'cancelled', 50_000, 0, 'cancelled'],
  ] as const)('%s', (_caso, estado, antes, despues, esperado) => {
    expect(estadoTrasCorregir(estado, 500, antes, despues)).toBe(esperado);
  });

  it('a mano, una completada sigue sin poder reabrirse', () => {
    expect(getAllowedTransitions('completed')).toEqual([]);
  });
});
