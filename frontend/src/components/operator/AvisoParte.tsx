import { formatMiles } from '../../utils/parte-dudoso.js';
import { toHHMM } from '../../utils/quick-block.js';
import { Modal } from '../ui/Modal.js';

export interface ParteEnDuda {
  inicio: Date;
  fin: Date;
  buenas: number;
  defectos: number;
  motivos: string[];
}

interface Props {
  parte: ParteEnDuda | null;
  onRevisar: () => void;
  onRegistrar: () => void;
}

/**
 * Lo tecleado es raro: se enseña lo que se va a registrar y por qué extraña. Avisa, no
 * prohíbe. «Revisar» es el botón destacado, y cerrar la ventana hace lo mismo.
 */
export function AvisoParte({ parte, onRevisar, onRegistrar }: Props) {
  if (!parte) return null;
  return (
    <Modal isOpen onClose={onRevisar} title="Comprueba el parte" maxWidthClass="max-w-xl">
      <p className="text-2xl font-black text-white">
        Vas a registrar {formatMiles(parte.buenas)} buenas{parte.defectos > 0 && ` y ${formatMiles(parte.defectos)} con defecto`}.
      </p>
      <ul className="mt-3 space-y-2 text-lg text-amber-200">
        {parte.motivos.map((motivo) => (
          <li key={motivo}>{motivo}</li>
        ))}
      </ul>
      <p className="mt-3 text-base text-slate-300">
        De {toHHMM(parte.inicio)} a {toHHMM(parte.fin)}.
      </p>
      <div className="mt-6 flex flex-col gap-3 sm:flex-row">
        <button type="button" onClick={onRevisar} className="min-h-[64px] flex-1 rounded-xl bg-[#A84A1A] px-6 text-lg font-black text-white transition hover:bg-[#BC5B2F]">
          Revisar
        </button>
        <button type="button" onClick={onRegistrar} className="min-h-[64px] flex-1 rounded-xl bg-kavana-surface px-6 text-lg font-bold text-slate-100 ring-1 ring-kavana-steel/50 transition hover:bg-kavana-steel/30">
          Es correcto, registrar
        </button>
      </div>
    </Modal>
  );
}
