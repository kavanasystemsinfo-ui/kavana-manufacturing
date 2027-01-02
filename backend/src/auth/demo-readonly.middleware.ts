import { Injectable, NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import type { TenantContext } from './tenant-context.interface.js';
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
//   - Corregir y anular partes (T-231): esta puerta deja pasar las dos rutas, y el
//     servicio comprueba de quién es el parte (parteBloqueadoEnDemo). Solo valen los de
//     las cuentas públicas: mover las horas de uno del simulador haría fallar su cron.
// Cada visitante trabaja en su copia temporal de la planta (migración 050), y estas reglas
// valen dentro de ella. La planta original, la 100, es de solo lectura para cualquiera que
// no sea la cuenta propia, entre por donde entre.
// Las empresas reales no se ven afectadas.
// Cuenta propia (2026-11-11, decisión de Jorge): la sesión de superusuario oculto
// (token con owner=true, que solo emite el login con las credenciales del dueño)
// queda fuera del blindaje y puede borrar y editar en la demo.
const PLANTA_ORIGINAL = 100n;
const DEMO_TENANT_IDS = new Set([1n, PLANTA_ORIGINAL]);
/** Las copias van de aquí en adelante y nadie más: lo obliga `tenants_demo_copy_check`. */
const PRIMERA_COPIA = 1_000_000_000n;
const LECTURA = new Set(['GET', 'HEAD', 'OPTIONS']);
const BLOCKED_METHODS = new Set(['DELETE']);
const STATE_CHANGE_METHODS = new Set(['PUT', 'PATCH']);
const STATE_CHANGE_PATHS = /\/(orders|incidencias)\/[0-9a-fA-F-]{36}\/?$/;
const POST_PATHS =
  /^\/api\/v1\/(orders|users|incidencias|incidencias\/upload-session|production\/orders|production\/orders\/[^/]+\/transition|production\/time-logs\/sync|production\/time-logs\/[0-9a-fA-F-]{36}\/void|quality\/checks)\/?$/;
const CORRECCION_PATH = /^\/api\/v1\/production\/time-logs\/[0-9a-fA-F-]{36}\/?$/;

/** Las cuentas de los botones de la demo; las mismas que PUBLICOS en scripts/simulate-manufacturing-demo.cjs. */
const CUENTAS_PUBLICAS = new Set(['1094', '047', 'admin']);

export const PARTE_DE_DEMO_MSG =
  'Este parte es de la planta simulada de la demo y no se puede cambiar. Registra uno como operario y prueba con ese.';

/** ¿Está esta sesión dentro del blindaje de la demo? La cuenta propia queda fuera. */
export function enDemoBlindada(context: TenantContext): boolean {
  return (DEMO_TENANT_IDS.has(context.tenantId) || context.tenantId >= PRIMERA_COPIA) && context.owner !== true;
}

/** La planta de la que salen las copias: un visitante la mira, pero no escribe en ella. */
function enDemoOriginal(context: TenantContext): boolean {
  return context.tenantId === PLANTA_ORIGINAL && context.owner !== true;
}

/** En la demo solo se corrigen y anulan los partes de las cuentas públicas; en la original, ninguno. */
export function parteBloqueadoEnDemo(context: TenantContext, operario: string | null): boolean {
  return enDemoOriginal(context) || (enDemoBlindada(context) && !CUENTAS_PUBLICAS.has(operario ?? ''));
}

@Injectable()
export class DemoReadOnlyMiddleware implements NestMiddleware {
  use(request: Request, response: Response, next: NextFunction): void {
    try {
      const context = getTenantContext();
      if (enDemoOriginal(context) && !LECTURA.has(request.method.toUpperCase())) {
        response.status(403).json({
          statusCode: 403,
          message:
            'Demo de solo lectura: estás en la planta original y aquí no se puede cambiar nada. Para probar, entra con uno de los botones de la demo y tendrás tu propia copia.',
        });
        return;
      }
      if (enDemoBlindada(context) && this.isBlocked(request)) {
        response.status(403).json({
          statusCode: 403,
          message:
            'Demo de solo lectura: aquí no se pueden borrar datos ni cambiar la configuración o los catálogos. Sí puedes crear y mover órdenes e incidencias, registrar partes y controles y corregir los partes que registres; lo que crees se borra solo.',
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
    if (method === 'PATCH' && CORRECCION_PATH.test(path)) {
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
