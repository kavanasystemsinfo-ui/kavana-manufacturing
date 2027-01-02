import { useState } from 'react';
import type { ActivityBlock, CorrectBlockData, Order } from '../../api/supervisor.js';
import {
  MOTIVOS_DEL_CAMBIO,
  cambiosDelFormulario,
  comoQuedaLaOrden,
  diaCorto,
  formularioDe,
  horaCorta,
  type FormularioParte,
} from '../../utils/correccion-parte.js';
import { ORDER_STATUS_LABELS } from '../../utils/order-filters.js';
import { humanizeReason } from '../../utils/order-summary.js';
import { formatMiles } from '../../utils/parte-dudoso.js';
import { Modal } from '../ui/Modal.js';

interface Props {
  parte: ActivityBlock;
  modo: 'corregir' | 'anular';
  orden: Order;
  onClose: () => void;
  /** Devuelve el motivo si no se ha podido guardar. */
  onGuardar: (motivo: string, cambios: Omit<CorrectBlockData, 'version' | 'reason'> | null) => Promise<string | null>;
}

const OTRO = 'Otro';
const campo = 'mt-1 min-h-[48px] w-full rounded-lg border-2 border-kavana-steel/30 bg-kavana-dark px-3 py-2 text-base text-white focus:border-kavana-orange focus:outline-none';
const etiqueta = 'block text-sm font-bold text-slate-300';

/** Corregir o anular un parte: qué pone ahora, qué va a poner, cómo queda la orden y por qué se cambia. */
export function CambiarParteModal({ parte, modo, orden, onClose, onGuardar }: Props) {
  const [form, setForm] = useState<FormularioParte>(() => formularioDe(parte));
  const [motivo, setMotivo] = useState<string | null>(null);
  const [otro, setOtro] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [guardando, setGuardando] = useState(false);

  const anular = modo === 'anular';
  const produccion = parte.type === 'produccion';
  const queda = comoQuedaLaOrden(orden, parte, anular ? null : { buenas: Number(form.buenas) || 0, defectos: Number(form.defectos) || 0 });
  const cambiar = (clave: keyof FormularioParte) => (e: React.ChangeEvent<HTMLInputElement>) => {
    setForm({ ...form, [clave]: e.target.value });
    setError(null);
  };

  const guardar = async (e: React.FormEvent) => {
    e.preventDefault();
    const texto = motivo === OTRO ? otro.trim() : motivo;
    const resultado = anular ? { cambios: null } : cambiosDelFormulario(parte, form);
    if ('error' in resultado) return setError(resultado.error);
    if (!texto) return setError(motivo === OTRO ? 'Escribe el motivo.' : 'Elige el motivo del cambio.');
    setGuardando(true);
    setError(null);
    const problema = await onGuardar(texto, resultado.cambios);
    setGuardando(false);
    if (problema) setError(problema);
    else onClose();
  };

  return (
    <Modal isOpen onClose={onClose} title={anular ? 'Anular el parte' : 'Corregir el parte'} maxWidthClass="max-w-xl">
      <form onSubmit={(e) => void guardar(e)} noValidate>
        <p className="text-base text-slate-200">
          Ahora pone:{' '}
          <strong className="text-white">
            {produccion
              ? `${formatMiles(Number(parte.produced_quantity ?? 0))} buenas y ${formatMiles(Number(parte.defect_quantity ?? 0))} con defecto`
              : `parada, ${humanizeReason(parte.downtime_reason) ?? 'sin motivo'}`}
          </strong>
          , {parte.operator_name}, {diaCorto(parte.start_time)} de {horaCorta(parte.start_time)} a {horaCorta(parte.end_time)}.
        </p>

        {!anular && (
          <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
            {produccion && (
              <>
                <label className={etiqueta}>
                  Buenas
                  <input type="number" inputMode="decimal" min="0" step="any" value={form.buenas} onChange={cambiar('buenas')} className={campo} />
                </label>
                <label className={etiqueta}>
                  Con defecto
                  <input type="number" inputMode="decimal" min="0" step="any" value={form.defectos} onChange={cambiar('defectos')} className={campo} />
                </label>
              </>
            )}
            <label className={etiqueta}>
              Inicio
              <input type="datetime-local" value={form.inicio} onChange={cambiar('inicio')} className={campo} />
            </label>
            <label className={etiqueta}>
              Fin
              <input type="datetime-local" value={form.fin} onChange={cambiar('fin')} className={campo} />
            </label>
          </div>
        )}

        <p data-testid="como-queda" className="mt-4 rounded-lg bg-kavana-surface px-3 py-2 text-base text-slate-200">
          {parte.counts_output ? (
            <>
              La orden queda en <strong className="text-white">{formatMiles(queda.buenas)} de {formatMiles(orden.quantity)}</strong> buenas y {formatMiles(queda.defectos)} con defecto
              {queda.status === orden.status
                ? `, ${ORDER_STATUS_LABELS[queda.status].toLowerCase()} como ahora.`
                : `, y pasa de ${ORDER_STATUS_LABELS[orden.status].toLowerCase()} a ${ORDER_STATUS_LABELS[queda.status].toLowerCase()}.`}
            </>
          ) : (
            'Este puesto no suma en la orden: su avance no cambia.'
          )}
        </p>

        <fieldset className="mt-4">
          <legend className={etiqueta}>¿Por qué?</legend>
          <div className="mt-2 flex flex-wrap gap-2">
            {[...MOTIVOS_DEL_CAMBIO, OTRO].map((m) => (
              <button
                key={m}
                type="button"
                aria-pressed={motivo === m}
                onClick={() => { setMotivo(m); setError(null); }}
                className={`min-h-[44px] rounded-lg px-3 py-2 text-sm font-bold ring-1 transition ${motivo === m ? 'bg-kavana-orange text-white ring-kavana-orange' : 'bg-kavana-surface text-slate-200 ring-kavana-steel/40 hover:bg-kavana-steel/30'}`}
              >
                {m}
              </button>
            ))}
          </div>
          {motivo === OTRO && (
            <input type="text" aria-label="Motivo" placeholder="Escribe el motivo" maxLength={300} value={otro} onChange={(e) => { setOtro(e.target.value); setError(null); }} className={campo} />
          )}
        </fieldset>

        {error && <p role="alert" className="mt-4 rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-200">{error}</p>}

        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <button type="button" onClick={onClose} className="min-h-[48px] rounded-lg bg-kavana-steel/20 px-5 text-base font-bold text-slate-200 hover:bg-kavana-steel/40">
            Cancelar
          </button>
          <button
            type="submit"
            disabled={guardando}
            className={`min-h-[48px] rounded-lg px-5 text-base font-bold text-white disabled:opacity-50 ${anular ? 'bg-rose-700 hover:bg-rose-600' : 'bg-kavana-orange hover:bg-kavana-orange-light'}`}
          >
            {guardando ? 'Guardando...' : anular ? 'Anular el parte' : 'Guardar la corrección'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
