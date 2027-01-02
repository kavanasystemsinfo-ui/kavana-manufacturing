import { useEffect, useState } from 'react';
import { useSupervisorStore } from '../store/supervisor-store.js';
import { listIncidencias, updateIncidencia, deleteIncidencia } from '../api/admin-entities.js';
import type { Incidencia } from '../api/admin-entities.js';
import { incidenciaMoveNotice } from '../utils/incidencia-notice.js';
import { DEMO_DELETE_NOTICE, isDemoReadOnlyError } from '../utils/demo-readonly.js';
import type { OrderFilters } from '../utils/order-filters.js';
import { fetchCriticalStock, type Material } from '../api/supervisor.js';

export type SupervisorTab = 'resumen' | 'live' | 'orders' | 'workstations' | 'incidencias' | 'oee';

export interface SupervisorPanelState {
  // Estado del store (Zustand)
  orders: ReturnType<typeof useSupervisorStore.getState>['orders'];
  statusCounts: ReturnType<typeof useSupervisorStore.getState>['statusCounts'];
  models: ReturnType<typeof useSupervisorStore.getState>['models'];
  workstations: ReturnType<typeof useSupervisorStore.getState>['workstations'];
  workstationStatus: ReturnType<typeof useSupervisorStore.getState>['workstationStatus'];
  activity: ReturnType<typeof useSupervisorStore.getState>['activity'];
  activityOrder: ReturnType<typeof useSupervisorStore.getState>['activityOrder'];
  activityStatus: ReturnType<typeof useSupervisorStore.getState>['activityStatus'];
  reloadActivity: () => void;
  changeBlock: ReturnType<typeof useSupervisorStore.getState>['changeBlock'];
  isLoading: boolean;
  error: string | null;
  /** Filtros de órdenes aplicados en servidor (compartidos por los dos temas). */
  filters: OrderFilters;
  setFilters: (patch: Partial<OrderFilters>) => void;
  hasMore: boolean;
  loadMoreOrders: () => Promise<void>;
  /** Aviso neutro del almacén: movimiento hecho o movimiento que la demo no guarda. */
  orderNotice: string | null;
  clearOrderNotice: () => void;
  criticalStock: Material[];
  criticalStockLoading: boolean;
  criticalStockError: string | null;
  // Estado local
  showForm: boolean;
  setShowForm: (v: boolean) => void;
  selectedModel: string;
  setSelectedModel: (v: string) => void;
  selectedWorkstation: string;
  setSelectedWorkstation: (v: string) => void;
  quantity: string;
  setQuantity: (v: string) => void;
  orderNumber: string;
  setOrderNumber: (v: string) => void;
  measurement: string;
  setMeasurement: (v: string) => void;
  material: string;
  setMaterial: (v: string) => void;
  notes: string;
  setNotes: (v: string) => void;
  activeTab: SupervisorTab;
  setActiveTab: (v: SupervisorTab) => void;
  expandedOrder: string | null;
  setExpandedOrder: (v: string | null) => void;
  // Incidencias
  incidencias: Incidencia[];
  incidenciasLoading: boolean;
  incidenciasError: string | null;
  /** Confirmación transitoria del último movimiento en el tablero. */
  incidenciaNotice: string | null;
  // Acciones
  handleSubmit: (e: React.FormEvent) => Promise<void>;
  handleToggleExpand: (orderId: string) => void;
  changeOrderStatus: (orderId: string, status: string) => Promise<void>;
  removeOrder: (orderId: string) => Promise<void>;
  changeIncidenciaStatus: (id: string, status: string) => Promise<void>;
  removeIncidencia: (id: string) => Promise<void>;
  loadOrders: () => Promise<void>;
}

