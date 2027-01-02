import { BadRequestException, ConflictException, ForbiddenException, HttpException, Injectable, InternalServerErrorException, Inject, NotFoundException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { getTenantContext } from '../auth/tenant-context.storage.js';
import { PARTE_DE_DEMO_MSG, parteBloqueadoEnDemo } from '../auth/demo-readonly.middleware.js';
import { postgresPool } from '../db/postgres.provider.js';
import { withTenantTransaction } from '../db/withTenantTransaction.js';
import { tenantQuery } from '../db/tenant-query.js';
import type { CreateProductionOrderDto, SyncWorkBlockDto, TransitionProductionOrderDto, UpdateCustomFieldsDto, ListMyTimeLogsDto, ListCalculatorsDto, CreateCalculatorDto, CorrectWorkBlockDto, VoidWorkBlockDto } from './dto.js';
import { TenantCapabilitiesService } from '../tenant-capabilities/tenant-capabilities.service.js';
import { buildCustomFieldsZodSchema, type CustomFieldDefinition } from '../common/custom-fields.js';
import { estadoTrasCorregir, validateOrderTransition, type OrderStatus } from '../orders/order-state-machine.js';

/** Margen para relojes de tablet adelantados al rechazar partes con fin en el futuro. */
const MARGEN_RELOJ_MS = 10 * 60 * 1000;

const SOLAPE_MSG = 'El bloque de tiempo se solapa con otro registro existente para este operario.';

const COLUMNAS_ORDEN = `id, code, quantity, produced_quantity, defect_quantity, status, workstation_id, custom_fields, created_at, updated_at`;

/** Un parte tal y como está en la base, con lo que hace falta para cambiarlo. */
interface ParteGuardado {
  id: string;
  order_id: string;
  workstation_id: string;
  operator_id: string;
  type: SyncWorkBlockDto['type'];
  start_time: Date;
  end_time: Date;
  produced_quantity: string | null;
  defect_quantity: string | null;
  version: number;
  operator_username: string;
  /** La fila entera, para el historial. */
  copia: Record<string, unknown>;
}

interface OrdenBloqueada {
  id: string;
  code: string | null;
  status: string;
  quantity: string | number;
  quantity_unit: string;
  produced_quantity: string | number;
  defect_quantity: string | number;
}

@Injectable()
export class CoreMesProductionService {
  constructor(
    @Inject(TenantCapabilitiesService) private readonly capabilities: TenantCapabilitiesService,
  ) {}

  async createOrder(dto: CreateProductionOrderDto) {
    const context = getTenantContext();

    const dynamicZodSchema = buildCustomFieldsZodSchema(await this.getOrderCustomFields(context.tenantId));
    try { dynamicZodSchema.parse(dto.custom_fields ?? {}); }
    catch (err) { const msg = err instanceof Error ? err.message : String(err); throw new BadRequestException(`Invalid custom fields: ${msg}`); }

    return withTenantTransaction(async (client) => {
      const result = await client.query(
        `INSERT INTO orders (tenant_id, code, quantity, workstation_id, custom_fields, status, created_by)
         VALUES ($1::bigint, $2, $3::int, $4::uuid, $5::jsonb, 'pending', $6)
         RETURNING id, code, quantity, produced_quantity, defect_quantity, status, workstation_id, custom_fields, created_at, updated_at`,
        [context.tenantId, dto.code, dto.target_quantity, dto.workstation_id ?? null, JSON.stringify(dto.custom_fields), context.userId],
      );
      return result.rows[0];
    }).catch(throwInternalServerError);
  }

  async listOrders() {
    const context = getTenantContext();
    const result = await tenantQuery(
      postgresPool,
      `SELECT id, code, quantity, produced_quantity, defect_quantity, status, workstation_id, custom_fields, created_at, updated_at
       FROM orders
       WHERE tenant_id = $1::bigint
       ORDER BY created_at DESC`,
      [String(context.tenantId)],
    );
    return result.rows;
  }

  async getOrder(orderId: string) {
    const context = getTenantContext();
    const result = await tenantQuery(
      postgresPool,
      `SELECT id, code, quantity, produced_quantity, defect_quantity, status, workstation_id, custom_fields, created_at, updated_at
       FROM orders
       WHERE tenant_id = $1 AND id = $2`,
      [String(context.tenantId), orderId],
    );
    return result.rows[0] ?? null;
  }

  async updateCustomFields(orderId: string, dto: UpdateCustomFieldsDto) {
    const context = getTenantContext();

    const dynamicZodSchema = buildCustomFieldsZodSchema(await this.getOrderCustomFields(context.tenantId));
    try { dynamicZodSchema.parse(dto.custom_fields ?? {}); }
    catch (err) { const msg = err instanceof Error ? err.message : String(err); throw new BadRequestException(`Invalid custom fields: ${msg}`); }

    const result = await tenantQuery(
      postgresPool,
      `UPDATE orders SET custom_fields = $3, updated_at = NOW()
       WHERE tenant_id = $1 AND id = $2
       RETURNING id, code, quantity, produced_quantity, defect_quantity, status, workstation_id, custom_fields, created_at, updated_at`,
      [context.tenantId, orderId, JSON.stringify(dto.custom_fields)],
    );

    if (result.rowCount === 0) {
      throw new BadRequestException('The requested production order does not exist or you do not have permission.');
    }
    return result.rows[0];
  }

  async transitionOrder(orderId: string, dto: TransitionProductionOrderDto) {
    const context = getTenantContext();

    return withTenantTransaction(async (client) => {
      const order = await this.lockOrder(client, orderId);

      if (!order) {
        throw new BadRequestException('The requested production order does not exist or you do not have permission.');
      }

      // Validar la transición de estado usando la máquina de estados
      const transition = validateOrderTransition(
        order.status as OrderStatus,
        dto.target_status as OrderStatus,
      );
      if (!transition.valid) {
        throw new BadRequestException(transition.reason);
      }

      if (dto.target_status === 'in_progress' && !dto.workstation_id && !order.workstation_id) {
        throw new BadRequestException('A workstation_id is required to start production.');
      }

      const workstationId = dto.workstation_id ?? order.workstation_id;

      const updateResult = await client.query(
        `UPDATE orders
         SET status = $3, workstation_id = COALESCE($4, workstation_id), updated_at = NOW()
WHERE tenant_id = $1::bigint AND id = $2::uuid
         RETURNING id, code, quantity, produced_quantity, defect_quantity, status, workstation_id, custom_fields, created_at, updated_at`,
        [context.tenantId, orderId, dto.target_status, workstationId ?? null],
      );

      return updateResult.rows[0];
    }).catch((error) => {
      if (error instanceof BadRequestException) throw error;
      throw new InternalServerErrorException(`Production state mutation aborted: ${(error as Error).message}`);
    });
  }

  async syncWorkBlock(dto: SyncWorkBlockDto) {
    const context = getTenantContext();
    const tenantId = String(context.tenantId);

    return withTenantTransaction(async (client) => {
      const order = await this.lockOrder(client, dto.order_id);

      if (!order) {
        throw new BadRequestException('The requested production order does not exist or you do not have permission.');
      }

      if (new Date(dto.end_time).getTime() > Date.now() + MARGEN_RELOJ_MS) {
        throw new BadRequestException('La hora de fin del parte todavía no ha llegado. Revisa las horas.');
      }

      // Quién firma el parte no lo decide el cuerpo de la petición: se resuelve
      // contra el token y contra los usuarios activos de la planta antes de
      // mirar nada más.
      const effectiveDto: SyncWorkBlockDto = {
        ...dto,
        operator_id: await this.resolveOperatorId(client, dto.operator_id, tenantId),
      };

      // Antes de mirar solapes: si este mismo hecho de producción ya está
      // registrado, la respuesta correcta es "ya sincronizado", no un error.
      // El motor de sync del HMI puede reenviar el bloque (dos ciclos solapados)
      // y sin esta comprobación el reenvío chocaba con el solape del bloque que
      // él mismo acababa de crear: el parte entraba bien, pero al operario le
      // aparecía un fallo en su bandeja y no había fallado nada.
      const fingerprint = this.computeFingerprint(effectiveDto, tenantId);
      const alreadySynced = await client.query(
        `SELECT 1 FROM production_work_blocks
          WHERE tenant_id = $1::bigint AND event_fingerprint = $2
          LIMIT 1`,
        [tenantId, fingerprint],
      );

      // Un parte corregido ya no tiene la huella con la que salió de la tablet, y uno
      // anulado ya no está: por su identificador se sabe que llegó y que después lo
      // cambió un supervisor. Sin esto, el reenvío lo volvería a crear.
      const cambiado = await client.query(
        `SELECT 1 FROM work_block_changes WHERE tenant_id = $1::bigint AND work_block_id = $2::uuid LIMIT 1`,
        [tenantId, dto.id],
      );

      if (alreadySynced.rows.length > 0 || cambiado.rows.length > 0) {
        const existingOrder = await client.query(
          `SELECT id, code, quantity, produced_quantity, defect_quantity, status, workstation_id, custom_fields, created_at, updated_at
             FROM orders WHERE tenant_id = $1::bigint AND id = $2::uuid`,
          [tenantId, dto.order_id],
        );
        return { synced: true, client_event_id: dto.id, order: existingOrder.rows[0] };
      }

      if (order.status === 'cancelled') {
        throw new BadRequestException('Esta orden está anulada: no admite partes.');
      }

      await this.comprobarSolape(client, tenantId, effectiveDto.operator_id, dto.id, dto.start_time, dto.end_time);

      const isNewBlock = await this.insertWorkBlock(client, effectiveDto, tenantId);

      let updateResult;
      if (isNewBlock) {
        // Obtener la orden actual para validar límites
        const orderResult = await client.query(
          `SELECT quantity, produced_quantity, defect_quantity, status, quantity_unit
           FROM orders WHERE tenant_id = $1::bigint AND id = $2::uuid`,
          [tenantId, dto.order_id],
        );
        
        if (orderResult.rows.length === 0) {
          throw new BadRequestException('Orden no encontrada');
        }
        
        const order = orderResult.rows[0];
        const targetQuantity = Number(order.quantity);
        const currentProduced = Number(order.produced_quantity);
        const currentDefects = Number(order.defect_quantity);
        // Un puesto intermedio de una línea registra su trabajo, pero no hace avanzar
        // la orden ni se la lleva: la cuenta el puesto final.
        const cuenta = await this.cuentaProduccion(client, tenantId, dto.workstation_id);
        const newProduced = currentProduced + (cuenta ? Number(dto.produced_quantity ?? 0) : 0);
        const newDefects = currentDefects + (cuenta ? Number(dto.defect_quantity ?? 0) : 0);
        
        // Si la orden cuenta piezas, la cantidad debe ser entera; en metros
        // (quantity_unit = 'm') se admiten decimales.
        if (order.quantity_unit !== 'm') {
          if (!Number.isInteger(newProduced)) {
            throw new BadRequestException(
              `En esta orden se cuentan piezas enteras: ${newProduced} no es válido.`
            );
          }
          if (!Number.isInteger(newDefects)) {
            throw new BadRequestException(
              `En esta orden se cuentan piezas enteras: ${newDefects} defectos no es válido.`
            );
          }
        }
        
        // Determinar el nuevo estado: completar si se alcanzó la cantidad objetivo.
        // Avanzan y cierran la orden solo las buenas; para empezarla basta con
        // haber fabricado algo, aunque haya salido todo defectuoso.
        let newStatus = order.status;
        if (newProduced >= targetQuantity && order.status !== 'completed') {
          newStatus = 'completed';
        } else if (order.status === 'pending' && Number(dto.produced_quantity ?? 0) + Number(dto.defect_quantity ?? 0) > 0) {
          newStatus = 'in_progress';
        }
        
        updateResult = await client.query(
          `UPDATE orders
           SET status = $3,
               workstation_id = COALESCE($4::uuid, workstation_id),
               produced_quantity = $5,
               defect_quantity = $6,
               updated_at = NOW()
           WHERE tenant_id = $1::bigint AND id = $2::uuid
           RETURNING id, code, quantity, produced_quantity, defect_quantity, status, workstation_id, custom_fields, created_at, updated_at`,
          [tenantId, dto.order_id, newStatus, cuenta ? dto.workstation_id : null, newProduced, newDefects],
        );
      } else {
        updateResult = await client.query(
          `SELECT id, code, quantity, produced_quantity, defect_quantity, status, workstation_id, custom_fields, created_at, updated_at
           FROM orders WHERE tenant_id = $1::bigint AND id = $2::uuid`,
          [tenantId, dto.order_id]
        );
      }

      return {
        synced: true,
        client_event_id: dto.id,
        order: updateResult.rows[0],
      };
    }).catch((error) => {
      if (error instanceof BadRequestException) throw error;
      // Solo es culpa del parte si la base rechaza el dato (clases 22 y 23). Una
      // caída o un corte se devuelve como 5xx para que la tablet lo reintente.
      const code = String((error as { code?: unknown } | null)?.code ?? '');
      if (!/^2[23]/.test(code)) throw error;
      const message = error instanceof Error ? error.message : String(error);
      throw new BadRequestException(`Sync operation failed: ${message}`);
    });
  }

  /**
   * Corrige un parte mal tecleado. La orden se mueve por la diferencia, y queda en el
   * historial quién lo ha hecho, por qué y cómo estaba antes.
   */
  async correctWorkBlock(blockId: string, dto: CorrectWorkBlockDto) {
    return this.cambiarParte(blockId, dto.version, async (client, tenantId, parte, order) => {
      const buenasAntes = Number(parte.produced_quantity ?? 0);
      const defectosAntes = Number(parte.defect_quantity ?? 0);
      if (parte.type === 'parada' && (dto.produced_quantity !== undefined || dto.defect_quantity !== undefined)) {
        throw new BadRequestException('En una parada solo se pueden corregir las horas.');
      }
      const buenas = dto.produced_quantity ?? buenasAntes;
      const defectos = dto.defect_quantity ?? defectosAntes;
      const inicio = dto.start_time ? new Date(dto.start_time) : parte.start_time;
      const fin = dto.end_time ? new Date(dto.end_time) : parte.end_time;

      const cambiaHoras = inicio.getTime() !== parte.start_time.getTime() || fin.getTime() !== parte.end_time.getTime();
      if (!cambiaHoras && buenas === buenasAntes && defectos === defectosAntes) {
        throw new BadRequestException('No has cambiado nada en este parte.');
      }
      if (fin <= inicio) throw new BadRequestException('La hora de fin tiene que ser posterior a la de inicio.');
      if (fin.getTime() > Date.now() + MARGEN_RELOJ_MS) {
        throw new BadRequestException('La hora de fin del parte todavía no ha llegado. Revisa las horas.');
      }
      if (order.quantity_unit !== 'm') {
        for (const cantidad of [buenas, defectos]) {
          if (!Number.isInteger(cantidad)) {
            throw new BadRequestException(`En esta orden se cuentan piezas enteras: ${String(cantidad).replace('.', ',')} no es válido.`);
          }
        }
      }
      const [desde, hasta] = [inicio.toISOString(), fin.toISOString()];
      if (cambiaHoras) await this.comprobarSolape(client, tenantId, parte.operator_id, parte.id, desde, hasta);

      // La huella sigue al contenido: con la antigua, apuntar después de verdad lo que
      // este parte decía por error se tomaría por un reenvío y se perdería.
      const huella = this.computeFingerprint(
        { ...parte, start_time: desde, end_time: hasta, produced_quantity: buenas, defect_quantity: defectos },
        tenantId,
      );
      // Las horas que no se tocan se quedan como están, con sus segundos.
      const { rows } = await client.query(
        `UPDATE production_work_blocks b
            SET start_time = COALESCE($3::timestamptz, start_time), end_time = COALESCE($4::timestamptz, end_time),
                produced_quantity = $5, defect_quantity = $6, version = version + 1, event_fingerprint = $7
          WHERE tenant_id = $1::bigint AND id = $2::uuid
          RETURNING to_jsonb(b) AS copia`,
        [tenantId, parte.id, dto.start_time ?? null, dto.end_time ?? null, buenas, defectos, huella],
      );
      await this.anotarCambio(client, tenantId, parte, order, 'corregido', rows[0].copia, dto.reason);
      return { buenas: buenas - buenasAntes, defectos: defectos - defectosAntes };
    });
  }

  /**
   * Anula un parte: sale de la tabla de partes, así que deja de contar en todas partes
   * a la vez, y su copia completa se queda en el historial.
   */
  async voidWorkBlock(blockId: string, dto: VoidWorkBlockDto) {
    return this.cambiarParte(blockId, dto.version, async (client, tenantId, parte, order) => {
      await this.anotarCambio(client, tenantId, parte, order, 'anulado', null, dto.reason);
      await client.query(`DELETE FROM production_work_blocks WHERE tenant_id = $1::bigint AND id = $2::uuid`, [tenantId, parte.id]);
      return { buenas: -Number(parte.produced_quantity ?? 0), defectos: -Number(parte.defect_quantity ?? 0) };
    });
  }

  /**
   * Lo común a corregir y anular, todo en una transacción: primero se bloquea la orden,
   * como al registrar, y después el parte. `cambiar` toca el parte y devuelve cuánto
   * varía; aquí se lleva esa diferencia a la orden.
   */
  private async cambiarParte(
    blockId: string,
    version: number,
    cambiar: (client: PoolClient, tenantId: string, parte: ParteGuardado, order: OrdenBloqueada) => Promise<{ buenas: number; defectos: number }>,
  ) {
    const context = getTenantContext();
    const tenantId = String(context.tenantId);

    return withTenantTransaction(async (client) => {
      const previo = await client.query(
        `SELECT order_id FROM production_work_blocks WHERE tenant_id = $1::bigint AND id = $2::uuid`,
        [tenantId, blockId],
      );
      const order: OrdenBloqueada | null = previo.rows[0] ? await this.lockOrder(client, previo.rows[0].order_id) : null;
      // Se lee otra vez con la orden ya bloqueada: otra persona ha podido cambiarlo mientras se esperaba.
      const { rows } = await client.query(
        `SELECT b.id, b.order_id, b.workstation_id, b.operator_id, b.type, b.start_time, b.end_time,
                b.produced_quantity, b.defect_quantity, b.version, u.username AS operator_username, to_jsonb(b) AS copia
           FROM production_work_blocks b
           JOIN users u ON u.tenant_id = b.tenant_id AND u.id = b.operator_id
          WHERE b.tenant_id = $1::bigint AND b.id = $2::uuid
            FOR UPDATE OF b`,
        [tenantId, blockId],
      );
      const parte: ParteGuardado | undefined = rows[0];
      if (!parte || !order) {
        const anulado = await client.query(
          `SELECT 1 FROM work_block_changes WHERE tenant_id = $1::bigint AND work_block_id = $2::uuid AND action = 'anulado' LIMIT 1`,
          [tenantId, blockId],
        );
        if (anulado.rows.length > 0) throw new ConflictException('Este parte ya lo ha anulado otra persona.');
        throw new NotFoundException('Este parte no existe o no es de tu planta.');
      }
      if (parteBloqueadoEnDemo(context, parte.operator_username)) throw new ForbiddenException(PARTE_DE_DEMO_MSG);
      if (parte.version !== version) {
        throw new ConflictException('Otra persona ha cambiado este parte mientras lo mirabas. Revisa cómo ha quedado antes de volver a intentarlo.');
      }

      const diferencia = await cambiar(client, tenantId, parte, order);

      // Lo de un puesto intermedio nunca sumó en la orden, así que tampoco se resta.
      const cuenta = await this.cuentaProduccion(client, tenantId, parte.workstation_id);
      const antes = Number(order.produced_quantity);
      const despues = cuenta ? Math.max(0, antes + diferencia.buenas) : antes;
      const defectos = Math.max(0, Number(order.defect_quantity) + (cuenta ? diferencia.defectos : 0));
      const actualizada = await client.query(
        `UPDATE orders SET status = $3, produced_quantity = $4, defect_quantity = $5, updated_at = NOW()
          WHERE tenant_id = $1::bigint AND id = $2::uuid
          RETURNING ${COLUMNAS_ORDEN}`,
        [tenantId, order.id, estadoTrasCorregir(order.status as OrderStatus, Number(order.quantity), antes, despues), despues, defectos],
      );
      return { work_block_id: parte.id, order: actualizada.rows[0] };
    }).catch((error) => {
      if (error instanceof HttpException) throw error;
      const code = String((error as { code?: unknown } | null)?.code ?? '');
      // Dos registros a la vez: la base rechaza el solape aunque la comprobación previa no lo viera.
      if (code === '23P01') throw new BadRequestException(SOLAPE_MSG);
      if (/^2[23]/.test(code)) throw new BadRequestException('No se ha podido guardar el cambio. Revisa las cantidades y las horas.');
      throw error;
    });
  }

  private async anotarCambio(
    client: PoolClient,
    tenantId: string,
    parte: ParteGuardado,
    order: OrdenBloqueada,
    action: 'corregido' | 'anulado',
    nuevo: Record<string, unknown> | null,
    reason: string,
  ): Promise<void> {
    const { userId } = getTenantContext();
    await client.query(
      `INSERT INTO work_block_changes
         (tenant_id, work_block_id, order_id, order_code, action, old_values, new_values, reason, author_id, author_name)
       SELECT $1::bigint, $2::uuid, $3::uuid, $4, $5, $6::jsonb, $7::jsonb, $8, $9::text,
              COALESCE((SELECT COALESCE(NULLIF(btrim(concat_ws(' ', first_name, last_name)), ''), username)
                          FROM users WHERE tenant_id = $1::bigint AND id::text = $9::text), 'Usuario sin nombre')`,
      [tenantId, parte.id, order.id, order.code, action, JSON.stringify(parte.copia), nuevo && JSON.stringify(nuevo), reason, userId],
    );
  }

  /** Un operario no puede estar en dos partes a la vez. */
  private async comprobarSolape(client: PoolClient, tenantId: string, operatorId: string, blockId: string, inicio: string, fin: string): Promise<void> {
    const { rows } = await client.query(
      `SELECT 1 FROM production_work_blocks
       WHERE operator_id = $1::uuid AND tenant_id = $2::bigint AND id != $3::uuid
         AND (start_time, end_time) OVERLAPS ($4::timestamptz, $5::timestamptz)
       LIMIT 1`,
      [operatorId, tenantId, blockId, inicio, fin],
    );
    if (rows.length > 0) throw new BadRequestException(SOLAPE_MSG);
  }

  /** Sin puesto en el parte, o con uno que no existe, se cuenta como siempre. */
  private async cuentaProduccion(
    client: { query: (sql: string, params: unknown[]) => Promise<{ rows: { counts_output?: boolean }[] }> },
    tenantId: string,
    workstationId: string | null | undefined,
  ): Promise<boolean> {
    if (!workstationId) return true;
    const { rows } = await client.query(
      `SELECT counts_output FROM workstations WHERE tenant_id = $1::bigint AND id = $2::uuid`,
      [tenantId, workstationId],
    );
    return rows[0]?.counts_output !== false;
  }

  /** Calculadoras de embalaje de un puesto; las ve cualquiera que trabaje en él. */
  async listCalculators(dto: ListCalculatorsDto) {
    const context = getTenantContext();
    const result = await tenantQuery(
      postgresPool,
      `SELECT id, workstation_id, name, pieces_per_pack, packs_per_row, rows_per_pallet,
              pieces_per_pack * packs_per_row AS pieces_per_row,
              pieces_per_pack * packs_per_row * rows_per_pallet AS pieces_per_pallet
       FROM workstation_calculators
       WHERE tenant_id = $1::bigint AND workstation_id = $2::uuid
       ORDER BY created_at ASC`,
      [String(context.tenantId), dto.workstation_id],
    );
    return result.rows;
  }

  /** Crea una calculadora en un puesto. El autor sale del token, nunca del cuerpo. */
  async createCalculator(dto: CreateCalculatorDto) {
    const context = getTenantContext();
    try {
      const result = await tenantQuery(
        postgresPool,
        `INSERT INTO workstation_calculators
           (tenant_id, workstation_id, name, pieces_per_pack, packs_per_row, rows_per_pallet, created_by)
         VALUES ($1::bigint, $2::uuid, $3, $4::int, $5::int, $6::int, $7::uuid)
         RETURNING id, workstation_id, name, pieces_per_pack, packs_per_row, rows_per_pallet,
                   pieces_per_pack * packs_per_row AS pieces_per_row,
                   pieces_per_pack * packs_per_row * rows_per_pallet AS pieces_per_pallet`,
        [String(context.tenantId), dto.workstation_id, dto.name, dto.pieces_per_pack, dto.packs_per_row, dto.rows_per_pallet, context.userId],
      );
      return result.rows[0];
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === '23505') throw new BadRequestException('Ya existe una calculadora con ese nombre en este puesto.');
      if (code === '23503') throw new BadRequestException('El puesto indicado no existe.');
      throw error;
    }
  }

  async listOrderLogs(orderId: string) {
    const context = getTenantContext();
    const result = await tenantQuery(
      postgresPool,
      `SELECT id, order_id, workstation_id, operator_id, type, downtime_reason, start_time, end_time, produced_quantity, defect_quantity, observations, is_offline_event, client_device_id
       FROM production_work_blocks
       WHERE tenant_id = $1::bigint AND order_id = $2::uuid
       ORDER BY start_time ASC`,
      [String(context.tenantId), orderId],
    );
    return result.rows;
  }

  /**
   * Bloques del propio operario autenticado en un rango temporal.
   * El operario_id sale siempre del token, nunca de la query: un operario no
   * puede leer el turno de otro ni cambiando el parámetro.
   */
  async listMyTimeLogs(dto: ListMyTimeLogsDto) {
    const context = getTenantContext();
    const result = await tenantQuery(
      postgresPool,
      `SELECT id, order_id, workstation_id, operator_id, type, downtime_reason, start_time, end_time, produced_quantity, defect_quantity, observations, is_offline_event
       FROM production_work_blocks
       WHERE tenant_id = $1::bigint AND operator_id = $2::uuid
         AND start_time >= $3::timestamptz AND start_time < $4::timestamptz
       ORDER BY start_time ASC`,
      [String(context.tenantId), context.userId, dto.from, dto.to],
    );
    return result.rows;
  }

  /**
   * Campos personalizados declarados por el tenant para sus órdenes.
   * Los dos caminos que validan (crear y editar) leen de aquí, para que el
   * formulario del operario y el del admin no puedan divergir.
   */
  private async getOrderCustomFields(tenantId: bigint): Promise<CustomFieldDefinition[]> {
    const caps = await this.capabilities.getCapabilities(tenantId);
    const orderFieldsSchema = (caps.customFieldsSchema as any)?.production_orders;
    return Array.isArray(orderFieldsSchema?.fields) ? orderFieldsSchema.fields : [];
  }

  private async lockOrder(client: PoolClient, orderId: string) {
    const context = getTenantContext();
    const result = await client.query(
      `SELECT id, code, status, workstation_id, quantity, quantity_unit, produced_quantity, defect_quantity
       FROM orders
       WHERE tenant_id = $1::bigint AND id = $2::uuid
       FOR UPDATE`,
      [String(context.tenantId), orderId],
    );
    return result.rows[0] ?? null;
  }

  /**
   * Quién firma el parte. El `operator_id` llega del cliente, así que no se
   * acepta tal cual: un operario solo firma a su nombre (el del token), y
   * cualquier operario —lo ponga quien lo ponga— tiene que existir y estar
   * activo en la planta. Un supervisor o un administrador sí pueden registrar
   * por otro, que es como se corrigen los partes olvidados, pero nunca fuera de
   * su propio tenant.
   */
  private async resolveOperatorId(client: PoolClient, requestedId: string, tenantId: string): Promise<string> {
    const context = getTenantContext();

    if (context.role === 'operario' && requestedId !== context.userId) {
      throw new BadRequestException('Un operario solo puede registrar partes a su propio nombre.');
    }

    const result = await client.query(
      `SELECT 1 FROM users
        WHERE tenant_id = $1::bigint AND id = $2::uuid AND is_active
        LIMIT 1`,
      [tenantId, requestedId],
    );

    if (result.rows.length === 0) {
      throw new BadRequestException('El operario indicado no existe en esta planta.');
    }

    return requestedId;
  }

  /**
   * Huella del contenido semántico de un bloque: orden, operario, tipo, tramo y
   * cantidades. El mismo hecho de producción es irrepetible aunque cambie el
   * uuid, así que el UNIQUE de la migración 039 rechaza el duplicado y aquí se
   * trata como ya sincronizado. Vive en un método porque lo usan el INSERT y la
   * comprobación previa de duplicados.
   */
  private computeFingerprint(
    dto: Pick<SyncWorkBlockDto, 'order_id' | 'operator_id' | 'type' | 'start_time' | 'end_time' | 'produced_quantity' | 'defect_quantity'>,
    tenantId: string,
  ): string {
    return createHash('sha256')
      .update([
        tenantId,
        dto.order_id,
        dto.operator_id,
        dto.type,
        dto.start_time ?? '',
        dto.end_time ?? '',
        String(dto.type === 'produccion' ? (dto.produced_quantity ?? 0) : ''),
        String(dto.type === 'produccion' ? (dto.defect_quantity ?? 0) : ''),
      ].join('|'))
      .digest('hex');
  }

private async insertWorkBlock(
    client: PoolClient,
    dto: SyncWorkBlockDto,
    tenantId: string,
  ): Promise<boolean> {
    // FIX A4 (2026-08-21): el dedup por client_event_id solo atrapa el MISMO uuid;
    // un replay con uuid nuevo y produced_quantity cambiada duplicaba producción.
    // El UNIQUE en BD (migración 039) rechaza el duplicado y lo tratamos como
    // ya-sincronizado.
    const fingerprint = this.computeFingerprint(dto, tenantId);

    const sql = `
      INSERT INTO production_work_blocks (
        tenant_id, id, order_id, workstation_id, operator_id,
        client_event_id, type, start_time, end_time, downtime_reason,
        produced_quantity, defect_quantity, observations, is_offline_event, client_device_id, version, event_fingerprint
      )
      VALUES ($1, $2::uuid, $3::uuid, $4::uuid, $5::uuid,
              $6::uuid, $7, $8::timestamptz, $9::timestamptz, $10,
              $11, $12, $13, $14, $15, $16, $17)
      ON CONFLICT (tenant_id, event_fingerprint) DO NOTHING
      RETURNING id
    `;
    const values = [
      tenantId.toString(),
      dto.id,
      dto.order_id,
      dto.workstation_id,
      dto.operator_id,
      dto.id,
      dto.type,
      dto.start_time,
      dto.end_time,
      dto.type === 'parada' ? (dto.downtime_reason ?? null) : null,
      dto.type === 'produccion' ? (dto.produced_quantity ?? 0) : 0,
      dto.type === 'produccion' ? (dto.defect_quantity ?? 0) : 0,
      dto.observations || null,
      dto.is_offline_event ?? false,
      dto.client_device_id || null,
      (dto as any).version ?? 1,
      fingerprint,
    ];
    const result = await client.query(sql, values);
    return result.rowCount !== null && result.rowCount > 0;
  }
}

function throwInternalServerError(error: unknown): never {
  throw new InternalServerErrorException(`Production command failed: ${error instanceof Error ? error.message : String(error)}`);
}
