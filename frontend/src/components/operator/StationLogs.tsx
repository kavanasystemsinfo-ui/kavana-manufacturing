import { describeBlock, formatMinutes, type OrderSummaryData } from '../../utils/order-summary.js';

type Variant = 'classic' | 'kavana';

const styles = {
  classic: {
    card: 'rounded-lg border border-slate-200 bg-white p-4 shadow-sm',
    title: 'text-sm font-semibold text-slate-900',
    row: 'border-t border-slate-100 py-2.5 text-base text-slate-700',
    foot: 'border-t border-slate-200 pt-3 text-sm font-medium text-slate-600',
    empty: 'py-3 text-sm text-slate-500',
  },
  kavana: {
    card: 'rounded-2xl border-2 border-kavana-orange/40 bg-kavana-dark/70 px-4 py-3 shadow-inner',
    title: 'text-lg font-bold text-white',
    row: 'border-t border-kavana-steel/30 py-2.5 text-base text-slate-200',
    foot: 'border-t border-kavana-steel/30 pt-3 text-sm font-medium text-slate-300',
    empty: 'py-3 text-sm text-slate-400',
  },
} as const;

/** Lo último que ha apuntado este puesto en la orden, con sus paradas. No incluye los demás puestos de la línea. */
export function StationLogs({ variant, summary }: { variant: Variant; summary: OrderSummaryData }) {
  const s = styles[variant];
  return (
    <section data-tour-step="orden-ultimos" className={s.card} aria-label="Últimos partes de tu puesto">
      <h2 className={`mb-2 ${s.title}`}>Últimos partes de tu puesto</h2>
      {summary.recent.length === 0 ? (
        <p className={s.empty}>Tu puesto todavía no ha registrado nada en esta orden.</p>
      ) : (
        <ul>
          {summary.recent.map((log) => (
            <li key={log.id} className={s.row}>
              {describeBlock(log)}
            </li>
          ))}
        </ul>
      )}
      <p className={s.foot}>
        {summary.stopsCount === 0
          ? 'Sin paradas en esta orden'
          : `${summary.stopsCount} ${summary.stopsCount === 1 ? 'parada' : 'paradas'} · ${formatMinutes(summary.stopMinutes)} en total`}
      </p>
    </section>
  );
}
