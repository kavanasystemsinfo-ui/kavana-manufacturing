import { DemoWakeNotice } from './DemoWakeNotice.js';
import { copiaCaducadaAlAbrir } from '../utils/demo-copia.js';

export const DEMO_ROLES = [
  { key: 'operario', label: 'Operario', description: 'Registra producción en la tablet del puesto' },
  { key: 'supervisor', label: 'Supervisor', description: 'Ve la planta entera, paradas y OEE' },
  { key: 'administrador', label: 'Administrador', description: 'Configura puestos, usuarios y catálogos' },
] as const;

export type DemoRoleKey = typeof DEMO_ROLES[number]['key'];

interface Props {
  isClassic: boolean;
  /** Rol con el que se está entrando, o null. */
  entrando: string | null;
  error?: string | null;
  onEntrar: (rol: DemoRoleKey) => void;
}

/** Entrada a la demo sin registro: un botón por papel, con su espera y su error a la vista. */
export function AccesoDemo({ isClassic, entrando, error, onEntrar }: Props) {
  return (
    <section className="mb-6" aria-labelledby="titulo-demo">
      <h2 id="titulo-demo" className={`text-base font-semibold ${isClassic ? 'text-gray-900' : 'text-white'}`}>
        Prueba la demo
      </h2>
      <p className={`mb-3 text-sm ${isClassic ? 'text-gray-600' : 'text-gray-400'}`}>
        Sin registro. Elige con qué papel quieres entrar: tendrás una copia de la planta solo para ti, que se borra sola a las 2 horas.
      </p>
      {copiaCaducadaAlAbrir() && (
        <p role="status" className={`mb-3 rounded-md border px-4 py-3 text-sm ${isClassic ? 'border-blue-200 bg-blue-50 text-blue-900' : 'border-slate-600 bg-slate-800 text-slate-100'}`}>
          Tu copia anterior ha caducado y se ha borrado. Al entrar tendrás una nueva.
        </p>
      )}
      <div className="space-y-2" role="group" aria-label="Roles de demo">
        {DEMO_ROLES.map(({ key, label, description }) => (
          <button
            key={key}
            type="button"
            disabled={entrando !== null}
            aria-busy={entrando === key}
            onClick={() => onEntrar(key)}
            className={`flex min-h-[64px] w-full items-center justify-between gap-3 rounded-lg border px-4 py-3 text-left transition disabled:cursor-not-allowed disabled:opacity-60 ${
              isClassic
                ? 'border-gray-300 bg-white hover:border-kavana-orange hover:bg-orange-50'
                : 'border-gray-600 bg-gray-900/40 hover:border-kavana-orange hover:bg-gray-900'
            }`}
          >
            <span>
              <span className={`block text-base font-bold ${isClassic ? 'text-gray-900' : 'text-white'}`}>{label}</span>
              <span className={`block text-sm ${isClassic ? 'text-gray-600' : 'text-gray-300'}`}>{description}</span>
            </span>
            {entrando === key ? (
              <span className="h-5 w-5 shrink-0 animate-spin rounded-full border-2 border-kavana-orange border-t-transparent" aria-hidden="true" />
            ) : (
              <svg className="h-5 w-5 shrink-0 text-kavana-orange" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
              </svg>
            )}
          </button>
        ))}
      </div>
      <div className="mt-3" aria-live="polite">
        {error ? (
          <p role="alert" className={`rounded-md border px-4 py-3 text-sm ${isClassic ? 'border-red-200 bg-red-50 text-red-700' : 'border-red-500/50 bg-red-900/50 text-red-200'}`}>
            {error}
          </p>
        ) : entrando && <DemoWakeNotice isClassic={isClassic} />}
      </div>
    </section>
  );
}
