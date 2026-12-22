import { describe, expect, it } from 'vitest';
import { rendimientoDeJornada, unidades } from './resumen-kpi.js';

/**
 * Regresión del bug del panel: produced_quantity llega de pg como NUMERIC
 * (string "1827.0000") y el reduce lo concatenaba con el acumulador number,
 * dando "01827.00001328.0000..." en "Producción real" y NaN en el
 * cumplimiento. El cálculo tiene que devolver SIEMPRE números de verdad.
 */

describe('unidades', () => {
  it('convierte el NUMERIC de pg a número', () => {
    expect(unidades('1827.0000')).toBe(1827);
    expect(unidades(42)).toBe(42);
    expect(unidades(0)).toBe(0);
  });

  it('basura y nulos valen cero, nunca NaN', () => {
    expect(unidades('01827.00001328.0000')).toBe(0);
    expect(unidades(undefined)).toBe(0);
    expect(unidades(null)).toBe(0);
    expect(unidades('')).toBe(0);
    expect(unidades(Number.NaN)).toBe(0);
    expect(unidades(-5)).toBe(0);
  });
});

describe('rendimientoDeJornada', () => {
  const HOY = '2026-12-22';
  const punto = (produced: unknown, target: unknown, date = HOY) => ({ date, produced, target });

  it('compara lo producido con lo que tocaba a esta hora, no con la jornada entera', () => {
    const r = rendimientoDeJornada([punto(60000, 62000)], HOY);
    expect(r.objetivo).toBe(62000);
    expect(r.real).toBe(60000);
    expect(r.cumplimiento).toBe(97);
    expect(r.nivel).toBe('verde');
  });

  it('acepta los NUMERIC de pg como texto', () => {
    const r = rendimientoDeJornada([punto('1827.0000', '1500.4')], HOY);
    expect(r.real).toBe(1827);
    expect(r.objetivo).toBe(1500);
    expect(r.progresoPct).toBe(100);
  });

  it('ignora los puntos de otras jornadas', () => {
    const r = rendimientoDeJornada([punto(9999, 9999, '2026-12-21'), punto(50, 100)], HOY);
    expect(r.real).toBe(50);
    expect(r.nivel).toBe('rojo');
  });

  it('con la planta cerrada no hay cumplimiento que mostrar', () => {
    const r = rendimientoDeJornada([punto(9999, 9999, '2026-12-21')], HOY);
    expect(r.cumplimiento).toBeNull();
    expect(r.real).toBe(0);
    expect(r.progresoPct).toBe(0);
  });

  it('pinta según los umbrales del panel', () => {
    const nivel = (producido: number) => rendimientoDeJornada([punto(producido, 1000)], HOY).nivel;
    expect(nivel(950)).toBe('verde');
    expect(nivel(850)).toBe('ambar');
    expect(nivel(799)).toBe('rojo');
  });
});
