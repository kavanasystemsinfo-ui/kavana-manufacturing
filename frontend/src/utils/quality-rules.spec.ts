import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { evaluarControl, pesoMinimo } from './quality-rules.js';

const bien = { sellado: true, fecha_lote: true };

describe('reglas del control de calidad', () => {
  it('el servidor y la pantalla usan exactamente las mismas', () => {
    const leer = (ruta: string) => readFileSync(new URL(ruta, `file://${process.cwd().replace(/\\/g, '/').replace(/^(?!\/)/, '/')}/`), 'utf8').replace(/\r\n/g, '\n');
    expect(leer('src/utils/quality-rules.ts')).toBe(leer('../backend/src/quality/quality-rules.ts'));
  });

  it('peso mínimo de una bolsa según los gramos del envase', () => {
    expect([35, 40, 45, 50, 60, 150, 250, 500, 1000, 2000].map(pesoMinimo)).toEqual([31.8, 36.4, 40.9, 45.5, 55.5, 143.2, 241, 485, 985, 1970]);
  });

  it('en el mínimo justo vale; una décima menos, no conforme', () => {
    expect(evaluarControl({ ...bien, pesos: [36.4, 42, 42, 42, 42] }, 40).resultado).toBe('pass');
    expect(evaluarControl({ ...bien, pesos: [36.3, 42, 42, 42, 42] }, 40)).toMatchObject({ resultado: 'fail', fallos: ['peso'] });
  });

  it('la media por debajo del envase pide ajustar, aunque redondeada parezca igual', () => {
    expect(evaluarControl({ ...bien, pesos: [40, 40, 40, 40, 40] }, 40).resultado).toBe('pass');
    expect(evaluarControl({ ...bien, pesos: [40, 40, 40, 40, 39.9] }, 40)).toMatchObject({ resultado: 'conditional', media: 40 });
  });

  it('sellado o fecha mal es no conforme con cualquier peso, y se cuentan los dos', () => {
    expect(evaluarControl({ pesos: [41, 41, 41, 41, 41], sellado: false, fecha_lote: false }, 40)).toMatchObject({ resultado: 'fail', fallos: ['sellado', 'fecha_lote'] });
    expect(evaluarControl({ sellado: true, fecha_lote: true }, null)).toMatchObject({ resultado: 'pass', media: null, minimo: null });
  });
});
