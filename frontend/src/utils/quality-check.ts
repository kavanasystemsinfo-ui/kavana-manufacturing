/**
 * Cuándo toca el control de calidad del puesto y qué hacer con lo que sale (T-205).
 * El resultado de las medidas está en quality-rules.ts, que comparte con el servidor.
 */
import type { ControlCalidad, PlanCalidad, ResultadoCalidad, Veredicto } from './quality-rules.js';

export interface ControlHecho {
  result: ResultadoCalidad;
  checked_at: string;
}

export interface ProximoControl {
  toca: boolean;
  /** Cuándo toca o tocaba; null si es el primero de la orden. */
  hora: Date | null;
  motivo: 'arranque' | 'repetir' | 'periodico';
}

const MIN = 60000;

/** El último control manda: tras uno malo se repite ya, tras ajustar el peso a los minutos del plan. */
export function proximoControl(plan: PlanCalidad, controles: ControlHecho[], ahora: Date): ProximoControl {
  const ultimo = ultimoControl(controles);
  if (!ultimo) return { toca: true, hora: null, motivo: 'arranque' };
  const hecho = Date.parse(ultimo.checked_at);
  if (ultimo.result === 'fail') return { toca: true, hora: new Date(hecho), motivo: 'repetir' };
  const repetir = ultimo.result === 'conditional';
  const hora = new Date(hecho + (repetir ? plan.repetir_min : plan.cada_min) * MIN);
  return { toca: hora <= ahora, hora, motivo: repetir ? 'repetir' : 'periodico' };
}

export function ultimoControl<T extends ControlHecho>(controles: T[]): T | null {
  return controles.reduce<T | null>((u, c) => (!u || Date.parse(c.checked_at) > Date.parse(u.checked_at) ? c : u), null);
}

/** Desde cuándo hay que apartar producto: el último control que no fue malo. null: desde que empezó la orden. */
export function ultimoBueno(controles: ControlHecho[]): Date | null {
  const u = ultimoControl(controles.filter((c) => c.result !== 'fail'));
  return u ? new Date(u.checked_at) : null;
}

export function hora(d: Date | string): string {
  return new Date(d).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
}

export function gramos(n: number): string {
  return `${String(n).replace('.', ',')} g`;
}

/** Lee «40,2» o «40.2». Vacío, cero o cualquier otra cosa: null. */
export function leerPeso(texto: string): number | null {
  const limpio = texto.trim().replace(',', '.');
  if (!/^\d+(\.\d+)?$/.test(limpio)) return null;
  const n = Number(limpio);
  return n > 0 && n <= 100_000 ? n : null;
}

export const RESULTADO: Record<ResultadoCalidad, string> = {
  pass: 'Conforme',
  conditional: 'Ajustar peso',
  fail: 'No conforme',
};

const ARREGLO: Record<ControlCalidad, string> = {
  peso: 'Ajusta la pesadora: hay bolsas por debajo del mínimo.',
  sellado: 'Para la línea y revisa las mordazas de sellado.',
  fecha_lote: 'Para la línea y corrige la fecha o el lote del marcador.',
};

/** Pasos para el operario según lo que ha salido. Conforme: ninguno. */
export function queHacer(v: Pick<Veredicto, 'resultado' | 'fallos'>, plan: PlanCalidad, desde: Date | null): string[] {
  if (v.resultado === 'pass') return [];
  if (v.resultado === 'conditional') {
    return ['La media está por debajo de lo que dice la bolsa. Ajusta la pesadora.', `Repite el control en ${plan.repetir_min} minutos.`];
  }
  return [
    ...v.fallos.map((f) => ARREGLO[f]),
    desde ? `Aparta lo hecho desde las ${hora(desde)}, el último control bueno.` : 'Aparta lo hecho desde que empezó la orden.',
    'Cuando esté arreglado, repite el control.',
  ];
}

/** Con el sellado o la fecha mal, seguir es fabricar producto que no se puede vender. */
export function pideParar(fallos: ControlCalidad[]): boolean {
  return fallos.includes('sellado') || fallos.includes('fecha_lote');
}
