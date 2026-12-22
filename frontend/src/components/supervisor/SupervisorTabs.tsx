import type { SupervisorTab } from '../../hooks/useSupervisorPanel.js';
import { SECCIONES_SUPERVISOR } from '../../utils/supervisor-secciones.js';

interface Props {
  activa: SupervisorTab;
  onCambiar: (pestana: SupervisorTab) => void;
  /** Incidencias sin resolver: el aviso solo sale si hay alguna. */
  incidenciasAbiertas: number;
  isClassic?: boolean;
}

/**
 * Pestañas del supervisor por secciones. En móvil son una rejilla de dos columnas
 * con las seis a la vista: antes había que arrastrar una tira para descubrirlas.
 */
export function SupervisorTabs({ activa, onCambiar, incidenciasAbiertas, isClassic }: Props) {
  return (
    <nav
      data-tour-step="tabs"
      aria-label="Secciones del panel"
      className={`mb-6 grid grid-cols-2 gap-1.5 rounded-lg border p-1.5 sm:grid-cols-3 lg:flex lg:gap-0 lg:p-2 ${
        isClassic ? 'border-slate-200 bg-white shadow-sm' : 'border-kavana-steel/30 bg-kavana-surface/60'
      }`}
    >
      {SECCIONES_SUPERVISOR.map((seccion, i) => (
        <div
          key={seccion.titulo}
          role="group"
          aria-label={seccion.titulo}
          style={{ flexGrow: seccion.pestanas.length }}
          className={`contents lg:block ${
            i > 0 ? `lg:ml-2 lg:border-l lg:pl-2 ${isClassic ? 'lg:border-slate-200' : 'lg:border-kavana-steel/30'}` : ''
          }`}
        >
          <p className={`mb-1 hidden px-2 text-xs font-semibold lg:block ${isClassic ? 'text-slate-500' : 'text-slate-400'}`}>
            {seccion.titulo}
          </p>
          <div className="contents lg:flex lg:gap-1">
            {seccion.pestanas.map(({ clave, texto, ancla }) => {
              const esActiva = activa === clave;
              const aviso = clave === 'incidencias' && incidenciasAbiertas > 0;
              return (
                <button
                  key={clave}
                  type="button"
                  data-tour-step={ancla}
                  aria-current={esActiva ? 'page' : undefined}
                  onClick={() => onCambiar(clave)}
                  className={`flex min-h-[56px] flex-1 items-center justify-center gap-2 rounded-md px-3 py-2 text-sm font-bold transition lg:whitespace-nowrap ${
                    esActiva
                      ? 'bg-kavana-orange text-white shadow'
                      : isClassic
                        ? 'bg-slate-50 text-slate-600 hover:bg-slate-100 lg:bg-transparent'
                        : 'bg-kavana-dark/50 text-slate-300 hover:text-white lg:bg-transparent lg:hover:bg-kavana-steel/20'
                  }`}
                >
                  {texto}
                  {aviso && (
                    <span className="rounded-full bg-red-700 px-2 py-0.5 text-xs font-bold text-white">
                      {incidenciasAbiertas}
                      <span className="sr-only"> sin resolver</span>
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      ))}
    </nav>
  );
}
