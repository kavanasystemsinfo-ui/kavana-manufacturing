import { olvidarCopiasAnteriores } from '../db/local-db.js';
import type { DemoRoleKey } from '../components/AccesoDemo.js';

/**
 * La demo desde el navegador: cada visitante entra en una copia temporal de la planta. El
 * servidor da un pase firmado para volver a ella con otro papel; aquí solo se guarda.
 */
const CLAVE_PASE = 'kavana_demo_pase';
const CLAVE_LLENA = 'kavana_demo_llena';

/** Entró con un botón de la demo, pero no quedaba sitio para otra copia. */
export const demoLlena = (): boolean => localStorage.getItem(CLAVE_LLENA) !== null;

let caducadaAlAbrir = false;
/** Al abrir la página se ha encontrado la sesión de una copia que ya no existe. */
export const anotarCopiaCaducada = (): void => { caducadaAlAbrir = true; };
export const copiaCaducadaAlAbrir = (): boolean => caducadaAlAbrir;

const ERRORES: Record<number, string> = {
  404: 'Acceso demo desactivado. Contacta con el administrador.',
  400: 'Rol no permitido para demo.',
  429: 'Demasiados intentos. Espera un momento.',
};

/** Pide entrar con ese papel, guarda la sesión y abre el panel. Lanza con un texto que se puede enseñar. */
export async function entrarEnDemo(rol: DemoRoleKey): Promise<void> {
  let res: Response;
  try {
    res = await fetch('/api/v1/auth/demo-login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role: rol, pase: localStorage.getItem(CLAVE_PASE) ?? undefined }),
    });
  } catch {
    throw new Error('No se pudo conectar con el servidor. Espera un minuto y vuelve a intentarlo.');
  }
  if (!res.ok) {
    const aviso = ERRORES[res.status] ?? (await res.json().catch(() => null))?.message;
    throw new Error(aviso || 'No se pudo entrar en la demo. Vuelve a intentarlo en un momento.');
  }

  const data = await res.json();
  const guardar = (clave: string, valor: string | null | undefined) =>
    valor ? localStorage.setItem(clave, valor) : localStorage.removeItem(clave);
  guardar('kavana_dev_token', data.token);
  guardar('kavana_tenant_id', data.tenantId);
  guardar('kavana_user_id', data.userId);
  guardar('kavana_role', data.role);
  guardar('kavana_tenant_name', data.tenantName);
  guardar('kavana_workstation_name', data.workstation_name);
  // `demo` falta mientras la web nueva habla con un servidor aún sin actualizar.
  guardar(CLAVE_PASE, data.demo?.pase);
  guardar(CLAVE_LLENA, data.demo && !data.demo.pase ? '1' : null);
  await olvidarCopiasAnteriores(data.tenantId);
  // Página nueva: así no queda en memoria nada de la sesión anterior.
  window.location.assign('/demo');
}
