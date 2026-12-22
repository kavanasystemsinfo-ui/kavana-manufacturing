export type AdminTab =
  | 'users' | 'workstations' | 'models' | 'materials'
  | 'orders' | 'toolings'
  | 'incidencias' | 'quality'
  | 'oee' | 'cost'
  | 'custom-fields' | 'auditoria';

export interface SeccionAdmin {
  key: string;
  label: string;
  /** `module`: la pestaña solo existe si la empresa tiene ese módulo activo. */
  tabs: ReadonlyArray<{ key: AdminTab; label: string; module?: string }>;
}

/**
 * Pestañas de administración. Es la única lista: antes cada diseño tenía la suya y
 * al Clásico le faltaban Auditoría y Materias primas.
 */
export const SECCIONES_ADMIN: readonly SeccionAdmin[] = [
  {
    key: 'gestion',
    label: 'Gestión',
    tabs: [
      { key: 'users', label: 'Usuarios' },
      { key: 'workstations', label: 'Puestos' },
      { key: 'models', label: 'Modelos' },
      { key: 'materials', label: 'Materias primas' },
    ],
  },
  {
    key: 'produccion',
    label: 'Producción',
    tabs: [
      { key: 'orders', label: 'Órdenes' },
      { key: 'toolings', label: 'Utillajes' },
    ],
  },
  {
    key: 'calidad',
    label: 'Calidad',
    tabs: [
      { key: 'incidencias', label: 'Incidencias' },
      { key: 'quality', label: 'Calidad', module: 'quality_assurance' },
    ],
  },
  {
    key: 'analytics',
    label: 'Análisis',
    tabs: [
      { key: 'oee', label: 'Rendimiento (OEE)', module: 'oee_monitoring' },
      { key: 'cost', label: 'Costes', module: 'cost_management' },
    ],
  },
  {
    key: 'configuracion',
    label: 'Configuración',
    tabs: [
      { key: 'custom-fields', label: 'Campos' },
      { key: 'auditoria', label: 'Auditoría' },
    ],
  },
];

/** Las secciones con al menos una pestaña disponible para los módulos de la empresa. */
export function seccionesVisibles(
  modulos: Record<string, { enabled: boolean }> | null | undefined,
): SeccionAdmin[] {
  return SECCIONES_ADMIN
    .map((s) => ({ ...s, tabs: s.tabs.filter((t) => !t.module || modulos?.[t.module]?.enabled === true) }))
    .filter((s) => s.tabs.length > 0);
}
