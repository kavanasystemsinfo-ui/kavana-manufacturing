import { create } from 'zustand';
import {
  fetchOrders,
  fetchOrderStatusCounts,
  createOrder,
  updateOrder,
  deleteOrder,
  fetchManufacturingModels,
  fetchWorkstations,
  fetchOrderActivity,
  correctBlock,
  voidBlock,
  fetchWorkstationsStatus,
  type Order,
  type ManufacturingModel,
  type OrderStatusCounts,
  type Workstation,
  type ActivityBlock,
  type CorrectBlockData,
} from '../api/supervisor.js';
import type { WorkstationLive } from '../components/WorkstationBoard.js';
import {
  DEFAULT_ORDER_FILTERS,
  type OrderFilters,
} from '../utils/order-filters.js';
import {
  DEMO_DELETE_NOTICE,
  DEMO_MOVE_NOTICE,
  ORDER_CREATED_NOTICE,
  isDemoReadOnlyError,
  orderMoveNotice,
} from '../utils/demo-readonly.js';

interface SupervisorState {
  orders: Order[];
  /** Órdenes por estado de TODO el histórico (el listado solo trae las abiertas). */
  statusCounts: OrderStatusCounts | null;
  models: ManufacturingModel[];
  workstations: Workstation[];
  workstationStatus: WorkstationLive[];
  activity: ActivityBlock[];
  /** La orden cuya actividad se está viendo. Se guarda aparte porque al cambiar de estado puede salir del listado. */
  activityOrder: Order | null;
  /** «Cargando» y «no se ha podido» no son lo mismo que «no hay nada». */
  activityStatus: 'cargando' | 'lista' | 'error';
  isLoading: boolean;
  error: string | null;
  isPolling: boolean;
  /** Filtros aplicados en el servidor: son los mismos para los dos temas. */
  filters: OrderFilters;
  /** Quedan órdenes por traer con los filtros actuales. */
  hasMore: boolean;
  /** Aviso neutro (movimiento hecho, o movimiento que la demo no guarda). */
  notice: string | null;

  loadOrders: () => Promise<void>;
  loadMoreOrders: () => Promise<void>;
  setFilters: (patch: Partial<OrderFilters>) => void;
  clearNotice: () => void;
  loadModels: () => Promise<void>;
  loadWorkstations: () => Promise<void>;
  loadWorkstationStatus: () => Promise<void>;
  /** Abre la actividad de una orden o, si ya es la abierta, la pone al día sin que parpadee. */
  loadOrderActivity: (orderId: string) => Promise<void>;
  closeOrderActivity: () => void;
  /** Corrige un parte, o lo anula con `cambios` a null. Devuelve el motivo si no se ha podido. */
  changeBlock: (block: ActivityBlock, reason: string, cambios: Omit<CorrectBlockData, 'version' | 'reason'> | null) => Promise<string | null>;
  addOrder: (data: { model_id: string; workstation_id: string; quantity: number; custom_fields?: Record<string, unknown> }) => Promise<void>;
  changeOrderStatus: (orderId: string, status: string) => Promise<void>;
  removeOrder: (orderId: string) => Promise<void>;
  startPolling: () => void;
  stopPolling: () => void;
}

let pollingInterval: ReturnType<typeof setInterval> | null = null;
/** La última petición de actividad: una respuesta anterior que llega tarde no la pisa. */
let ultimaActividad = 0;

