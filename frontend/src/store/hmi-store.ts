import { create } from 'zustand';
import { sendStationCheck } from '../api/quality.js';
import type { MedidasCalidad, ResultadoCalidad } from '../utils/quality-rules.js';
import { localDb, type OfflineWorkBlock, type OpenStop } from '../db/local-db.js';
import { fetchMyTimeLogs, type MyTimeLog } from '../api/my-time-logs.js';
import { finDeParada, inicioDeParada, repartir, trozosDeProduccion, type ParteGuardado } from '../utils/paradas.js';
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
  /** Objetivo del producto por hora y si el puesto hace avanzar la orden. Una copia antigua no los trae. */
  target_rate?: number | string | null;
  counts_output?: boolean | null;
  created_at: string;
  updated_at: string;
}

export interface ParteDeProduccion {
  inicio: Date;
  fin: Date;
  buenas: number;
  defectos: number;
  observaciones: string | null;
}

/** Qué ha pasado al reanudar. `sin_tiempo`: el último parte ya contaba ese rato y no queda parada que guardar. */
export type FinDeParada = { resultado: 'guardada' | 'ninguna' } | { resultado: 'sin_tiempo'; hasta: string };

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
  
  /** La parada en curso de este operario, aunque la pulsara en otra orden. */
  openStop: OpenStop | null;
  /** Sus partes: los últimos que ha traído el servidor y los que esperan en la cola. */
  ownBlocks: ParteGuardado[];
  /** Lo que hay en la cola del dispositivo sin enviar, sea de quien sea. */
  cola: OfflineWorkBlock[];
  /** Sube cada vez que se vuelve a preguntar al servidor: las listas de partes se piden de nuevo. */
  puestaAlDia: number;
  /** La versión más nueva que se conoce de cada orden: nada más viejo la pisa. */
  ordenesVistas: Record<string, OrdenRecibida>;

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
  /** Cuenta lo que queda sin enviar en el dispositivo; en memoria no sobrevive a una recarga. */
  recontarCola: () => Promise<void>;
  /** Recupera la parada en curso y los partes propios; con red, también los del servidor. */
  loadOwnBlocks: () => Promise<void>;
  startStop: (reason: string) => Promise<void>;
  endStop: () => Promise<FinDeParada>;
  /** Registra el parte sin las paradas que caigan dentro. Devuelve el motivo si no se puede registrar. */
  registerProduction: (parte: ParteDeProduccion) => Promise<string | null>;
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
  await refrescarPropios();
}

/** El operario de la sesión. Se mira el token para no esperar al servidor al recargar. */
function operarioActual(): string {
  return useHmiStore.getState().operatorId ?? getTenantContextFromToken().userId;
}

// Los partes propios hacen falta para no mandar tiempos que se pisen. La copia se
// guarda en el dispositivo y el motor de envío apunta en ella cada parte que
// entrega, así que sin red sigue estando completa.
const HORAS_PROPIOS = 48;
const ESPERA_PROPIOS_MS = 3_000;
/** De quién se han traído ya los partes desde que se abrió la pantalla. */
let propiosCargadosDe: string | null = null;

const clavePropios = (operario: string) => `mis-partes:${operario}`;

function comoParte(b: OfflineWorkBlock): MyTimeLog {
  return {
    id: b.id,
    order_id: b.order_id,
    workstation_id: b.workstation_id,
    operator_id: b.operator_id,
    type: b.type,
    downtime_reason: b.downtime_reason,
    start_time: b.start_time,
    end_time: b.end_time,
    produced_quantity: b.produced_quantity ?? null,
    defect_quantity: b.defect_quantity ?? null,
    observations: b.observations ?? null,
    is_offline_event: b.is_offline_event,
  };
}

/** Lo guardado del servidor más la cola. Se llama siempre dentro de una transacción. */
async function propiosEnBase(operario: string): Promise<ParteGuardado[]> {
  const copia = await localDb.snapshots.get(clavePropios(operario));
  const guardados = (copia?.payload as ParteGuardado[] | undefined) ?? [];
  const ids = new Set(guardados.map((b) => b.id));
  const cola = (await localDb.offlineBlocks.toArray()).filter((b) => b.operator_id === operario && !ids.has(b.id));
  return [...guardados, ...cola.map(comoParte)];
}

