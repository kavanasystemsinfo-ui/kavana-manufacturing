import { useState, useEffect } from 'react';
import { useThemeStore } from './store/theme-store.js';
import { OperatorPanel } from './OperatorPanel.js';
import { AdminPanel } from './AdminPanel.js';
import { SupervisorPanel } from './SupervisorPanel.js';
import { ClassicOperatorPanel } from './ClassicOperatorPanel.js';
import { ClassicAdminPanel } from './ClassicAdminPanel.js';
import { ClassicSupervisorPanel } from './ClassicSupervisorPanel.js';
import { GlobalAdminPanel } from './GlobalAdminPanel.js';
import { ClassicGlobalAdminPanel } from './ClassicGlobalAdminPanel.js';
import { TenantLogin } from './TenantLogin.js';
import { LoginPage } from './LoginPage.js';
import { LandingPage } from './LandingPage.js';
import { getSubdomain, getTenantFromUrl } from './utils/subdomain.js';
import { MobilePhotoUpload } from './pages/MobilePhotoUpload.js';
import { ManufacturingLanding } from './components/ManufacturingLanding.js';
import { SesionDemo } from './components/SesionDemo.js';
import { OfflineBanner } from './components/ui/OfflineBanner.js';
import { getInitialAuth, type AuthState } from './utils/sesion-inicial.js';

/** Cada rol ve su panel, también al entrar por la raíz (antes salía siempre el de operario). */
function PanelDelRol({ role }: { role: string }) {
  const classic = useThemeStore((s) => s.theme) === 'classic';
  if (role === 'operario') return classic ? <ClassicOperatorPanel /> : <OperatorPanel />;
  if (role === 'supervisor') return classic ? <ClassicSupervisorPanel /> : <SupervisorPanel />;
  return classic ? <ClassicAdminPanel /> : <AdminPanel />;
}

export function AppRoutes() {
  const theme = useThemeStore((s) => s.theme);
  const path = window.location.pathname;
  const subdomain = getSubdomain();
  const urlTenant = getTenantFromUrl();
  const [auth, setAuth] = useState<AuthState | null>(getInitialAuth);

  function handleLogin(
    token: string,
    tenantId: string,
    userId: string,
    role: string,
    tenantName: string,
    workstationName?: string | null,
  ) {
    localStorage.setItem('kavana_dev_token', token);
    localStorage.setItem('kavana_tenant_name', tenantName);
    // El puesto decide qué mensaje ve el operario cuando su lista sale vacía: sin
    // este dato no puede distinguir «no tengo puesto» de «no tengo trabajo».
    if (workstationName) {
      localStorage.setItem('kavana_workstation_name', workstationName);
    } else {
      localStorage.removeItem('kavana_workstation_name');
    }
    setAuth({ token, tenantId, userId, role, tenantName });
  }

  // Ruta pública de subida de foto de incidencia (flujo QR + móvil).
  // El sessionId (uuid v4) es la credencial de un solo uso; no requiere login.
  if (path.startsWith('/mobile-upload/')) {
    const sessionId = path.split('/')[2] ?? '';
    return <MobilePhotoUpload sessionId={sessionId} />;
  }

  // Global Admin route
  if (path.startsWith('/global-admin')) {
    return (
      <>
        {theme === 'classic' ? <ClassicGlobalAdminPanel /> : <GlobalAdminPanel />}
      </>
    );
  }

  // Manufacturing public landing (no auth required)
  if (path === '/manufacturing' || path.startsWith('/manufacturing/')) {
    return <ManufacturingLanding />;
  }

  // Subdomain-based tenant access
  if (subdomain) {
    // FIX 2026-08-21: la comprobación anterior comparaba una clave de
    // localStorage consigo misma (tautología). Ahora se compara el tenant
    // del JWT con el subdominio de la URL.
    if (!auth || auth.tenantId !== urlTenant) {
      return <TenantLogin subdomain={subdomain} onLogin={handleLogin} />;
    }
    return <SesionDemo token={auth.token}><PanelDelRol role={auth.role} /></SesionDemo>;
  }

  // URL-based tenant access (e.g., /megalux)
  if (urlTenant) {
    if (!auth) {
      return <TenantLogin subdomain={urlTenant} onLogin={handleLogin} />;
    }
    return <SesionDemo token={auth.token}><PanelDelRol role={auth.role} /></SesionDemo>;
  }

  // Default: show login
  if (!auth) {
    return <LoginPage onLogin={handleLogin} />;
  }

  // Authenticated routes (no tenant context — direct access)
  if (path.startsWith('/admin')) {
    return (
      <SesionDemo token={auth.token}>
        {theme === 'classic' ? <ClassicAdminPanel /> : <AdminPanel />}
      </SesionDemo>
    );
  }

  if (path.startsWith('/supervisor')) {
    return (
      <SesionDemo token={auth.token}>
        {theme === 'classic' ? <ClassicSupervisorPanel /> : <SupervisorPanel />}
      </SesionDemo>
    );
  }

  return <SesionDemo token={auth.token}><PanelDelRol role={auth.role} /></SesionDemo>;
}

/**
 * Envoltorio de la aplicación.
 *
 * El aviso de desconexión vive aquí y no dentro de cada panel: es estado
 * global y así cubre de una vez los tres roles, sus variantes clásicas y las
 * pantallas de login.
 */
export function App() {
  return (
    <>
      <OfflineBanner />
      <AppRoutes />
    </>
  );
}
