import { create } from 'zustand';
import { sendStationCheck } from '../api/quality.js';
import type { MedidasCalidad, ResultadoCalidad } from '../utils/quality-rules.js';
import { localDb, type OfflineWorkBlock } from '../db/local-db.js';
import { ApiError, callApiWithTimeout } from '../api/client.js';
import { fetchCapabilities, type TenantCapabilities } from '../api/admin.js';

export type ProductionStatus = 'pending' | 'in_progress' | 'completed';

export interface ProductionOrder {
  id: string;
  status: ProductionStatus;
  custom_fields?: Record<string, any>;
  [key: string]: any;
}

export interface AvailableOrder {
  id: string;
  code?: string | null;
  produced_quantity?: number | string | null;
  defect_quantity?: number | string | null;
  model_id: string;
  workstation_id: string;
  quantity: number;
  status: 'pending' | 'in_progress';
  created_by: string;
  custom_fields: Record<string, any>;
  model_name: string | null;
  workstation_name: string | null;
  created_at: string;
  updated_at: string;
}

interface HmiState {
  currentStatus: ProductionStatus;
  activeOrder: ProductionOrder | null;
  isOnline: boolean;
  isMutating: boolean;
  isSyncing: boolean;
  pendingCount: number;
  failedCount: number;
  
  // Decoded multi-tenant info
  tenantId: string;
  userId: string;
  role: string;
  
  // Operator context (loaded from API or URL params)
  orderId: string | null;
  workstationId: string | null;
  workstationName: string | null;
  operatorId: string | null;
  operatorName: string | null;
  
  // Available orders for selection
  availableOrders: AvailableOrder[];
  /** La orden elegida en la cola: de ella salen producto y puesto, que la orden suelta no trae. */
  selectedOrder: AvailableOrder | null;
  isLoadingOrders: boolean;
  /** Petición más reciente cuya respuesta del servidor ya está aplicada; la copia local no puede pisarla. */
  ordersFreshSeq: number;
  selectedOrderCustomFields: Record<string, any> | null;
  
  // Current tenant governance capabilities (cached offline in Dexie)
  capabilities: TenantCapabilities | null;

  setOnlineStatus: (status: boolean) => void;
  setPendingCount: (count: number) => void;
  setFailedCount: (count: number) => void;
  setCapabilities: (caps: TenantCapabilities | null) => void;
  setAvailableOrders: (orders: AvailableOrder[]) => void;
  setIsLoadingOrders: (loading: boolean) => void;
  setSelectedOrderCustomFields: (fields: Record<string, any> | null) => void;
  setActiveOrder: (order: ProductionOrder | null) => void;
  setCurrentStatus: (status: ProductionStatus) => void;
  setOperatorId: (id: string | null) => void;
  setWorkstationId: (id: string | null) => void;
  setIsOnline: (status: boolean) => void;
  setIsMutating: (mutating: boolean) => void;
  setIsSyncing: (syncing: boolean) => void;
  setTenantId: (id: string) => void;
  setUserId: (id: string) => void;
  setRole: (role: string) => void;
  loadCapabilities: () => Promise<void>;
  loadOperatorContext: () => Promise<void>;
  loadAvailableOrders: () => Promise<void>;
  selectOrder: (order: AvailableOrder) => void;
  /** Vuelve a la cola de órdenes sin tocar nada de lo ya registrado. */
  leaveOrder: () => void;
  registerWorkBlock: (
    type: 'produccion' | 'parada',
    startTime: string,
    endTime: string,
    reason?: string | null,
    producedQuantity?: number,
    defectQuantity?: number,
    observations?: string | null,
  ) => Promise<void>;
  /** Guarda el control en el dispositivo y lo envía en cuanto haya red. Falla si no se puede guardar. */
  registerQualityCheck: (measurements: MedidasCalidad, result: ResultadoCalidad) => Promise<void>;
  loadOrder: (orderId: string) => Promise<void>;
  updateCustomFields: (orderId: string, customFields: Record<string, any>) => Promise<void>;
}

