import { describe, expect, it } from 'vitest';
// @ts-expect-error CommonJS sin tipos: es el modelo que usa el simulador de la demo.
import modelo from '../../../scripts/planta-dos-lineas.cjs';
import { evaluarControl } from './quality-rules.js';

interface Parte { id: string; ordenId: string; puesto: string; operario: string; tipo: string; inicio: Date; fin: Date; motivo: string | null; producido: number; defectos: number }
interface Orden { id: string; codigo: string; estado: string; cantidad: number; producido: number; defectos: number; creada: Date; puesto: string; modelo: string }
interface Incidencia { id: string; tipo: string; estado: string; creada: Date; puesto: string }
interface Control { id: string; ordenId: string; puesto: string; hora: Date; resultado: string; fallo: string | null; medidas: { pesos: number[]; sellado: boolean; fecha_lote: boolean } }
const simular = (iso: string) => modelo.simularPlanta(new Date(iso)) as { ordenes: Orden[]; partes: Parte[]; incidencias: Incidencia[]; controles: Control[] };

const AHORA = '2026-12-22T14:00:00Z';
const planta = simular(AHORA);

describe('planta de dos líneas', () => {
  it('las órdenes se cierran al llegar a su cantidad, ni antes ni después', () => {
    const completadas = planta.ordenes.filter((o) => o.estado === 'completed');
    expect(completadas.length).toBeGreaterThan(60);
    for (const o of completadas) expect(o.producido).toBe(o.cantidad);
    for (const o of planta.ordenes.filter((x) => x.estado === 'in_progress')) expect(o.producido).toBeLessThan(o.cantidad);
  });

  it('hay una orden en marcha por línea y una cola reciente', () => {
    expect(planta.ordenes.filter((o) => o.estado === 'in_progress').map((o) => o.puesto).sort()).toEqual(['PES-01', 'PES-02']);
    const pendientes = planta.ordenes.filter((o) => o.estado === 'pending');
    expect(pendientes.length).toBeGreaterThanOrEqual(6);
    expect(pendientes.length).toBeLessThanOrEqual(13);
    for (const o of pendientes) expect(Date.parse(AHORA) - o.creada.getTime()).toBeLessThan(8 * 86400000);
  });

  it('el avance de la orden es la suma de los partes de su envasadora', () => {
    for (const o of planta.ordenes) {
      const suyos = planta.partes.filter((p) => p.ordenId === o.id && p.puesto === o.puesto);
      expect(suyos.reduce((s, p) => s + p.producido, 0)).toBe(o.producido);
      expect(suyos.reduce((s, p) => s + p.defectos, 0)).toBe(o.defectos);
    }
  });

  it('nadie está en dos sitios a la vez ni trabaja más de un turno al día', () => {
    const porOperario = new Map<string, Parte[]>();
    for (const p of planta.partes) porOperario.set(p.operario, [...(porOperario.get(p.operario) ?? []), p]);
    expect(porOperario.size).toBe(24);
    for (const partes of porOperario.values()) {
      partes.sort((a, b) => a.inicio.getTime() - b.inicio.getTime());
      let entrada = partes[0].inicio.getTime();
      for (let i = 1; i < partes.length; i++) {
        expect(partes[i].inicio.getTime()).toBeGreaterThanOrEqual(partes[i - 1].fin.getTime());
        const descanso = partes[i].inicio.getTime() - partes[i - 1].fin.getTime();
        if (descanso > 4 * 3600000) entrada = partes[i].inicio.getTime();
        expect(partes[i].fin.getTime() - entrada).toBeLessThanOrEqual(8 * 3600000);
      }
    }
  });

  it('los controles de calidad cuadran con las reglas, con la marcha de la envasadora y con las incidencias', () => {
    const { controles } = planta;
    expect(new Set(controles.map((c) => c.id)).size).toBe(controles.length);
    const gramos = new Map<string, number>(modelo.LINEAS.flatMap((l: { modelos: { nombre: string; gramos: number }[] }) => l.modelos.map((m) => [m.nombre, m.gramos])));
    const ordenes = new Map(planta.ordenes.map((o) => [o.id, o]));
    const partesDe = new Map<string, Parte[]>();
    for (const p of planta.partes) if (p.tipo === 'produccion') partesDe.set(p.ordenId, [...(partesDe.get(p.ordenId) ?? []), p]);
    for (const c of controles) {
      const v = evaluarControl(c.medidas, gramos.get(ordenes.get(c.ordenId)!.modelo)!);
      expect([v.resultado, v.fallos.join()]).toEqual([c.resultado, c.fallo ?? '']);
      expect(c.hora.getTime()).toBeLessThanOrEqual(Date.parse(AHORA));
      expect(partesDe.get(c.ordenId)!.some((p) => p.puesto === c.puesto && p.inicio <= c.hora && c.hora < p.fin)).toBe(true);
    }
    const malos = controles.filter((c) => c.resultado === 'fail');
    expect(malos.length).toBeGreaterThan(0);
    expect(malos.length / controles.length).toBeLessThan(0.02);
    for (const c of malos) expect(planta.incidencias.some((i) => i.tipo === 'calidad' && i.creada.getTime() === c.hora.getTime())).toBe(true);
    // Relanzar el simulador no cambia los controles ya hechos.
    const despues = new Map(simular('2026-12-22T15:00:00Z').controles.map((c) => [c.id, c]));
    for (const c of controles) expect(despues.get(c.id)).toEqual(c);
  });

  it('una hora después, lo ya cerrado no cambia (el cron puede relanzarse)', () => {
    const despues = new Map(simular('2026-12-22T15:00:00Z').partes.map((p) => [p.id, p]));
    const corte = Date.parse(AHORA);
    for (const p of planta.partes) {
      const q = despues.get(p.id);
      expect(q).toBeDefined();
      if (p.fin.getTime() < corte) expect(q).toEqual(p);
      else expect(q!.fin.getTime()).toBeGreaterThanOrEqual(p.fin.getTime());
    }
  });

  it('con la planta cerrada no se inventa actividad', () => {
    const sabado = simular('2026-12-26T12:00:00Z').partes;
    const domingo = simular('2026-12-27T20:00:00Z').partes;
    expect(domingo.length).toBe(sabado.length);
  });

  it('nunca hay más de una incidencia bloqueante abierta y las hay cada semana', () => {
    for (let h = 0; h < 24 * 28; h += 23) {
      const { incidencias } = simular(new Date(Date.parse('2026-11-24T00:00:00Z') + h * 3600000).toISOString());
      expect(incidencias.filter((i) => i.estado === 'abierto' && i.tipo !== 'calidad').length).toBeLessThanOrEqual(1);
    }
    expect(planta.incidencias.length).toBeGreaterThanOrEqual(15);
  }, 20000);
});
