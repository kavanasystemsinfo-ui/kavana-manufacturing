import { useState } from 'react';
import { createPortal } from 'react-dom';
import { useHmiStore } from '../../store/hmi-store.js';
import { RESULTADO, gramos, leerPeso, pideParar, queHacer, ultimoBueno, type ControlHecho } from '../../utils/quality-check.js';
import { evaluarControl, pesoMinimo, type MedidasCalidad, type PlanCalidad, type Veredicto } from '../../utils/quality-rules.js';

interface Props {
  plan: PlanCalidad;
  nominal: number | null;
  checks: ControlHecho[];
  stopped: boolean;
  onClose: () => void;
  onPause: () => void;
}

const VISUALES = [
  { clave: 'sellado', titulo: 'Sellado', ayuda: 'Aprieta la bolsa: no pierde aire ni se abre' },
  { clave: 'fecha_lote', titulo: 'Fecha y lote', ayuda: 'Se leen bien y son los de esta orden' },
] as const;

const COLOR = {
  pass: 'bg-emerald-500/20 text-emerald-200 ring-emerald-500/40',
  conditional: 'bg-amber-500/20 text-amber-200 ring-amber-500/40',
  fail: 'bg-rose-500/20 text-rose-200 ring-rose-500/40',
} as const;

const boton = 'min-h-[56px] rounded-2xl px-5 text-lg font-bold transition disabled:opacity-40';

