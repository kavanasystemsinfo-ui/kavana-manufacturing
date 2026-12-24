import type { OeeDia, OeeWorkstation } from '../api/analytics.js';
import { jornadaFabril } from './planta-calendario.js';

/**
 * Contrato de traducción de los endpoints de analytics/OEE a lo que dibuja
 * OeeAdvancedTab. Antes la pestaña rellenaba ranking y tendencia con
 * Math.random (Perfiladora marcaba 73 % cuando la real era 98,7 %): todos los
 * datos de la pestaña pasan por aquí.
 */

/** Punto de la tendencia SVG: el backend manda 0-100, el gráfico espera 0-1. */
export interface PuntoTendencia {
  date: string;
  oee: number;
  availability: number;
  performance: number;
  quality: number;
}

/** Fila del ranking/tabla de puestos con los porcentajes ya en fracción. */
export interface PuestoRanking {
  id: string;
  name: string;
  code: string;
  /** null = el puesto no tiene partes en el periodo: el cero no es un resultado. */
  oee: number | null;
  availability: number | null;
  performance: number | null;
  quality: number | null;
}

const aFraccion = (valor: number): number => {
  const numero = Number(valor);
  if (!Number.isFinite(numero) || numero < 0) {
    return 0;
  }
  return numero / 100;
};

export function aPuntosTendencia(serie: OeeDia[]): PuntoTendencia[] {
  return serie.map((p) => ({
    date: p.date,
    oee: aFraccion(p.oee),
    availability: aFraccion(p.availability),
    performance: aFraccion(p.performance),
    quality: aFraccion(p.quality),
  }));
}

/**
 * Ranking de puestos de peor a mejor con los valores reales de
 * `/oee/workstations`. Los `sin_datos` quedan al final con `null`: un puesto
 * sin partes no es el peor del turno.
 */
export function rankingDesde(
  puestos: OeeWorkstation[],
  estaciones: { id: string; name: string; code: string }[],
): PuestoRanking[] {
  const codigoPorId = new Map(estaciones.map((e) => [e.id, e.code]));

  const filas: PuestoRanking[] = puestos.map((p) => {
    const sinDatos = p.sin_datos === true || aFraccion(p.oee) <= 0;
    return {
      id: p.workstation_id,
      name: p.workstation_name,
      code: codigoPorId.get(p.workstation_id) ?? '—',
      oee: sinDatos ? null : aFraccion(p.oee),
      availability: sinDatos ? null : aFraccion(p.availability),
      performance: sinDatos ? null : aFraccion(p.performance),
      quality: sinDatos ? null : aFraccion(p.quality),
    };
  });

  return filas.sort((a, b) => {
    if (a.oee === null && b.oee === null) return a.name.localeCompare(b.name);
    if (a.oee === null) return 1;
    if (b.oee === null) return -1;
    return a.oee - b.oee;
  });
}

/**
 * Eje X proporcional al tiempo: devuelve una funcion fecha → % de ancho
 * (0 = primera fecha de la serie, 100 = ultima). Repartir por indice mintiria:
 * la serie horaria solo trae las horas con bloques y un hueco de 14 h no
 * puede verse como una hora mas.
 */
export function escalaX(serie: PuntoTendencia[]): (fecha: string) => number {
  const t0 = Date.parse(serie[0]?.date ?? '');
  const t1 = Date.parse(serie[serie.length - 1]?.date ?? '');
  const span = Number.isFinite(t0) && Number.isFinite(t1) && t1 > t0 ? t1 - t0 : 1;
  return (fecha: string) => ((Date.parse(fecha) - t0) / span) * 100;
}

/** Altura en el gráfico de un valor 0-1, en % desde arriba (1 arriba, 0 abajo). */
export function alturaY(valor: number): number {
  return 100 - valor * 100;
}

const HORA_MS = 3_600_000;

/**
 * Quita de la serie horaria la primera hora, que llega recortada porque la
 * ventana empieza en «ahora menos 24 h»: con una parada en esos minutos la
 * gráfica arrancaba en 0. La hora en curso se queda: es lo que pasa ahora.
 */
export function sinHoraRecortada(serie: PuntoTendencia[], ahora: Date): PuntoTendencia[] {
  return serie.filter((p) => Date.parse(p.date) >= ahora.getTime() - 24 * HORA_MS);
}

/** Puntos completos que necesita cada mitad del periodo para poder compararlas. */
const MINIMO_POR_MITAD = { hora: 4, dia: 2 } as const;

/**
 * Cuántos puntos porcentuales sube o baja el OEE medio de la segunda mitad del
 * periodo frente a la primera; null si no hay base para comparar.
 *
 * Antes se comparaba el último punto con el primero, en porcentaje relativo. La
 * serie horaria empieza en «ahora menos 24 h», así que su primera hora llega
 * recortada: con una parada en esos minutos salía «↑ 563,8 %». Por eso no
 * cuentan los puntos incompletos: esa primera hora y la hora o jornada en curso.
 */
export function variacionOee(
  serie: PuntoTendencia[],
  paso: 'hora' | 'dia',
  ahora: Date,
): number | null {
  const completos =
    paso === 'dia'
      ? serie.filter((p) => p.date < jornadaFabril(ahora))
      : sinHoraRecortada(serie, ahora).filter((p) => Date.parse(p.date) + HORA_MS <= ahora.getTime());
  const mitad = Math.floor(completos.length / 2);
  if (mitad < MINIMO_POR_MITAD[paso]) return null;
  const media = (puntos: PuntoTendencia[]) => puntos.reduce((suma, p) => suma + p.oee, 0) / puntos.length;
  return (media(completos.slice(-mitad)) - media(completos.slice(0, mitad))) * 100;
}

/**
 * Segmentos de polyline SVG para una serie: el eje X sale de `escalaX` y la
 * linea se corta cuando entre dos puntos hay mas de `pasoMs * 1.5` de
 * distancia (horas/dias sin bloques), para no dibujar un tramo inventado
 * donde no hubo actividad.
 */
export function puntosDeLinea(
  serie: PuntoTendencia[],
  campo: 'oee' | 'availability' | 'performance' | 'quality',
  pasoMs: number,
): string[] {
  if (serie.length < 2) return [];
  const x = escalaX(serie);
  const segmentos: string[] = [];
  let actual: string[] = [];
  let previo: number | null = null;

  for (const punto of serie) {
    const t = Date.parse(punto.date);
    if (previo !== null && t - previo > pasoMs * 1.5) {
      if (actual.length > 1) segmentos.push(actual.join(' '));
      actual = [];
    }
    actual.push(`${x(punto.date).toFixed(2)},${alturaY(punto[campo]).toFixed(2)}`);
    previo = t;
  }
  if (actual.length > 1) segmentos.push(actual.join(' '));
  return segmentos;
}
