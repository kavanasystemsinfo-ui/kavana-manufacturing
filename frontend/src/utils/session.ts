import { localDb, purgeLocalData } from '../db/local-db.js';

/** Borra de localStorage todo lo que identifica la sesión. */
export function limpiarSesionLocal(): void {
  localStorage.removeItem('kavana_dev_token');
  localStorage.removeItem('kavana_tenant_id');
  localStorage.removeItem('kavana_user_id');
  localStorage.removeItem('kavana_role');
  localStorage.removeItem('kavana_tenant_name');
  localStorage.removeItem('kavana_workstation_name');
}

/**
 * Cierra la sesión y recarga la aplicación. Recargar (en vez de cambiar solo el
 * estado) mata también los temporizadores y la cola en memoria, y el usuario ve
 * que ha salido de verdad.
 *
 * Salir borra la copia local, incluidos los partes que aún no han llegado al
 * servidor: si queda alguno se avisa antes de perderlo.
 */
export async function cerrarSesion(): Promise<void> {
  const sinEnviar = await contarPartesSinEnviar();
  if (sinEnviar > 0) {
    const partes = sinEnviar === 1 ? 'Queda 1 registro' : `Quedan ${sinEnviar} registros`;
    if (!window.confirm(`${partes} sin enviar. Si sales ahora se pierde lo apuntado. ¿Salir igualmente?`)) return;
  }
  limpiarSesionLocal();
  await purgeLocalData();
  // Un ?demo= en la dirección volvería a entrar nada más recargar.
  window.history.replaceState({}, document.title, window.location.pathname);
  window.location.reload();
}

async function contarPartesSinEnviar(): Promise<number> {
  try {
    return (await localDb.offlineBlocks.count()) + (await localDb.failedBlocks.count()) + (await localDb.offlineChecks.count());
  } catch {
    return 0;
  }
}