export function QualityCheckModal({ plan, nominal, checks, stopped, onClose, onPause }: Props) {
  const conPeso = plan.controles.includes('peso') && nominal !== null;
  const [pesos, setPesos] = useState<string[]>(() => Array(plan.muestras).fill(''));
  const [visual, setVisual] = useState<Pick<MedidasCalidad, 'sellado' | 'fecha_lote'>>({});
  const [guardado, setGuardado] = useState<{ veredicto: Veredicto; pasos: string[]; sinRed: boolean } | null>(null);
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState('');

  const leidos = pesos.map(leerPeso);
  const minimo = nominal !== null ? pesoMinimo(nominal) : 0;
  const pesados = leidos.filter((p): p is number => p !== null);
  const media = pesados.length > 0 ? Math.round((pesados.reduce((a, b) => a + b, 0) / pesados.length) * 10) / 10 : null;
  const visuales = VISUALES.filter((v) => plan.controles.includes(v.clave));
  const completo = (!conPeso || pesados.length === plan.muestras) && visuales.every((v) => visual[v.clave] !== undefined);

  const guardar = async () => {
    const medidas: MedidasCalidad = { ...visual, ...(conPeso ? { pesos: pesados } : {}) };
    const veredicto = evaluarControl(medidas, nominal);
    // Se mira antes de guardar: el control de ahora no cuenta como «último bueno».
    const pasos = queHacer(veredicto, plan, ultimoBueno(checks));
    setGuardando(true);
    setError('');
    try {
      await useHmiStore.getState().registerQualityCheck(medidas, veredicto.resultado);
      setGuardado({ veredicto, pasos, sinRed: !useHmiStore.getState().isOnline });
    } catch {
      setError('No se ha podido guardar el control en este dispositivo. Inténtalo otra vez.');
    } finally {
      setGuardando(false);
    }
  };

  // Fuera de la tarjeta: dentro, el diseño Clásico pinta los textos de oscuro sobre este fondo oscuro.
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-3 backdrop-blur-sm" role="dialog" aria-modal="true" aria-label="Control de calidad">
      <div className="max-h-full w-full max-w-2xl overflow-y-auto rounded-3xl border border-kavana-steel/40 bg-kavana-dark p-5 text-slate-100 shadow-2xl md:p-7">
        <h2 className="text-2xl font-black tracking-tight text-white md:text-3xl">Control de calidad</h2>

        {guardado ? (
          <>
            <p className={`mt-4 rounded-2xl px-5 py-4 text-2xl font-black ring-1 ${COLOR[guardado.veredicto.resultado]}`}>
              {RESULTADO[guardado.veredicto.resultado]}
              {guardado.veredicto.media !== null && <span className="ml-3 text-lg font-bold">media {gramos(guardado.veredicto.media)}</span>}
            </p>
            {guardado.pasos.length > 0 && (
              <ol className="mt-4 list-decimal space-y-2 pl-6 text-lg text-white">
                {guardado.pasos.map((p) => <li key={p}>{p}</li>)}
              </ol>
            )}
            {guardado.veredicto.resultado === 'fail' && (
              <p className="mt-4 text-base text-slate-300">
                {guardado.sinRed ? 'Sin conexión: el supervisor recibirá la incidencia cuando vuelva.' : 'El supervisor recibe una incidencia de calidad.'}
              </p>
            )}
            <div className="mt-6 flex flex-wrap gap-3">
              {pideParar(guardado.veredicto.fallos) && !stopped && (
                <button type="button" onClick={onPause} className={`${boton} flex-1 bg-rose-600 text-white hover:bg-rose-500`}>Pausar la línea</button>
              )}
              <button type="button" onClick={onClose} className={`${boton} flex-1 bg-kavana-surface text-white ring-1 ring-kavana-steel/50 hover:bg-slate-700`}>
                {guardado.pasos.length > 0 ? 'Entendido' : 'Cerrar'}
              </button>
            </div>
          </>
        ) : (
          <>
            {conPeso && (
              <fieldset className="mt-4">
                <legend className="text-lg font-bold text-white">Pesa {plan.muestras} bolsas seguidas</legend>
                <p className="text-base text-slate-300">Envase de {gramos(nominal!)}. Ninguna por debajo de {gramos(minimo)}. Sin contar la bolsa vacía.</p>
                <div className="mt-3 grid grid-cols-3 gap-2 sm:grid-cols-5">
                  {pesos.map((texto, i) => {
                    const p = leidos[i];
                    const mal = texto.trim() !== '' && (p === null || p < minimo);
                    return (
                      <input
                        key={i}
                        aria-label={`Peso de la bolsa ${i + 1} en gramos`}
                        aria-invalid={mal}
                        inputMode="decimal"
                        autoComplete="off"
                        placeholder={`${i + 1}`}
                        value={texto}
                        onChange={(e) => setPesos((v) => v.map((x, k) => (k === i ? e.target.value : x)))}
                        className={`h-16 w-full rounded-2xl border-2 bg-kavana-surface text-center text-2xl font-bold outline-none placeholder:text-slate-500 focus:border-kavana-orange ${mal ? 'border-rose-500 text-rose-300' : 'border-kavana-steel/40 text-white'}`}
                      />
                    );
                  })}
                </div>
                <p className="mt-2 min-h-6 text-base text-slate-300">{media !== null && `Media: ${gramos(media)}`}</p>
              </fieldset>
            )}
            {visuales.map((v) => (
              <div key={v.clave} role="group" aria-label={v.titulo} className="mt-3 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="text-lg font-bold text-white">{v.titulo}</p>
                  <p className="text-base text-slate-300">{v.ayuda}</p>
                </div>
                <div className="flex gap-2">
                  {([true, false] as const).map((bien) => {
                    const elegido = visual[v.clave] === bien;
                    const color = bien ? 'bg-emerald-600 text-white' : 'bg-rose-600 text-white';
                    return (
                      <button
                        key={String(bien)}
                        type="button"
                        aria-pressed={elegido}
                        onClick={() => setVisual((m) => ({ ...m, [v.clave]: bien }))}
                        className={`${boton} min-w-24 ${elegido ? color : 'bg-kavana-surface text-slate-200 ring-1 ring-kavana-steel/50 hover:bg-slate-700'}`}
                      >
                        {bien ? 'Bien' : 'Mal'}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
            {error && <p className="mt-4 rounded-xl bg-rose-500/20 p-3 text-rose-200 ring-1 ring-rose-500/30">{error}</p>}
            <div className="mt-6 flex flex-wrap gap-3">
              <button type="button" onClick={onClose} disabled={guardando} className={`${boton} bg-kavana-surface text-white ring-1 ring-kavana-steel/50 hover:bg-slate-700`}>Cancelar</button>
              <button type="button" onClick={() => void guardar()} disabled={!completo || guardando} className={`${boton} flex-1 bg-kavana-orange text-kavana-dark hover:bg-kavana-orange-light`}>
                Guardar control
              </button>
            </div>
          </>
        )}
      </div>
    </div>,
    document.body,
  );
}