export const useSupervisorStore = create<SupervisorState>((set, get) => ({
  orders: [],
  statusCounts: null,
  models: [],
  workstations: [],
  workstationStatus: [],
  activity: [],
  activityOrder: null,
  activityStatus: 'lista',
  isLoading: false,
  error: null,
  isPolling: false,
  filters: { ...DEFAULT_ORDER_FILTERS },
  hasMore: false,
  notice: null,

  loadOrders: async () => {
    try {
      const filters = get().filters;
      const orders = await fetchOrders(filters);
      const abierta = get().activityOrder;
      set({
        orders,
        hasMore: orders.length >= filters.limit,
        activityOrder: orders.find((o) => o.id === abierta?.id) ?? abierta,
      });
    } catch (err) {
      set({ error: err instanceof Error ? err.message : 'Error loading orders' });
    }
    // Las tarjetas cuentan sobre todo el histórico; si falla se quedan con el último valor.
    try {
      set({ statusCounts: await fetchOrderStatusCounts() });
    } catch {
      /* sin recuentos, las tarjetas usan el listado abierto */
    }
  },

  loadMoreOrders: async () => {
    const { filters, orders } = get();
    try {
      const siguiente = await fetchOrders({ ...filters, offset: orders.length });
      set({
        orders: [...orders, ...siguiente],
        hasMore: siguiente.length >= filters.limit,
      });
    } catch (err) {
      set({ error: err instanceof Error ? err.message : 'Error loading orders' });
    }
  },

  setFilters: (patch) => {
    set({ filters: { ...get().filters, ...patch } });
    void get().loadOrders();
  },

  clearNotice: () => set({ notice: null }),

  loadModels: async () => {
    try {
      const models = await fetchManufacturingModels();
      set({ models });
    } catch (err) {
      console.error('Error loading models:', err);
    }
  },

  loadWorkstations: async () => {
    try {
      const workstations = await fetchWorkstations();
      set({ workstations });
    } catch (err) {
      console.error('Error loading workstations:', err);
    }
  },

  loadWorkstationStatus: async () => {
    try {
      const workstationStatus = await fetchWorkstationsStatus();
      set({ workstationStatus });
    } catch (err) {
      console.error('Error loading workstation status:', err);
    }
  },

  loadOrderActivity: async (orderId: string) => {
    const { activityOrder, orders, activityStatus } = get();
    if (activityOrder?.id !== orderId) {
      // Sin esto se veían los partes de la orden anterior, o «sin actividad», hasta que contestaba.
      set({ activity: [], activityStatus: 'cargando', activityOrder: orders.find((o) => o.id === orderId) ?? null });
    } else if (activityStatus === 'error') {
      set({ activityStatus: 'cargando' });
    }
    const peticion = ++ultimaActividad;
    try {
      const activity = await fetchOrderActivity(orderId);
      if (peticion === ultimaActividad) set({ activity, activityStatus: 'lista' });
    } catch (err) {
      console.error('Error loading activity:', err);
      // Si ya se veían los partes, un fallo al refrescar no los quita.
      if (peticion === ultimaActividad && get().activityStatus === 'cargando') set({ activityStatus: 'error' });
    }
  },

  closeOrderActivity: () => {
    ultimaActividad++;
    set({ activity: [], activityOrder: null, activityStatus: 'lista' });
  },

  changeBlock: async (block, reason, cambios) => {
    const data = { version: block.version, reason };
    const orderId = get().activityOrder?.id;
    let problema: string | null = null;
    try {
      const { order } = await (cambios ? correctBlock(block.id, { ...data, ...cambios }) : voidBlock(block.id, data));
      const alDia = <T extends Order | null>(o: T): T => (o?.id === order.id ? { ...o, ...order } : o);
      set({ orders: get().orders.map(alDia), activityOrder: alDia(get().activityOrder) });
    } catch (err) {
      problema = err instanceof Error ? err.message : 'No se ha podido guardar el cambio. Inténtalo de nuevo.';
    }
    // También si se ha rechazado: lo normal es que otra persona lo haya cambiado y haya que verlo.
    await Promise.all([get().loadOrders(), orderId && get().loadOrderActivity(orderId)]);
    return problema;
  },

  addOrder: async (data) => {
    set({ isLoading: true, error: null, notice: null });
    try {
      await createOrder(data);
      const orders = await fetchOrders(get().filters);
      set({ orders, isLoading: false, notice: ORDER_CREATED_NOTICE });
    } catch (err) {
      set({ error: err instanceof Error ? err.message : 'Error creating order', isLoading: false });
    }
  },

  /**
   * Cambio de estado. La tarjeta se recoloca al soltarla (movimiento optimista)
   * en vez de esperar a la red: en una pantalla de planta el gesto tiene que
   * responder al instante. Si el backend lo rechaza por el blindaje de la demo,
   * no es un error del usuario: se avisa en neutro y se recarga el estado real.
   */
  changeOrderStatus: async (orderId, status) => {
    const previas = get().orders;
    const movida = previas.find((o) => o.id === orderId);
    set({
      error: null,
      notice: null,
      orders: previas.map((o) =>
        o.id === orderId ? { ...o, status: status as Order['status'] } : o
      ),
    });
    try {
      await updateOrder(orderId, { status });
      const orders = await fetchOrders(get().filters);
      set({ orders, notice: orderMoveNotice(movida?.code, status) });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Error updating order';
      if (isDemoReadOnlyError(message)) {
        // El gesto es válido; lo que no persiste es el cambio.
        set({ orders: previas, notice: DEMO_MOVE_NOTICE });
      } else {
        set({ orders: previas, error: message });
      }
    }
  },

  removeOrder: async (orderId) => {
    set({ error: null, notice: null });
    try {
      await deleteOrder(orderId);
      const orders = await fetchOrders(get().filters);
      set({ orders });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Error deleting order';
      set(isDemoReadOnlyError(message) ? { notice: DEMO_DELETE_NOTICE } : { error: message });
    }
  },

  startPolling: () => {
    if (pollingInterval) return;
    set({ isPolling: true });
    pollingInterval = setInterval(() => {
      void get().loadOrders();
      void get().loadWorkstationStatus();
      const abierta = get().activityOrder;
      if (abierta) void get().loadOrderActivity(abierta.id);
    }, 10000);
  },

  stopPolling: () => {
    if (pollingInterval) {
      clearInterval(pollingInterval);
      pollingInterval = null;
    }
    set({ isPolling: false });
  },
}));