async function guardarPropios(operario: string, payload: ParteGuardado[]): Promise<void> {
  await localDb.snapshots.put({
    id: clavePropios(operario),
    tenantId: useHmiStore.getState().tenantId,
    payload,
    updatedAt: new Date().toISOString(),
  });
}

async function refrescarPropios(): Promise<void> {
  const operario = operarioActual();
  const [openStop, ownBlocks, cola] = await localDb.transaction('r', localDb.openStops, localDb.offlineBlocks, localDb.snapshots, async () => [
    (await localDb.openStops.get(operario)) ?? null,
    await propiosEnBase(operario),
    await localDb.offlineBlocks.toArray(),
  ] as const);
  useHmiStore.setState({ openStop, ownBlocks, cola });
}

/** Saca de la cola un parte que ya tiene el servidor y lo apunta en la copia, sin un hueco en medio. */
async function pasarAEnviado(bloque: OfflineWorkBlock): Promise<void> {
  await localDb.transaction('rw', localDb.offlineBlocks, localDb.snapshots, async () => {
    const copia = await localDb.snapshots.get(clavePropios(bloque.operator_id));
    const guardados = ((copia?.payload as ParteGuardado[] | undefined) ?? []).filter((b) => b.id !== bloque.id);
    await guardarPropios(bloque.operator_id, [...guardados, { ...comoParte(bloque), enviado: Date.now() }]);
    await localDb.offlineBlocks.delete(bloque.id);
  });
}

/** Recién abierta la pantalla, un momento de espera para saber qué partes hay ya en el servidor. */
async function esperarPropios(): Promise<void> {
  if (!useHmiStore.getState().isOnline || propiosCargadosDe === operarioActual()) return;
  await Promise.race([useHmiStore.getState().loadOwnBlocks(), esperar(ESPERA_PROPIOS_MS)]);
}

const esperar = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Lo que llevan igual todos los partes que salen de esta tablet. */
function firmaDelDispositivo() {
  return {
    is_offline_event: !useHmiStore.getState().isOnline,
    client_device_id: typeof navigator !== 'undefined' ? navigator.userAgent : 'unknown-device',
    version: 1,
    device_id: getDeviceId(),
  };
}

