import { useState } from 'react';
import { useHmiStore } from '../store/hmi-store.js';
import { orderLabel } from '../utils/order-queue.js';
import { toHHMM } from '../utils/quick-block.js';

/**
 * Acciones y pantallas auxiliares del panel de operario que son idénticas en los
 * dos diseños (Clásico y Moderno): pausar, reanudar y el cierre de turno. Cada
 * diseño solo decide cómo se ven.
 */
export function useOperatorActions(
  availableOrders: ReadonlyArray<{ id: string; code?: string | null }>,
  setErrorMsg: (mensaje: string) => void,
) {
  const [isPauseModalOpen, setIsPauseModalOpen] = useState(false);
  const [showShift, setShowShift] = useState(false);

  const handleConfirmPause = async (reason: string) => {
    setErrorMsg('');
    await useHmiStore.getState().startStop(reason);
    setIsPauseModalOpen(false);
  };

  const handleResume = async () => {
    setErrorMsg('');
    try {
      const cierre = await useHmiStore.getState().endStop();
      if (cierre.resultado === 'sin_tiempo') {
        setErrorMsg(`Esta parada no se ha guardado: tu último parte llega hasta las ${toHHMM(new Date(cierre.hasta))} y ya cuenta ese rato como producción.`);
      }
    } catch {
      setErrorMsg('No se ha podido guardar la parada en este dispositivo. Sigues en parada: vuelve a pulsar Reanudar.');
    }
  };

  /** «Orden 4465» a partir del id; si la orden ya no está en la lista, un id corto. */
  const labelOf = (id: string) => {
    const order = availableOrders.find((o) => o.id === id);
    return orderLabel({ id, code: order?.code ?? null });
  };

  const dateLabel = new Date().toLocaleDateString('es-ES', { weekday: 'long', day: '2-digit', month: 'short' });

  return { isPauseModalOpen, setIsPauseModalOpen, showShift, setShowShift, handleConfirmPause, handleResume, labelOf, dateLabel };
}
