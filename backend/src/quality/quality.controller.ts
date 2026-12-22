import { BadRequestException, Controller, Get, Post, Body, Param, ParseUUIDPipe, Query, UseGuards } from '@nestjs/common';
import { RequireFeature } from '../tenant-capabilities/require-feature.decorator.js';
import { QualityService } from './quality.service.js';
import { createQualityCheckSchema } from './dto.js';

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
  async getStationPlan(
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Query('workstation_id', ParseUUIDPipe) workstationId: string,
  ) {
    return this.qualityService.getStationPlan(orderId, workstationId);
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
