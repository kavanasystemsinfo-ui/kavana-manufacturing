/** Mismo margen que aplica el servidor a un fin de parte en el futuro. */
const MARGEN_FUTURO_MS = 10 * 60_000;
/** Más allá de esto, una hora «de ayer» es más bien una hora que aún no ha llegado. */
const MAX_ATRAS_MS = 12 * 3_600_000;

function conHora(base: Date, hhmm: string): Date {
  const [h, m] = hhmm.split(':').map(Number);
  const d = new Date(base);
  d.setHours(h || 0, m || 0, 0, 0);
  return d;
}

/**
 * Pone fecha a las horas que escribe el operario. Un parte cuenta algo ya hecho:
 * se busca el último momento en que el reloj marcó la hora de fin y el inicio va
 * justo antes. Así, a la 01:30, un tramo de 23:00 a 01:00 empezó ayer; antes se
 * guardaba con la fecha de la noche siguiente.
 * Devuelve null si la hora de fin todavía no ha llegado.
 */
export function tramoDelParte(inicio: string, fin: string, ahora: Date = new Date()): { inicio: Date; fin: Date } | null {
  const finD = conHora(ahora, fin);
  if (finD.getTime() > ahora.getTime() + MARGEN_FUTURO_MS) {
    finD.setDate(finD.getDate() - 1);
    if (ahora.getTime() - finD.getTime() > MAX_ATRAS_MS) return null;
  }
  const inicioD = conHora(finD, inicio);
  if (inicioD >= finD) inicioD.setDate(inicioD.getDate() - 1);
  return { inicio: inicioD, fin: finD };
}
