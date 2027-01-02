import { callApiWithTimeout } from './client.js';
import { buildOrderQuery } from '../utils/order-filters.js';
import type { OrderFilters } from '../utils/order-filters.js';

const API_BASE = '/api/v1';

export interface User {
  id: string;
  username: string;
  first_name: string | null;
  last_name: string | null;
  role: 'tenant_admin' | 'supervisor' | 'operario';
  created_at: string;
  updated_at: string;
}

export interface Workstation {
  id: string;
  name: string;
  code: string;
  status: 'active' | 'inactive';
  last_block_type: string | null;
  last_block_start: string | null;
  /** Fin del último parte: es lo que mide la antigüedad del estado. */
  last_block_end: string | null;
  /** Semáforo que deriva el backend: no se recalcula en la UI. */
  state: 'running' | 'stopped' | 'idle';
  operator_name: string | null;
  created_at: string;
  updated_at: string;
}

export interface ManufacturingModel {
  id: string;
  name: string;
  unit_of_measure: 'piezas/h' | 'm/h' | 'kg/h' | 'L/h' | null;
  target_rate: number | null;
  created_at: string;
  updated_at: string;
}

export interface Order {
  id: string;
  /** N.º de orden visible (el que teclea el supervisor al crearla). */
  code: string | null;
  model_id: string;
  workstation_id: string;
  quantity: number;
  status: 'pending' | 'in_progress' | 'completed' | 'cancelled';
  created_by: string;
  custom_fields: Record<string, any>;
  produced_quantity: number;
  defect_quantity: number;
  model_name: string;
  workstation_name: string;
  created_at: string;
  updated_at: string;
}

/**
 * Los filtros y la query viven en `utils/order-filters.ts`; aquí solo se
 * reexportan para que las pantallas sigan importando de la capa de API.
 */
export type { OrderFilters } from '../utils/order-filters.js';
export { DEFAULT_ORDER_FILTERS, ORDENES_POR_PAGINA } from '../utils/order-filters.js';

export interface ActivityBlock {
  id: string;
  type: 'produccion' | 'parada';
  start_time: string;
  end_time: string;
  produced_quantity: number | null;
  defect_quantity: number | null;
  downtime_reason: string | null;
  operator_name: string | null;
  /** La que se está viendo: al corregir se manda, y si ya es otra el servidor lo rechaza. */
  version: number;
  /** Anulado: se sigue viendo, pero no cuenta en nada. */
  voided: boolean;
  /** false en un puesto intermedio: su parte no mueve la orden. */
  counts_output: boolean;
  /** false en los partes simulados de la demo, que no se pueden cambiar. */
  editable: boolean;
  changes: BlockChange[];
}

export interface BlockValues {
  start_time: string;
  end_time: string;
  produced_quantity: number | null;
  defect_quantity: number | null;
}

/** Una corrección o una anulación, con quién, cuándo, por qué y cómo estaba. */
export interface BlockChange {
  id: string;
  action: 'corregido' | 'anulado';
  reason: string;
  author_name: string;
  created_at: string;
  before: BlockValues;
  after: BlockValues | null;
}

export interface VoidBlockData {
  version: number;
  reason: string;
}

/** Solo lo que cambia. */
export interface CorrectBlockData extends VoidBlockData {
  start_time?: string;
  end_time?: string;
  produced_quantity?: number;
  defect_quantity?: number;
}

export interface Material {
  id: string;
  code: string;
  name: string;
  description: string | null;
  unit: string;
  unit_cost: number;
  category: string | null;
  supplier: string | null;
  min_stock: number;
  current_stock: number;
  is_active: boolean;
  created_at: string;
}

// Users
export async function fetchUsers(): Promise<User[]> {
  return callApiWithTimeout<User[]>(`${API_BASE}/users`);
}

export async function createUser(data: { username: string; password: string; role: string }): Promise<User> {
  return callApiWithTimeout<User>(`${API_BASE}/users`, {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

// Workstations
export async function fetchWorkstations(): Promise<Workstation[]> {
  return callApiWithTimeout<Workstation[]>(`${API_BASE}/workstations`);
}

export async function createWorkstation(data: { name: string; status?: string }): Promise<Workstation> {
  return callApiWithTimeout<Workstation>(`${API_BASE}/workstations`, {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

// Manufacturing Models
export async function fetchManufacturingModels(): Promise<ManufacturingModel[]> {
  return callApiWithTimeout<ManufacturingModel[]>(`${API_BASE}/manufacturing-models`);
}

export async function createManufacturingModel(data: { name: string; unit_of_measure?: 'piezas/h' | 'm/h' | 'kg/h' | 'L/h' }): Promise<ManufacturingModel> {
  return callApiWithTimeout<ManufacturingModel>(`${API_BASE}/manufacturing-models`, {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

// Orders
export async function fetchOrders(filters?: Partial<OrderFilters> & { offset?: number }): Promise<Order[]> {
  const query = buildOrderQuery(filters);
  return callApiWithTimeout<Order[]>(`${API_BASE}/orders${query}`);
}

export interface OrderStatusCounts {
  pending: number;
  in_progress: number;
  completed: number;
  cancelled: number;
  total: number;
}

export async function fetchOrderStatusCounts(): Promise<OrderStatusCounts> {
  return callApiWithTimeout<OrderStatusCounts>(`${API_BASE}/orders/status-counts`);
}

export async function createOrder(data: { model_id: string; workstation_id: string; quantity: number; custom_fields?: Record<string, any> }): Promise<Order> {
  return callApiWithTimeout<Order>(`${API_BASE}/orders`, {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function updateOrder(id: string, data: { status?: string; workstation_id?: string }): Promise<Order> {
  return callApiWithTimeout<Order>(`${API_BASE}/orders/${id}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  });
}

export async function deleteOrder(id: string): Promise<void> {
  return callApiWithTimeout<void>(`${API_BASE}/orders/${id}`, {
    method: 'DELETE',
  });
}

// Activity
export async function fetchOrderActivity(orderId: string): Promise<ActivityBlock[]> {
  return callApiWithTimeout<ActivityBlock[]>(`${API_BASE}/orders/${orderId}/activity`);
}

export async function correctBlock(id: string, data: CorrectBlockData): Promise<{ order: Partial<Order> & { id: string } }> {
  return callApiWithTimeout(`${API_BASE}/production/time-logs/${id}`, { method: 'PATCH', body: JSON.stringify(data) });
}

export async function voidBlock(id: string, data: VoidBlockData): Promise<{ order: Partial<Order> & { id: string } }> {
  return callApiWithTimeout(`${API_BASE}/production/time-logs/${id}/void`, { method: 'POST', body: JSON.stringify(data) });
}

// Workstation Status
export async function fetchWorkstationsStatus(): Promise<Workstation[]> {
  return callApiWithTimeout<Workstation[]>(`${API_BASE}/orders/workstations-status`);
}

// Materials
export async function fetchMaterials(): Promise<Material[]> {
  return callApiWithTimeout<Material[]>(`${API_BASE}/materials`);
}

export async function fetchCriticalStock(): Promise<Material[]> {
  return callApiWithTimeout<Material[]>(`${API_BASE}/materials/critical-stock`);
}
