import type { SupervisorPanelState, SupervisorTab } from '../hooks/useSupervisorPanel.js';
import { contarIncidencias } from '../utils/estado-planta.js';
import { conteosDeOrdenes } from '../utils/resumen-conteos.js';

interface Props {
  panel: Pick<
    SupervisorPanelState,
    'orders' | 'statusCounts' | 'incidencias' | 'incidenciasLoading' | 'incidenciasError' | 'setFilters' | 'setActiveTab'
  >;
  /** OEE de planta de hoy; null si aún no hay partes (se enseña un guion, nunca un número inventado). */
  plantOee: number | null;
}

interface Tarjeta {
  titulo: string;
  valor: string | number;
  nota: string;
  ayuda: string;
  alerta?: boolean;
  abrir: () => void;
}

/** Cifras del día. Cada una abre la pestaña donde se ve el detalle, ya filtrada. */
export function KpiCardsRow({ panel, plantOee }: Props) {
  const conteos = conteosDeOrdenes(panel.statusCounts, panel.orders);
  const sinIncidencias = panel.incidenciasLoading || Boolean(panel.incidenciasError);
  const { abiertas } = contarIncidencias(panel.incidencias);

  const irA = (pestana: SupervisorTab) => () => panel.setActiveTab(pestana);
  const verOrdenes = (estado: string) => () => {
    panel.setFilters({ status: [estado] } as Parameters<SupervisorPanelState['setFilters']>[0]);
    panel.setActiveTab('orders');
  };

  const tarjetas: Tarjeta[] = [
    { titulo: 'En marcha', valor: conteos.enProceso, nota: 'Fabricándose ahora', ayuda: 'Órdenes que se están fabricando ahora mismo.', abrir: verOrdenes('in_progress') },
    { titulo: 'Pendientes', valor: conteos.pendientes, nota: 'Por empezar', ayuda: 'Órdenes creadas que todavía no han empezado.', abrir: verOrdenes('pending') },
    { titulo: 'Completadas', valor: conteos.completadas, nota: 'Todo el histórico', ayuda: 'Órdenes ya terminadas, de todo el histórico.', abrir: verOrdenes('completed') },
    { titulo: 'Canceladas', valor: conteos.canceladas, nota: 'Todo el histórico', ayuda: 'Órdenes que se anularon antes de terminarse.', abrir: verOrdenes('cancelled') },
    {
      titulo: 'Incidencias',
      valor: sinIncidencias ? '—' : abiertas,
      nota: 'Sin resolver',
      ayuda: 'Incidencias de calidad, mantenimiento o seguridad que siguen sin resolverse.',
      alerta: !sinIncidencias && abiertas > 0,
      abrir: irA('incidencias'),
    },
    {
      titulo: 'Eficiencia (OEE)',
      valor: plantOee === null ? '—' : `${plantOee.toLocaleString('es-ES', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} %`,
      nota: plantOee === null ? 'Sin datos hoy' : 'De la planta, hoy',
      ayuda: 'OEE: qué parte del tiempo y de la capacidad de la planta se convierte en producto bueno. Resulta de disponibilidad × rendimiento × calidad. Objetivo: 85 %.',
      abrir: irA('oee'),
    },
  ];

  return (
    <div data-tour-step="resumen-kpis" className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
      {tarjetas.map((t) => (
        <button
          key={t.titulo}
          type="button"
          title={t.ayuda}
          onClick={t.abrir}
          className={`min-h-[64px] rounded-lg border bg-white px-4 py-3 text-left shadow-sm transition hover:border-kavana-orange ${
            t.alerta ? 'border-red-300' : 'border-slate-200'
          }`}
        >
          <span className="block text-sm font-medium text-slate-600">{t.titulo}</span>
          <span className={`mt-1 block text-2xl font-bold ${t.alerta ? 'text-red-700' : 'text-slate-900'}`}>{t.valor}</span>
          <span className="block text-xs text-slate-500">{t.nota}</span>
        </button>
      ))}
    </div>
  );
}
