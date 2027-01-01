/**
 * La fórmula del OEE, en un solo sitio.
 *
 * Estaba escrita dos veces y las dos versiones no coincidían: el panel la
 * calculaba en vivo y el recálculo de cola escribía un rendimiento fijo de
 * 0,85. Dos pantallas dando números distintos del mismo puesto es peor que no
 * tener el indicador, así que ahora hay una única función y los dos caminos la
 * usan.
 *
 * Las tres partes, como se explican en planta:
 * - Disponibilidad: de todo el tiempo registrado, cuánto se estuvo produciendo.
 *   Una parada que nadie apunta no existe, y eso se ve aquí.
 * - Rendimiento: piezas fabricadas por hora, buenas y defectuosas, frente al
 *   objetivo del modelo (si solo contaran las buenas, cada defecto penalizaría
 *   dos veces). Sin objetivo conocido es cero, no un valor inventado.
 * - Calidad: piezas buenas sobre piezas fabricadas.
 *
 * En los partes y en las órdenes, `produced_quantity` son las piezas BUENAS y
 * `defect_quantity` las defectuosas, aparte: es lo que apunta el operario.
 * Fabricado = buenas + defectuosas.
 */

export interface BloqueDeTrabajo {
  type: string;
  start_time: string | Date;
  end_time: string | Date;
  produced_quantity?: number | string | null;
  defect_quantity?: number | string | null;
  downtime_reason?: string | null;
}

export interface ResumenDePartes {
  produccionMs: number;
  paradaMs: number;
  buenas: number;
  defectuosas: number;
}

export interface OeeCalculado {
  availability: number;
  performance: number;
  quality: number;
  oee: number;
}

const HORA_MS = 3600 * 1000;

const redondear = (valor: number): number => Math.round(valor * 100) / 100;

/** Calidad en %: buenas sobre fabricadas (buenas + defectuosas). Sin nada fabricado, 0. */
export function calcularCalidad(buenas: number, defectuosas: number): number {
  const fabricadas = buenas + defectuosas;
  return fabricadas > 0 ? (buenas / fabricadas) * 100 : 0;
}

function duracionMs(bloque: BloqueDeTrabajo): number {
  const duracion = new Date(bloque.end_time).getTime() - new Date(bloque.start_time).getTime();
  // Un parte con fechas al revés o ilegibles no puede sumar tiempo.
  return Number.isFinite(duracion) && duracion > 0 ? duracion : 0;
}

export function resumirBloques(bloques: BloqueDeTrabajo[]): ResumenDePartes {
  let produccionMs = 0;
  let paradaMs = 0;
  let buenas = 0;
  let defectuosas = 0;

  for (const bloque of bloques) {
    const duracion = duracionMs(bloque);
    if (bloque.type === 'produccion') {
      produccionMs += duracion;
      buenas += Number(bloque.produced_quantity ?? 0);
      defectuosas += Number(bloque.defect_quantity ?? 0);
    } else if (bloque.type === 'parada') {
      paradaMs += duracion;
    }
  }

  return { produccionMs, paradaMs, buenas, defectuosas };
}

export function calcularOee(input: {
  bloques: BloqueDeTrabajo[];
  targetRate: number;
}): OeeCalculado {
  const resumen = resumirBloques(input.bloques);

  const tiempoRegistradoMs = resumen.produccionMs + resumen.paradaMs;
  const availability =
    tiempoRegistradoMs > 0 ? (resumen.produccionMs / tiempoRegistradoMs) * 100 : 0;

  const piezasPorHora =
    resumen.produccionMs > 0 ? (resumen.buenas + resumen.defectuosas) / (resumen.produccionMs / HORA_MS) : 0;
  const performance =
    input.targetRate > 0 ? Math.min((piezasPorHora / input.targetRate) * 100, 100) : 0;

  const quality = calcularCalidad(resumen.buenas, resumen.defectuosas);

  const oee = (availability / 100) * (performance / 100) * (quality / 100) * 100;

  return {
    availability: redondear(availability),
    performance: redondear(performance),
    quality: redondear(quality),
    oee: redondear(oee),
  };
}
