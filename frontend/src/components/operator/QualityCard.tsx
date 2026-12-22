import { useEffect, useState } from 'react';
import type { StationQualityState } from '../../hooks/useStationQuality.js';
import { RESULTADO, gramos, hora, proximoControl, ultimoControl } from '../../utils/quality-check.js';
import { evaluarControl, type PlanCalidad } from '../../utils/quality-rules.js';
import { QualityCheckModal } from './QualityCheckModal.js';

type Variant = 'classic' | 'kavana';

interface Props {
  variant: Variant;
  quality: StationQualityState | null;
  /** La línea está parada: el control espera a que arranque. */
  stopped: boolean;
  onPause: () => void;
}

const styles = {
  classic: {
    card: 'rounded-lg border bg-white p-4 shadow-sm',
    quieta: 'border-slate-200',
    toca: 'border-amber-500 ring-1 ring-amber-500',
    title: 'text-sm font-semibold text-slate-900',
    big: 'text-base font-semibold text-slate-900',
    dim: 'text-sm text-slate-600',
    hacer: 'bg-kavana-orange text-kavana-dark hover:bg-kavana-orange-light',
    antes: 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-100',
    pass: 'text-emerald-700',
    conditional: 'text-amber-700',
    fail: 'text-rose-700',
  },
  kavana: {
    card: 'rounded-2xl border-2 bg-kavana-dark/70 px-4 py-3 shadow-inner',
    quieta: 'border-kavana-orange/40',
    toca: 'border-amber-400',
    title: 'text-lg font-bold text-white',
    big: 'text-base font-bold text-white',
    dim: 'text-sm text-slate-300',
    hacer: 'bg-kavana-orange text-kavana-dark hover:bg-kavana-orange-light',
    antes: 'border border-kavana-steel/50 bg-kavana-surface text-slate-100 hover:bg-kavana-steel/30',
    pass: 'text-emerald-300',
    conditional: 'text-amber-300',
    fail: 'text-rose-300',
  },
} as const;

/** El control de calidad que pide el puesto: avisa cuando toca y enseña el último. Sin plan, no se pinta. */
export function QualityCard({ variant, quality, stopped, onPause }: Props) {
  const [abierto, setAbierto] = useState(false);
  const [, refrescar] = useState(0);
  // El aviso depende de la hora: se revisa cada 30 s.
  useEffect(() => {
    const id = setInterval(() => refrescar((n) => n + 1), 30000);
    return () => clearInterval(id);
  }, []);

  if (!quality?.plan) return null;
  const s = styles[variant];
  const plan: PlanCalidad = quality.plan;
  const proximo = proximoControl(plan, quality.checks, new Date());
  const ultimo = ultimoControl(quality.checks);
  const media = ultimo?.measurements ? evaluarControl(ultimo.measurements, quality.nominal_g).media : null;
  // Con la línea parada no hay bolsas nuevas que mirar, salvo que haya que repetir uno malo.
  const espera = stopped && ultimo?.result !== 'fail';
  const toca = proximo.toca && !espera;

  const texto = () => {
    if (espera && proximo.toca) return 'Haz el control al reanudar';
    if (proximo.motivo === 'arranque') return 'Toca el control de arranque';
    if (proximo.toca && proximo.motivo === 'repetir') return 'Repite el control';
    if (proximo.toca) return `Toca desde las ${hora(proximo.hora!)}`;
    return `Próximo a las ${hora(proximo.hora!)}`;
  };

  return (
    <section data-tour-step="orden-calidad" aria-label="Control de calidad" className={`${s.card} ${toca ? s.toca : s.quieta}`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className={s.title}>Control de calidad</h2>
          <p className={s.big}>{texto()}</p>
        </div>
        <button
          type="button"
          onClick={() => setAbierto(true)}
          className={`min-h-[52px] rounded-xl px-5 text-base font-bold transition ${toca ? s.hacer : s.antes}`}
        >
          {toca ? 'Hacer control' : 'Hacer ahora'}
        </button>
      </div>
      {ultimo && (
        <p className={`mt-1 ${s.dim}`}>
          Último, {hora(ultimo.checked_at)}: <strong className={s[ultimo.result]}>{RESULTADO[ultimo.result]}</strong>
          {media !== null && ` · media ${gramos(media)}`}
        </p>
      )}
      {abierto && (
        <QualityCheckModal
          plan={plan}
          nominal={quality.nominal_g}
          checks={quality.checks}
          stopped={stopped}
          onClose={() => setAbierto(false)}
          onPause={() => {
            setAbierto(false);
            onPause();
          }}
        />
      )}
    </section>
  );
}