export function useSupervisorPanel(): SupervisorPanelState {
  const store = useSupervisorStore();

  const [showForm, setShowForm] = useState(false);
  const [selectedModel, setSelectedModel] = useState('');
  const [selectedWorkstation, setSelectedWorkstation] = useState('');
  const [quantity, setQuantity] = useState('');
  const [orderNumber, setOrderNumber] = useState('');
  const [measurement, setMeasurement] = useState('');
  const [material, setMaterial] = useState('');
  const [notes, setNotes] = useState('');
  const [activeTab, setActiveTab] = useState<SupervisorTab>('resumen');
  const [expandedOrder, setExpandedOrder] = useState<string | null>(null);
  const [incidencias, setIncidencias] = useState<Incidencia[]>([]);
  const [incidenciasLoading, setIncidenciasLoading] = useState(false);
  const [incidenciasError, setIncidenciasError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
const [criticalStock, setCriticalStock] = useState<Material[]>([]);
const [criticalStockLoading, setCriticalStockLoading] = useState(false);
const [criticalStockError, setCriticalStockError] = useState<string | null>(null);

  // El aviso se borra solo: es una confirmación de un movimiento, no un estado
  // que el supervisor tenga que cerrar a mano.
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 4000);
    return () => clearTimeout(timer);
  }, [notice]);

  // El aviso de órdenes también se borra solo: confirma un movimiento, no es un
  // estado que el supervisor tenga que cerrar a mano.
  useEffect(() => {
    if (!store.notice) return;
    const timer = setTimeout(() => store.clearNotice(), 8000);
    return () => clearTimeout(timer);
  }, [store.notice, store.clearNotice]);

  useEffect(() => {
    if (activeTab !== 'incidencias') return;
    let cancelled = false;
    setIncidenciasLoading(true);
    setIncidenciasError(null);
    listIncidencias()
      .then((data) => { if (!cancelled) setIncidencias(data); })
      .catch(() => { if (!cancelled) setIncidenciasError('Error al cargar incidencias'); })
      .finally(() => { if (!cancelled) setIncidenciasLoading(false); });
    return () => { cancelled = true; };
  }, [activeTab]);

  // Carga inicial al montar: el contador de la pestaña debe ser real desde el
  // primer render (antes nacía en 0 y solo se rellenaba al entrar en la pestaña).
  useEffect(() => {
    let cancelled = false;
    setIncidenciasLoading(true);
    setIncidenciasError(null);
    listIncidencias()
      .then((data) => { if (!cancelled) setIncidencias(data); })
      .catch(() => { if (!cancelled) setIncidenciasError('Error al cargar incidencias'); })
      .finally(() => { if (!cancelled) setIncidenciasLoading(false); });
    return () => { cancelled = true; };
  }, []);


  // Fetch critical stock on mount
  useEffect(() => {
    let cancelled = false;
    setCriticalStockLoading(true);
    setCriticalStockError(null);
    fetchCriticalStock()
      .then((data) => { if (!cancelled) setCriticalStock(data); })
      .catch(() => { if (!cancelled) setCriticalStockError('Error al cargar stock crítico'); })
      .finally(() => { if (!cancelled) setCriticalStockLoading(false); });
    return () => { cancelled = true; };
  }, []);


  useEffect(() => {
    void store.loadOrders();
    void store.loadModels();
    void store.loadWorkstations();
    void store.loadWorkstationStatus();
    store.startPolling();
    return () => store.stopPolling();
  }, []);

  useEffect(() => {
    if (expandedOrder) void store.loadOrderActivity(expandedOrder);
    else store.closeOrderActivity();
  }, [expandedOrder]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedModel || !selectedWorkstation || !quantity) return;
    await store.addOrder({
      model_id: selectedModel,
      workstation_id: selectedWorkstation,
      quantity: Number(quantity),
      custom_fields: {
        ...(orderNumber ? { numero_orden: orderNumber } : {}),
        ...(measurement ? { medida: measurement } : {}),
        ...(material ? { material } : {}),
        ...(notes ? { notas: notes } : {}),
      },
    });
    setSelectedModel('');
    setSelectedWorkstation('');
    setQuantity('');
    setOrderNumber('');
    setMeasurement('');
    setMaterial('');
    setNotes('');
    setShowForm(false);
  };

  const handleToggleExpand = (orderId: string) => {
    setExpandedOrder(expandedOrder === orderId ? null : orderId);
  };

  const reloadIncidencias = async () => {
    try {
      const data = await listIncidencias();
      setIncidencias(data);
      setIncidenciasError(null);
    } catch {
      setIncidenciasError('Error al recargar incidencias');
    }
  };

  const changeIncidenciaStatus = async (id: string, status: string) => {
    try {
      const title = incidencias.find((inc) => inc.id === id)?.title ?? 'Incidencia';
      await updateIncidencia(id, { status });
      await reloadIncidencias();
      // El tablero se recoloca solo; sin este aviso, mover una tarjeta parece
      // no haber hecho nada hasta que se mira la columna de destino.
      setNotice(incidenciaMoveNotice(title, status));
    } catch {
      setIncidenciasError('No se pudo cambiar el estado de la incidencia');
    }
  };

  const removeIncidencia = async (id: string) => {
    try {
      await deleteIncidencia(id);
      await reloadIncidencias();
    } catch (err) {
      const message = err instanceof Error ? err.message : '';
      // En la demo el borrado del histórico está blindado: no es un fallo, es
      // una regla del producto, así que se cuenta en neutro (mismo trato que el
      // borrado de órdenes).
      if (isDemoReadOnlyError(message)) {
        setNotice(DEMO_DELETE_NOTICE);
      } else {
        setIncidenciasError('No se pudo eliminar la incidencia');
      }
    }
  };

  return {
    orders: store.orders,
    statusCounts: store.statusCounts,
    models: store.models,
    workstations: store.workstations,
    workstationStatus: store.workstationStatus,
    activity: store.activity,
    activityOrder: store.activityOrder,
    activityStatus: store.activityStatus,
    reloadActivity: () => { if (expandedOrder) void store.loadOrderActivity(expandedOrder); },
    changeBlock: store.changeBlock,
    isLoading: store.isLoading,
    error: store.error,
    filters: store.filters,
    setFilters: store.setFilters,
    hasMore: store.hasMore,
    loadMoreOrders: store.loadMoreOrders,
    orderNotice: store.notice,
    clearOrderNotice: store.clearNotice,
    showForm,
    setShowForm,
    selectedModel,
    setSelectedModel,
    selectedWorkstation,
    setSelectedWorkstation,
    quantity,
    setQuantity,
    orderNumber,
    setOrderNumber,
    measurement,
    setMeasurement,
    material,
    setMaterial,
    notes,
    setNotes,
    activeTab,
    setActiveTab,
    expandedOrder,
    setExpandedOrder,
    incidencias,
    incidenciasLoading,
    incidenciasError,
    incidenciaNotice: notice,
    criticalStock,
    criticalStockLoading,
    criticalStockError,
    handleSubmit,
    handleToggleExpand,
    changeOrderStatus: store.changeOrderStatus,
    removeOrder: store.removeOrder,
    changeIncidenciaStatus,
    removeIncidencia,
    loadOrders: store.loadOrders,
  };
}