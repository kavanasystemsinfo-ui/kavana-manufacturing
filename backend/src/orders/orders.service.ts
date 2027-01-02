import { BadRequestException, Injectable, InternalServerErrorException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { postgresPool } from '../db/postgres.provider.js';
import { tenantQuery } from '../db/tenant-query.js';
import { getTenantContext } from '../auth/tenant-context.storage.js';
import { enDemoBlindada, parteBloqueadoEnDemo } from '../auth/demo-readonly.middleware.js';
import type { CreateOrderDto, UpdateOrderDto, ListOrdersQuery } from './dto.js';
import { deriveWorkstationState } from '../workstations/workstation-state.js';
import { validateOrderTransition, type OrderStatus } from './order-state-machine.js';
import { summarizeStatusCounts } from './status-counts.js';

// `o.code` es el identificador visible de la orden (el N.º de Orden que teclea
// el supervisor). Faltaba en la proyección, así que las tarjetas del tablero
// salían con «—» en su sitio: la columna existe y está poblada.
const ORDER_FIELDS = `o.id, o.code, o.model_id, o.workstation_id, o.quantity, o.status, o.created_by,
  o.custom_fields, o.produced_quantity, o.defect_quantity, o.created_at, o.updated_at,
  COALESCE(mm.name, 'Sin modelo') as model_name,
  COALESCE(w.name, 'Sin puesto') as workstation_name`;

const ORDER_FROM = `orders o
  LEFT JOIN manufacturing_models mm ON mm.tenant_id = o.tenant_id AND mm.id = o.model_id
  LEFT JOIN workstations w ON w.tenant_id = o.tenant_id AND w.id = o.workstation_id`;

/** Del parte entero que guarda el historial, lo que se puede corregir. */
function valoresDelParte(copia: Record<string, unknown> | null) {
  if (!copia) return null;
  const { start_time, end_time, produced_quantity, defect_quantity } = copia;
  return { start_time, end_time, produced_quantity, defect_quantity };
}

@Injectable()
export class OrdersService {
  async createOrder(dto: CreateOrderDto) {
    try {
      const context = getTenantContext();
      const newId = randomUUID();
      const customFields = JSON.stringify(dto.custom_fields ?? {});
      const code = (dto.custom_fields?.numero_orden as string) || `ORD-${newId.slice(0, 8).toUpperCase()}`;

      await tenantQuery(
        postgresPool,
        `INSERT INTO orders (id, tenant_id, model_id, workstation_id, quantity, custom_fields, created_by, code)
         VALUES ($1, get_current_tenant(), $2, $3, $4, $5, $6, $7)`,
        [newId, dto.model_id, dto.workstation_id, dto.quantity, customFields, context.userId, code],
      );

      const result = await tenantQuery(
        postgresPool,
        `SELECT ${ORDER_FIELDS}
         FROM ${ORDER_FROM}
         WHERE o.tenant_id = get_current_tenant() AND o.id = $1`,
        [newId],
      );
      return result.rows[0];
    } catch (error) {
      throw new InternalServerErrorException(`Failed to create order: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async listOrders(filters: ListOrdersQuery) {
    const where: string[] = ['o.tenant_id = get_current_tenant()'];
    const values: unknown[] = [];

    if (filters.status.length > 0) {
      values.push(filters.status);
      where.push(`o.status = ANY($${values.length}::text[])`);
    }
    if (filters.workstation_id) {
      values.push(filters.workstation_id);
      where.push(`o.workstation_id = $${values.length}`);
    }
    if (filters.q) {
      values.push(`%${filters.q}%`);
      where.push(
        `(o.code ILIKE $${values.length} OR mm.name ILIKE $${values.length} OR w.name ILIKE $${values.length})`,
      );
    }

    values.push(filters.limit, filters.offset);
    const limitParam = values.length - 1;
    const offsetParam = values.length;

    const result = await tenantQuery(
      postgresPool,
      `SELECT ${ORDER_FIELDS}
       FROM ${ORDER_FROM}
       WHERE ${where.join(' AND ')}
       ORDER BY o.created_at DESC
       LIMIT $${limitParam} OFFSET $${offsetParam}`,
      values,
    );
    return result.rows;
  }

  async getStatusCounts() {
    const result = await tenantQuery(
      postgresPool,
      `SELECT status, COUNT(*)::int AS n FROM orders WHERE tenant_id = get_current_tenant() GROUP BY status`,
      [],
    );
    return summarizeStatusCounts(result.rows);
  }

  async getOrder(orderId: string) {
    const result = await tenantQuery(
      postgresPool,
      `SELECT ${ORDER_FIELDS}
       FROM ${ORDER_FROM}
       WHERE o.tenant_id = get_current_tenant() AND o.id = $1`,
      [orderId],
    );
    return result.rows[0] ?? null;
  }

  async updateOrder(orderId: string, dto: UpdateOrderDto) {
    // Solo validar transición de estado si se proporciona un status y es diferente al actual
    if (dto.status !== undefined) {
      const currentOrder = await this.getOrder(orderId);
      // Si la orden no existe, dejar que el flujo original la maneje (devolverá null al final)
      if (currentOrder && dto.status !== currentOrder.status) {
        const transition = validateOrderTransition(
          currentOrder.status as OrderStatus,
          dto.status as OrderStatus,
        );
        if (!transition.valid) {
          throw new BadRequestException(transition.reason);
        }
      }
    }

    const setClauses: string[] = [];
    const values: unknown[] = [];
    let paramIndex = 1;

    if (dto.status !== undefined) {
      setClauses.push(`status = $${paramIndex}`);
      values.push(dto.status);
      paramIndex++;
    }
    if (dto.workstation_id !== undefined) {
      setClauses.push(`workstation_id = $${paramIndex}`);
      values.push(dto.workstation_id);
      paramIndex++;
    }
    if (dto.custom_fields !== undefined) {
      setClauses.push(`custom_fields = $${paramIndex}`);
      values.push(JSON.stringify(dto.custom_fields));
      paramIndex++;
    }
    if (setClauses.length === 0) {
      return this.getOrder(orderId);
    }
    setClauses.push('updated_at = NOW()');
    values.push(orderId);

    await tenantQuery(
      postgresPool,
      `UPDATE orders SET ${setClauses.join(', ')}
       WHERE tenant_id = get_current_tenant() AND id = $${paramIndex}`,
      values,
    );

    return this.getOrder(orderId);
  }

  async deleteOrder(orderId: string) {
    const result = await tenantQuery(
      postgresPool,
      `DELETE FROM orders
       WHERE tenant_id = get_current_tenant() AND id = $1`,
      [orderId],
    );
    return (result.rowCount ?? 0) > 0;
  }

  /**
   * Partes de la orden con su historial. Los anulados ya no están en la tabla de partes:
   * se leen de su copia y salen con `voided`, sin contar en nada.
   */
  async getActivity(orderId: string) {
    const context = getTenantContext();
    const cambios = await tenantQuery(
      postgresPool,
      `SELECT id, work_block_id, action, reason, author_name, created_at, old_values, new_values
       FROM work_block_changes
       WHERE tenant_id = get_current_tenant() AND order_id = $1
         AND ($2 = false OR created_at > NOW() - INTERVAL '1 day')
       ORDER BY created_at ASC`,
      // En la demo, lo que hace un visitante se borra solo al día: su historial deja de verse igual.
      [orderId, enDemoBlindada(context)],
    );
    const anulados = cambios.rows.filter((c) => c.action === 'anulado').map((c) => c.old_values);
    const partes = await tenantQuery(
      postgresPool,
      `SELECT p.id, p.type, p.start_time, p.end_time, p.produced_quantity, p.defect_quantity, p.downtime_reason,
              p.version, p.voided, COALESCE(w.counts_output, true) as counts_output, u.username,
              COALESCE(u.first_name || ' ' || u.last_name, u.username) as operator_name
       FROM (
         SELECT id, type, start_time, end_time, produced_quantity, defect_quantity, downtime_reason,
                version, workstation_id, operator_id, false as voided
         FROM production_work_blocks
         WHERE tenant_id = get_current_tenant() AND order_id = $1
         UNION ALL
         SELECT id, type, start_time, end_time, produced_quantity, defect_quantity, downtime_reason,
                version, workstation_id, operator_id, true
         FROM jsonb_to_recordset($2::jsonb) AS a(id uuid, type text, start_time timestamptz, end_time timestamptz,
              produced_quantity numeric, defect_quantity numeric, downtime_reason text, version int,
              workstation_id uuid, operator_id uuid)
       ) p
       LEFT JOIN users u ON u.tenant_id = get_current_tenant() AND u.id = p.operator_id
       LEFT JOIN workstations w ON w.tenant_id = get_current_tenant() AND w.id = p.workstation_id
       ORDER BY p.start_time ASC`,
      [orderId, JSON.stringify(anulados)],
    );
    return partes.rows.map(({ username, ...parte }) => ({
      ...parte,
      editable: !parte.voided && context.role !== 'operario' && !parteBloqueadoEnDemo(context, username),
      changes: cambios.rows
        .filter((c) => c.work_block_id === parte.id)
        .map((c) => ({
          id: c.id,
          action: c.action,
          reason: c.reason,
          author_name: c.author_name,
          created_at: c.created_at,
          before: valoresDelParte(c.old_values),
          after: valoresDelParte(c.new_values),
        })),
    }));
  }

  async getWorkstationStatus() {
    const result = await tenantQuery(
      postgresPool,
      `SELECT w.id, w.name, w.code, w.status,
              pwb.type as last_block_type, pwb.start_time as last_block_start,
              pwb.end_time as last_block_end,
              COALESCE(u.first_name || ' ' || u.last_name, u.username) as operator_name
       FROM workstations w
       LEFT JOIN LATERAL (
         SELECT pwb.type, pwb.start_time, pwb.end_time, pwb.operator_id
         FROM production_work_blocks pwb
         WHERE pwb.tenant_id = w.tenant_id AND pwb.workstation_id = w.id
         ORDER BY pwb.end_time DESC
         LIMIT 1
       ) pwb ON true
       LEFT JOIN users u ON u.tenant_id = w.tenant_id AND u.id = pwb.operator_id
       WHERE w.tenant_id = get_current_tenant() AND w.status = 'active'
       ORDER BY w.name`,
    );

    // El estado del semáforo se deriva aquí, en un único sitio, para que todos
    // los que lean el endpoint vean el mismo criterio.
    const now = new Date();
    return result.rows.map((row) => ({
      ...row,
      state: deriveWorkstationState({ lastType: row.last_block_type, lastEndTime: row.last_block_end }, now),
    }));
  }
}