/** Pasa la parada en curso a la cola, todo o nada: un doble toque encuentra la tabla vacía y no hace nada. */
async function cerrarParada(operario: string, ahora: Date): Promise<FinDeParada & { parada?: OpenStop; bloque?: OfflineWorkBlock }> {
  return localDb.transaction('rw', localDb.openStops, localDb.offlineBlocks, async () => {
    const parada = await localDb.openStops.get(operario);
    if (!parada) return { resultado: 'ninguna' };
    await localDb.openStops.delete(operario);
    const fin = finDeParada(parada, ahora);
    if (!fin) return { resultado: 'sin_tiempo', hasta: parada.start_time, parada };
    const bloque: OfflineWorkBlock = {
      id: parada.id,
      tenant_id: parada.tenant_id,
      order_id: parada.order_id,
      workstation_id: parada.workstation_id,
      operator_id: parada.operator_id,
      type: 'parada',
      start_time: parada.start_time,
      end_time: fin.toISOString(),
      downtime_reason: parada.downtime_reason,
      produced_quantity: 0,
      defect_quantity: 0,
      observations: null,
      ...firmaDelDispositivo(),
    };
    await localDb.offlineBlocks.add(bloque);
    return { resultado: 'guardada', parada, bloque };
  });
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

/** Lo que se sabe de una orden venga de donde venga: del envío, de la orden suelta, de la lista o de una copia. */
type OrdenRecibida = { id: string; status: string; updated_at?: string };

/**
 * Apunta lo que llega y devuelve lo que vale. Una respuesta pedida antes de un envío
 * puede llegar después: por `updated_at` se sabe que es vieja y solo completa lo que falte.
 */
function conocer<T extends OrdenRecibida>(llegan: T[]): T[] {
  const vistas = { ...useHmiStore.getState().ordenesVistas };
  const buenas = llegan.map((llega) => {
    const vista = vistas[llega.id];
    const vieja = vista && Date.parse(llega.updated_at ?? '') < Date.parse(vista.updated_at ?? '');
    const buena = (vieja ? { ...llega, ...vista } : llega) as T;
    vistas[llega.id] = buena;
    return buena;
  });
  useHmiStore.setState({ ordenesVistas: vistas });
  return buenas;
}

/** El servidor solo lista pendientes y en curso: completadas y anuladas salen de la cola. */
const sigueEnCola = (orden: { status: string }) => orden.status !== 'completed' && orden.status !== 'cancelled';

/** La lista con esa orden al día, conservando producto, puesto y lo que la respuesta no trae. */
function conOrden(lista: AvailableOrder[], orden: OrdenRecibida): AvailableOrder[] {
  return lista.flatMap((o) => {
    if (o.id !== orden.id) return [o];
    return sigueEnCola(orden) ? [{ ...o, ...orden } as AvailableOrder] : [];
  });
}

const alDiaParaLaCola = (lista: AvailableOrder[]) => conocer(lista).filter(sigueEnCola);

const leerCola = async () => alDiaParaLaCola((await leerCopia<AvailableOrder[]>(CLAVE_ORDENES)) ?? []);

/**
 * Lleva una orden recibida del servidor a la pantalla (si es la abierta), a la cola
 * y a las copias del dispositivo, para que recargar sin red enseñe lo mismo.
 */
async function aplicarOrden(llega: ProductionOrder | null | undefined): Promise<void> {
  if (!llega?.id || !llega.status) return;
  const [orden] = conocer([llega]);
  const { orderId, activeOrder, availableOrders } = useHmiStore.getState();
  useHmiStore.setState({
    availableOrders: conOrden(availableOrders, orden),
    ...(orderId === orden.id && {
      activeOrder: { ...(activeOrder?.id === orden.id ? activeOrder : null), ...orden },
      currentStatus: orden.status,
    }),
  });
  await guardarCopia(`orden:${orden.id}`, orden);
  // De una vez: al volver la red coinciden el envío y la lista, y no deben pisarse la copia.
  await localDb.transaction('rw', localDb.snapshots, async () => {
    const lista = await leerCopia<AvailableOrder[]>(CLAVE_ORDENES);
    if (lista) await guardarCopia(CLAVE_ORDENES, conOrden(lista, orden));
  });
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
  openStop: null,
  ownBlocks: [],
  cola: [],
  puestaAlDia: 0,
  ordenesVistas: {},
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
      // Con órdenes ya en pantalla se refresca por detrás: «Cargando órdenes...» la haría parpadear.
      set({ isLoadingOrders: get().availableOrders.length === 0 });
      try {
        // Con el servidor arrancando en frío la primera respuesta tarda más de 15 s.
        const orders = await callApiWithTimeout<AvailableOrder[]>('/api/v1/orders/available', {}, ORDERS_TIMEOUT_MS);
        if (seq > get().ordersFreshSeq) {
          const lista = alDiaParaLaCola(orders ?? []);
          set({ availableOrders: lista, ordersFreshSeq: seq });
          await guardarCopia(CLAVE_ORDENES, lista);
        }
      } catch (error) {
        console.warn('Failed to load available orders:', error);
        // Si otra petición ya trajo datos del servidor, la copia local sería más vieja.
        if (get().ordersFreshSeq === 0) {
          set({ availableOrders: await leerCola() });
        }
      } finally {
        if (seq === ordersSeq) set({ isLoadingOrders: false });
      }
      return;
    }

    set({ availableOrders: await leerCola() });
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
    const estabaEnUna = get().orderId !== null;
    set({ orderId: null, activeOrder: null, selectedOrder: null, selectedOrderCustomFields: null });
    // La orden la comparten varios puestos y turnos: al volver a la cola se pide de nuevo.
    if (estabaEnUna) ponerAlDia();
  },

  loadOrder: async (orderId: string) => {
    // Si mientras llega se ha abierto otra, esta ya no va a la pantalla.
    const mostrar = (order: ProductionOrder) => {
      if ((get().orderId ?? orderId) === orderId) set({ currentStatus: order.status, activeOrder: order });
    };

    if (get().isOnline) {
      try {
        const order = await callApiWithTimeout<any>(`/api/v1/production/orders/${orderId}`);
        if (order && order.status) {
          const [buena] = conocer<ProductionOrder>([order]);
          mostrar(buena);
          await aplicarOrden(buena);
          return;
        }
      } catch (error) {
        console.warn('Failed to load real order status from backend:', error);
      }
    }

    // Sin red (o sin respuesta del servidor) se sigue con la copia guardada: el
    // operario tiene que poder apuntar el parte de la orden que ya tenía abierta.
    const guardada = await leerCopia<any>(`orden:${orderId}`);
    // Si la lista trajo después algo más nuevo de esta orden, manda eso.
    if (guardada && guardada.status) mostrar(conocer<ProductionOrder>([guardada])[0]);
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

  recontarCola: () => loadQueueCounters(),

  loadOwnBlocks: async () => {
    await refrescarPropios();
    if (!get().isOnline) return;
    const operario = operarioActual();
    const pedido = Date.now();
    try {
      // Más que el turno en curso: un parte puede empezar en el anterior, y con la
      // planta cerrada la ventana de turno ya no incluye el día de hoy.
      const logs = await fetchMyTimeLogs({
        from: new Date(pedido - HORAS_PROPIOS * 3_600_000).toISOString(),
        to: new Date(pedido + 3_600_000).toISOString(),
      });
      await localDb.transaction('rw', localDb.snapshots, async () => {
        const copia = await localDb.snapshots.get(clavePropios(operario));
        const ids = new Set(logs.map((l) => l.id));
        const posteriores = ((copia?.payload as ParteGuardado[] | undefined) ?? []).filter((b) => (b.enviado ?? 0) >= pedido && !ids.has(b.id));
        await guardarPropios(operario, [...logs, ...posteriores]);
      });
      propiosCargadosDe = operario;
    } catch (error) {
      console.warn('No se han podido traer los partes propios; se sigue con la copia:', error);
      return;
    }
    await refrescarPropios();
  },

  startStop: async (reason) => {
    const ahora = new Date(); // la hora del toque, no la de cuando acabe de guardarse
    const { orderId, workstationId } = get();
    const operario = operarioActual();
    if (!orderId || !workstationId) throw new Error('No hay orden o puesto para la parada');
    set({ isMutating: true });
    try {
      await esperarPropios();
      await localDb.transaction('rw', localDb.openStops, localDb.offlineBlocks, localDb.snapshots, async () => {
        if (await localDb.openStops.get(operario)) return; // doble toque: vale la primera
        const { inicio, retrasada } = inicioDeParada(ahora, await propiosEnBase(operario));
        await localDb.openStops.add({
          operator_id: operario,
          id: generateClientEventId(),
          tenant_id: getTenantContextFromToken().tenantId,
          order_id: orderId,
          workstation_id: workstationId,
          downtime_reason: reason.slice(0, 255), // lo que admite el servidor
          start_time: inicio.toISOString(),
          retrasada,
        });
      });
      await refrescarPropios();
    } finally {
      set({ isMutating: false });
    }
    void triggerSyncEngine();
  },

  endStop: async () => {
    const ahora = new Date();
    set({ isMutating: true });
    try {
      const cierre = await cerrarParada(operarioActual(), ahora);
      await loadQueueCounters();
      return cierre;
    } finally {
      set({ isMutating: false });
      void triggerSyncEngine();
    }
  },

  registerProduction: async (parte) => {
    const { orderId, workstationId, operatorId, tenantId } = get();
    if (!orderId || !workstationId || !operatorId) {
      return 'Todavía no se ha cargado tu puesto. Espera un momento y vuelve a intentarlo.';
    }
    set({ isMutating: true });
    try {
      await esperarPropios();
      const guardado = await localDb.transaction('rw', localDb.offlineBlocks, localDb.openStops, localDb.snapshots, async () => {
        const abierta = (await localDb.openStops.get(operatorId)) ?? null;
        const trozos = trozosDeProduccion(parte, await propiosEnBase(operatorId), abierta);
        const buenas = repartir(parte.buenas, trozos);
        const defectos = repartir(parte.defectos, trozos);
        await localDb.offlineBlocks.bulkAdd(trozos.map(([inicio, fin], i): OfflineWorkBlock => ({
          id: generateClientEventId(),
          tenant_id: tenantId,
          order_id: orderId,
          workstation_id: workstationId,
          operator_id: operatorId,
          type: 'produccion',
          start_time: new Date(inicio).toISOString(),
          end_time: new Date(fin).toISOString(),
          downtime_reason: null,
          produced_quantity: buenas[i],
          defect_quantity: defectos[i],
          observations: i === trozos.length - 1 ? parte.observaciones : null,
          ...firmaDelDispositivo(),
        })));
        return trozos.length > 0;
      });
      if (!guardado) return 'En ese tramo estabas en parada, así que no hay producción que registrar. Revisa las horas.';
      // Actualizamos estado local optimista
      set({ currentStatus: 'in_progress' });
      await loadQueueCounters();
      return null;
    } finally {
      // Con isMutating puesto, el motor no arranca: primero se quita.
      set({ isMutating: false });
      void triggerSyncEngine();
    }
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

      let respuesta: unknown;
      try {
        respuesta = await callApiWithTimeout('/api/v1/production/time-logs/sync', {
          method: 'POST',
          body: JSON.stringify(bloque),
        });
        await pasarAEnviado(bloque);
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
        continue;
      }

      // La respuesta trae la orden ya sumada. El parte está enviado aunque esto falle.
      try {
        await refrescarPropios();
        await aplicarOrden((respuesta as { order?: ProductionOrder } | undefined)?.order);
      } catch (error) {
        console.warn('Parte enviado, pero no se ha podido actualizar la pantalla:', error);
      }
    }
    if (!parado) await enviarControles(aplazados);
  } finally {
    useHmiStore.setState({ isSyncing: false });
    await loadQueueCounters();
    if (aplazados.size > 0) programarReintento();
  }
}

