import { Injectable, NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { getTenantContext } from './tenant-context.storage.js';

// Blindaje de la DEMO (2026-08-07; alcance revisado 2026-09-29 por decisión de
// Jorge): el visitante entra con las cuentas públicas del tenant demo y NO debe
// poder destruir el histórico (90 días) ni el catálogo. Reglas:
//   - DELETE: bloqueado en todo el tenant demo (órdenes, incidencias, catálogos).
//   - PUT/PATCH: permitido SOLO en el cambio de estado de una orden o de una
//     incidencia, que es el gesto estrella de los paneles (arrastrar la tarjeta
//     de una columna a otra). El resto de ediciones sigue bloqueado: un visitante
//     no renombra puestos, ni cambia usuarios, ni toca utillajes o materiales.
//     Desde T-201 el cuerpo solo puede llevar `status`: por esa puerta se colaban
//     el título de una incidencia o el puesto de una orden.
//   - POST: permitido solo en lo que luego borra scripts/limpiar-demo-visitantes.cjs
//     (órdenes, incidencias, fotos, usuarios, controles de calidad) y en registrar partes. Un puesto o un
//     modelo creado por un visitante se quedaba para siempre y el simulador lo usaba.
//     Es una lista de permitidos: una ruta nueva nace bloqueada en la demo.
// Un movimiento de estado sí queda guardado, así que el visitante siguiente ve
// la fábrica en el punto donde la dejó el anterior. Se asume: es una demo, y lo
// que se rompe por no poder mover nada es la demostración entera.
// Empresas reales (tenant != 1 && tenant != 100) no se ven afectadas.
// Cuenta propia (2026-11-11, decisión de Jorge): la sesión de superusuario oculto
// (token con owner=true, que solo emite el login con las credenciales del dueño)
// queda fuera del blindaje y puede borrar y editar en la demo.
const DEMO_TENANT_IDS = new Set([1n, 100n]);
const BLOCKED_METHODS = new Set(['DELETE']);
const STATE_CHANGE_METHODS = new Set(['PUT', 'PATCH']);
const STATE_CHANGE_PATHS = /\/(orders|incidencias)\/[0-9a-fA-F-]{36}\/?$/;
const POST_PATHS =
  /^\/api\/v1\/(orders|users|incidencias|incidencias\/upload-session|production\/orders|production\/orders\/[^/]+\/transition|production\/time-logs\/sync|quality\/checks)\/?$/;


@Injectable()
export class DemoReadOnlyMiddleware implements NestMiddleware {
  use(request: Request, response: Response, next: NextFunction): void {
    try {
      const context = getTenantContext();
      if (
        DEMO_TENANT_IDS.has(context.tenantId) &&
        context.owner !== true &&
        this.isBlocked(request)
      ) {
        response.status(403).json({
          statusCode: 403,
          message:
            'Demo de solo lectura: aquí no se pueden borrar datos ni cambiar la configuración o los catálogos. Sí puedes crear y mover órdenes e incidencias y registrar partes y controles; lo que crees se borra solo.',
        });
        return;
      }
    } catch {
      // Sin contexto de tenant: dejar pasar (rutas públicas como health)
    }
    next();
  }

  private isBlocked(request: Request): boolean {
    const method = request.method.toUpperCase();
    if (BLOCKED_METHODS.has(method)) {
      return true;
    }
    const path = (request.originalUrl ?? request.url ?? '').split('?')[0];
    if (method === 'POST') {
      return !POST_PATHS.test(path);
    }
    if (!STATE_CHANGE_METHODS.has(method)) {
      return false;
    }
    return !STATE_CHANGE_PATHS.test(path) || !this.soloEstado(request.body);
  }

  private soloEstado(body: unknown): boolean {
    if (typeof body !== 'object' || body === null) return false;
    const claves = Object.keys(body);
    return claves.length === 1 && claves[0] === 'status';
  }
}
