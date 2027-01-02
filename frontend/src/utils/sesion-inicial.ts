import { limpiarSesionLocal } from './session.js';
import { getSubdomain, getTenantFromUrl } from './subdomain.js';
import { anotarCopiaCaducada } from './demo-copia.js';
import { esCopiaDemo, esPlantaDemo } from './demo-planta.js';

export interface AuthState {
  token: string;
  tenantId: string;
  userId: string;
  role: string;
  tenantName: string;
}

// FIX 2026-08-21 (P0): la sesión ya NO se reconstruye desde localStorage.
// Antes el rol y el tenant que deciden qué panel se muestra se leían de
// localStorage sin validar nada: en un quiosco compartido cualquiera podía
// escribirse role=admin y saltarse pantallas. Ahora la ÚNICA fuente de
// sesión es el JWT (firmado por el backend); rol/tenant/userId se decodifican
// del payload del token. Si no hay token válido, se muestra login.
function decodeJwtPayload(token: string): Record<string, unknown> | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const payload = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/')));
    if (typeof payload !== 'object' || payload === null) return null;
    return payload as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** exp obligatoria a nivel de UI también: un token caducado no da sesión. */
const estaCaducado = (payload: Record<string, unknown>) => typeof payload.exp === 'number' && Date.now() / 1000 > payload.exp;

/** Lo que la pantalla necesita saber de la sesión abierta. */
export function leerSesionDelToken(token: string): { tenantId: string; owner: boolean; caduca: number } {
  const payload = decodeJwtPayload(token);
  return {
    tenantId: String(payload?.tenant_id ?? ''),
    owner: payload?.owner === true,
    caduca: typeof payload?.exp === 'number' ? payload.exp * 1000 : Infinity,
  };
}

const ROLES_DEMO = ['operario', 'supervisor', 'administrador'];

/**
 * `?demo=supervisor` pide entrar con ese rol. Con una sesión de la demo abierta el
 * enlace se ignoraba y se seguía viendo el rol anterior. Solo se cambia si la
 * sesión es de la demo: la de una empresa real no la cierra un enlace.
 */
function enlacePideOtroRolDemo(tenantId: string): boolean {
  const rol = new URLSearchParams(window.location.search).get('demo');
  const planta = getSubdomain() ?? getTenantFromUrl() ?? 'demo';
  return rol !== null && ROLES_DEMO.includes(rol) && planta === 'demo' && esPlantaDemo(tenantId);
}

export function getInitialAuth(): AuthState | null {
  const token = localStorage.getItem('kavana_dev_token');
  if (!token) return null;
  const payload = decodeJwtPayload(token);
  if (!payload || estaCaducado(payload)) {
    if (esCopiaDemo(String(payload?.tenant_id ?? ''))) anotarCopiaCaducada();
    // Token ausente/mutilado/caducado: limpiar restos y forzar login.
    limpiarSesionLocal();
    return null;
  }
  if (enlacePideOtroRolDemo(String(payload.tenant_id ?? ''))) {
    limpiarSesionLocal();
    return null;
  }
  return {
    token,
    tenantId: String(payload.tenant_id ?? ''),
    userId: String(payload.sub ?? ''),
    role: String(payload.role ?? ''),
    tenantName: localStorage.getItem('kavana_tenant_name') ?? '',
  };
}
