/**
 * Resumen de una orden para el operario: cuánto lleva hecho, si está parada y
 * qué partes lleva su puesto. Todo sale de la orden y de sus bloques; nada se
 * recalcula en el servidor.
 */
import type { OpenStop } from '../db/local-db.js';
import { paradaHastaAhora } from './paradas.js';

export interface SummaryOrder {
  id?: string;
  status?: string | null;
  quantity?: number | string | null;
  produced_quantity?: number | string | null;
  defect_quantity?: number | string | null;
}

export interface SummaryLog {
  id: string;
  workstation_id?: string | null;
  type: 'produccion' | 'parada';
  downtime_reason: string | null;
  start_time: string;
  end_time: string;
  produced_quantity?: number | string | null;
  defect_quantity?: number | string | null;
  /** Sigue en la cola del dispositivo. */
  porEnviar?: boolean;
}

export interface OrderSummaryData {
  planned: number;
  produced: number;
  defects: number;
  remaining: number;
  /** 0-100, nunca pasa de 100. */
  pct: number;
  /** La orden ya está terminada. */
  completed: boolean;
  /** Defectos sobre el total fabricado (buenas + defectos), con un decimal. */
  defectRate: number;
  stopped: boolean;
  stopReason: string | null;
  /** Inicio de la parada en curso, para el cronómetro; null si no está parada. */
  stoppedSince: string | null;
  stopsCount: number;
  stopMinutes: number;
  /** Los últimos bloques, del más reciente al más antiguo. */
  recent: SummaryLog[];
}

export const RECENT_LIMIT = 5;

function num(value: number | string | null | undefined): number {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
}

/** «mantenimiento_menor» → «Mantenimiento menor»: los motivos de parada llegan como clave. */
export function humanizeReason(reason: string | null | undefined): string | null {
  const text = reason?.replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
  if (!text) return null;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * Partes del puesto del operario. En una línea, varios puestos apuntan en la misma
 * orden: sin este filtro se mezclan sus paradas, su estado y su hora de fin (T-203).
 * Sin puesto asignado se ven todos, y un parte sin puesto no se esconde.
 */
export function logsDePuesto<T extends { workstation_id?: string | null }>(logs: T[], workstationId: string | null | undefined): T[] {
  if (!workstationId) return logs;
  return logs.filter((l) => !l.workstation_id || l.workstation_id === workstationId);
}

function byStartDesc(a: SummaryLog, b: SummaryLog): number {
  const d = Date.parse(b.start_time) - Date.parse(a.start_time);
  return d !== 0 ? d : Date.parse(b.end_time) - Date.parse(a.end_time);
}

function minutesBetween(startMs: number, endMs: number): number {
  return Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs ? (endMs - startMs) / 60000 : 0;
}

/** Lo que dura un parte: fin menos inicio, la misma regla que usa el servidor para el OEE. */
export function blockMinutes(log: { start_time: string; end_time: string }): number {
  return minutesBetween(Date.parse(log.start_time), Date.parse(log.end_time));
}

/**
 * Piezas buenas de la orden que esperan en la cola. No se suman al avance: en un
 * puesto intermedio no cuentan para la orden y la tablet no lo sabe.
 */
export function udsPorEnviar(
  cola: Array<{ order_id: string; type: string; produced_quantity?: number | string | null }>,
  orderId: string | null | undefined,
): number {
  return cola.filter((b) => b.order_id === orderId && b.type === 'produccion').reduce((suma, b) => suma + num(b.produced_quantity), 0);
}

/**
 * `openStop` es la parada en curso del operario. Está parado o no lo está, así que
 * manda en el estado aunque la pulsara en otra orden; su tiempo, en cambio, solo
 * se suma en la orden en la que paró.
 */
export function summarizeOrder(order: SummaryOrder, logs: SummaryLog[], now: Date = new Date(), openStop: OpenStop | null = null): OrderSummaryData {
  const planned = num(order.quantity);
  const produced = num(order.produced_quantity);
  const defects = num(order.defect_quantity);
  const sorted = [...logs].sort(byStartDesc);
  const paradas: Array<{ start_time: string; end_time: string }> = logs.filter((l) => l.type === 'parada');
  if (openStop && openStop.order_id === order.id) paradas.push(paradaHastaAhora(openStop, now));
  const stopMinutes = paradas.reduce((sum, l) => sum + blockMinutes(l), 0);
  const made = produced + defects;
  return {
    planned,
    produced,
    defects,
    remaining: Math.max(0, planned - produced),
    pct: planned > 0 ? Math.min(100, Math.round((produced / planned) * 100)) : 0,
    completed: order.status === 'completed',
    defectRate: made > 0 ? Math.round((defects / made) * 1000) / 10 : 0,
    stopped: openStop !== null,
    stopReason: humanizeReason(openStop?.downtime_reason),
    stoppedSince: openStop?.start_time ?? null,
    stopsCount: paradas.length,
    stopMinutes: Math.round(stopMinutes),
    recent: sorted.slice(0, RECENT_LIMIT),
  };
}

/** 45 → «45 min»; 65 → «1 h 05 min»; 120 → «2 h». */
export function formatMinutes(minutes: number): string {
  const m = Math.max(0, Math.round(minutes));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const rest = m % 60;
  return rest === 0 ? `${h} h` : `${h} h ${String(rest).padStart(2, '0')} min`;
}

function hhmm(iso: string): string {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function thousands(n: number): string {
  return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

/** Una línea legible por bloque: «10:00–12:00 · 12.000 buenas · 40 defectos» o «10:20 · Parada: Faltan piezas». */
export function describeBlock(log: SummaryLog): string {
  const texto = describirTramo(log);
  return log.porEnviar ? `${texto} · por enviar` : texto;
}

function describirTramo(log: SummaryLog): string {
  if (log.type === 'parada') {
    const reason = humanizeReason(log.downtime_reason) ?? 'sin motivo';
    // Una parada de menos de un minuto empieza y acaba a la misma hora: se enseña una sola vez.
    const inicio = hhmm(log.start_time);
    const fin = hhmm(log.end_time);
    return `${fin === inicio ? inicio : `${inicio}–${fin}`} · Parada: ${reason}`;
  }
  const good = thousands(num(log.produced_quantity));
  const bad = num(log.defect_quantity);
  const base = `${hhmm(log.start_time)}–${hhmm(log.end_time)} · ${good} buenas`;
  return bad > 0 ? `${base} · ${thousands(bad)} defectos` : base;
}

/** Minutos enteros desde `since` hasta `now`; 0 si la fecha no es válida o es futura. */
export function minutesSince(since: string | null, now: Date = new Date()): number {
  if (!since) return 0;
  const ms = now.getTime() - Date.parse(since);
  return Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 60000) : 0;
}

/** Etiqueta de estado de la orden: «Produciendo», «Completada» o «En parada: motivo · 12 min». */
export function statusLabel(summary: Pick<OrderSummaryData, 'stopped' | 'stopReason'> & { completed?: boolean }, stoppedMinutes: number): string {
  if (!summary.stopped) return summary.completed ? 'Completada' : 'Produciendo';
  const reason = summary.stopReason ? `: ${summary.stopReason}` : '';
  return `En parada${reason} · ${formatMinutes(stoppedMinutes)}`;
}
