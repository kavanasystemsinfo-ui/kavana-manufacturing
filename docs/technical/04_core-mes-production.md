# Kavana Manufacturing - Core MES de Producción

## Estado del documento

- **Estado:** Unificación completada. `orders` como tabla canónica única. `production_work_blocks` creada con schema completo. Type casting SQL hardening aplicado. 185 tests pass.
- **Última actualización:** 2026-07-07.
- **Fuente:** ADR-003 y este documento.

## Objetivo

Definir el núcleo MES: puestos de trabajo, órdenes de fabricación y logs de tiempos.

## Entidades core

### `workstations`

Implementada en [`database/migrations/002_workstations.sql`](database/migrations/002_workstations.sql:1).

Campos:

- `tenant_id`.
- `id UUID`.
- `code`.
- `name`.
- `status`.
- `created_at`.
- `updated_at`.

Estado: **Implementada** con 19 tests.

### `production_orders`

Implementada en [`database/migrations/003_production_orders.sql`](database/migrations/003_production_orders.sql:1).

Campos:

- `tenant_id`.
- `id`.
- `code`.
- `target_quantity`.
- `produced_quantity`.
- `defect_quantity`.
- `status`.
- `workstation_id`.
- `custom_fields`.
- `created_at`.
- `updated_at`.

Estado: **Implementada** con 20 tests.

### `manufacturing_models`

Implementada en [`database/migrations/007_manufacturing_models.sql`](database/migrations/007_manufacturing_models.sql:1) + [`database/migrations/010_replace_estimated_minutes_with_unit.sql`](database/migrations/010_replace_estimated_minutes_with_unit.sql:1).

Campos:

- `tenant_id`.
- `id UUID`.
- `name VARCHAR(100)`.
- `unit_of_measure TEXT` (nullable) — piezas/h, m/h, kg/h, L/h. Solo visible con OEE activo.
- `target_rate NUMERIC(12,2)` (nullable) — Meta de producción por hora. Solo visible con OEE activo.
- `created_at`.
- `updated_at`.

Estado: **Implementada** con 18 tests. `estimated_minutes` eliminado, reemplazado por `unit_of_measure` + `target_rate`.

### `production_time_logs`

Diseñada conceptualmente en el ADR-003.

Campos mínimos:

- `tenant_id`.
- `id`.
- `order_id`.
- `workstation_id`.
- `operator_id`.
- `event_type`.
- `downtime_reason`.
- `registered_at`.
- `is_offline_event`.
- `client_device_id`.

Estado: no implementada en SQL.

## Piezas buenas y defectuosas (única regla)

- `produced_quantity` son las piezas **buenas**, en partes y en órdenes; `defect_quantity` las defectuosas, aparte.
- Fabricado = buenas + defectuosas. Un parte puede tener 0 buenas y solo defectos.
- El avance y el cierre de la orden cuentan solo las buenas; con cualquier pieza fabricada pasa a en curso.
- OEE: calidad = buenas / fabricado; rendimiento = fabricado por hora frente al objetivo.

## Corregir y anular partes (T-231)

Un supervisor o un administrador puede arreglar un parte mal tecleado. El operario no: recibe un 403.

- `PATCH /production/time-logs/:id`: buenas, defectos y horas en los partes de producción; solo las horas en las paradas. En el cuerpo viaja solo lo que cambia.
- `POST /production/time-logs/:id/void`: el parte sale de `production_work_blocks`, así que deja de contar en OEE, analítica e informes sin que ninguna consulta tenga que ignorarlo.
- Las dos piden `reason` (motivo) y `version`, la del parte que se estaba viendo. Si ya es otra, responden 409 y no pisan nada.
- Todo va en una transacción con la orden bloqueada. Los totales de la orden se mueven por la diferencia, nunca bajan de cero y no cambian si el puesto es intermedio (`counts_output = false`).
- Estado de la orden (`estadoTrasCorregir`): una completada se reabre solo si llegaba a la cantidad y ya no llega; la que alguien cerró a mano con menos piezas sigue cerrada; si con la corrección llega, se completa; una anulada no se toca. Mover la tarjeta a mano sigue sin poder reabrirla.
- Historial en `work_block_changes`: quién, cuándo, por qué y el parte entero de antes y de después. Solo se lee y se añade.
- Si la tablet vuelve a enviar un parte corregido o anulado (mismo `id`), se responde «ya sincronizado» y no se crea. Apuntar a mano el mismo tramo después de anularlo sí entra, porque lleva otro `id`.
- `GET /orders/:id/activity` devuelve los partes con `version`, `editable` y `changes`, y también los anulados, con `voided: true`.
- `oee_metrics` no necesita nada: el recálculo borra el periodo y lo rehace desde los partes, y hoy ningún proceso lo encola.
- En la copia de la demo de un visitante solo se cambian los partes de las cuentas públicas; en la planta original, ninguno (`parteBloqueadoEnDemo`).

