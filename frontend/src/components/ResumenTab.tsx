import { useEffect, useState } from 'react';
import { KpiCardsRow } from './KpiCardsRow.js';
import { ProductionChart } from './ProductionChart.js';
import { DowntimePareto } from './DowntimePareto.js';
import { useSupervisorPanel } from '../hooks/useSupervisorPanel.js';
import { rendimientoDeJornada } from '../utils/resumen-kpi.js';
import { jornadaFabril } from '../utils/planta-calendario.js';
import { conteosDeOrdenes } from '../utils/resumen-conteos.js';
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

export function ResumenTab() {
  const { 
    orders, 
    statusCounts,
    workstationStatus, 
    incidencias, 
    criticalStock, 
    criticalStockLoading, 
    criticalStockError,
    activeTab,
    setActiveTab,
  } = useSupervisorPanel();
  const [showAllAlerts, setShowAllAlerts] = useState(false);
  
  // Calculate some summary stats for the resumen tab
  const conteos = conteosDeOrdenes(statusCounts, orders);
  const activeWo = conteos.enProceso;
  const completedWo = conteos.completadas;
  const pendingWo = conteos.pendientes;
  const cancelledWo = conteos.canceladas;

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

      {/* KPI Cards Row */}
      <KpiCardsRow />
      
      {/* Main content grid */}
      <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
        {/* Production Chart */}
        <div data-tour-step="resumen-produccion" className="col-span-1 md:col-span-1 lg:col-span-1">
          <ProductionChart />
        </div>
        
        {/* Downtime Pareto */}
        <div data-tour-step="resumen-paradas" className="col-span-1 md:col-span-1 lg:col-span-1">
          <DowntimePareto />
        </div>
        
        {/* Today's Performance */}
        <div className="col-span-1 md:col-span-1 lg:col-span-1">
          <div data-tour-step="resumen-rendimiento-dia" className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <div className="flex justify-between items-start mb-3">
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
            
            {/* Orders by status */}
            <div className="mt-4">
              <p className="text-sm font-medium text-slate-700 mb-1">Órdenes por estado</p>
              <div className="grid grid-cols-2 gap-2 text-sm">
                <div className="flex items-center gap-2 p-2 rounded-lg bg-slate-50">
                  <div className="w-2 h-2 bg-green-500 rounded" />
                  <span>Completadas: {completedWo}</span>
                </div>
                <div className="flex items-center gap-2 p-2 rounded-lg bg-slate-50">
                  <div className="w-2 h-2 bg-amber-500 rounded" />
                  <span>En proceso: {activeWo}</span>
                </div>
                <div className="flex items-center gap-2 p-2 rounded-lg bg-slate-50">
                  <div className="w-2 h-2 bg-blue-500 rounded" />
                  <span>Pendientes: {pendingWo}</span>
                </div>
                <div className="flex items-center gap-2 p-2 rounded-lg bg-slate-50">
                  <div className="w-2 h-2 bg-red-500 rounded" />
                  <span>Canceladas: {cancelledWo}</span>
                </div>
              </div>
            </div>
          </div>
        </div>
        
        {/* OEE Trend Mini */}
        <div className="col-span-1 md:col-span-2 lg:col-span-1">
          <div data-tour-step="resumen-tendencia" className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <div className="flex justify-between items-start mb-3">
              <h3 className="text-lg font-semibold text-slate-900">
                Eficiencia de la planta (OEE), última semana
              </h3>
              <div className="text-sm text-slate-500">
                {oeePromedio !== null
                  ? `Promedio: ${oeePromedio.toFixed(1)}%`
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
        
        {/* Alertas y Notificaciones */}
        <div className="col-span-1 md:col-span-2 lg:col-span-1">
          <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <div className="flex justify-between items-start mb-4">
              <h3 className="text-lg font-semibold text-slate-900">
                Alertas y Notificaciones
              </h3>
              <button 
                className="text-sm text-orange-800 hover:text-orange-900"
                onClick={() => setShowAllAlerts(true)}
              >
                Ver todas
              </button>
            </div>
            
            {/* Alertas críticas */}
            <div className="space-y-3">
              {/* Workstation down: el semáforo que deriva el backend es
                  state ('running' | 'stopped' | 'idle'); status solo dice si
                  el puesto está activo de alta, así que con status no había
                  forma de acertar y la alerta nunca salía. */}
              {workstationStatus.some(ws => ws.state === 'stopped') && (
                <div className="p-3 rounded-lg border-l-4 border-red-500 bg-red-50">
                  <div className="flex items-start gap-3">
                    <div className="flex-shrink-0">
                      <div className="w-3 h-3 bg-red-500 rounded-full flex items-center justify-center text-white text-xs">
                        !
                      </div>
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="font-medium text-red-700">Puesto detenido</p>
                      <p className="text-sm text-red-700">
                        {workstationStatus
                          .filter(ws => ws.state === 'stopped')
                          .map(ws => ws.name)
                          .join(', ')}
                      </p>
                    </div>
                  </div>
                </div>
              )}
              
              {/* Quality issues */}
              {incidencias.some(inc => inc.type === 'calidad' && inc.status === 'abierto') && (
                <div className="p-3 rounded-lg border-l-4 border-amber-500 bg-amber-50">
                  <div className="flex items-start gap-3">
                    <div className="flex-shrink-0">
                      <div className="w-3 h-3 bg-amber-700 rounded-full flex items-center justify-center text-white text-xs">
                        !
                      </div>
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="font-medium text-amber-700">Problemas de calidad</p>
                      <p className="text-sm text-amber-700">
                        {incidencias
                          .filter(inc => inc.type === 'calidad' && inc.status === 'abierto')
                          .length} incidencias de calidad abiertas
                      </p>
                    </div>
                  </div>
                </div>
              )}
              
              {/* Low stock alert (real) */}
              {criticalStockLoading ? (
                <div className="p-3 rounded-lg border-l-4 border-green-500 bg-green-50">
                  <div className="flex items-start gap-3">
                    <div className="w-3 h-3 bg-green-700 rounded-full flex items-center justify-center text-white text-xs">
                      !
                    </div>
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="font-medium text-green-700">Stock crítico</p>
                    <p className="text-sm text-green-700">Cargando...</p>
                  </div>
                </div>
              ) : criticalStockError ? (
                <div className="p-3 rounded-lg border-l-4 border-green-500 bg-green-50">
                  <div className="flex items-start gap-3">
                    <div className="w-3 h-3 bg-green-700 rounded-full flex items-center justify-center text-white text-xs">
                      !
                    </div>
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="font-medium text-green-700">Stock crítico</p>
                    <p className="text-sm text-red-700">Error al cargar stock</p>
                  </div>
                </div>
              ) : (
                <div className="p-3 rounded-lg border-l-4 border-green-500 bg-green-50">
                  <div className="flex items-start gap-3">
                    <div className="w-3 h-3 bg-green-700 rounded-full flex items-center justify-center text-white text-xs">
                      !
                    </div>
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="font-medium text-green-700">Stock crítico</p>
                    <p className="text-sm text-green-700">
                      Materiales bajo mínimo: {criticalStock.length} referencias
                      {criticalStock.length > 0 && (
                        <span className="block mt-1 text-xs">
                          {criticalStock.map(m => `${m.code}: ${m.current_stock} ${m.unit}`).join(', ')}
                        </span>
                      )}
                    </p>
                  </div>
                </div>
              )}
            </div>
            
            {/* Quick actions */}
            <div className="mt-4 pt-3 border-t border-slate-200">
              <p className="text-sm font-medium text-slate-700 mb-2">Acciones rápidas</p>
              <div className="space-y-2">
                <button
                  className="w-full flex items-center justify-start px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-left text-sm hover:bg-slate-100"
                  disabled
                  title="Requiere módulo de reportes (pendiente)"
                >
                  📊 Ver reporte de producción
                </button>
                <button
                  className="w-full flex items-center justify-start px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-left text-sm hover:bg-slate-100"
                  disabled
                  title="Requiere módulo CMMS (pendiente)"
                >
                  ⏱️ Programar mantenimiento
                </button>
                <button
                  className="w-full flex items-center justify-start px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-left text-sm hover:bg-slate-100"
                  onClick={() => setActiveTab('incidencias')}
                >
                  📋 Revisar pendientes de calidad
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}