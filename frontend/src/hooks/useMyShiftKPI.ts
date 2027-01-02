import { useCallback, useEffect, useState } from 'react';
import { fetchMyTimeLogs, type MyTimeLog } from '../api/my-time-logs.js';
import { calculateShiftKPI, type ShiftKPI } from '../utils/shift-kpi.js';
import { paradaHastaAhora, partesSinLlegar } from '../utils/paradas.js';
import { ventanaDeTurno } from '../utils/planta-calendario.js';
import { useHmiStore } from '../store/hmi-store.js';

export interface MyShiftKPIState {
  kpi: ShiftKPI;
  blocks: MyTimeLog[];
  isLoading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
}

/**
 * Indicadores del turno de hoy del operario autenticado.
 * Se recarga cuando cambia la cola offline o termina una sincronización: un
 * bloque recién declarado no cuenta hasta que llega al servidor, y ese es
 * justo el momento en el que el operario espera verlo reflejado.
 */
export function useMyShiftKPI(): MyShiftKPIState {
  const [logs, setLogs] = useState<MyTimeLog[]>([]);
  /** Cuándo se pidió lo último que ha contestado el servidor. */
  const [pedido, setPedido] = useState<number | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const pendingCount = useHmiStore((s) => s.pendingCount);
  const isSyncing = useHmiStore((s) => s.isSyncing);
  const ownBlocks = useHmiStore((s) => s.ownBlocks);
  const openStop = useHmiStore((s) => s.openStop);
  const cola = useHmiStore((s) => s.cola);
  const puestaAlDia = useHmiStore((s) => s.puestaAlDia);

  const refresh = useCallback(async () => {
    const ahora = Date.now();
    try {
      // Ventana del turno en curso según el calendario de planta (noche
      // 22:00-06:00 incluida), no el día natural: un turno de noche se ve entero.
      const ventana = ventanaDeTurno(new Date());
      setLogs(await fetchMyTimeLogs({ from: ventana.inicio.toISOString(), to: ventana.fin.toISOString() }));
      setPedido(ahora);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo cargar tu turno de hoy.');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh, pendingCount, isSyncing, puestaAlDia]);

  // Los partes propios cuentan aunque aún no hayan llegado al servidor, y la parada
  // en curso, hasta ahora. Misma ventana que la petición.
  const turno = ventanaDeTurno(new Date());
  const delTurno = (inicio: number) => inicio >= turno.inicio.getTime() && inicio < turno.fin.getTime();
  const blocks = [
    ...logs,
    ...partesSinLlegar(ownBlocks, logs, pedido, cola).filter((p) => delTurno(Date.parse(p.start_time))),
    ...(openStop ? [paradaHastaAhora(openStop)] : []),
  ];

  return { kpi: calculateShiftKPI(blocks), blocks, isLoading, error, refresh };
}
