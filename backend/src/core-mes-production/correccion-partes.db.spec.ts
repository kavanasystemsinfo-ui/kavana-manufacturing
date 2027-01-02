import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { ForbiddenException, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Client } from 'pg';
import { postgresPool } from '../db/postgres.provider.js';
import { tenantContextStorage } from '../auth/tenant-context.storage.js';
import type { KavanaRole, TenantContext } from '../auth/tenant-context.interface.js';
import { RolesGuard } from '../auth/roles.guard.js';
import { CoreMesProductionController } from './core-mes-production.controller.js';
import { CoreMesProductionService } from './core-mes-production.service.js';
import { OrdersService } from '../orders/orders.service.js';
import { TenantCapabilitiesService } from '../tenant-capabilities/tenant-capabilities.service.js';
import type { CorrectWorkBlockDto, SyncWorkBlockDto } from './dto.js';

/**
 * Corregir y anular partes (T-231), contra una base de verdad: lo que importa es lo que
 * queda escrito en el parte, en la orden y en el historial, todo a la vez.
 */
const HAY_BASE = Boolean(process.env.DATABASE_URL);

const PLANTA = 900011n;
const OTRA = 900012n;
const DEMO = 100n;

const id = {
  operario: randomUUID(),
  operario2: randomUUID(),
  supervisora: randomUUID(),
  admin: randomUUID(),
  supervisorAjeno: randomUUID(),
  envasadora: randomUUID(),
  extrusora: randomUUID(),
  puestoDemo: randomUUID(),
  visitante: randomUUID(),
  simulado: randomUUID(),
};

async function filas<T = Record<string, any>>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await postgresPool.query(sql, params)).rows as T[];
}

const servicio = new CoreMesProductionService(new TenantCapabilitiesService());
const ordenes = new OrdersService();

function como<T>(context: Partial<TenantContext>, fn: () => Promise<T>): Promise<T> {
  return tenantContextStorage.run({ tenantId: PLANTA, userId: id.supervisora, role: 'supervisor', ...context }, fn);
}

const dia = '2026-06-14T';
const a = (hora: string) => `${dia}${hora}:00.000Z`;

function parte(orderId: string, cambios: Partial<SyncWorkBlockDto> = {}): SyncWorkBlockDto {
  return {
    id: randomUUID(),
    tenant_id: PLANTA,
    order_id: orderId,
    workstation_id: id.envasadora,
    operator_id: id.operario,
    type: 'produccion',
    start_time: a('08:00'),
    end_time: a('10:00'),
    produced_quantity: 50_000,
    defect_quantity: 0,
    is_offline_event: false,
    ...cambios,
  } as SyncWorkBlockDto;
}

/** El operario registra, como desde la tablet. */
const registrar = (dto: SyncWorkBlockDto) =>
  como({ tenantId: dto.tenant_id, userId: dto.operator_id, role: 'operario' }, () => servicio.syncWorkBlock(dto));

const corregir = (blockId: string, cambios: Partial<CorrectWorkBlockDto>, context: Partial<TenantContext> = {}) =>
  como(context, () => servicio.correctWorkBlock(blockId, { version: 1, reason: 'Cantidad mal tecleada', ...cambios }));

const anular = (blockId: string, cambios: { version?: number; reason?: string } = {}, context: Partial<TenantContext> = {}) =>
  como(context, () => servicio.voidWorkBlock(blockId, { version: 1, reason: 'Parte repetido', ...cambios }));

async function orden(orderId: string) {
  const [o] = await filas(`SELECT status, produced_quantity::float AS buenas, defect_quantity::float AS defectos FROM orders WHERE id = $1`, [orderId]);
  return o;
}

const parteEnBase = async (blockId: string) =>
  (await filas(`SELECT produced_quantity::float AS buenas, defect_quantity::float AS defectos, start_time, end_time, version
                  FROM production_work_blocks WHERE id = $1`, [blockId]))[0];

const historial = (blockId: string) => filas(`SELECT * FROM work_block_changes WHERE work_block_id = $1 ORDER BY created_at`, [blockId]);