/** Una sola petición a la vez de cada cosa: recuperar la red y reabrir la pestaña suelen coincidir. */
const enCurso = new Map<string, Promise<void>>();
function sinRepetir(clave: string, pedir: () => Promise<void>): void {
  if (enCurso.has(clave)) return;
  enCurso.set(clave, pedir().finally(() => enCurso.delete(clave)));
}

/**
 * Trae lo que hayan hecho otros puestos y turnos con la orden abierta y la cola, y lo que
 * un supervisor haya corregido o anulado en los partes propios. Se llama al recuperar la
 * red, al volver a verse la pantalla y al volver a la cola; nunca por temporizador, porque
 * la demo vive en un servidor gratuito que así podría dormirse.
 */
export function ponerAlDia(): void {
  const { isOnline, orderId, loadOrder, loadOwnBlocks, puestaAlDia } = useHmiStore.getState();
  if (!isOnline) return;
  useHmiStore.setState({ puestaAlDia: puestaAlDia + 1 });
  sinRepetir('cola', () => useHmiStore.getState().loadAvailableOrders());
  sinRepetir('propios', loadOwnBlocks);
  if (orderId) sinRepetir(`orden:${orderId}`, () => loadOrder(orderId));
}

/** Cuánto se espera al servidor al salir con una parada abierta. */
const ESPERA_AL_SALIR_MS = 5_000;

