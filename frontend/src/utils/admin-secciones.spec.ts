import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SECCIONES_ADMIN, seccionesVisibles } from './admin-secciones.js';

const claves = (s: ReturnType<typeof seccionesVisibles>) => s.flatMap((x) => x.tabs.map((t) => t.key));

describe('secciones de administración', () => {
  it('sin módulos conocidos solo salen las pestañas que no dependen de ninguno', () => {
    expect(claves(seccionesVisibles(null))).toEqual([
      'users', 'workstations', 'models', 'materials', 'orders', 'toolings', 'incidencias', 'custom-fields', 'auditoria',
    ]);
  });

  it('una sección sin pestañas disponibles no se pinta', () => {
    expect(seccionesVisibles({ oee_monitoring: { enabled: false } }).map((s) => s.key)).not.toContain('analytics');
    expect(seccionesVisibles({ cost_management: { enabled: true } }).map((s) => s.key)).toContain('analytics');
  });

  it('un módulo activo añade su pestaña y uno apagado no', () => {
    const visibles = claves(seccionesVisibles({ quality_assurance: { enabled: true }, cost_management: { enabled: false } }));
    expect(visibles).toContain('quality');
    expect(visibles).not.toContain('cost');
  });

  it('no hay claves repetidas', () => {
    const todas = SECCIONES_ADMIN.flatMap((s) => s.tabs.map((t) => t.key));
    expect(new Set(todas).size).toBe(todas.length);
  });

  it.each(['AdminPanel.tsx', 'ClassicAdminPanel.tsx'])('%s usa el mismo armazón, así que tiene todas las pestañas', (panel) => {
    expect(readFileSync(resolve(__dirname, '..', panel), 'utf-8')).toContain('<AdminLayout');
  });
});
