/**
 * Avisos antes de registrar un parte (T-231). Un cero de más completaba la orden y la
 * quitaba de la cola sin que nadie dijera nada. Aquí se mira si lo tecleado es raro: se
 * avisa, nunca se prohíbe, y funciona igual sin red.
 */
import { formatMinutes } from './order-summary.js';
import { formatNumber } from './formatNumber.js';

/** Cuánto puede pasarse una orden de lo previsto sin que extrañe: se suele fabricar algo de más. */
export const MARGEN_SOBRE_LO_PREVISTO = 0.1;
/** Por encima de tantas veces el ritmo objetivo del producto, es más fácil que haya una errata. */
export const VECES_EL_RITMO_OBJETIVO = 2;
export const HORAS_DE_UN_PARTE_LARGO = 12;
export const DIAS_DE_UN_PARTE_ANTIGUO = 7;

const HORA_MS = 3_600_000;
const DIA_MS = 24 * HORA_MS;

export interface ParteTecleado {
  inicio: Date;
  fin: Date;
  buenas: number;
  defectos: number;
  /** Lo que de verdad se ha producido del tramo, sin las paradas. */
  produciendoMs: number;
}

/** Lo que la tablet sabe de la orden. Lo que no sabe, no se comprueba. */
export interface OrdenConocida {
  quantity?: number | string | null;
  produced_quantity?: number | string | null;
  /** Buenas que esperan en la cola del dispositivo. */
  porEnviar?: number;
  /** false en un puesto intermedio. Si no se sabe, se da por hecho que cuenta, como hace el servidor. */
  counts_output?: boolean | null;
  target_rate?: number | string | null;
}

function faltan(orden: OrdenConocida): string {
  const resto = Number(orden.quantity) - Number(orden.produced_quantity ?? 0) - (orden.porEnviar ?? 0);
  const contando = orden.porEnviar ? `, contando ${formatMiles(orden.porEnviar)} que tienes por enviar` : '';
  return resto > 0 ? `A la orden le faltan ${formatMiles(resto)}${contando}.` : `La orden ya tiene todo lo previsto${contando}.`;
}

/** formatNumber no separa los miles en cuatro cifras («5000»), y aquí un cero de más es justo lo que hay que ver. */
export function formatMiles(n: number): string {
  return Number.isInteger(n) ? String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '.') : formatNumber(n);
}

/** Por qué extraña este parte, en frases para el operario. Vacío: se registra sin preguntar. */
export function motivosDeDuda(parte: ParteTecleado, orden: OrdenConocida, ahora: Date = new Date()): string[] {
  const motivos: string[] = [];

  const previstas = Number(orden.quantity);
  const conEste = Number(orden.produced_quantity ?? 0) + (orden.porEnviar ?? 0) + parte.buenas;
  if (previstas > 0 && parte.buenas > 0 && orden.counts_output !== false && conEste > previstas * (1 + MARGEN_SOBRE_LO_PREVISTO)) {
    motivos.push(faltan(orden));
  }

  const objetivo = Number(orden.target_rate);
  const porHora = ((parte.buenas + parte.defectos) * HORA_MS) / parte.produciendoMs;
  if (objetivo > 0 && parte.produciendoMs > 0 && porHora > objetivo * VECES_EL_RITMO_OBJETIVO) {
    motivos.push(`Salen ${formatMiles(Math.round(porHora))} por hora, y lo normal con este producto es ${formatMiles(Math.round(objetivo))}.`);
  }

  const dura = parte.fin.getTime() - parte.inicio.getTime();
  if (dura > HORAS_DE_UN_PARTE_LARGO * HORA_MS) motivos.push(`El parte dura ${formatMinutes(dura / 60_000)}.`);

  const hace = ahora.getTime() - parte.inicio.getTime();
  if (hace > DIAS_DE_UN_PARTE_ANTIGUO * DIA_MS) motivos.push(`El parte empezó hace ${Math.floor(hace / DIA_MS)} días.`);

  return motivos;
}
