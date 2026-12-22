import { describe, expect, it } from 'vitest';
import { avisosDelResumen } from './avisos-resumen.js';

const vacio = { puestos: [], incidencias: [], stock: [] };

describe('avisosDelResumen', () => {
  it('sin nada que atender no inventa avisos', () => {
    expect(avisosDelResumen({ ...vacio, puestos: [{ name: 'Freidora', state: 'running' }] })).toEqual([]);
  });

  it('una incidencia resuelta no avisa y una abierta de seguridad va en rojo', () => {
    expect(avisosDelResumen({ ...vacio, incidencias: [{ status: 'resuelto', type: 'calidad' }] })).toEqual([]);
    const [aviso] = avisosDelResumen({ ...vacio, incidencias: [{ status: 'abierto', type: 'seguridad' }] });
    expect(aviso).toMatchObject({ nivel: 'rojo', titulo: '1 incidencia sin resolver', ir: { pestana: 'incidencias' } });
  });

  it('lo urgente va primero aunque se detecte después', () => {
    const avisos = avisosDelResumen({
      puestos: [{ name: 'Envasadora 1', state: 'stopped' }],
      incidencias: [{ status: 'abierto', type: 'calidad' }],
      stock: [{ code: 'MAT-1', current_stock: '3440.00', unit: 'kg' }],
    });
    expect(avisos.map((a) => [a.id, a.nivel])).toEqual([['parados', 'rojo'], ['incidencias', 'ambar'], ['stock', 'ambar']]);
    expect(avisos[2].detalle).toBe('MAT-1: 3440 kg');
  });
});
