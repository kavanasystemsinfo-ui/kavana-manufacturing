import { describe, expect, it } from 'vitest';
// @ts-expect-error CommonJS sin tipos: es el modelo que usa el simulador de la demo.
import modelo from '../../../scripts/planta-dos-lineas.cjs';
import { motivosDeDuda, type OrdenConocida, type ParteTecleado } from './parte-dudoso.js';

const AHORA = new Date('2027-01-02T12:00:00Z');
const HORA = 3_600_000;

function parte(buenas: number, horas = 1, cambios: Partial<ParteTecleado> = {}): ParteTecleado {
  return { inicio: new Date(AHORA.getTime() - horas * HORA), fin: AHORA, buenas, defectos: 0, produciendoMs: horas * HORA, ...cambios };
}
const motivos = (p: ParteTecleado, o: OrdenConocida) => motivosDeDuda(p, o, AHORA);

describe('motivosDeDuda', () => {
  it('50.000 en una orden de 500: dice cuántas faltan', () => {
    expect(motivos(parte(50_000), { quantity: 500, produced_quantity: '0' })).toEqual(['A la orden le faltan 500.']);
  });

  it('pasarse hasta un 10 % no extraña; un poco más, sí', () => {
    const orden = { quantity: 500, produced_quantity: 400 };
    expect(motivos(parte(150), orden)).toEqual([]);
    expect(motivos(parte(151), orden)).toEqual(['A la orden le faltan 100.']);
  });

  it('cuenta lo que está por enviar', () => {
    const orden = { quantity: 5000, produced_quantity: 0, porEnviar: 4000 };
    expect(motivos(parte(2000), orden)).toEqual(['A la orden le faltan 1.000, contando 4.000 que tienes por enviar.']);
    expect(motivos(parte(600), { quantity: 500, produced_quantity: 500 })).toEqual(['La orden ya tiene todo lo previsto.']);
  });

  it('en un puesto intermedio no mira la orden; si no sabe si cuenta, sí', () => {
    expect(motivos(parte(50_000), { quantity: 500, counts_output: false })).toEqual([]);
    expect(motivos(parte(50_000), { quantity: 500, counts_output: undefined })).toHaveLength(1);
  });

  it('un parte solo de defectos no habla de lo que falta', () => {
    expect(motivos(parte(0, 1, { defectos: 10 }), { quantity: 500, produced_quantity: 600 })).toEqual([]);
  });

  it('800 bolsas en 1 minuto: el ritmo es imposible. Cuentan también los defectos', () => {
    const orden = { quantity: 100_000, target_rate: '5400.0000' };
    expect(motivos(parte(800, 1 / 60), orden)).toEqual(['Salen 48.000 por hora, y lo normal con este producto es 5.400.']);
    expect(motivos(parte(10_800), orden)).toEqual([]);
    expect(motivos(parte(10_800, 1, { defectos: 1 }), orden)).toHaveLength(1);
  });

  it('el ritmo se mide sin las paradas, y no se mira si el producto no tiene objetivo', () => {
    const conParada = parte(6000, 2, { produciendoMs: HORA / 2 });
    expect(motivos(conParada, { quantity: 100_000, target_rate: 5400 })).toHaveLength(1);
    expect(motivos({ ...conParada, produciendoMs: 2 * HORA }, { quantity: 100_000, target_rate: 5400 })).toEqual([]);
    expect(motivos(conParada, { quantity: 100_000, target_rate: null })).toEqual([]);
  });

  it('un parte de 20 horas y uno de hace 400 días', () => {
    expect(motivos(parte(10, 20), { quantity: 500 })).toEqual(['El parte dura 20 h.']);
    expect(motivos(parte(10, 12), { quantity: 500 })).toEqual([]);
    const inicio = new Date(AHORA.getTime() - 400 * 24 * HORA);
    expect(motivos(parte(10, 1, { inicio, fin: new Date(inicio.getTime() + HORA) }), { quantity: 500 })).toEqual(['El parte empezó hace 400 días.']);
  });
});

describe('con los datos normales de la demo', () => {
  it('ningún parte del simulador haría saltar el aviso', () => {
    interface Parte { ordenId: string; puesto: string; tipo: string; inicio: Date; fin: Date; producido: number; defectos: number }
    const hasta = new Date('2027-01-02T12:00:00Z');
    const planta = modelo.simularPlanta(hasta) as { ordenes: Array<{ id: string; modelo: string; cantidad: number }>; partes: Parte[] };
    const objetivo = new Map<string, number>(modelo.LINEAS.flatMap((l: { modelos: Array<{ nombre: string; velocidad: number }> }) => l.modelos.map((m) => [m.nombre, m.velocidad] as const)));
    const ordenes = new Map(planta.ordenes.map((o) => [o.id, o]));
    const hechas = new Map<string, number>();
    const producciones = planta.partes.filter((p) => p.tipo === 'produccion').sort((x, y) => x.fin.getTime() - y.fin.getTime());

    const avisan = producciones.filter((p) => {
      const orden = ordenes.get(p.ordenId)!;
      const cuenta = p.puesto.startsWith('PES-');
      const llevaba = hechas.get(p.ordenId) ?? 0;
      if (cuenta) hechas.set(p.ordenId, llevaba + p.producido);
      return motivosDeDuda(
        { inicio: p.inicio, fin: p.fin, buenas: p.producido, defectos: p.defectos, produciendoMs: p.fin.getTime() - p.inicio.getTime() },
        { quantity: orden.cantidad, produced_quantity: llevaba, counts_output: cuenta, target_rate: objetivo.get(orden.modelo) },
        p.fin,
      ).length > 0;
    });

    expect(producciones.length).toBeGreaterThan(1000);
    expect(`${avisan.length} de ${producciones.length}`).toBe(`0 de ${producciones.length}`);
  });
});
