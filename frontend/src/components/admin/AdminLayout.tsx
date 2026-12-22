import { useEffect, useState, type ReactNode } from 'react';
import { fetchCapabilities, type TenantCapabilities } from '../../api/admin-entities.js';
import { seccionesVisibles, type AdminTab } from '../../utils/admin-secciones.js';
import { ThemeToggle } from '../ThemeToggle.js';
import { LogoutButton } from '../LogoutButton.js';
import { OeeDashboard } from '../OeeDashboard.js';
import { QualityDashboard } from '../QualityDashboard.js';
import { CostDashboard } from '../CostDashboard.js';
import { UsersTab } from '../tabs/UsersTab.js';
import { WorkstationsTab } from '../tabs/WorkstationsTab.js';
import { ModelsTab } from '../tabs/ModelsTab.js';
import { OrdersTab } from '../tabs/OrdersTab.js';
import { CustomFieldsTab } from '../tabs/CustomFieldsTab.js';
import { ToolingsTab } from '../tabs/ToolingsTab.js';
import { IncidenciasTab } from '../tabs/IncidenciasTab.js';
import { MaterialsTab } from '../tabs/MaterialsTab.js';
import { AuditoriaTab } from '../tabs/AuditoriaTab.js';

function contenido(tab: AdminTab, isClassic: boolean): ReactNode {
  switch (tab) {
    case 'users': return <UsersTab isClassic={isClassic} />;
    case 'workstations': return <WorkstationsTab isClassic={isClassic} />;
    case 'models': return <ModelsTab isClassic={isClassic} />;
    case 'materials': return <MaterialsTab isClassic={isClassic} />;
    case 'orders': return <OrdersTab isClassic={isClassic} />;
    case 'toolings': return <ToolingsTab isClassic={isClassic} />;
    case 'incidencias': return <IncidenciasTab isClassic={isClassic} />;
    case 'quality': return <QualityDashboard />;
    case 'oee': return <OeeDashboard />;
    case 'cost': return <CostDashboard />;
    case 'custom-fields': return <CustomFieldsTab isClassic={isClassic} />;
    case 'auditoria': return <AuditoriaTab isClassic={isClassic} />;
  }
}

/**
 * Armazón de administración, el mismo para los dos diseños: cambian los colores,
 * no las pestañas. En escritorio el menú va a la izquierda, por secciones; en
 * móvil y tablet vertical es un desplegable, porque doce botones no caben.
 */
export function AdminLayout({ isClassic = false }: { isClassic?: boolean }) {
  const [tab, setTab] = useState<AdminTab>('users');
  const [capabilities, setCapabilities] = useState<TenantCapabilities | null>(null);

  useEffect(() => {
    void fetchCapabilities().then(setCapabilities).catch(() => {});
  }, []);

  const secciones = seccionesVisibles(capabilities?.modules);

  return (
    <div className={`min-h-screen ${isClassic ? 'bg-gray-50 text-gray-900' : 'bg-kavana-dark text-white'}`}>
      <header className={`sticky top-0 z-40 text-white ${isClassic ? 'bg-kavana-dark shadow-md' : 'border-b border-kavana-orange/30 bg-kavana-panel'}`}>
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-3 py-3 sm:px-6">
          <div className="flex items-center gap-3">
            <div className="hidden h-10 w-10 items-center justify-center rounded-lg bg-white text-sm font-bold text-kavana-dark sm:flex">KV</div>
            <div>
              <p className="text-xs font-bold uppercase tracking-wider text-kavana-orange-light">Manufacturing</p>
              <h1 className="text-lg font-semibold text-white">Panel de Administración</h1>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <ThemeToggle />
            <LogoutButton />
          </div>
        </div>
        <div className="px-3 pb-3 sm:px-6 lg:hidden">
          <label htmlFor="seccion-admin" className="sr-only">Sección</label>
          <select
            id="seccion-admin"
            value={tab}
            onChange={(e) => setTab(e.target.value as AdminTab)}
            className="min-h-[48px] w-full rounded-md border border-slate-500 bg-slate-800 px-3 text-base font-semibold text-white focus:border-kavana-orange focus:outline-none"
          >
            {secciones.map((s) => (
              <optgroup key={s.key} label={s.label}>
                {s.tabs.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
              </optgroup>
            ))}
          </select>
        </div>
      </header>

      <div className="mx-auto flex max-w-[1700px]">
        <nav
          aria-label="Secciones de administración"
          className={`sticky top-[69px] hidden max-h-[calc(100vh-69px)] w-56 shrink-0 self-start overflow-y-auto px-3 py-5 lg:block`}
        >
          {secciones.map((s) => (
            <div key={s.key} role="group" aria-label={s.label} className="mb-5">
              <p className={`mb-1 px-3 text-xs font-semibold ${isClassic ? 'text-gray-500' : 'text-slate-400'}`}>{s.label}</p>
              {s.tabs.map((t) => (
                <button
                  key={t.key}
                  type="button"
                  aria-current={tab === t.key ? 'page' : undefined}
                  onClick={() => setTab(t.key)}
                  className={`block min-h-[40px] w-full rounded-md px-3 py-2 text-left text-sm font-medium transition-colors ${
                    tab === t.key
                      ? 'bg-kavana-orange text-white'
                      : isClassic
                        ? 'text-gray-700 hover:bg-gray-200'
                        : 'text-slate-300 hover:bg-kavana-steel/20 hover:text-white'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
          ))}
        </nav>
        <main className="min-w-0 flex-1 px-3 py-4 pb-24 sm:px-6 sm:py-6">{contenido(tab, isClassic)}</main>
      </div>
    </div>
  );
}
