/**
 * Rendimiento del día para el panel de supervisión.
 *
 * Regresión del bug de "Producción real": `produced_quantity` es NUMERIC en pg
 * y node-postgres lo devuelve como string ("1827.0000"). Un reduce que suma
 * string + number concatena en vez de sumar y la tarjeta se leía
 * "01827.00001328.0000..." con un "NaN% cumplimiento" debajo. Aquí todo pasa
 * por `unidades()`, que garantiza números de verdad.
 */

export type NivelRendimiento = 'verde' | 'ambar' | 'rojo';

export interface RendimientoDia {
  /** Lo que tocaba llevar producido en la jornada a esta hora. */
  objetivo: number;
  /** Lo producido de verdad en la jornada. */
  real: number;
  /** % redondeado; null cuando no hay objetivo (no se puede cumplir lo que no existe). */
  cumplimiento: number | null;
  /** 0..100 para la barra de progreso, acotada aunque se sobreproduzca. */
  progresoPct: number;
  nivel: NivelRendimiento;
}

/**
 * Convierte lo que devuelve pg en unidades contables. Un texto ilegible vale
 * cero: mejor un cero honesto que un NaN que contamina la suma entera.
 */
export function unidades(valor: unknown): number {
  const n = typeof valor === 'number' ? valor : typeof valor === 'string' ? Number(valor) : Number.NaN;
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

/** Punto de la jornada en la serie diaria del backend (`/analytics/production-daily`). */
export interface PuntoJornada {
  date: string;
  produced: unknown;
  target: unknown;
}

/**
 * Lo producido en la jornada frente a lo que tocaba llevar a esta hora. Antes se
 * comparaba con la cantidad entera de las órdenes creadas hoy: a media mañana el
 * panel decía «por debajo de lo esperado» aunque la planta fuera bien.
 */
export function rendimientoDeJornada(puntos: readonly PuntoJornada[], jornada: string): RendimientoDia {
  const punto = puntos.find((p) => p.date === jornada);
  const objetivo = Math.round(unidades(punto?.target));
  const real = unidades(punto?.produced);

  const ratio = objetivo > 0 ? real / objetivo : 0;
  const nivel: NivelRendimiento =
    objetivo <= 0 || ratio >= 0.95 ? 'verde' : ratio >= 0.8 ? 'ambar' : 'rojo';

  return {
    objetivo,
    real,
    cumplimiento: objetivo > 0 ? Math.round(ratio * 100) : null,
    progresoPct: objetivo > 0 ? Math.min(ratio * 100, 100) : 0,
    nivel,
  };
}