function getTenantContextFromToken(): { tenantId: string; userId: string; role: string } {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') {
    return { tenantId: '1', userId: 'admin-dev-01', role: 'tenant_admin' };
  }
  const token = localStorage.getItem('kavana_dev_token');
  if (!token || token === 'mock-token') {
    return { tenantId: '1', userId: 'admin-dev-01', role: 'tenant_admin' };
  }
  try {
    const parts = token.split('.');
    if (parts.length === 3) {
      const payload = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/')));
      const tenantId = String(payload.tenant_id ?? payload['custom:tenant_id'] ?? '1');
      const userId = String(payload.sub ?? 'unknown-user');
      const role = String(payload.role ?? payload['custom:role'] ?? 'operario');
      return { tenantId, userId, role };
    }
  } catch (e) {
    // Fallback if parsing fails
  }
  return { tenantId: '1', userId: 'unknown-user', role: 'operario' };
}

function generateClientEventId() {
  // Generar UUID v4 compatible con cualquier navegador
  const hex = '0123456789abcdef';
  const uuid = 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = Math.random() * 16 | 0;
    return c === 'x' ? hex[r] : hex[(r & 0x3) | 0x8];
  });
  return uuid;
}

function getDeviceId(): string {
  try {
    let deviceId = localStorage.getItem('kavana_device_id');
    if (!deviceId) {
      deviceId = `device-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      localStorage.setItem('kavana_device_id', deviceId);
    }
    return deviceId;
  } catch {
    return `device-${Date.now()}`;
  }
}

async function loadQueueCounters() {
  const controles = await localDb.offlineChecks.toArray();
  const rechazados = controles.filter((c) => c.error).length;
  useHmiStore.getState().setPendingCount((await localDb.offlineBlocks.count()) + controles.length - rechazados);
  useHmiStore.getState().setFailedCount((await localDb.failedBlocks.count()) + rechazados);
}

// Copia de trabajo del dispositivo. La red en planta va a ratos, así que lo que
// el operario necesita para empezar el turno (su lista de órdenes y la orden que
// tenía abierta) se guarda aquí y se lee cuando el servidor no está.
const CLAVE_ORDENES = 'ordenes-disponibles';
const ORDERS_TIMEOUT_MS = 45000;
let ordersSeq = 0;

export async function guardarCopia(id: string, payload: unknown): Promise<void> {
  try {
    await localDb.snapshots.put({
      id,
      tenantId: useHmiStore.getState().tenantId,
      payload,
      updatedAt: new Date().toISOString(),
    });
  } catch (error) {
    console.warn('No se pudo guardar la copia local:', error);
  }
}

export async function leerCopia<T>(id: string): Promise<T | null> {
  try {
    const guardada = await localDb.snapshots.get(id);
    return (guardada?.payload as T) ?? null;
  } catch (error) {
    console.warn('No se pudo leer la copia local:', error);
    return null;
  }
}

const initialContext = getTenantContextFromToken();

export const useHmiStore = create<HmiState>()((set, get) => ({
  currentStatus: 'pending',
  activeOrder: null,
  isOnline: typeof navigator !== 'undefined' ? navigator.onLine : true,
  isMutating: false,
  isSyncing: false,
  pendingCount: 0,
  failedCount: 0,
  
  tenantId: initialContext.tenantId,
  userId: initialContext.userId,
  role: initialContext.role,
  orderId: null,
  workstationId: null,
  workstationName: null,
  operatorId: null,
  operatorName: null,
  availableOrders: [],
  isLoadingOrders: false,
  selectedOrder: null,
  ordersFreshSeq: 0,
  selectedOrderCustomFields: null,
  capabilities: null,

  setOnlineStatus: (status) => set({ isOnline: status }),
  setPendingCount: (count) => set({ pendingCount: count }),
  setFailedCount: (count) => set({ failedCount: count }),

  // Setters used by OperatorPanel
  setCapabilities: (caps) => set({ capabilities: caps }),
  setAvailableOrders: (orders) => set({ availableOrders: orders }),
  setIsLoadingOrders: (loading) => set({ isLoadingOrders: loading }),
  setSelectedOrderCustomFields: (fields) => set({ selectedOrderCustomFields: fields }),
  setActiveOrder: (order) => set({ activeOrder: order }),
  setCurrentStatus: (status) => set({ currentStatus: status }),
  setOperatorId: (id) => set({ operatorId: id }),
  setWorkstationId: (id) => set({ workstationId: id }),
  setIsOnline: (status) => set({ isOnline: status }),
  setIsMutating: (mutating) => set({ isMutating: mutating }),
  setIsSyncing: (syncing) => set({ isSyncing: syncing }),
  setTenantId: (id) => set({ tenantId: id }),
  setUserId: (id) => set({ userId: id }),
  setRole: (role) => set({ role: role }),

  loadCapabilities: async () => {
    const activeTenantId = get().tenantId;
    try {
      const caps = await fetchCapabilities();
      
      // Persist immediately in Dexie
      await localDb.tenantConfig.put({
        tenantId: caps.tenantId,
        governanceVersion: caps.governanceVersion,
        modules: caps.modules,
        quotas: caps.quotas,
        customFieldsSchema: caps.customFieldsSchema,
        updatedAt: new Date().toISOString(),
      });
      
      set({ capabilities: caps });
    } catch (error) {
      console.warn('Failed to fetch capabilities online, loading from Dexie:', error);
      const cached = await localDb.tenantConfig.get(activeTenantId);
      if (cached) {
        set({
          capabilities: {
            tenantId: cached.tenantId,
            governanceVersion: cached.governanceVersion,
            modules: cached.modules,
            quotas: cached.quotas,
            customFieldsSchema: cached.customFieldsSchema,
          },
        });
      }
    }
  },

  loadOperatorContext: async () => {
    // La URL puede dejar preparados la orden y el puesto (un quiosco de planta
    // que abre el HMI ya situado en su sitio), pero NO decide quién firma: la
    // identidad del operario sale siempre de la sesión. Aceptar `?operator_id=`
    // era poder atribuir producción a otra persona con un enlace.
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      const urlOrderId = params.get('order_id');
      const urlWorkstationId = params.get('workstation_id');

      if (urlOrderId || urlWorkstationId) {
        set({
          orderId: urlOrderId ?? get().orderId,
          workstationId: urlWorkstationId ?? get().workstationId,
        });
      }
    }
    
    // Fallback: try to fetch from API
    if (get().isOnline) {
      try {
        const data = await callApiWithTimeout<{ operatorId: string; operatorName: string | null; workstationId: string | null; workstationName: string | null }>(
          '/api/v1/production/operator/context'
        );
        if (data?.operatorId) {
          set({
            operatorId: data.operatorId,
            operatorName: data.operatorName ?? null,
            workstationId: data.workstationId ?? get().workstationId,
            workstationName: data.workstationName ?? null,
          });
          return;
        }
      } catch {
        // API endpoint not available yet
      }
    }
    
    // Last fallback: use userId as operatorId (minimum viable context)
    const state = get();
    if (!state.operatorId) {
      set({ operatorId: state.userId });
    }
  },

  loadAvailableOrders: async () => {
    // Con red se pide al servidor y se guarda copia. Sin red (o si el servidor
    // no responde) la lista sale del dispositivo: en una nave sin cobertura el
    // operario tiene que poder elegir orden igual.
    if (get().isOnline) {
      const seq = ++ordersSeq;
      set({ isLoadingOrders: true });
      try {
        // Con el servidor arrancando en frío la primera respuesta tarda más de 15 s.
        const orders = await callApiWithTimeout<AvailableOrder[]>('/api/v1/orders/available', {}, ORDERS_TIMEOUT_MS);
        if (seq > get().ordersFreshSeq) {
          set({ availableOrders: orders ?? [], ordersFreshSeq: seq });
          await guardarCopia(CLAVE_ORDENES, orders ?? []);
        }
      } catch (error) {
        console.warn('Failed to load available orders:', error);
        // Si otra petición ya trajo datos del servidor, la copia local sería más vieja.
        if (get().ordersFreshSeq === 0) {
          set({ availableOrders: (await leerCopia<AvailableOrder[]>(CLAVE_ORDENES)) ?? [] });
        }
      } finally {
        if (seq === ordersSeq) set({ isLoadingOrders: false });
      }
      return;
    }

    set({ availableOrders: (await leerCopia<AvailableOrder[]>(CLAVE_ORDENES)) ?? [] });
  },

  selectOrder: (order: AvailableOrder) => {
    set({
      orderId: order.id,
      selectedOrder: order,
      workstationId: order.workstation_id,
      workstationName: order.workstation_name ?? get().workstationName,
      selectedOrderCustomFields: order.custom_fields ?? {},
    });
  },

  leaveOrder: () => {
    set({ orderId: null, activeOrder: null, selectedOrder: null, selectedOrderCustomFields: null });
  },

  loadOrder: async (orderId: string) => {
    if (get().isOnline) {
      try {
        const order = await callApiWithTimeout<any>(`/api/v1/production/orders/${orderId}`);
        if (order && order.status) {
          set({
            currentStatus: order.status as ProductionStatus,
            activeOrder: order,
          });
          await guardarCopia(`orden:${orderId}`, order);
          return;
        }
      } catch (error) {
        console.warn('Failed to load real order status from backend:', error);
      }
    }

    // Sin red (o sin respuesta del servidor) se sigue con la copia guardada: el
    // operario tiene que poder apuntar el parte de la orden que ya tenía abierta.
    const guardada = await leerCopia<any>(`orden:${orderId}`);
    if (guardada && guardada.status) {
      set({
        currentStatus: guardada.status as ProductionStatus,
        activeOrder: guardada,
      });
    }
  },

  updateCustomFields: async (orderId: string, customFields: Record<string, any>) => {
    if (!get().isOnline) return;
    try {
      const updatedOrder = await callApiWithTimeout<any>(`/api/v1/production/orders/${orderId}/custom-fields`, {
        method: 'PATCH',
        body: JSON.stringify({ custom_fields: customFields }),
      });
      if (updatedOrder && updatedOrder.id) {
        set({ activeOrder: updatedOrder });
      }
    } catch (error) {
      console.warn('Failed to update custom fields:', error);
    }
  },

  registerWorkBlock: async (type, startTime, endTime, reason, producedQuantity, defectQuantity, observations) => {
    set({ isMutating: true });

    const state = get();
    const orderId = state.orderId;
    const workstationId = state.workstationId;
    const operatorId = state.operatorId;

    if (!orderId || !workstationId || !operatorId) {
      console.error('Cannot register work block: missing operator context (orderId, workstationId, or operatorId)');
      set({ isMutating: false });
      return;
    }

    const block: OfflineWorkBlock = {
      id: generateClientEventId(),
      tenant_id: state.tenantId,
      order_id: orderId,
      workstation_id: workstationId,
      operator_id: operatorId,
      type,
      start_time: startTime,
      end_time: endTime,
      downtime_reason: reason ?? null,
      produced_quantity: producedQuantity,
      defect_quantity: defectQuantity,
      observations: observations ?? null,
      is_offline_event: !state.isOnline,
      client_device_id: typeof navigator !== 'undefined' ? navigator.userAgent : 'unknown-device',
      version: 1,
      device_id: getDeviceId(),
    };

    try {
      await localDb.offlineBlocks.add(block);
      // Actualizamos estado local optimista
      set({ currentStatus: 'in_progress' });
      await loadQueueCounters();
    } finally {
      set({ isMutating: false });
    }
    
    // Call triggerSyncEngine AFTER isMutating is set to false
    void triggerSyncEngine();
  },

  registerQualityCheck: async (measurements, result) => {
    const { orderId, workstationId, tenantId } = get();
    if (!orderId || !workstationId) throw new Error('No hay orden o puesto para el control');
    await localDb.offlineChecks.add({
      id: generateClientEventId(),
      tenant_id: tenantId,
      order_id: orderId,
      workstation_id: workstationId,
      checked_at: new Date().toISOString(),
      measurements,
      result,
    });
    await loadQueueCounters();
    void triggerSyncEngine();
  },
}));

const REINTENTO_INICIAL_MS = 15_000;
const REINTENTO_MAX_MS = 5 * 60_000;
let esperaReintento = REINTENTO_INICIAL_MS;
let temporizadorReintento: ReturnType<typeof setTimeout> | null = null;

function cancelarReintento(): void {
  if (temporizadorReintento) clearTimeout(temporizadorReintento);
  temporizadorReintento = null;
}

function programarReintento(): void {
  cancelarReintento();
  temporizadorReintento = setTimeout(() => {
    temporizadorReintento = null;
    void triggerSyncEngine();
  }, esperaReintento);
  esperaReintento = Math.min(esperaReintento * 2, REINTENTO_MAX_MS);
}

/**
 * Qué hacer cuando un parte no entra:
 * - `rechazado`: el servidor lo ha leído y no lo acepta (4xx). Va a «Con error».
 * - `saltar`: el servidor ha fallado con este parte (5xx). Se queda en cola y se
 *   sigue con los demás, para que uno malo no bloquee a los buenos.
 * - `parar`: no hay servidor o no hay sesión. Se queda en cola y se espera.
 */
function clasificarFallo(error: unknown): 'rechazado' | 'saltar' | 'parar' {
  if (!(error instanceof ApiError)) return 'parar'; // red caída, tiempo agotado o sesión caducada
  if (error.status === 408 || error.status === 429) return 'parar';
  return error.status >= 500 ? 'saltar' : 'rechazado';
}

/** Envía los controles de calidad guardados, con el mismo criterio que los partes. */
async function enviarControles(aplazados: Set<string>): Promise<void> {
  for (;;) {
    const cola = await localDb.offlineChecks.orderBy('checked_at').toArray();
    const control = cola.find((c) => !c.error && !aplazados.has(c.id));
    if (!control) return;
    const { id, order_id, workstation_id, checked_at, measurements } = control;
    try {
      await sendStationCheck({ client_event_id: id, order_id, workstation_id, checked_at, measurements });
      await localDb.offlineChecks.delete(id);
      esperaReintento = REINTENTO_INICIAL_MS;
    } catch (error) {
      const fallo = clasificarFallo(error);
      if (fallo === 'rechazado') {
        await localDb.offlineChecks.update(id, { error: error instanceof Error ? error.message : String(error) });
        continue;
      }
      aplazados.add(id);
      if (fallo === 'parar') return;
    }
  }
}

export async function triggerSyncEngine() {
  const state = useHmiStore.getState();

  if (!state.isOnline || state.isMutating || state.isSyncing) {
    return;
  }

  useHmiStore.setState({ isSyncing: true });
  cancelarReintento();
  const aplazados = new Set<string>();
  let parado = false;

  try {
    for (;;) {
      // Se relee en cada vuelta: el operario puede apuntar otro parte mientras tanto.
      const cola = await localDb.offlineBlocks.orderBy('start_time').toArray();
      const bloque = cola.find((b) => !aplazados.has(b.id));
      if (!bloque) break;

      try {
        await callApiWithTimeout('/api/v1/production/time-logs/sync', {
          method: 'POST',
          body: JSON.stringify(bloque),
        });
        await localDb.offlineBlocks.delete(bloque.id);
        esperaReintento = REINTENTO_INICIAL_MS;
      } catch (error) {
        const fallo = clasificarFallo(error);
        if (fallo !== 'rechazado') {
          aplazados.add(bloque.id);
          if (fallo === 'parar') {
            parado = true;
            break;
          }
          continue;
        }
        await localDb.failedBlocks.put({
          ...bloque,
          version: bloque.version ?? 1,
          device_id: bloque.device_id ?? 'unknown',
          error: error instanceof Error ? error.message : String(error),
        });
        await localDb.offlineBlocks.delete(bloque.id);
      }
    }
    if (!parado) await enviarControles(aplazados);
  } finally {
    useHmiStore.setState({ isSyncing: false });
    await loadQueueCounters();
    if (aplazados.size > 0) programarReintento();
  }
}

/**
 * Reintenta los partes que quedaron en la bandeja de fallos: los devuelve a la
 * cola offline (sin el campo `error`) y dispara el motor de sync. El
 * fingerprint del servidor (migración 039) impede que un reenvío duplicado
 * cree un parte doble.
 */
export async function reintentarFallidos(ids?: string[]): Promise<void> {
  const fallidos = await localDb.failedBlocks.toArray();
  const objetivo = ids?.length ? fallidos.filter((f) => ids.includes(f.id)) : fallidos;

  for (const fallido of objetivo) {
    const { error, ...resto } = fallido;
    void error; // el motivo del fallo queda en el log del navegador; no viaja al servidor
    await localDb.offlineBlocks.add(resto as never);
    await localDb.failedBlocks.delete(fallido.id);
  }

  const controles = (await localDb.offlineChecks.toArray()).filter((c) => c.error && (!ids?.length || ids.includes(c.id)));
  for (const c of controles) await localDb.offlineChecks.update(c.id, { error: undefined });

  if (objetivo.length + controles.length > 0) {
    await loadQueueCounters();
    void triggerSyncEngine();
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    useHmiStore.getState().setOnlineStatus(true);
    esperaReintento = REINTENTO_INICIAL_MS;
    void triggerSyncEngine();
  });

  window.addEventListener('offline', () => {
    useHmiStore.getState().setOnlineStatus(false);
  });
}
