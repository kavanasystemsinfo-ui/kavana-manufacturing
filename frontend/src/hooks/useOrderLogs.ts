import { useCallback, useEffect, useMemo, useState } from 'react';
import { fetchOrderLogs, type MyTimeLog } from '../api/my-time-logs.js';
import { useHmiStore } from '../store/hmi-store.js';
import { logsDePuesto } from '../utils/order-summary.js';
import { partesSinLlegar } from '../utils/paradas.js';

/**
 * Partes de la orden abierta en el puesto del operario. Se recarga cuando cambia la cola offline o
 * termina una sincronización, y al volver a mirar la pantalla (un supervisor ha podido corregir algo), porque un bloque recién declarado no existe en el
 * servidor hasta que llega: justo entonces el operario espera verlo en la lista.
 */
export function useOrderLogs(orderId: string | null, workstationId: string | null): { logs: Array<MyTimeLog & { porEnviar?: boolean }>; isLoading: boolean } {
  const [logs, setLogs] = useState<MyTimeLog[]>([]);
  /** Cuándo se pidió lo último que ha contestado el servidor. */
  const [pedido, setPedido] = useState<number | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const pendingCount = useHmiStore((s) => s.pendingCount);
  const isSyncing = useHmiStore((s) => s.isSyncing);
  const ownBlocks = useHmiStore((s) => s.ownBlocks);
  const cola = useHmiStore((s) => s.cola);
  const puestaAlDia = useHmiStore((s) => s.puestaAlDia);

  const refresh = useCallback(async () => {
    if (!orderId) {
      setLogs([]);
      setPedido(null);
      return;
    }
    setIsLoading(true);
    const ahora = Date.now();
    try {
      setLogs(await fetchOrderLogs(orderId));
      setPedido(ahora);
    } catch {
      // Sin red o con el servidor arrancando se conserva lo último que se vio.
    } finally {
      setIsLoading(false);
    }
  }, [orderId]);

  useEffect(() => {
    void refresh();
  }, [refresh, pendingCount, isSyncing, puestaAlDia]);

  const propios = useMemo(() => {
    const sinLlegar = partesSinLlegar(ownBlocks, logs, pedido, cola).filter((p) => p.order_id === orderId);
    const enCola = new Set(cola.map((b) => b.id));
    return logsDePuesto([...logs, ...sinLlegar], workstationId).map((l) => (enCola.has(l.id) ? { ...l, porEnviar: true } : l));
  }, [logs, pedido, ownBlocks, cola, orderId, workstationId]);
  return { logs: propios, isLoading };
}
