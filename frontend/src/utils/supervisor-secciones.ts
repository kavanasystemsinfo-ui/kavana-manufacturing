import type { SupervisorTab } from '../hooks/useSupervisorPanel.js';

/**
 * Las pestañas del supervisor, agrupadas por lo que se viene a hacer. Es la única
 * lista: la usan el diseño Clásico y el Moderno, y el tour sigue el mismo orden.
 */
export const SECCIONES_SUPERVISOR: ReadonlyArray<{
  titulo: string;
  pestanas: ReadonlyArray<{ clave: SupervisorTab; texto: string; ancla: string }>;
}> = [
  {
    titulo: 'Ahora',
    pestanas: [
      { clave: 'resumen', texto: 'RESUMEN', ancla: 'resumen-tab' },
      { clave: 'live', texto: 'LÍNEA EN VIVO', ancla: 'live-tab' },
      { clave: 'workstations', texto: 'PUESTOS', ancla: 'workstations-tab' },
    ],
  },
  {
    titulo: 'Gestionar',
    pestanas: [
      { clave: 'orders', texto: 'ÓRDENES', ancla: 'orders-tab' },
      { clave: 'incidencias', texto: 'INCIDENCIAS', ancla: 'incidencias-tab' },
    ],
  },
  {
    titulo: 'Analizar',
    pestanas: [{ clave: 'oee', texto: 'RENDIMIENTO (OEE)', ancla: 'oee-tab' }],
  },
];