## Máquina de estados

Estados de orden:

- `pendiente`.
- `en_marcha`.
- `pausado`.
- `terminado`.

Reglas:

- No pausar si no está en marcha.
- No reanudar si no está pausado.
- No modificar si está terminado.
- No iniciar dos veces la misma orden.
- Toda transición debe registrar un log lineal.

## Unificación: `orders` como tabla canónica única (2026-07-06)

**Decisión:** `production_orders` fue eliminada. Todo el sistema usa `orders` como fuente de verdad.

**Status canónico:** Inglés (`pending`, `in_progress`, `completed`, `cancelled`). Labels UI en español.

**Migraciones relevantes:**
- 020: Crear `production_work_blocks` (idempotente)
- 021: Añadir `code` a `orders`, `model_id` nullable
- 022: Transferir FK a `orders`, dropear `production_orders`

**Relaciones finales:**
- `production_work_blocks.order_id` → FK → `orders(id)` ON DELETE CASCADE
- `quality_checks.order_id` → FK → `orders(id)` ON DELETE CASCADE
- `cost_entries.order_id` → FK → `orders(id)` ON DELETE CASCADE

**Servicios:**
- `OrdersService`: CRUD canónico para órdenes (supervisor + admin)
- `CoreMesProductionService`: `syncWorkBlock`/`lockOrder` usan `orders` sin mirroring ni auto-repair

## Brechas actuales

- ~~Falta `workstations`~~ → **Resuelto**.
- ~~Falta `production_time_logs`~~ → **Resuelto** (renombrado a `production_work_blocks`).
- ~~Falta trigger de `updated_at`~~ → **Resuelto**.
- ~~Falta servicio backend de transiciones~~ → **Resuelto**.
- ~~Falta idempotencia de eventos offline~~ → **Resuelto** (`client_event_id` + `ON CONFLICT DO NOTHING`).
- ~~Desconexión entre `orders` y `production_orders`~~ → **Resuelto** (mirror + auto-repair + migración 019).

## Operator Context — GET /production/operator/context

**Propósito:** Devolver el contexto del operario logueado (puesto de trabajo y nombre) para que el panel HMI muestre nombres legibles en vez de UUIDs.

**Query SQL:**
```sql
SELECT u.id as operator_id,
       COALESCE(NULLIF(u.first_name || ' ' || u.last_name, ' '), u.username) as operator_name,
       u.default_workstation_id, w.name as workstation_name
FROM users u
LEFT JOIN workstations w ON w.tenant_id = u.tenant_id AND w.id = u.default_workstation_id
WHERE u.tenant_id = $1 AND u.id = $2
```

**Respuesta:**
```json
{
  "operatorId": "uuid",
  "operatorName": "Juan Pérez",
  "workstationId": "uuid",
  "workstationName": "Perfiladora 1"
}
```

**Uso en frontend:** `loadOperatorContext()` en `hmi-store.ts` llama a este endpoint y almacena `workstationName` + `operatorName` para que los paneles HMI los rendericen.

## Order Selection — GET /orders/available

**Propósito:** Devolver las órdenes asignadas al puesto del operario con status `pending` o `in_progress`, para que el operario pueda elegir una antes de entrar al panel HMI.

**Query SQL:**
```sql
SELECT o.id, o.model_id, o.workstation_id, o.quantity, o.status, o.created_by,
       o.created_at, o.updated_at,
       mm.name as model_name, mm.target_rate,
       w.name as workstation_name, w.counts_output
FROM orders o
LEFT JOIN manufacturing_models mm ON mm.tenant_id = o.tenant_id AND mm.id = o.model_id
LEFT JOIN workstations w ON w.tenant_id = o.tenant_id AND w.id = o.workstation_id
WHERE o.tenant_id = $1
  AND o.status IN ('pending', 'in_progress')
  AND o.workstation_id = (
    SELECT u.default_workstation_id
    FROM users u
    WHERE u.tenant_id = $1 AND u.id = $2
  )
ORDER BY o.created_at DESC
```

**Respuesta:**
```json
[
  {
    "id": "uuid",
    "model_id": "uuid",
    "workstation_id": "uuid",
    "quantity": 100,
    "status": "pending",
    "model_name": "Perfil 20x20",
    "workstation_name": "Perfiladora 1",
    "created_at": "2026-07-05T..."
  }
]
```

**Uso en frontend:** `loadAvailableOrders()` en `hmi-store.ts` llama a este endpoint. Cuando `!orderId`, el OperatorPanel muestra pantalla de selección con barra de búsqueda. `selectOrder(order)` setea `orderId` + `workstationId` + `workstationName`.
