import { Controller, Get, Inject, Param, Query, UseGuards} from '@nestjs/common';
import { RequireFeature } from '../tenant-capabilities/require-feature.decorator.js';
import { OeeService } from './oee.service.js';

import { RequireRole } from '../auth/roles.decorator.js';
import { RolesGuard } from '../auth/roles.guard.js';

@Controller('oee')
@RequireRole('operario', 'supervisor', 'tenant_admin')
@UseGuards(RolesGuard)
@RequireFeature('oee_monitoring')
export class OeeController {
  // @Inject explícito: tsx (esbuild) no emite design:paramtypes; sin el token
  // el servicio entra como undefined y el endpoint revienta en 500 en dev.
  constructor(@Inject(OeeService) private readonly oeeService: OeeService) {}

  @Get('workstation/:workstationId')
  async getOeeSummary(
    @Param('workstationId') workstationId: string,
    @Query('startDate') startDate: string,
    @Query('endDate') endDate: string,
  ) {
    return this.oeeService.getOeeSummary(workstationId, startDate, endDate);
  }

  // Estas dos alimentan Resumen y Línea en vivo, que ve cualquier planta: van con
  // el núcleo. El detalle por puesto sigue dependiendo del módulo OEE.
  @Get('workstations')
  @RequireFeature('core_mes')
  async getOeeByWorkstation(
    @Query('startDate') startDate: string,
    @Query('endDate') endDate: string,
  ) {
    return this.oeeService.getOeeByWorkstation(startDate, endDate);
  }

  @Get('live-timeline')
  @RequireFeature('core_mes')
  async getLiveTimeline(
    @Query('startDate') startDate: string,
    @Query('endDate') endDate: string,
  ) {
    return this.oeeService.getLiveTimeline(startDate, endDate);
  }

  @Get('workstation/:workstationId/downtime')
  async getDowntimeBreakdown(
    @Param('workstationId') workstationId: string,
    @Query('startDate') startDate: string,
    @Query('endDate') endDate: string,
  ) {
    return this.oeeService.getDowntimeBreakdown(workstationId, startDate, endDate);
  }
}
