import { describe, expect, it } from 'vitest';
import { formatEuros } from './formatNumber.js';

describe('formatEuros', () => {
  it('admite el texto que devuelve PostgreSQL: con un número suelto, Materias primas dejaba la pantalla en blanco', () => {
    expect(formatEuros('2.5000')).toBe('2,50 €');
    expect(formatEuros(12)).toBe('12,00 €');
    expect(formatEuros(null)).toBe('0,00 €');
  });
});
