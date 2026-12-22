import { useEffect, useState } from 'react';
import { KpiCardsRow } from './KpiCardsRow.js';
import { ProductionChart } from './ProductionChart.js';
import { DowntimePareto } from './DowntimePareto.js';
import type { SupervisorPanelState } from '../hooks/useSupervisorPanel.js';
import { rendimientoDeJornada } from '../utils/resumen-kpi.js';
import { jornadaFabril } from '../utils/planta-calendario.js';
import { avisosDelResumen } from '../utils/avisos-resumen.js';
import { estadoPlanta, contarIncidencias } from '../utils/estado-planta.js';
import { usePlantOee } from '../hooks/usePlantOee.js';
import { EstadoPlanta } from './EstadoPlanta.js';
import { formatNumber } from '../utils/formatNumber.js';
import { fetchOeeDaily, fetchProductionDaily, type OeeDia, type ProductionDailyPoint } from '../api/analytics.js';

const COLOR_NIVEL = {
  verde: { texto: 'text-green-700', barra: 'bg-green-500' },
  ambar: { texto: 'text-amber-700', barra: 'bg-amber-500' },
  rojo: { texto: 'text-red-700', barra: 'bg-red-500' },
} as const;

interface Props {
  /** El estado del panel: el Resumen no abre el suyo, para no duplicar cargas ni parar el refresco al salir. */
  panel: SupervisorPanelState;
}

