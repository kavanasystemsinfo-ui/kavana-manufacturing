/**
 * Reglas de las paradas y de cómo encajan con los partes de producción. Ni el
 * servidor ni la base admiten dos partes del mismo operario a la vez, ni uno que
 * acabe cuando empieza, así que la tablet tiene que mandarlos ya cuadrados.
 * Aquí no se guarda nada: solo se calcula.
 */
import type { MyTimeLog } from '../api/my-time-logs.js';
import type { OpenStop } from '../db/local-db.js';
import { tramoDelParte } from './tramo-parte.js';

/** Un parte del operario: el que ya tiene el servidor o el que espera en la cola. */
export type PartePropio = Pick<MyTimeLog, 'type' | 'start_time' | 'end_time'>;

type ParadaAbierta = Pick<OpenStop, 'start_time' | 'retrasada'>;
/** Inicio y fin en milisegundos. */
type Tramo = [number, number];

const MINUTO_MS = 60_000;
/** Lo que dura una parada que se reanuda en el acto: el servidor exige que acabe después de empezar. */
const PARADA_MINIMA_MS = 1_000;

function tramosDe(propios: PartePropio[], tipo: PartePropio['type']): Tramo[] {
  return propios
    .filter((p) => p.type === tipo)
    .map((p): Tramo => [Date.parse(p.start_time), Date.parse(p.end_time)])
    .filter(([a, b]) => b > a)
    .sort((x, y) => x[0] - y[0]);
}

/**
 * Cuándo empieza la parada que se pulsa ahora. Si un parte propio llega más allá
 * (el botón «Poner la hora» redondea hasta 5 minutos por delante), empieza donde
 * acaba ese parte: ese rato ya está contado.
 */
export function inicioDeParada(ahora: Date, propios: PartePropio[]): { inicio: Date; retrasada: boolean } {
  let inicio = ahora.getTime();
  let retrasada = false;
  const partes = [...tramosDe(propios, 'produccion').map((t) => ({ t, produccion: true })), ...tramosDe(propios, 'parada').map((t) => ({ t, produccion: false }))];
  for (const { t: [a, b], produccion } of partes.sort((x, y) => x.t[0] - y.t[0])) {
    if (a <= inicio && b > inicio) {
      inicio = b;
      retrasada ||= produccion;
    }
  }
  return { inicio: new Date(inicio), retrasada };
}

/** Hora de fin de la parada al reanudar, o null si el último parte se la come entera. */
export function finDeParada(parada: ParadaAbierta, ahora: Date): Date | null {
  const inicio = Date.parse(parada.start_time);
  if (ahora.getTime() > inicio) return ahora;
  return parada.retrasada ? null : new Date(inicio + PARADA_MINIMA_MS);
}

/** Paradas que caen dentro del tramo, recortadas a él y sin contar dos veces lo que se pise. */
function paradasEn([ini, fin]: Tramo, propios: PartePropio[], abierta: ParadaAbierta | null): Tramo[] {
  const paradas = tramosDe(propios, 'parada');
  // La parada en curso no ha terminado: se come todo lo que venga detrás.
  if (abierta) paradas.push([Date.parse(abierta.start_time), Infinity]);
  const dentro: Tramo[] = [];
  for (const [a, b] of paradas.sort((x, y) => x[0] - y[0])) {
    const desde = Math.max(a, ini);
    const hasta = Math.min(b, fin);
    if (hasta <= desde) continue;
    const ultima = dentro[dentro.length - 1];
    if (ultima && desde <= ultima[1]) ultima[1] = Math.max(ultima[1], hasta);
    else dentro.push([desde, hasta]);
  }
  return dentro;
}

/**
 * El formulario va en minutos y los partes guardados en segundos: «desde las
 * 10:20» puede caer 13 segundos antes de donde acabó la producción o empezó la
 * parada. Esos segundos no son producción nueva: se arranca donde toca.
 */
function ajustarInicio([ini, fin]: Tramo, propios: PartePropio[], paradas: Tramo[]): number {
  const limite = ini + MINUTO_MS;
  let desde = ini;
  for (const [a, b] of tramosDe(propios, 'produccion')) {
    if (a <= ini && b > desde && b < limite) desde = b;
  }
  const primera = paradas[0];
  if (primera && primera[0] < limite) desde = Math.max(desde, primera[1]);
  return Math.min(desde, fin);
}

