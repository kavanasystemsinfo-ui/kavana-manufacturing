import type { ActivityBlock } from '../api/supervisor.js';
import { diaCorto, horaCorta, textoDelCambio } from '../utils/correccion-parte.js';
import { blockMinutes, formatMinutes, humanizeReason } from '../utils/order-summary.js';
import { formatMiles } from '../utils/parte-dudoso.js';
import { BUTTON_DANGER, BUTTON_SECONDARY, NOTICE_INFO, themed } from '../utils/ui-tokens.js';

const typeLabel: Record<string, string> = {
  produccion: 'Producción',
  parada: 'Parada',
};

const typeColor: Record<string, string> = {
  produccion: 'bg-emerald-500/20 text-emerald-300 ring-emerald-500/40',
  parada: 'bg-rose-500/20 text-rose-300 ring-rose-500/40',
};
const anuladoColor = 'bg-slate-500/20 text-slate-300 ring-slate-500/40';

interface Props {
  activity: ActivityBlock[];
  status: 'cargando' | 'lista' | 'error';
  isClassic?: boolean;
  onRetry: () => void;
  onCorrect: (block: ActivityBlock) => void;
  onVoid: (block: ActivityBlock) => void;
}

/** Los partes de una orden con su historial. Los anulados se siguen viendo, tachados. */
export function ActivityFeed({ activity, status, isClassic, onRetry, onCorrect, onVoid }: Props) {
  if (status === 'cargando') {
    return <p role="status" className="py-6 text-center text-sm text-slate-400">Cargando los partes de la orden...</p>;
  }
  if (status === 'error') {
    return (
      <div className="py-6 text-center">
        <p role="alert" className="mb-3 text-sm text-red-400">No se han podido cargar los partes de esta orden.</p>
        <button type="button" onClick={onRetry} className={themed(BUTTON_SECONDARY, isClassic)}>
          Reintentar
        </button>
      </div>
    );
  }
  if (activity.length === 0) {
    return <div className="py-6 text-center text-slate-500 text-sm">Sin actividad registrada</div>;
  }

  return (
    <div className="space-y-4">
      {activity.some((b) => !b.editable && !b.voided) && (
        <p className={themed(NOTICE_INFO, isClassic)}>
          Los partes de la planta simulada no se pueden cambiar. Para probarlo, registra uno como operario: ese sí podrás corregirlo o anularlo.
        </p>
      )}
      {activity.map((block) => (
        <div key={block.id} className="flex items-start gap-3">
          <div className="mt-1 flex h-3 w-3 shrink-0 rounded-full bg-slate-600 ring-2 ring-slate-500/40" />
          <div className="flex-1 min-w-0">
            <div className={block.voided ? 'line-through opacity-70' : ''}>
              <div className="flex items-center gap-2 flex-wrap">
                <span className={`rounded-full px-2 py-0.5 text-xs font-bold ring-1 ${typeColor[block.type] ?? anuladoColor}`}>
                  {typeLabel[block.type] ?? block.type}
                </span>
                <span className="text-xs text-slate-400">
                  {diaCorto(block.start_time)}, {horaCorta(block.start_time)} a {horaCorta(block.end_time)}
                </span>
                <span className="text-xs text-slate-500">({formatMinutes(blockMinutes(block))})</span>
              </div>
              <p className="mt-1 text-sm font-medium text-white">{block.operator_name}</p>
              {block.type === 'produccion' && (
                <p className="text-sm text-slate-300">
                  Buenas: {formatMiles(Number(block.produced_quantity ?? 0))} · Defectos: {formatMiles(Number(block.defect_quantity ?? 0))}
                </p>
              )}
              {block.type === 'parada' && block.downtime_reason && (
                <p className="text-xs text-rose-400/80">Motivo: {humanizeReason(block.downtime_reason)}</p>
              )}
            </div>
            {block.voided && (
              <span className={`mt-1 inline-block rounded-full px-2 py-0.5 text-xs font-bold ring-1 ${anuladoColor}`}>Anulado: no cuenta</span>
            )}
            {block.changes.length > 0 && (
              <ul className="mt-1 space-y-0.5 text-xs text-slate-400" aria-label="Historial del parte">
                {block.changes.map((change) => (
                  <li key={change.id}>{textoDelCambio(change)}</li>
                ))}
              </ul>
            )}
          </div>
          {block.editable && (
            <div className="flex shrink-0 flex-wrap justify-end gap-2">
              <button type="button" onClick={() => onCorrect(block)} className={themed(BUTTON_SECONDARY, isClassic)}>
                Corregir
              </button>
              <button type="button" onClick={() => onVoid(block)} className={themed(BUTTON_DANGER, isClassic)}>
                Anular
              </button>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
