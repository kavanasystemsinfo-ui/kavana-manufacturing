/**
 * Máquina de estados para el ciclo de vida de una orden de producción.
 *
 * Estados válidos: pending, in_progress, completed, cancelled
 *
 * Transiciones permitidas:
 * - pending → in_progress  (iniciar producción)
 * - pending → cancelled    (cancelar antes de empezar)
 * - in_progress → completed (terminar producción)
 * - in_progress → pending   (pausar/reanudar - solo supervisor/admin)
 *
 * Estados terminales (sin salidas):
 * - completed
 * - cancelled
 *
 * No se permite:
 * - Volver de completed a cualquier estado
 * - Volver de cancelled a cualquier estado
 * - Saltar estados (pending → completed directo)
 */

export type OrderStatus = 'pending' | 'in_progress' | 'completed' | 'cancelled';

export interface StateTransition {
  from: OrderStatus;
  to: OrderStatus;
  allowed: boolean;
  reason?: string;
}

// Matriz de transiciones válidas
const VALID_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  pending: ['in_progress', 'cancelled'],
  in_progress: ['completed', 'pending'],
  completed: [],
  cancelled: [],
};

/**
 * Verifica si una transición de estado es válida.
 * @param currentStatus Estado actual de la orden
 * @param targetStatus Estado al que se quiere transicionar
 * @returns Objeto con el resultado y la razón si no es válida
 */
export function validateOrderTransition(
  currentStatus: OrderStatus,
  targetStatus: OrderStatus,
): { valid: boolean; reason?: string } {
  if (currentStatus === targetStatus) {
    return { valid: false, reason: `La orden ya está en estado ${currentStatus}` };
  }

  const allowed = VALID_TRANSITIONS[currentStatus] ?? [];
  if (!allowed.includes(targetStatus)) {
    return {
      valid: false,
      reason: `Transición no permitida: ${currentStatus} → ${targetStatus}. Desde ${currentStatus} solo se puede ir a: ${allowed.join(', ') || 'ninguno (estado terminal)'}`,
    };
  }

  return { valid: true };
}

/**
 * Obtiene los estados posibles a los que se puede transicionar desde un estado dado.
 */
export function getAllowedTransitions(currentStatus: OrderStatus): OrderStatus[] {
  return [...(VALID_TRANSITIONS[currentStatus] ?? [])];
}

/**
 * Verifica si un estado es terminal (no tiene salidas).
 */
export function isTerminalStatus(status: OrderStatus): boolean {
  return VALID_TRANSITIONS[status].length === 0;
}

/**
 * Estado de una orden al corregir o anular uno de sus partes (T-231). Es la única
 * forma de reabrir una completada, y solo si la completó la cantidad que se corrige:
 * la que alguien cerró a mano con menos piezas sigue cerrada. Una anulada no se toca.
 * No pasa por VALID_TRANSITIONS a propósito: nadie puede reabrirla moviendo la tarjeta.
 */
export function estadoTrasCorregir(estado: OrderStatus, cantidad: number, buenasAntes: number, buenasDespues: number): OrderStatus {
  if (estado === 'cancelled') return estado;
  const llegaba = buenasAntes >= cantidad;
  const llega = buenasDespues >= cantidad;
  if (estado === 'completed') return llegaba && !llega ? 'in_progress' : estado;
  return !llegaba && llega ? 'completed' : estado;
}
