import { BadRequestException, Controller, Get, Post, Body, Param, Query, UseGuards } from '@nestjs/common';
import { RequireFeature } from '../tenant-capabilities/require-feature.decorator.js';
import { QualityService } from './quality.service.js';
import { createQualityCheckSchema, planQuerySchema } from './dto.js';

import { RequireRole } from '../auth/roles.decorator.js';
import { RolesGuard } from '../auth/roles.guard.js';

@Controller('quality')
@RequireRole('operario', 'supervisor', 'tenant_admin')
@UseGuards(RolesGuard)
@RequireFeature('quality_assurance')
export class QualityController {
  constructor(private readonly qualityService: QualityService) {}

  @Post('checks')
  async createCheck(@Body() body: unknown) {
    const datos = createQualityCheckSchema.safeParse(body);
    if (!datos.success) {
      throw new BadRequestException(datos.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`));
    }
    return this.qualityService.createCheck(datos.data);
  }

  /** Lo que tiene que controlar un puesto en una orden y lo que ya ha controlado. */
  @Get('orders/:orderId/plan')
  async getStationPlan(@Param('orderId') orderId: string, @Query('workstation_id') workstationId: string) {
    const ids = planQuerySchema.safeParse({ order_id: orderId, workstation_id: workstationId });
    if (!ids.success) throw new BadRequestException('Hacen falta la orden y el puesto');
    return this.qualityService.getStationPlan(ids.data.order_id, ids.data.workstation_id);
  }

  @Get('orders/:orderId/checks')
  async listChecks(@Param('orderId') orderId: string) {
    return this.qualityService.listChecks(orderId);
  }

  @Get('orders/:orderId/summary')
  async getSummary(@Param('orderId') orderId: string) {
    return this.qualityService.getSummary(orderId);
  }
}
