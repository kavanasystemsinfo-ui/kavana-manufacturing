import type { SupervisorTab } from '../hooks/useSupervisorPanel.js';
import { contarIncidencias, type IncidenciaResumen } from './estado-planta.js';

export interface AvisoResumen {
  id: string;
  nivel: 'rojo' | 'ambar';
  titulo: string;
  detalle: string;
  /** Pestaña donde se resuelve, si hay una. */
  ir?: { pestana: SupervisorTab; texto: string };
}

interface Entrada {
  puestos: ReadonlyArray<{ name: string; state?: string | null }>;
  incidencias: readonly IncidenciaResumen[];
  stock: ReadonlyArray<{ code: string; current_stock?: number | string | null; unit: string }>;
}

/** Lo que el supervisor tiene que mirar ahora, de más a menos urgente. Vacío = nada pendiente. */
export function avisosDelResumen({ puestos, incidencias, stock }: Entrada): AvisoResumen[] {
  const avisos: AvisoResumen[] = [];
  const parados = puestos.filter((p) => p.state === 'stopped');
  if (parados.length > 0) {
    avisos.push({
      id: 'parados',
      nivel: 'rojo',
      titulo: parados.length === 1 ? '1 puesto detenido' : `${parados.length} puestos detenidos`,
      detalle: parados.map((p) => p.name).join(', '),
      ir: { pestana: 'workstations', texto: 'Ver puestos' },
    });
  }
  const { abiertas, bloqueantes } = contarIncidencias(incidencias);
  if (abiertas > 0) {
    avisos.push({
      id: 'incidencias',
      nivel: bloqueantes > 0 ? 'rojo' : 'ambar',
      titulo: abiertas === 1 ? '1 incidencia sin resolver' : `${abiertas} incidencias sin resolver`,
      detalle: bloqueantes > 0 ? `${bloqueantes} de mantenimiento o seguridad` : 'Ninguna de mantenimiento o seguridad',
      ir: { pestana: 'incidencias', texto: 'Ver incidencias' },
    });
  }
  if (stock.length > 0) {
    avisos.push({
      id: 'stock',
      nivel: 'ambar',
      titulo: stock.length === 1 ? '1 material bajo mínimo' : `${stock.length} materiales bajo mínimo`,
      detalle: stock.map((m) => `${m.code}: ${Number(m.current_stock ?? 0).toLocaleString('es-ES')} ${m.unit}`).join(', '),
    });
  }
  return avisos.sort((a, b) => Number(b.nivel === 'rojo') - Number(a.nivel === 'rojo'));
}
