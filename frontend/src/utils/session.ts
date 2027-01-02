import { localDb, purgeLocalData } from '../db/local-db.js';
import { cerrarParadaAlSalir } from '../store/hmi-store.js';
import { toHHMM } from './quick-block.js';

/** Borra de localStorage todo lo que identifica la sesión. */
export function limpiarSesionLocal(): void {
  localStorage.removeItem('kavana_dev_token');
  localStorage.removeItem('kavana_tenant_id');
  localStorage.removeItem('kavana_user_id');
  localStorage.removeItem('kavana_role');
  localStorage.removeItem('kavana_tenant_name');
  localStorage.removeItem('kavana_workstation_name');
  localStorage.removeItem('kavana_demo_llena');
  // El pase de la demo (kavana_demo_pase) se queda: con él, salir y entrar con otro papel lleva a la misma copia.
}

/**
 * Cierra la sesión y recarga la aplicación. Recargar (en vez de cambiar solo el
 * estado) mata también los temporizadores y la cola en memoria, y el usuario ve
 * que ha salido de verdad.
 *
 * Salir borra la copia local, incluidos los partes que aún no han llegado al
 * servidor: si queda alguno se avisa antes de perderlo. Una parada abierta acaba
 * a la hora de salir y, si el operario al final se queda, sigue como estaba.
 */
export async function cerrarSesion(): Promise<void> {
  // Si la parada no se puede cerrar, sigue abierta y se cuenta abajo como no enviada.
  const parada = await cerrarParadaAlSalir().catch(() => null);
  const avisos: string[] = [];
  if (parada?.sinTiempoHasta) {
    avisos.push(`La parada que tienes abierta no se guardará: tu último parte llega hasta las ${toHHMM(new Date(parada.sinTiempoHasta))} y ya cuenta ese rato como producción.`);
  }
  const sinEnviar = await contarPartesSinEnviar();
  if (sinEnviar > 0) {
    const partes = sinEnviar === 1 ? 'Queda 1 registro' : `Quedan ${sinEnviar} registros`;
    avisos.push(`${partes} sin enviar. Si sales ahora se pierde lo apuntado.`);
  }
  if (avisos.length > 0 && !window.confirm(`${avisos.join('\n')} ¿Salir igualmente?`)) {
    await parada?.deshacer();
    return;
  }
  await salirSinPreguntar();
}

/** Sale y recarga. Lo usa también la demo cuando la copia ya no existe: no queda nada que guardar. */
export async function salirSinPreguntar(): Promise<void> {
  limpiarSesionLocal();
  await purgeLocalData();
  // Un ?demo= en la dirección volvería a entrar nada más recargar.
  window.history.replaceState({}, document.title, window.location.pathname);
  window.location.reload();
}

/** Las paradas que quedan abiertas aquí son de otro operario de la misma tablet: salir también las borra. */
async function contarPartesSinEnviar(): Promise<number> {
  try {
    return (await localDb.offlineBlocks.count()) + (await localDb.failedBlocks.count()) + (await localDb.offlineChecks.count()) + (await localDb.openStops.count());
  } catch {
    return 0;
  }
}
