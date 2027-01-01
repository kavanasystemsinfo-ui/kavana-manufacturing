import { useCallback, useEffect, useMemo, useState } from 'react';
import { fetchOrderLogs, type MyTimeLog } from '../api/my-time-logs.js';
import { useHmiStore } from '../store/hmi-store.js';
import { logsDePuesto } from '../utils/order-summary.js';
import { partesSinLlegar } from '../utils/paradas.js';

/**
 * Partes de la orden abierta en el puesto del operario. Se recarga cuando cambia la cola offline o
 * termina una sincronización, porque un bloque recién declarado no existe en el
 * servidor hasta que llega: justo entonces el operario espera verlo en la lista.
 */
export function useOrderLogs(orderId: string | null, workstationId: string | null): { logs: Array<MyTimeLog & { porEnviar?: boolean }>; isLoading: boolean } {
  const [logs, setLogs] = useState<MyTimeLog[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const pendingCount = useHmiStore((s) => s.pendingCount);
  const isSyncing = useHmiStore((s) => s.isSyncing);
  const ownBlocks = useHmiStore((s) => s.ownBlocks);
  const cola = useHmiStore((s) => s.cola);

  const refresh = useCallback(async () => {
    if (!orderId) {
      setLogs([]);
      return;
    }
    setIsLoading(true);
    try {
      setLogs(await fetchOrderLogs(orderId));
    } catch {
      // Sin red o con el servidor arrancando se conserva lo último que se vio.
    } finally {
      setIsLoading(false);
    }
  }, [orderId]);

  useEffect(() => {
    void refresh();
  }, [refresh, pendingCount, isSyncing]);

  const propios = useMemo(() => {
    const sinLlegar = partesSinLlegar(ownBlocks, logs).filter((p) => p.order_id === orderId);
    const enCola = new Set(cola.map((b) => b.id));
    return logsDePuesto([...logs, ...sinLlegar], workstationId).map((l) => (enCola.has(l.id) ? { ...l, porEnviar: true } : l));
  }, [logs, ownBlocks, cola, orderId, workstationId]);
  return { logs: propios, isLoading };
}
