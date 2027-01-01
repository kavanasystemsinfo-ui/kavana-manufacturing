import { useEffect, useState } from 'react';
import { useHmiStore } from '../../store/hmi-store.js';
import { minutesSince, statusLabel, udsPorEnviar, type OrderSummaryData } from '../../utils/order-summary.js';
import { orderLabel } from '../../utils/order-queue.js';
import { formatPercent } from '../../utils/quick-block.js';

type Variant = 'classic' | 'kavana';

interface Props {
  variant: Variant;
  order: { id: string; code?: string | null };
  productName: string | null;
  workstationName: string | null;
  operatorName: string | null;
  summary: OrderSummaryData;
  busy: boolean;
  onBack: () => void;
  onPause: () => void;
  onResume: () => void;
  onIncidencia: () => void;
}

const styles = {
  classic: {
    card: 'mb-4 rounded-lg border border-slate-200 bg-white p-4 shadow-sm',
    back: 'min-h-[44px] pr-3 text-sm font-medium text-slate-500 hover:text-kavana-orange',
    code: 'text-sm font-semibold text-slate-600',
    title: 'text-2xl font-bold text-slate-900',
    track: 'mt-3 h-3 overflow-hidden rounded-full bg-slate-200',
    bar: 'h-full rounded-full bg-kavana-orange',
    big: 'text-slate-900',
    dim: 'text-slate-600',
    pending: 'text-amber-700',
    running: 'bg-emerald-100 text-emerald-700',
    stopped: 'bg-rose-100 text-rose-700',
    pause: 'bg-rose-600 text-white hover:bg-rose-700',
    resume: 'bg-emerald-600 text-white hover:bg-emerald-700',
    incidencia: 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-100',
  },
  kavana: {
    card: 'mb-3 rounded-2xl border-2 border-kavana-orange/40 bg-kavana-dark/70 px-4 py-2 shadow-inner',
    back: 'min-h-[44px] pr-3 text-sm font-bold text-slate-400 hover:text-kavana-orange',
    code: 'text-sm font-bold text-slate-300',
    title: 'text-2xl font-black text-white md:text-3xl',
    track: 'mt-3 h-3 overflow-hidden rounded-full bg-kavana-surface',
    bar: 'h-full rounded-full bg-kavana-orange',
    big: 'text-white',
    dim: 'text-slate-300',
    pending: 'text-amber-300',
    running: 'bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-500/40',
    stopped: 'bg-rose-500/20 text-rose-300 ring-1 ring-rose-500/40',
    pause: 'bg-rose-600 text-white hover:bg-rose-500',
    resume: 'bg-emerald-600 text-white hover:bg-emerald-500',
    incidencia: 'border border-kavana-orange/50 bg-kavana-surface text-kavana-orange hover:bg-kavana-steel/30',
  },
} as const;

function uds(n: number): string {
  return `${String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '.')} uds`;
}

/** Minutos que lleva la parada en curso; se refresca cada 30 s. */
function useStoppedMinutes(since: string | null): number {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!since) return;
    const id = setInterval(() => tick((n) => n + 1), 30000);
    return () => clearInterval(id);
  }, [since]);
  return minutesSince(since);
}

export function OrderSummary({ variant, order, productName, workstationName, operatorName, summary, busy, onBack, onPause, onResume, onIncidencia }: Props) {
  const s = styles[variant];
  const stoppedMinutes = useStoppedMinutes(summary.stoppedSince);
  const porEnviar = useHmiStore((st) => udsPorEnviar(st.cola, order.id));
  const meta = [orderLabel(order), workstationName, operatorName].filter(Boolean).join(' · ');
  const boton = 'min-h-[64px] flex-1 rounded-xl px-6 text-lg font-bold transition disabled:opacity-50 md:flex-none';
  return (
    <section data-tour-step="orden-resumen" className={s.card} aria-label="Resumen de la orden">
      <div className="flex flex-wrap items-center gap-x-2">
        <button type="button" data-tour-step="orden-volver" onClick={onBack} className={s.back}>
          ← Volver a la cola
        </button>
        <p className={s.code}>{meta}</p>
        <span className={`ml-auto rounded-full px-3 py-1.5 text-sm font-bold ${summary.stopped ? s.stopped : s.running}`}>
          {statusLabel(summary, stoppedMinutes)}
        </span>
      </div>

      <div className="mt-1 flex flex-col gap-4 md:flex-row md:items-center">
        <div className="min-w-0 flex-1">
          <h2 className={s.title}>{productName ?? 'Orden sin producto'}</h2>
          <div className={s.track} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={summary.pct}>
            <div className={s.bar} style={{ width: `${summary.pct}%` }} />
          </div>
          <p data-tour-step="orden-cifras" className={`mt-2 text-base ${s.dim}`}>
            <span className={`font-semibold ${s.big}`}>
              {uds(summary.produced)} de {uds(summary.planned)} · {summary.pct} %
            </span>
            {porEnviar > 0 && <span className={`font-semibold ${s.pending}`}> · {uds(porEnviar)} por enviar</span>}
            {` · faltan ${uds(summary.remaining)} · ${uds(summary.defects)} con defecto (${formatPercent(summary.defectRate)})`}
          </p>
        </div>
        <div className="flex gap-3">
          <button type="button" data-tour-step="orden-incidencia" onClick={onIncidencia} className={`${boton} ${s.incidencia}`}>
            Incidencia
          </button>
          <button
            type="button"
            data-tour-step="orden-pausa"
            disabled={busy}
            onClick={summary.stopped ? onResume : onPause}
            className={`${boton} ${summary.stopped ? s.resume : s.pause}`}
          >
            {summary.stopped ? 'Reanudar' : 'Pausar'}
          </button>
        </div>
      </div>
    </section>
  );
}
