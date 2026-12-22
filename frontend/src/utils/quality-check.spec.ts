import { describe, expect, it } from 'vitest';
import { leerPeso, pideParar, proximoControl, queHacer, ultimoBueno } from './quality-check.js';
import type { PlanCalidad } from './quality-rules.js';

const plan: PlanCalidad = { cada_min: 60, repetir_min: 15, muestras: 5, controles: ['peso', 'sellado', 'fecha_lote'] };
const a = (h: string) => new Date(`2026-12-22T${h}:00`);
const c = (h: string, result: 'pass' | 'conditional' | 'fail') => ({ checked_at: a(h).toISOString(), result });

describe('cuándo toca el control', () => {
  it('sin controles en la orden, toca el de arranque', () => {
    expect(proximoControl(plan, [], a('10:00'))).toEqual({ toca: true, hora: null, motivo: 'arranque' });
  });

  it('tras uno bueno, a la hora justa', () => {
    expect(proximoControl(plan, [c('09:00', 'pass')], a('09:59')).toca).toBe(false);
    expect(proximoControl(plan, [c('09:00', 'pass')], a('10:00')).toca).toBe(true);
  });

  it('tras ajustar, a los 15 minutos; tras uno malo, ya', () => {
    const ajuste = proximoControl(plan, [c('09:00', 'conditional')], a('09:10'));
    expect(ajuste).toEqual({ toca: false, hora: a('09:15'), motivo: 'repetir' });
    expect(proximoControl(plan, [c('09:00', 'fail')], a('09:01'))).toMatchObject({ toca: true, motivo: 'repetir' });
  });

  it('manda el último aunque la lista venga desordenada', () => {
    expect(proximoControl(plan, [c('08:00', 'fail'), c('09:00', 'pass'), c('07:00', 'pass')], a('09:30')).toca).toBe(false);
  });
});

describe('qué hacer con el resultado', () => {
  it('no conforme: arreglar, apartar desde el último bueno y repetir', () => {
    const pasos = queHacer({ resultado: 'fail', fallos: ['peso', 'sellado'] }, plan, ultimoBueno([c('09:00', 'pass'), c('10:00', 'fail')]));
    expect(pasos).toHaveLength(4);
    expect(pasos.join(' ')).toContain('desde las 09:00');
    expect(queHacer({ resultado: 'fail', fallos: ['peso'] }, plan, null).join(' ')).toContain('desde que empezó la orden');
  });

  it('solo el sellado y la fecha piden parar', () => {
    expect([pideParar(['peso']), pideParar(['sellado']), pideParar(['fecha_lote']), pideParar([])]).toEqual([false, true, true, false]);
  });

  it('lee pesos con coma o punto y rechaza lo que no es un peso', () => {
    expect([' 40,2 ', '40.2', '40'].map(leerPeso)).toEqual([40.2, 40.2, 40]);
    expect(['', '0', '-3', '4o', '40,', '1,2,3'].map(leerPeso)).toEqual([null, null, null, null, null, null]);
  });
});
