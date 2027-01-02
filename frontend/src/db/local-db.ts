import Dexie, { type Table } from 'dexie';
import type { TenantCapabilities } from '../api/admin.js';
import type { MedidasCalidad, ResultadoCalidad } from '../utils/quality-rules.js';
import { esCopiaDemo } from '../utils/demo-planta.js';

export interface OfflineWorkBlock {
  id: string;
  tenant_id: string;
  order_id: string;
  workstation_id: string;
  operator_id: string;
  type: 'produccion' | 'parada';
  start_time: string;
  end_time: string;
  downtime_reason: string | null;
  produced_quantity?: number;
  defect_quantity?: number;
  observations?: string | null;
  is_offline_event: boolean;
  client_device_id: string;
  version: number;
  device_id: string;
}

export interface FailedOfflineWorkBlock extends OfflineWorkBlock {
  error: string;
}

/** Control de calidad guardado en el dispositivo hasta que llega al servidor. */
export interface OfflineQualityCheck {
  id: string;
  tenant_id: string;
  order_id: string;
  workstation_id: string;
  checked_at: string;
  measurements: MedidasCalidad;
  /** Lo que ha visto el operario; el servidor lo vuelve a calcular. */
  result: ResultadoCalidad;
  /** El servidor lo ha rechazado: se cuenta en «Con error» y no se reenvía solo. */
  error?: string;
}

/**
 * Parada en curso. Vive solo en la tablet mientras dura: hasta que no se reanuda
 * no tiene hora de fin, y el servidor no admite un parte sin ella. Al reanudar
 * pasa a `offlineBlocks` con su duración real.
 */
export interface OpenStop {
  /** Es la clave de la tabla: así no puede haber dos a la vez del mismo operario. */
  operator_id: string;
  /** El identificador que tendrá el parte cuando se cierre. */
  id: string;
  tenant_id: string;
  order_id: string;
  workstation_id: string;
  downtime_reason: string;
  start_time: string;
  /** Empieza después de pulsar Pausar, porque el último parte ya contaba ese rato como producción. */
  retrasada: boolean;
}

export interface TenantConfig {
  tenantId: string;
  governanceVersion: number;
  modules: TenantCapabilities['modules'];
  quotas: TenantCapabilities['quotas'];
  customFieldsSchema: TenantCapabilities['customFieldsSchema'];
  updatedAt: string;
}

/**
 * Copia local de lo que el operario necesita para trabajar, con la red caída:
 * la lista de órdenes de su puesto y la orden que tenía abierta. Se guarda en
 * IndexedDB y no en la caché del navegador porque aquí se purga al cerrar
 * sesión, y el quiosco es compartido entre turnos.
 */
export interface LocalSnapshot {
  id: string;
  tenantId: string;
  payload: unknown;
  updatedAt: string;
}

class KavanaHmiDatabase extends Dexie {
  offlineBlocks!: Table<OfflineWorkBlock>;
  failedBlocks!: Table<FailedOfflineWorkBlock>;
  tenantConfig!: Table<TenantConfig>;
  snapshots!: Table<LocalSnapshot>;
  offlineChecks!: Table<OfflineQualityCheck>;
  openStops!: Table<OpenStop>;

  constructor() {
    super('KavanaHmiDatabase');
    this.version(1).stores({
      offlineLogs: 'id, registered_at, tenant_id, order_id',
      failedLogs: 'id, registered_at, tenant_id, order_id',
    });
    this.version(2).stores({
      tenantConfig: 'tenantId',
    });
    this.version(3).stores({
      offlineBlocks: 'id, start_time, tenant_id, order_id',
      failedBlocks: 'id, start_time, tenant_id, order_id',
    });
    this.version(4).stores({
      offlineBlocks: 'id, start_time, tenant_id, order_id, version, device_id',
      failedBlocks: 'id, start_time, tenant_id, order_id, version, device_id',
      tenantConfig: 'tenantId',
    });
    // Copia de trabajo para cuando no hay red: órdenes del puesto y orden abierta.
    this.version(5).stores({
      offlineBlocks: 'id, start_time, tenant_id, order_id, version, device_id',
      failedBlocks: 'id, start_time, tenant_id, order_id, version, device_id',
      tenantConfig: 'tenantId',
      snapshots: 'id, tenantId, updatedAt',
    });
    // Controles de calidad sin enviar (T-205).
    this.version(6).stores({
      offlineChecks: 'id, checked_at, order_id',
    });
    // Parada en curso, una por operario (T-228).
    this.version(7).stores({
      openStops: 'operator_id',
    });
  }
}

export const localDb = new KavanaHmiDatabase();

/** Quita lo que guardó este navegador de copias de la demo que no son la actual. Lo de empresas reales no se toca. */
export async function olvidarCopiasAnteriores(tenantActual: string): Promise<void> {
  const deOtraCopia = (planta: string) => esCopiaDemo(planta) && planta !== tenantActual;
  try {
    await Promise.all([
      ...[localDb.offlineBlocks, localDb.failedBlocks, localDb.offlineChecks, localDb.openStops].map((tabla) =>
        (tabla as Table<{ tenant_id: string }>).filter((fila) => deOtraCopia(fila.tenant_id)).delete()),
      ...[localDb.snapshots, localDb.tenantConfig].map((tabla) =>
        (tabla as Table<{ tenantId: string }>).filter((fila) => deOtraCopia(String(fila.tenantId))).delete()),
    ]);
  } catch (error) {
    console.warn('No se ha podido limpiar lo guardado de la copia anterior:', error);
  }
}

// FIX A6 (2026-08-21): purge completo del IndexedDB al cerrar sesión.
// El HMI vive en quioscos compartidos por turnos: los logs offline y la
// config del tenant persisten en Dexie tras el logout y el siguiente
// operario (o cualquiera con acceso al quiosco) puede leerlos desde la
// consola del navegador. delete() destruye la BD entera; Dexie la recrea
// vacía con el schema en el siguiente uso.
export async function purgeLocalData(): Promise<void> {
  try {
    await localDb.delete();
  } catch {
    // Si Dexie falla (pestaña cerrándose, BD bloqueada), limpiar tabla a tabla.
    try {
      await Promise.all([
        localDb.offlineBlocks.clear(),
        localDb.failedBlocks.clear(),
        localDb.tenantConfig.clear(),
        localDb.snapshots.clear(),
        localDb.offlineChecks.clear(),
        localDb.openStops.clear(),
      ]);
    } catch {
      // Último recurso: nada local que purgar de forma fiable; el token ya
      // se ha eliminado de localStorage por el llamador.
    }
  }
}