export interface SalidaConParada {
  /** El último parte ya contaba ese rato: no hay parada que guardar. Hora ISO hasta la que llega. */
  sinTiempoHasta: string | null;
  /** El operario se queda: vuelve a estar en parada. */
  deshacer: () => Promise<void>;
}

/** Al salir, la parada en curso acaba a esa hora. Con red se intenta enviar antes de que se borre lo local. */
export async function cerrarParadaAlSalir(): Promise<SalidaConParada | null> {
  const operario = operarioActual();
  const cierre = await cerrarParada(operario, new Date());
  const { parada, bloque } = cierre;
  if (!parada) return null;
  await loadQueueCounters();

  if (bloque && useHmiStore.getState().isOnline) {
    const limite = Date.now() + ESPERA_AL_SALIR_MS;
    // Si ya había un envío en marcha, recoge también esta parada antes de acabar.
    while (useHmiStore.getState().isSyncing && Date.now() < limite) await esperar(100);
    await Promise.race([triggerSyncEngine(), esperar(Math.max(0, limite - Date.now()))]);
  }

  const deshacer = async () => {
    const enviando = useHmiStore.getState().isSyncing;
    useHmiStore.setState({ isMutating: true }); // que el motor no la coja mientras se recupera
    try {
      await localDb.transaction('rw', localDb.openStops, localDb.offlineBlocks, async () => {
        if (!bloque) return void (await localDb.openStops.put(parada));
        if (!enviando && (await localDb.offlineBlocks.get(bloque.id))) {
          await localDb.offlineBlocks.delete(bloque.id);
          await localDb.openStops.put(parada);
          return;
        }
        // Ya ha salido hacia el servidor: la parada sigue donde se cortó.
        await localDb.openStops.put({ ...parada, id: generateClientEventId(), start_time: bloque.end_time, retrasada: false });
      });
    } finally {
      useHmiStore.setState({ isMutating: false });
    }
    await loadQueueCounters();
    void triggerSyncEngine();
  };
  return { sinTiempoHasta: cierre.resultado === 'sin_tiempo' ? cierre.hasta : null, deshacer };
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
