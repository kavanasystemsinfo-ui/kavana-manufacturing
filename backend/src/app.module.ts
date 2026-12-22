import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { HealthController } from './health/health.controller.js';
import { TenantContextMiddleware } from './auth/tenant-context.middleware.js';
import { DemoReadOnlyMiddleware } from './auth/demo-readonly.middleware.js';
import { CoreMesProductionModule } from './core-mes-production/core-mes-production.module.js';
import { TenantCapabilitiesModule } from './tenant-capabilities/tenant-capabilities.module.js';
import { UsersModule } from './users/users.module.js';
import { WorkstationsModule } from './workstations/workstations.module.js';
import { ManufacturingModelsModule } from './manufacturing-models/manufacturing-models.module.js';
import { OrdersModule } from './orders/orders.module.js';
import { OeeModule } from './oee/oee.module.js';
import { QualityModule } from './quality/quality.module.js';
import { CostModule } from './cost/cost.module.js';
import { GlobalAdminModule } from './global-admin/global-admin.module.js';
import { AuthLoginModule } from './auth-login/auth-login.module.js';
import { AiAdvisorModule } from './ai-advisor/ai-advisor.module.js';
import { QueueModule } from './queue/queue.module.js';
import { IncidenciasModule } from './incidencias/incidencias.module.js';
import { ToolingsModule } from './toolings/toolings.module.js';
import { MaterialsModule } from './materials/materials.module.js';
import { AnalyticsModule } from './analytics/analytics.module.js';
import { OpenApiModule } from './openapi/openapi.module.js';

import { JwtServiceWrapper } from './auth/jwt.service.js';

@Module({
  imports: [TenantCapabilitiesModule, CoreMesProductionModule, UsersModule, WorkstationsModule, ManufacturingModelsModule, OrdersModule, OeeModule, QualityModule, CostModule, GlobalAdminModule, AuthLoginModule, AiAdvisorModule, QueueModule, IncidenciasModule, ToolingsModule, MaterialsModule, AnalyticsModule, OpenApiModule],
  controllers: [HealthController],
  providers: [JwtServiceWrapper],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    // ORDEN CRÍTICO: TenantContextMiddleware primero (establece el contexto),
    // DemoReadOnlyMiddleware después (lo lee para blindar la demo).
    consumer.apply(TenantContextMiddleware).forRoutes(
      'users',
      'workstations',
      'manufacturing-models',
      'orders',
      'oee',
      'quality',
      'costs',
      'tenant',
      'production',
      'ai-advisor',
      'incidencias',
      'toolings',
      'materials',
      'analytics',
      'global-admin',
    );
    // Rutas blindadas en la demo: DELETE bloqueado siempre y edición bloqueada
    // salvo el cambio de estado de órdenes e incidencias (ver el middleware).
    consumer.apply(DemoReadOnlyMiddleware).forRoutes(
      'users',
      'workstations',
      'manufacturing-models',
      'orders',
      'incidencias',
      'quality',
      'costs',
      'production',
      'toolings',
      'materials',
      'tenant',
    );
  }
}