async function nuevaOrden(opciones: { cantidad?: number; estado?: string; unidad?: string; planta?: bigint; puesto?: string; creador?: string } = {}) {
  const [o] = await filas<{ id: string }>(
    `INSERT INTO orders (tenant_id, code, quantity, workstation_id, status, created_by, custom_fields, quantity_unit)
     VALUES ($1::bigint, $2, $3::int, $4::uuid, $5, $6, '{}'::jsonb, $7) RETURNING id`,
    [String(opciones.planta ?? PLANTA), `CORR-${randomUUID().slice(0, 8)}`, opciones.cantidad ?? 500, opciones.puesto ?? id.envasadora,
      opciones.estado ?? 'pending', opciones.creador ?? 'correccion-spec', opciones.unidad ?? 'piezas'],
  );
  return o.id;
}

describe.skipIf(!HAY_BASE)('corregir y anular partes', () => {
  let ordenA: string;
  const PLANTAS = [String(PLANTA), String(OTRA)];
  let demoCreadaAqui = false;

  async function limpiarDemo() {
    await filas(`DELETE FROM orders WHERE tenant_id = $1 AND created_by = 'correccion-spec'`, [String(DEMO)]);
    await filas(`DELETE FROM work_block_changes WHERE tenant_id = $1 AND order_code LIKE 'CORR-%'`, [String(DEMO)]);
    await filas(`DELETE FROM users WHERE tenant_id = $1 AND id = ANY($2)`, [String(DEMO), [id.visitante, id.simulado]]);
    await filas(`DELETE FROM workstations WHERE tenant_id = $1 AND id = $2`, [String(DEMO), id.puestoDemo]);
  }

  beforeAll(async () => {
    if (!HAY_BASE) return;
    await filas(`DELETE FROM tenants WHERE id = ANY($1::bigint[])`, [PLANTAS]);
    await filas(
      `INSERT INTO tenants (id, name, subdomain, status, feature_matrix)
       VALUES ($1, 'Correcciones A', 'correcciones-a', 'active', '{}'), ($2, 'Correcciones B', 'correcciones-b', 'active', '{}')`, PLANTAS);
    // La planta de la demo puede estar ya sembrada en esta base: no se borra, solo se usa.
    demoCreadaAqui = (await filas(
      `INSERT INTO tenants (id, name, subdomain, status, feature_matrix) VALUES ($1, 'Demo', 'demo-correcciones', 'active', '{}')
       ON CONFLICT (id) DO NOTHING RETURNING id`, [String(DEMO)])).length > 0;

    const usuario = (planta: bigint, uid: string, username: string, role: KavanaRole, nombre: string | null = null, apellido: string | null = null) =>
      filas(`INSERT INTO users (tenant_id, id, username, password_hash, role, is_active, first_name, last_name) VALUES ($1, $2, $3, 'x', $4, true, $5, $6)`,
        [String(planta), uid, username, role, nombre, apellido]);
    await usuario(PLANTA, id.operario, 'corr-op1', 'operario');
    await usuario(PLANTA, id.operario2, 'corr-op2', 'operario');
    await usuario(PLANTA, id.supervisora, 'corr-sup', 'supervisor', 'Ana', 'Ruiz');
    await usuario(PLANTA, id.admin, 'corr-admin', 'tenant_admin');
    await usuario(OTRA, id.supervisorAjeno, 'corr-sup-b', 'supervisor');
    await filas(
      `INSERT INTO workstations (tenant_id, id, code, name, counts_output) VALUES ($1, $2, 'CORR-ENV', 'Envasadora', true), ($1, $3, 'CORR-EXT', 'Extrusora', false)`,
      [String(PLANTA), id.envasadora, id.extrusora]);
  });

  afterAll(async () => {
    if (!HAY_BASE) return;
    await filas(`DELETE FROM tenants WHERE id = ANY($1::bigint[])`, [demoCreadaAqui ? [...PLANTAS, String(DEMO)] : PLANTAS]);
    await postgresPool.end();
  });

  beforeEach(async () => {
    if (!HAY_BASE) return;
    await filas(`DELETE FROM orders WHERE tenant_id = ANY($1::bigint[])`, [PLANTAS]);
    ordenA = await nuevaOrden();
  });

  describe('la orden sigue al parte', () => {
    it('50.000 tecleadas en una orden de 500 y corregidas a 400: la orden se reabre y va por 400', async () => {
      const dto = parte(ordenA);
      await registrar(dto);
      expect(await orden(ordenA)).toEqual({ status: 'completed', buenas: 50_000, defectos: 0 });

      const { order } = await corregir(dto.id, { produced_quantity: 400, defect_quantity: 3 });

      expect(await orden(ordenA)).toEqual({ status: 'in_progress', buenas: 400, defectos: 3 });
      expect(order).toMatchObject({ id: ordenA, status: 'in_progress', quantity: 500 });
      expect(await parteEnBase(dto.id)).toMatchObject({ buenas: 400, defectos: 3, version: 2 });
    });

    it('anular quita el parte de la tabla, resta lo suyo y reabre la orden', async () => {
      const bueno = parte(ordenA, { produced_quantity: 100, defect_quantity: 5 });
      const repetido = parte(ordenA, { start_time: a('11:00'), end_time: a('12:00'), produced_quantity: 400, defect_quantity: 2 });
      await registrar(bueno);
      await registrar(repetido);
      expect((await orden(ordenA)).status).toBe('completed');

      await anular(repetido.id);

      expect(await orden(ordenA)).toEqual({ status: 'in_progress', buenas: 100, defectos: 5 });
      expect(await parteEnBase(repetido.id)).toBeUndefined();
      expect(await parteEnBase(bueno.id)).toMatchObject({ buenas: 100, version: 1 });
    });

    it('la que alguien completó a mano con menos piezas sigue completada', async () => {
      const dto = parte(ordenA, { produced_quantity: 300 });
      await registrar(dto);
      await como({}, () => servicio.transitionOrder(ordenA, { target_status: 'completed' }));

      await corregir(dto.id, { produced_quantity: 200 });
      expect(await orden(ordenA)).toMatchObject({ status: 'completed', buenas: 200 });
    });

    it('si con la corrección llega a la cantidad, se completa', async () => {
      const dto = parte(ordenA, { produced_quantity: 50 });
      await registrar(dto);
      await corregir(dto.id, { produced_quantity: 500 });
      expect(await orden(ordenA)).toMatchObject({ status: 'completed', buenas: 500 });
    });

    it('una orden anulada no cambia de estado', async () => {
      const dto = parte(ordenA);
      await registrar(dto);
      await filas(`UPDATE orders SET status = 'cancelled' WHERE id = $1`, [ordenA]);
      await corregir(dto.id, { produced_quantity: 400 });
      expect(await orden(ordenA)).toMatchObject({ status: 'cancelled', buenas: 400 });
    });

    it('un puesto intermedio corrige su parte sin mover la orden', async () => {
      await registrar(parte(ordenA, { produced_quantity: 100 }));
      const intermedio = parte(ordenA, { workstation_id: id.extrusora, operator_id: id.operario2, produced_quantity: 900 });
      await registrar(intermedio);
      await corregir(intermedio.id, { produced_quantity: 90, defect_quantity: 4 });
      expect(await orden(ordenA)).toEqual({ status: 'in_progress', buenas: 100, defectos: 0 });
      await anular(intermedio.id, { version: 2 });
      expect(await orden(ordenA)).toEqual({ status: 'in_progress', buenas: 100, defectos: 0 });
    });

    it('los totales nunca quedan en negativo', async () => {
      const dto = parte(ordenA, { produced_quantity: 300, defect_quantity: 10 });
      await registrar(dto);
      // El simulador de la demo repone los totales de sus órdenes sin contar este parte.
      await filas(`UPDATE orders SET produced_quantity = 20, defect_quantity = 0 WHERE id = $1`, [ordenA]);
      await anular(dto.id);
      expect(await orden(ordenA)).toMatchObject({ buenas: 0, defectos: 0 });
    });
  });

  describe('qué se puede corregir', () => {
    it('las horas de un parte, sin tocar la hora que no se ha cambiado', async () => {
      const dto = parte(ordenA, { produced_quantity: 100, start_time: `${dia}08:00:13.000Z` });
      await registrar(dto);
      await corregir(dto.id, { end_time: a('09:30'), reason: 'Hora equivocada' });
      const guardado = await parteEnBase(dto.id);
      expect(guardado.start_time.toISOString()).toBe(`${dia}08:00:13.000Z`);
      expect(guardado.end_time.toISOString()).toBe(a('09:30'));
      expect(await orden(ordenA)).toMatchObject({ buenas: 100 });
    });

    it('en una parada, solo las horas', async () => {
      const dto = parte(ordenA, { type: 'parada', downtime_reason: 'averia', produced_quantity: 0 });
      await registrar(dto);
      await expect(corregir(dto.id, { produced_quantity: 10 })).rejects.toThrow('En una parada solo se pueden corregir las horas.');
      await corregir(dto.id, { end_time: a('08:20') });
      expect((await parteEnBase(dto.id)).end_time.toISOString()).toBe(a('08:20'));
    });

    it('rechaza horas imposibles, piezas partidas y un cambio que no cambia nada', async () => {
      const dto = parte(ordenA, { produced_quantity: 100 });
      await registrar(dto);
      const enUnaHora = new Date(Date.now() + 3_600_000).toISOString();
      await expect(corregir(dto.id, { end_time: a('07:00') })).rejects.toThrow('La hora de fin tiene que ser posterior a la de inicio.');
      await expect(corregir(dto.id, { end_time: enUnaHora })).rejects.toThrow('todavía no ha llegado');
      await expect(corregir(dto.id, { produced_quantity: 2.5 })).rejects.toThrow('En esta orden se cuentan piezas enteras: 2,5 no es válido.');
      await expect(corregir(dto.id, { produced_quantity: 100 })).rejects.toThrow('No has cambiado nada en este parte.');
      expect(await parteEnBase(dto.id)).toMatchObject({ buenas: 100, version: 1 });
      expect(await historial(dto.id)).toHaveLength(0);
    });

    it('en una orden de metros admite decimales', async () => {
      const metros = await nuevaOrden({ unidad: 'm' });
      const dto = parte(metros, { produced_quantity: 100 });
      await registrar(dto);
      await corregir(dto.id, { produced_quantity: 12.5 });
      expect(await orden(metros)).toMatchObject({ buenas: 12.5 });
    });

    it('no deja que el parte pise a otro del mismo operario, pero sí al de un compañero', async () => {
      const dto = parte(ordenA, { produced_quantity: 100 });
      await registrar(dto);
      await registrar(parte(ordenA, { start_time: a('10:00'), end_time: a('11:00'), produced_quantity: 1 }));
      await registrar(parte(ordenA, { operator_id: id.operario2, start_time: a('06:00'), end_time: a('08:00'), produced_quantity: 1 }));
      await expect(corregir(dto.id, { end_time: a('10:30') })).rejects.toThrow('se solapa');
      await corregir(dto.id, { start_time: a('07:00') });
      expect((await parteEnBase(dto.id)).start_time.toISOString()).toBe(a('07:00'));
    });
  });

  describe('historial', () => {
    it('guarda quién, cuándo, por qué y el parte entero de antes y de después', async () => {
      const dto = parte(ordenA);
      await registrar(dto);
      await corregir(dto.id, { produced_quantity: 400 });
      await anular(dto.id, { version: 2 }, { userId: id.admin, role: 'tenant_admin' });

      const [correccion, anulacion] = await historial(dto.id);
      expect(correccion).toMatchObject({ action: 'corregido', reason: 'Cantidad mal tecleada', author_id: id.supervisora, author_name: 'Ana Ruiz', order_id: ordenA });
      expect(correccion.old_values).toMatchObject({ produced_quantity: 50_000, operator_id: id.operario, version: 1 });
      expect(correccion.new_values).toMatchObject({ produced_quantity: 400, version: 2 });
      expect(Date.now() - correccion.created_at.getTime()).toBeLessThan(60_000);
      expect(anulacion).toMatchObject({ action: 'anulado', new_values: null, author_name: 'corr-admin' });
      expect(anulacion.old_values).toMatchObject({ id: dto.id, produced_quantity: 400, workstation_id: id.envasadora });
    });

    it('borrar la orden o al autor no borra el historial ni lo impide el historial', async () => {
      const autor = randomUUID();
      await filas(`INSERT INTO users (tenant_id, id, username, password_hash, role) VALUES ($1, $2, 'corr-temporal', 'x', 'supervisor')`, [String(PLANTA), autor]);
      const dto = parte(ordenA);
      await registrar(dto);
      await anular(dto.id, {}, { userId: autor });
      await filas(`DELETE FROM users WHERE id = $1`, [autor]);
      await filas(`DELETE FROM orders WHERE id = $1`, [ordenA]);
      expect(await historial(dto.id)).toHaveLength(1);
    });

    it('la aplicación lee y añade, pero no puede cambiarlo ni borrarlo, ni ver el de otra planta', async () => {
      const dto = parte(ordenA);
      await registrar(dto);
      await anular(dto.id);
      const app = new Client({ connectionString: process.env.DATABASE_URL });
      await app.connect();
      try {
        // Aunque alguien devuelva el permiso con un GRANT general, sin política no toca ninguna fila.
        await app.query('BEGIN');
        await app.query('GRANT SELECT, INSERT, UPDATE, DELETE ON work_block_changes TO kavana_app');
        await app.query('SET LOCAL ROLE kavana_app');
        await app.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [String(PLANTA)]);
        expect((await app.query('SELECT 1 FROM work_block_changes WHERE work_block_id = $1', [dto.id])).rowCount).toBe(1);
        expect((await app.query(`UPDATE work_block_changes SET reason = 'otro'`)).rowCount).toBe(0);
        expect((await app.query('DELETE FROM work_block_changes')).rowCount).toBe(0);
        await app.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [String(OTRA)]);
        expect((await app.query('SELECT 1 FROM work_block_changes WHERE work_block_id = $1', [dto.id])).rowCount).toBe(0);
      } finally {
        await app.query('ROLLBACK');
        await app.end();
      }
    });
  });

  describe('reenvíos de la tablet', () => {
    it('un parte anulado que la tablet vuelve a enviar no se crea otra vez', async () => {
      const dto = parte(ordenA);
      await registrar(dto);
      await anular(dto.id);
      const respuesta = await registrar(dto);
      expect(respuesta).toMatchObject({ synced: true, client_event_id: dto.id, order: { status: 'in_progress' } });
      expect(await parteEnBase(dto.id)).toBeUndefined();
      expect(await orden(ordenA)).toMatchObject({ buenas: 0 });
    });

    it('un parte corregido que la tablet vuelve a enviar se queda como lo dejó el supervisor', async () => {
      const dto = parte(ordenA);
      await registrar(dto);
      await corregir(dto.id, { produced_quantity: 400 });
      expect(await registrar(dto)).toMatchObject({ synced: true });
      expect(await parteEnBase(dto.id)).toMatchObject({ buenas: 400 });
      expect(await orden(ordenA)).toMatchObject({ buenas: 400 });
    });

    it('apuntar a mano el mismo tramo después de anularlo sí entra', async () => {
      const dto = parte(ordenA, { produced_quantity: 100 });
      await registrar(dto);
      await anular(dto.id);
      await registrar({ ...dto, id: randomUUID() });
      expect(await orden(ordenA)).toMatchObject({ buenas: 100 });
    });

    it('tras mover un parte de hora, se puede apuntar lo que ponía antes por error', async () => {
      const dto = parte(ordenA, { produced_quantity: 100 });
      await registrar(dto);
      await corregir(dto.id, { start_time: a('05:00'), end_time: a('07:00') });
      await registrar({ ...dto, id: randomUUID() });
      expect(await orden(ordenA)).toMatchObject({ buenas: 200 });
    });
  });

  describe('dos personas a la vez', () => {
    it('de dos correcciones simultáneas entra una; la otra se rechaza y no pisa nada', async () => {
      const dto = parte(ordenA);
      await registrar(dto);
      const intentos = await Promise.allSettled([
        corregir(dto.id, { produced_quantity: 400 }),
        corregir(dto.id, { produced_quantity: 300 }, { userId: id.admin, role: 'tenant_admin' }),
      ]);
      const rechazos = intentos.filter((i) => i.status === 'rejected');
      expect(rechazos).toHaveLength(1);
      expect(rechazos[0].reason.getStatus()).toBe(409);
      expect(rechazos[0].reason.message).toContain('Otra persona ha cambiado este parte');
      const guardado = await parteEnBase(dto.id);
      expect((await orden(ordenA)).buenas).toBe(guardado.buenas);
      expect(await historial(dto.id)).toHaveLength(1);
    });

    it('corregir un parte que otra persona ya ha anulado lo dice', async () => {
      const dto = parte(ordenA);
      await registrar(dto);
      await anular(dto.id);
      await expect(corregir(dto.id, { produced_quantity: 1 })).rejects.toThrow('Este parte ya lo ha anulado otra persona.');
    });
  });

  describe('quién puede', () => {
    it('el operario recibe un 403 en las dos rutas; supervisor y administrador pasan', () => {
      const guard = new RolesGuard(new Reflector());
      const entrar = (metodo: 'correctWorkBlock' | 'voidWorkBlock', role: KavanaRole) =>
        tenantContextStorage.run({ tenantId: PLANTA, userId: id.operario, role }, () =>
          guard.canActivate({
            getHandler: () => CoreMesProductionController.prototype[metodo],
            getClass: () => CoreMesProductionController,
            switchToHttp: () => ({ getRequest: () => ({ path: '/api/v1/production/time-logs/x' }) }),
          } as unknown as ExecutionContext));
      for (const metodo of ['correctWorkBlock', 'voidWorkBlock'] as const) {
        expect(() => entrar(metodo, 'operario')).toThrow(ForbiddenException);
        expect(entrar(metodo, 'supervisor')).toBe(true);
        expect(entrar(metodo, 'tenant_admin')).toBe(true);
      }
    });

    it('el supervisor de otra planta no encuentra el parte', async () => {
      const dto = parte(ordenA);
      await registrar(dto);
      const ajeno = { tenantId: OTRA, userId: id.supervisorAjeno };
      await expect(corregir(dto.id, { produced_quantity: 1 }, ajeno)).rejects.toThrow('no es de tu planta');
      await expect(anular(dto.id, {}, ajeno)).rejects.toThrow('no es de tu planta');
      expect(await parteEnBase(dto.id)).toMatchObject({ buenas: 50_000, version: 1 });
    });

    describe('en la demo pública', () => {
      const visitante = { tenantId: DEMO, userId: id.visitante, role: 'supervisor' as const };
      let orderDemo: string;
      let deVisitante: SyncWorkBlockDto;
      let deSimulador: SyncWorkBlockDto;
      // La cuenta 1094 puede existir ya en esta base (planta sembrada): se usa la que haya.
      let cuentaPublica: string = id.visitante;

      beforeAll(async () => {
        if (!HAY_BASE) return;
        await limpiarDemo();
        const [ya] = await filas<{ id: string }>(`SELECT id FROM users WHERE tenant_id = $1 AND username = '1094'`, [String(DEMO)]);
        if (ya) cuentaPublica = ya.id;
        else await filas(`INSERT INTO users (tenant_id, id, username, password_hash, role) VALUES ($1, $2, '1094', 'x', 'operario')`, [String(DEMO), id.visitante]);
        await filas(`INSERT INTO users (tenant_id, id, username, password_hash, role) VALUES ($1, $2, 'corr-op08', 'x', 'operario')`, [String(DEMO), id.simulado]);
        await filas(`INSERT INTO workstations (tenant_id, id, code, name) VALUES ($1, $2, 'CORR-DEMO', 'Puesto demo')`, [String(DEMO), id.puestoDemo]);
      });
      afterAll(async () => {
        if (HAY_BASE) await limpiarDemo();
      });
      beforeEach(async () => {
        if (!HAY_BASE) return;
        await filas(`DELETE FROM orders WHERE tenant_id = $1 AND created_by = 'correccion-spec'`, [String(DEMO)]);
        orderDemo = await nuevaOrden({ planta: DEMO, puesto: id.puestoDemo });
        const enDemo = { tenant_id: DEMO, workstation_id: id.puestoDemo, produced_quantity: 100 };
        deVisitante = parte(orderDemo, { ...enDemo, operator_id: cuentaPublica });
        deSimulador = parte(orderDemo, { ...enDemo, operator_id: id.simulado });
        await registrar(deVisitante);
        await registrar(deSimulador);
      });

      it('se corrige y se anula el parte de una cuenta pública', async () => {
        await corregir(deVisitante.id, { produced_quantity: 50 }, visitante);
        await anular(deVisitante.id, { version: 2 }, visitante);
        expect(await orden(orderDemo)).toMatchObject({ buenas: 100 });
      });

      it('el de un operario simulado se rechaza con 403 y explica por qué', async () => {
        await expect(corregir(deSimulador.id, { produced_quantity: 1 }, visitante)).rejects.toThrow(ForbiddenException);
        await expect(anular(deSimulador.id, {}, visitante)).rejects.toThrow('planta simulada de la demo');
        expect(await parteEnBase(deSimulador.id)).toMatchObject({ buenas: 100, version: 1 });
      });

      it('«Actividad» dice cuál se puede cambiar; la cuenta propia puede con todos', async () => {
        const editables = async (context: Partial<TenantContext>) =>
          Object.fromEntries((await como({ ...visitante, ...context }, () => ordenes.getActivity(orderDemo))).map((p) => [p.id, p.editable]));
        expect(await editables({})).toEqual({ [deVisitante.id]: true, [deSimulador.id]: false });
        expect(await editables({ owner: true })).toEqual({ [deVisitante.id]: true, [deSimulador.id]: true });
      });

      it('el historial de un visitante deja de verse al día', async () => {
        await anular(deVisitante.id, {}, visitante);
        expect(await como(visitante, () => ordenes.getActivity(orderDemo))).toHaveLength(2);
        await filas(`UPDATE work_block_changes SET created_at = now() - interval '25 hours' WHERE work_block_id = $1`, [deVisitante.id]);
        expect(await como(visitante, () => ordenes.getActivity(orderDemo))).toHaveLength(1);
      });
    });
  });

  describe('«Actividad» de la orden', () => {
    it('enseña los partes con su historial y los anulados, señalados', async () => {
      const corregido = parte(ordenA);
      const anulado = parte(ordenA, { start_time: a('11:00'), end_time: a('12:00'), produced_quantity: 7 });
      await registrar(corregido);
      await registrar(anulado);
      await corregir(corregido.id, { produced_quantity: 400 });
      await anular(anulado.id);

      const lista = await como({}, () => ordenes.getActivity(ordenA));
      expect(lista.map((p) => [p.id, p.voided, p.editable, p.version])).toEqual([
        [corregido.id, false, true, 2],
        [anulado.id, true, false, 1],
      ]);
      expect(Number(lista[0].produced_quantity)).toBe(400);
      expect(lista[0].changes).toMatchObject([{
        action: 'corregido', author_name: 'Ana Ruiz', reason: 'Cantidad mal tecleada',
        before: { produced_quantity: 50_000 }, after: { produced_quantity: 400 },
      }]);
      expect(lista[1]).toMatchObject({ type: 'produccion', operator_name: 'corr-op1', counts_output: true });
      expect(new Date(lista[1].start_time).toISOString()).toBe(a('11:00'));
      expect(Number(lista[1].produced_quantity)).toBe(7);
      expect(lista[1].changes).toMatchObject([{ action: 'anulado', after: null }]);
    });

    it('al operario no se le ofrece cambiar nada', async () => {
      await registrar(parte(ordenA));
      const lista = await como({ userId: id.operario, role: 'operario' }, () => ordenes.getActivity(ordenA));
      expect(lista.map((p) => p.editable)).toEqual([false]);
    });
  });
});