/**
 * Trozos del tramo en los que se ha producido de verdad, quitando las paradas.
 * Los de menos de un minuto se descartan si queda otro. Vacío si todo fue parada.
 */
export function trozosDeProduccion(tramo: { inicio: Date; fin: Date }, propios: PartePropio[], abierta: ParadaAbierta | null): Tramo[] {
  const entero: Tramo = [tramo.inicio.getTime(), tramo.fin.getTime()];
  const paradas = paradasEn(entero, propios, abierta);
  const trozos: Tramo[] = [];
  let desde = ajustarInicio(entero, propios, paradas);
  for (const [a, b] of paradas) {
    if (a > desde) trozos.push([desde, a]);
    desde = Math.max(desde, b);
  }
  if (entero[1] > desde) trozos.push([desde, entero[1]]);

  const largos = trozos.filter(([a, b]) => b - a >= MINUTO_MS);
  if (largos.length > 0 || trozos.length === 0) return largos;
  return [trozos.reduce((mayor, t) => (t[1] - t[0] > mayor[1] - mayor[0] ? t : mayor))];
}

/**
 * Reparte una cantidad en proporción al tiempo de cada trozo. La suma es la
 * tecleada, y si era entera lo son todas las partes. Se redondea sobre el
 * acumulado para que lo apuntado hasta cualquier hora siga la proporción.
 */
export function repartir(total: number, trozos: Tramo[]): number[] {
  // Con decimales (metros) se trabaja con los cuatro que guarda la base.
  const escala = Number.isInteger(total) ? 1 : 10_000;
  const unidades = Math.round(total * escala);
  const duracion = trozos.reduce((suma, [a, b]) => suma + (b - a), 0);
  let recorrido = 0;
  let repartidas = 0;
  return trozos.map(([a, b], i) => {
    recorrido += b - a;
    const hasta = i === trozos.length - 1 ? unidades : Math.round((unidades * recorrido) / duracion);
    const parte = hasta - repartidas;
    repartidas = hasta;
    return parte / escala;
  });
}

/** Minutos de parada que se van a descontar del tramo escrito en el formulario; 0 si las horas no valen. */
export function minutosDescontados(inicio: string, fin: string, propios: PartePropio[], abierta: ParadaAbierta | null, ahora: Date = new Date()): number {
  if (!inicio || !fin || inicio === fin) return 0;
  const tramo = tramoDelParte(inicio, fin, ahora);
  if (!tramo) return 0;
  const paradas = paradasEn([tramo.inicio.getTime(), tramo.fin.getTime()], propios, abierta);
  return Math.round(paradas.reduce((suma, [a, b]) => suma + (b - a), 0) / MINUTO_MS);
}

/** La parada en curso vista como un parte que acaba ahora, para sumarla en los resúmenes. */
export function paradaHastaAhora(parada: OpenStop, ahora: Date = new Date()): MyTimeLog {
  const fin = Math.max(ahora.getTime(), Date.parse(parada.start_time));
  return {
    id: parada.id,
    order_id: parada.order_id,
    workstation_id: parada.workstation_id,
    operator_id: parada.operator_id,
    type: 'parada',
    downtime_reason: parada.downtime_reason,
    start_time: parada.start_time,
    end_time: new Date(fin).toISOString(),
    produced_quantity: null,
    defect_quantity: null,
    observations: null,
    is_offline_event: false,
  };
}

/** Un parte propio; `enviado` es cuándo lo entregó esta tablet. Los que trajo el servidor no lo llevan. */
export type ParteGuardado = MyTimeLog & { enviado?: number };

/**
 * Partes propios que aún no salen en lo que ha traído el servidor: no pueden faltar en
 * pantalla mientras se envían. `pedido` es cuándo se le preguntó; si ya ha contestado y
 * no trae un parte que tenía de antes, es que un supervisor lo ha anulado, no que falte
 * por llegar. Sin respuesta (null, sin red) vale todo lo que guarda la tablet.
 */
export function partesSinLlegar(propios: ParteGuardado[], delServidor: MyTimeLog[], pedido: number | null, cola: Array<{ id: string }>): MyTimeLog[] {
  const llegados = new Set(delServidor.map((l) => l.id));
  const enCola = new Set(cola.map((b) => b.id));
  return propios.filter((p) => !llegados.has(p.id) && (pedido === null || enCola.has(p.id) || (p.enviado ?? 0) >= pedido));
}
