// Reglas del control de calidad de la envasadora (T-205).
// Este fichero está dos veces, idéntico: backend/src/quality y frontend/src/utils. El
// servidor decide el resultado y la pantalla lo adelanta para que el operario lo vea
// también sin red. quality-rules.spec.ts (frontend) falla si dejan de ser iguales.

export type ControlCalidad = 'peso' | 'sellado' | 'fecha_lote';
export type ResultadoCalidad = 'pass' | 'conditional' | 'fail';

export interface PlanCalidad {
  /** Minutos entre un control bueno y el siguiente. */
  cada_min: number;
  /** Minutos para repetir después de ajustar el peso. */
  repetir_min: number;
  /** Bolsas que se pesan en cada control. */
  muestras: number;
  controles: ControlCalidad[];
}

export interface MedidasCalidad {
  pesos?: number[];
  sellado?: boolean;
  fecha_lote?: boolean;
}

export interface Veredicto {
  resultado: ResultadoCalidad;
  fallos: ControlCalidad[];
  /** Media de las bolsas pesadas, con un decimal. */
  media: number | null;
  /** Gramos mínimos de una bolsa suelta. */
  minimo: number | null;
}

const unDecimal = (n: number): number => Math.round(n * 10) / 10;

/** Lo que le puede faltar a un envase, en gramos (RD 1801/2008, anexo I). */
export function toleranciaPeso(nominal: number): number {
  // Los porcentajes se redondean al alza a la décima; el margen evita que 3,6 exactos suban a 3,7.
  const porcentaje = (p: number) => Math.ceil((nominal * p) / 10 - 1e-9) / 10;
  if (nominal <= 50) return porcentaje(9);
  if (nominal <= 100) return 4.5;
  if (nominal <= 200) return porcentaje(4.5);
  if (nominal <= 300) return 9;
  if (nominal <= 500) return porcentaje(3);
  if (nominal <= 1000) return 15;
  return porcentaje(1.5);
}

export function pesoMinimo(nominal: number): number {
  return unDecimal(nominal - toleranciaPeso(nominal));
}

/**
 * Una bolsa por debajo del mínimo, un sellado malo o una fecha mal impresa: no conforme.
 * Con todas por encima del mínimo pero la media por debajo de lo que dice el envase, hay
 * que ajustar. La media de unas pocas bolsas es un aviso interno, no el control legal del lote.
 */
export function evaluarControl(medidas: MedidasCalidad, nominal: number | null): Veredicto {
  const pesos = medidas.pesos ?? [];
  const conPeso = nominal !== null && pesos.length > 0;
  const media = pesos.length > 0 ? unDecimal(pesos.reduce((s, p) => s + p, 0) / pesos.length) : null;
  const minimo = nominal !== null ? pesoMinimo(nominal) : null;
  const fallos: ControlCalidad[] = [];
  if (conPeso && pesos.some((p) => p < minimo!)) fallos.push('peso');
  if (medidas.sellado === false) fallos.push('sellado');
  if (medidas.fecha_lote === false) fallos.push('fecha_lote');
  const justo = conPeso && pesos.reduce((s, p) => s + p, 0) / pesos.length < nominal! - 1e-9;
  return { resultado: fallos.length > 0 ? 'fail' : justo ? 'conditional' : 'pass', fallos, media, minimo };
}
