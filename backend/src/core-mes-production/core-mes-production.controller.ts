import { Body, Controller, Get, NotFoundException, Param, Patch, Post, Query, Inject, UseGuards} from '@nestjs/common';
import { CoreMesProductionService } from './core-mes-production.service.js';
import {
  correctWorkBlockSchema,
  createCalculatorSchema,
  createProductionOrderSchema,
  listCalculatorsQuerySchema,
  listMyTimeLogsQuerySchema,
  syncWorkBlockSchema,
  transitionProductionOrderSchema,
  updateCustomFieldsSchema,
  voidWorkBlockSchema,
} from './dto.js';
import { getTenantContext } from '../auth/tenant-context.storage.js';
import { postgresPool } from '../db/postgres.provider.js';
import { tenantQuery } from '../db/tenant-query.js';

const ORDER_NOT_FOUND_MSG = 'The requested production order does not exist or you do not have permission.';

import { RequireRole } from '../auth/roles.decorator.js';
import { RolesGuard } from '../auth/roles.guard.js';

@Controller('production')
@UseGuards(RolesGuard)
export class CoreMesProductionController {
  constructor(@Inject(CoreMesProductionService) private readonly service: CoreMesProductionService) {}

  @Get('orders')
  @RequireRole('supervisor', 'tenant_admin')
  listOrders() {
    return this.service.listOrders();
  }

  @Get('operator/context')
  @RequireRole('operario', 'supervisor', 'tenant_admin')
  async getOperatorContext() {
    const ctx = getTenantContext();
    const result = await tenantQuery(
      postgresPool,
      `SELECT u.id as operator_id,
              COALESCE(NULLIF(u.first_name || ' ' || u.last_name, ' '), u.username) as operator_name,
              u.default_workstation_id, w.name as workstation_name
       FROM users u
       LEFT JOIN workstations w ON w.tenant_id = u.tenant_id AND w.id = u.default_workstation_id
       WHERE u.tenant_id = $1 AND u.id = $2`,
      [ctx.tenantId.toString(), ctx.userId],
    );
    if (result.rowCount === 0) {
      return { operatorId: ctx.userId, operatorName: null, workstationId: null, workstationName: null };
    }
    const row = result.rows[0];
    return {
      operatorId: row.operator_id,
      operatorName: row.operator_name ?? null,
      workstationId: row.default_workstation_id ?? null,
      workstationName: row.workstation_name ?? null,
    };
  }

  @Post('orders')
  @RequireRole('supervisor', 'tenant_admin')
  createOrder(@Body() body: unknown) {
    const dto = createProductionOrderSchema.parse(body);
    return this.service.createOrder(dto);
  }

  @Get('orders/:id')
  @RequireRole('operario', 'supervisor', 'tenant_admin')
  async getOrder(@Param('id') id: string) {
    const order = await this.service.getOrder(id);
    if (!order) {
      throw new NotFoundException(ORDER_NOT_FOUND_MSG);
    }
    return order;
  }

  @Post('orders/:id/transition')
  @RequireRole('supervisor', 'tenant_admin')
  transitionOrder(@Param('id') id: string, @Body() body: unknown) {
    const dto = transitionProductionOrderSchema.parse(body);
    return this.service.transitionOrder(id, dto);
  }

  @Post('time-logs/sync')
  @RequireRole('operario', 'supervisor', 'tenant_admin')
  syncWorkBlock(@Body() body: unknown) {
    const dto = syncWorkBlockSchema.parse(body);
    return this.service.syncWorkBlock(dto);
  }

  @Patch('time-logs/:id')
  @RequireRole('supervisor', 'tenant_admin')
  correctWorkBlock(@Param('id') id: string, @Body() body: unknown) {
    return this.service.correctWorkBlock(id, correctWorkBlockSchema.parse(body));
  }

  @Post('time-logs/:id/void')
  @RequireRole('supervisor', 'tenant_admin')
  voidWorkBlock(@Param('id') id: string, @Body() body: unknown) {
    return this.service.voidWorkBlock(id, voidWorkBlockSchema.parse(body));
  }

  @Get('time-logs/mine')
  @RequireRole('operario', 'supervisor', 'tenant_admin')
  listMyTimeLogs(@Query() query: unknown) {
    const dto = listMyTimeLogsQuerySchema.parse(query);
    return this.service.listMyTimeLogs(dto);
  }

  @Get('orders/:id/logs')
  @RequireRole('operario', 'supervisor', 'tenant_admin')
  listOrderLogs(@Param('id') id: string) {
    return this.service.listOrderLogs(id);
  }

  @Get('calculators')
  @RequireRole('operario', 'supervisor', 'tenant_admin')
  listCalculators(@Query() query: unknown) {
    const dto = listCalculatorsQuerySchema.parse(query);
    return this.service.listCalculators(dto);
  }

  @Post('calculators')
  @RequireRole('operario', 'supervisor', 'tenant_admin')
  createCalculator(@Body() body: unknown) {
    const dto = createCalculatorSchema.parse(body);
    return this.service.createCalculator(dto);
  }

  @Patch('orders/:id/custom-fields')
  @RequireRole('supervisor', 'tenant_admin')
  async updateCustomFields(@Param('id') id: string, @Body() body: unknown) {
    const dto = updateCustomFieldsSchema.parse(body);
    const order = await this.service.updateCustomFields(id, dto);
    if (!order) {
      throw new NotFoundException(ORDER_NOT_FOUND_MSG);
    }
    return order;
  }
}
