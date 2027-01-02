import { useCallback, useEffect, useRef, useState } from 'react';
import type { ActivityBlock, CorrectBlockData } from '../../api/supervisor.js';
import type { SupervisorPanelState } from '../../hooks/useSupervisorPanel.js';
import { useSupervisorStore } from '../../store/supervisor-store.js';
import { ORDER_STATUS_LABELS } from '../../utils/order-filters.js';
import { BUTTON_SECONDARY, ORDER_STATUS_BADGE, SURFACE, alertClass, themed } from '../../utils/ui-tokens.js';
import { ActivityFeed } from '../ActivityFeed.js';
import { CambiarParteModal } from './CambiarParteModal.js';
import { OrderProgress } from './OrderProgress.js';

/** La actividad de la orden elegida, igual en los dos diseños: avance, partes, historial y cómo corregirlos. */
export function OrderActivity({ panel, isClassic }: { panel: SupervisorPanelState; isClassic?: boolean }) {
  const { activity, activityOrder: orden, activityStatus, expandedOrder, setExpandedOrder, reloadActivity, changeBlock } = panel;
  const [cambio, setCambio] = useState<{ parte: ActivityBlock; modo: 'corregir' | 'anular' } | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const cerrarVentana = useCallback(() => setCambio(null), []);
  const abrirVentana = (parte: ActivityBlock, modo: 'corregir' | 'anular') => {
    setAviso(null);
    setCambio({ parte, modo });
  };

  const guardar = async (parte: ActivityBlock, motivo: string, cambios: Omit<CorrectBlockData, 'version' | 'reason'> | null) => {
    const problema = await changeBlock(parte, motivo, cambios);
    const ahora = useSupervisorStore.getState().activity.find((b) => b.id === parte.id);
    // Lo ha cambiado otra persona: la ventana enseña datos viejos, así que se cierra y el motivo queda a la vista.
    if (problema && (!ahora || ahora.voided || ahora.version !== parte.version)) {
      setAviso(problema);
      return null;
    }
    return problema;
  };

  // Sale encima de las órdenes: desde una tarjeta de más abajo, sin llevar la vista hasta aquí, el botón parecía no hacer nada.
  const seccion = useRef<HTMLElement>(null);
  useEffect(() => {
    setAviso(null);
    if (expandedOrder) seccion.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
  }, [expandedOrder]);

  if (!expandedOrder || !orden) return null;
  return (
    <section ref={seccion} aria-label="Actividad de la orden" className={`mb-4 scroll-mt-4 p-4 ${themed(SURFACE, isClassic)}`}>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-[240px]">
          <h4 className="flex flex-wrap items-center gap-2 text-base font-bold">
            Actividad de la orden {orden.code || 'sin número'}
            <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${themed(ORDER_STATUS_BADGE[orden.status] ?? ORDER_STATUS_BADGE.cancelled, isClassic)}`}>
              {ORDER_STATUS_LABELS[orden.status] ?? orden.status}
            </span>
          </h4>
          <OrderProgress isClassic={isClassic} produced={orden.produced_quantity} quantity={orden.quantity} defects={orden.defect_quantity} />
        </div>
        <button type="button" onClick={() => setExpandedOrder(null)} className={themed(BUTTON_SECONDARY, isClassic)}>
          Cerrar
        </button>
      </div>
      {aviso && <p role="alert" className={`mb-4 ${alertClass('warning', isClassic)}`}>{aviso}</p>}
      <ActivityFeed
        activity={activity}
        status={activityStatus}
        isClassic={isClassic}
        onRetry={reloadActivity}
        onCorrect={(parte) => abrirVentana(parte, 'corregir')}
        onVoid={(parte) => abrirVentana(parte, 'anular')}
      />
      {cambio && (
        <CambiarParteModal
          parte={cambio.parte}
          modo={cambio.modo}
          orden={orden}
          onClose={cerrarVentana}
          onGuardar={(motivo, cambios) => guardar(cambio.parte, motivo, cambios)}
        />
      )}
    </section>
  );
}