export function ResumenTab({ panel }: Props) {
  const {
    workstationStatus, incidencias, incidenciasLoading, incidenciasError,
    criticalStock, criticalStockLoading, criticalStockError, setActiveTab,
  } = panel;

  const avisos = avisosDelResumen({ puestos: workstationStatus, incidencias, stock: criticalStock });
  const comprobando = incidenciasLoading || criticalStockLoading;
  const sinComprobar = [incidenciasError && 'las incidencias', criticalStockError && 'el stock'].filter(Boolean).join(' ni ');

  // Lo producido en la jornada frente a lo que tocaba a esta hora. Sale de la misma
  // serie que la gráfica diaria, así que las dos tarjetas dicen lo mismo.
  const today = new Date();
  const [produccion, setProduccion] = useState<ProductionDailyPoint[]>([]);
  useEffect(() => {
    let cancelado = false;
    fetchProductionDaily(1)
      .then((puntos) => { if (!cancelado) setProduccion(puntos); })
      .catch(() => { if (!cancelado) setProduccion([]); });
    return () => { cancelado = true; };
  }, []);
  const rendimiento = rendimientoDeJornada(produccion, jornadaFabril(today));
  const plantOee = usePlantOee();
  const estado = estadoPlanta({
    oee: plantOee,
    cumplimiento: rendimiento.cumplimiento,
    bloqueantes: contarIncidencias(incidencias).bloqueantes,
  });

  // Tendencia de OEE de los últimos 7 días, calculada por el backend.
  const [oeeSerie, setOeeSerie] = useState<OeeDia[]>([]);
  const [oeeCargando, setOeeCargando] = useState(true);
  const [oeeError, setOeeError] = useState<string | null>(null);

  useEffect(() => {
    let cancelado = false;
    fetchOeeDaily(7)
      .then((serie) => { if (!cancelado) { setOeeSerie(serie); setOeeError(null); } })
      .catch(() => { if (!cancelado) setOeeError('No se pudo cargar la tendencia de OEE'); })
      .finally(() => { if (!cancelado) setOeeCargando(false); });
    return () => { cancelado = true; };
  }, []);

  const oeePromedio = oeeSerie.length > 0
    ? oeeSerie.reduce((sum, d) => sum + d.oee, 0) / oeeSerie.length
    : null;

  return (
    <div className="space-y-6">
      {/* Cómo va la planta, en una frase */}
      <EstadoPlanta estado={estado} />

      <div className="grid gap-6 lg:grid-cols-2">
        <section
          data-tour-step="resumen-avisos"
          aria-labelledby="titulo-avisos"
          className="min-w-0 rounded-lg border border-slate-200 bg-white p-4 shadow-sm"
        >
          <h3 id="titulo-avisos" className="mb-3 text-lg font-semibold text-slate-900">Qué necesita atención</h3>
          <ul className="space-y-3">
            {avisos.map((aviso) => (
              <li
                key={aviso.id}
                className={`flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3 ${
                  aviso.nivel === 'rojo' ? 'border-red-200 bg-red-50' : 'border-amber-200 bg-amber-50'
                }`}
              >
                <div className="min-w-0 flex-1 basis-48">
                  <p className={`font-semibold ${aviso.nivel === 'rojo' ? 'text-red-800' : 'text-amber-800'}`}>{aviso.titulo}</p>
                  <p className="break-words text-sm text-slate-700">{aviso.detalle}</p>
                </div>
                {aviso.ir && (
                  <button
                    type="button"
                    onClick={() => setActiveTab(aviso.ir!.pestana)}
                    className="min-h-[44px] rounded-md border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-700 hover:bg-slate-100"
                  >
                    {aviso.ir.texto}
                  </button>
                )}
              </li>
            ))}
          </ul>
          {sinComprobar ? (
            <p className="mt-3 text-sm text-red-700">No se han podido comprobar {sinComprobar}.</p>
          ) : avisos.length === 0 && (
            <p className="text-sm text-slate-600">
              {comprobando ? 'Comprobando…' : 'Nada pendiente: ningún puesto detenido, sin incidencias abiertas y materiales por encima del mínimo.'}
            </p>
          )}
        </section>

        {/* Lo producido hoy frente a lo que tocaba */}
        <div className="min-w-0">
          <div data-tour-step="resumen-rendimiento-dia" className="h-full rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-3">
              <h3 className="text-lg font-semibold text-slate-900">
                Rendimiento del Día
              </h3>
              <div className="text-sm text-slate-500">
                {today.toLocaleDateString('es-ES', { weekday: 'long', year: 'numeric', month: 'short', day: 'numeric' })}
              </div>
            </div>
            
            <div className="space-y-4">
              {/* Target vs Actual */}
              <div className="flex items-baseline gap-3">
                <div className="flex-1">
                  <p className="text-sm font-medium text-slate-700">Objetivo a esta hora</p>
                  <p className="text-2xl font-bold text-slate-900">{formatNumber(rendimiento.objetivo)} unidades</p>
                </div>
                <div className="flex-1">
                  <p className="text-sm font-medium text-slate-700">Producción real</p>
                  <p className={`text-2xl font-bold ${COLOR_NIVEL[rendimiento.nivel].texto}`}>
                    {formatNumber(rendimiento.real)} unidades
                  </p>
                </div>
              </div>
              
              <div className="h-2 w-full bg-slate-200/50 rounded-full relative mt-2">
                <div 
                  className={`h-full ${COLOR_NIVEL[rendimiento.nivel].barra} rounded-full transition-all`}
                  style={{ width: `${rendimiento.progresoPct}%` }}
                />
              </div>
              
              <div className="flex justify-between text-xs mt-1 text-slate-500">
                <span>0%</span>
                <span>100%</span>
                {rendimiento.cumplimiento !== null && (
                  <span className="text-slate-600">
                    {rendimiento.cumplimiento}% cumplimiento
                  </span>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>

      <KpiCardsRow panel={panel} plantOee={plantOee} />

      <h3 className="text-lg font-semibold text-slate-900">Tendencias</h3>
      <div className="grid gap-6 md:grid-cols-2 xl:grid-cols-3">
        <div data-tour-step="resumen-produccion" className="min-w-0">
          <ProductionChart />
        </div>
        <div data-tour-step="resumen-paradas" className="min-w-0">
          <DowntimePareto />
        </div>
        {/* OEE de la última semana */}
        <div className="min-w-0 md:col-span-2 xl:col-span-1">
          <div data-tour-step="resumen-tendencia" className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-3">
              <h3 className="text-lg font-semibold text-slate-900">
                Eficiencia de la planta (OEE), última semana
              </h3>
              <div className="text-sm text-slate-500">
                {oeePromedio !== null
                  ? `Promedio: ${oeePromedio.toLocaleString('es-ES', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} %`
                  : oeeCargando ? 'Cargando…' : 'Sin datos'}
              </div>
            </div>

            {oeeSerie.length === 0 ? (
              <div className="h-32 flex items-center justify-center text-sm text-slate-500 text-center px-4">
                {oeeCargando
                  ? 'Cargando tendencia…'
                  : (oeeError ?? 'Sin partes de producción en los últimos 7 días')}
              </div>
            ) : (
              <>
                <div className="flex gap-2">
                  <div className="flex flex-col justify-between items-end h-32 text-xs text-slate-500">
                    <span>100%</span>
                    <span>75%</span>
                    <span>50%</span>
                    <span>25%</span>
                    <span>0%</span>
                  </div>
                  <div className="relative flex-1 h-32">
                    {[0, 25, 50, 75].map((pct) => (
                      <div
                        key={pct}
                        className="absolute left-0 right-0 border-b border-slate-200/50"
                        style={{ top: `${pct}%` }}
                      />
                    ))}
                    {/* Objetivo de OEE: 85 % (y = 100 - valor) */}
                    <div className="absolute left-0 right-0 h-0.5 bg-green-500/50" style={{ top: '15%' }} />
                    <svg
                      viewBox="0 0 100 100"
                      preserveAspectRatio="none"
                      className="absolute inset-0 w-full h-full"
                    >
                      {oeeSerie.length > 1 && (
                        <polyline
                          points={oeeSerie
                            .map((p, i) => `${(i / (oeeSerie.length - 1)) * 100},${100 - p.oee}`)
                            .join(' ')}
                          fill="none"
                          stroke="#6366f1"
                          strokeWidth="2"
                          vectorEffect="non-scaling-stroke"
                        />
                      )}
                      {oeeSerie.map((p, i) => (
                        <circle
                          key={p.date}
                          cx={oeeSerie.length > 1 ? (i / (oeeSerie.length - 1)) * 100 : 50}
                          cy={100 - p.oee}
                          r="1.5"
                          fill="#6366f1"
                        />
                      ))}
                    </svg>
                  </div>
                </div>

                <div className="flex justify-between text-xs mt-1 text-slate-500 pl-10">
                  {oeeSerie.map((p) => (
                    <span key={p.date}>
                      {new Date(`${p.date}T00:00:00`).toLocaleDateString('es-ES', {
                        weekday: 'short',
                        day: 'numeric',
                      })}
                    </span>
                  ))}
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
