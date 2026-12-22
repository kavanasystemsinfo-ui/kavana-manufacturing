import { describe, expect, it } from 'vitest';
import { tramoDelParte } from './tramo-parte.js';

const el = (dia: number, h: number, m = 0) => new Date(2026, 11, dia, h, m);

describe('tramoDelParte: un parte cuenta algo ya hecho', () => {
  it.each([
    ['turno de noche apuntado de madrugada', '23:00', '01:00', el(22, 1, 30), el(21, 23), el(22, 1)],
    ['tramo de anoche entero, apuntado tras medianoche', '21:00', '22:00', el(22, 0, 20), el(21, 21), el(21, 22)],
    ['noche completa apuntada por la mañana', '22:00', '06:00', el(22, 6, 5), el(21, 22), el(22, 6)],
    ['tramo de día normal', '08:00', '10:00', el(22, 10, 2), el(22, 8), el(22, 10)],
    ['fin redondeado unos minutos por delante', '08:00', '10:05', el(22, 10, 1), el(22, 8), el(22, 10, 5)],
    ['fin a medianoche en punto', '23:00', '00:00', el(22, 0, 3), el(21, 23), el(22, 0)],
  ])('%s', (_n, inicio, fin, ahora, esperadoInicio, esperadoFin) => {
    expect(tramoDelParte(inicio, fin, ahora)).toEqual({ inicio: esperadoInicio, fin: esperadoFin });
  });

  it('si la hora de fin aún no ha llegado, no inventa que fue ayer', () => {
    expect(tramoDelParte('14:00', '14:30', el(22, 14, 0))).toBeNull();
  });
});
