import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { NextFunction, Request, Response } from 'express';
import { Client } from 'pg';
import type { TenantContext } from '../auth/tenant-context.interface.js';
import type { SyncWorkBlockDto } from '../core-mes-production/dto.js';

/**
 * Una copia de la demo para cada visitante, contra una base de verdad y propia: aquí se
 * crean y se borran plantas enteras, y la 100 la usan también otras pruebas.
 */
const URL_BASE = process.env.DATABASE_URL ?? '';
const BASE = 'kavana_copias_spec';
const RAIZ = resolve(import.meta.dirname, '..', '..', '..');
const requerir = createRequire(import.meta.url);

const REAL = 7;
const INTOCABLES = [1, REAL, 100];
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

/** Los módulos leen DATABASE_URL al cargarse, así que se cargan cuando la base propia ya existe. */
async function cargar() {
  const { AuthLoginService } = await import('./auth-login.service.js');
  const { CoreMesProductionService } = await import('../core-mes-production/core-mes-production.service.js');
  const { TenantCapabilitiesService } = await import('../tenant-capabilities/tenant-capabilities.service.js');
  const { OrdersService } = await import('../orders/orders.service.js');
  const { OeeService } = await import('../oee/oee.service.js');
  const { AnalyticsService } = await import('../analytics/analytics.service.js');
  const { IncidenciasService } = await import('../incidencias/incidencias.service.js');
  const { IncidenciaUploadsService } = await import('../incidencias/incidencia-uploads.service.js');
  const { MaterialsService } = await import('../materials/materials.service.js');
  const { ToolingsService } = await import('../toolings/toolings.service.js');
  const { GlobalAdminService } = await import('../global-admin/global-admin.service.js');
  const { JwtServiceWrapper } = await import('../auth/jwt.service.js');
  const { DemoReadOnlyMiddleware } = await import('../auth/demo-readonly.middleware.js');
  const capacidades = new TenantCapabilitiesService();
  const fotos = new IncidenciaUploadsService();
  return {
    copias: await import('./demo-copias.js'),
    pool: (await import('../db/postgres.provider.js')).postgresPool,
    contexto: (await import('../auth/tenant-context.storage.js')).tenantContextStorage,
    login: new AuthLoginService(),
    mes: new CoreMesProductionService(capacidades),
    ordenes: new OrdersService(),
    oee: new OeeService(),
    analitica: new AnalyticsService(),
    incidencias: new IncidenciasService(fotos),
    materiales: new MaterialsService(),
    utillajes: new ToolingsService(),
    global: new GlobalAdminService(),
    jwt: new JwtServiceWrapper(),
    blindaje: new DemoReadOnlyMiddleware(),
    capacidades,
    fotos,
  };
}

describe.skipIf(!URL_BASE)('copia de la demo por visitante', () => {
  let admin: Client;
  let db: Client;
  let m: Awaited<ReturnType<typeof cargar>>;
  const { escribirPlanta } = requerir(resolve(RAIZ, 'scripts/simulate-manufacturing-demo.cjs'));
  const { borrarCopias } = requerir(resolve(RAIZ, 'scripts/borrar-copias-demo.cjs'));
  const { limpiarVisitantes } = requerir(resolve(RAIZ, 'scripts/limpiar-demo-visitantes.cjs'));

  const filas = async <T = Record<string, any>>(sql: string, params: unknown[] = []): Promise<T[]> => (await db.query(sql, params)).rows as T[];
  const sesion = (token: string): TenantContext => m.jwt.verifyBearerToken(`Bearer ${token}`);
  const como = <T>(token: string, fn: () => T): T => m.contexto.run(sesion(token), fn);
  const caducar = (planta: string) => filas(`UPDATE tenants SET demo_copy_expires_at = now() - interval '1 second' WHERE id = $1`, [planta]);
  const existe = async (planta: string | number) => (await filas('SELECT 1 FROM tenants WHERE id = $1', [planta])).length === 1;
  const cuantasCopias = async () => (await filas('SELECT count(*)::int AS n FROM tenants WHERE demo_copy_expires_at IS NOT NULL'))[0].n;
  const partesDe = async (planta: string) => (await filas('SELECT count(*)::int AS n FROM production_work_blocks WHERE tenant_id = $1', [planta]))[0].n;
  const tablas = async () => (await filas('SELECT tabla FROM demo_copia_tablas() ORDER BY orden')).map((t) => t.tabla as string);

  /** Resumen de todo lo que hay en una planta, para saber si algo la ha tocado. */
  async function huella(planta: string | number): Promise<string> {
    const partes: string[] = [];
    for (const tabla of ['tenants', ...(await tablas())]) {
      const [r] = await filas(
        `SELECT count(*) AS n, md5(string_agg(t::text, '|' ORDER BY t::text)) AS h FROM ${tabla} t WHERE ${tabla === 'tenants' ? 'id' : 'tenant_id'} = $1`, [planta]);
      partes.push(`${tabla}:${r.n}:${r.h}`);
    }
    return partes.join('\n');
  }

  /** Registra un parte de 70 en una orden nueva de la planta de esa sesión, como desde la tablet. */
  async function registrar(token: string): Promise<SyncWorkBlockDto> {
    const { tenantId, userId } = sesion(token);
    const [o] = await filas(
      `INSERT INTO orders (tenant_id, code, quantity, workstation_id, created_by)
       SELECT tenant_id, $2, 500, id, 'system' FROM workstations WHERE tenant_id = $1 AND code = 'PES-01' RETURNING id, workstation_id`,
      [String(tenantId), `V-${randomUUID().slice(0, 8)}`]);
    const dto = {
      id: randomUUID(), tenant_id: tenantId, order_id: o.id, workstation_id: o.workstation_id, operator_id: userId, type: 'produccion',
      start_time: new Date(Date.now() - 7_200_000).toISOString(), end_time: new Date(Date.now() - 3_600_000).toISOString(),
      produced_quantity: 70, defect_quantity: 0, is_offline_event: false,
    } as SyncWorkBlockDto;
    await como(token, () => m.mes.syncWorkBlock(dto));
    return dto;
  }

  beforeAll(async () => {
    admin = new Client({ connectionString: URL_BASE });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS ${BASE} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${BASE}`);
    const url = new URL(URL_BASE);
    url.pathname = `/${BASE}`;
    process.env.DATABASE_URL = url.toString();
    process.env.DEMO_LOGIN_ENABLED = 'true';
    vi.spyOn(console, 'log').mockImplementation(() => undefined);

    db = new Client({ connectionString: url.toString() });
    await db.connect();
    const { applyMigrations, applyGrants } = await import(pathToFileURL(resolve(RAIZ, 'database/scripts/e2e-setup.js')).href);
    await applyMigrations(db);
    await applyGrants(db);
    // Aplicarla dos veces no rompe nada.
    await db.query(readFileSync(resolve(RAIZ, 'database/migrations/050_demo_copies.sql'), 'utf8'));
    m = await cargar();
    await sembrar();
  }, 120_000);

  /** La planta 100 que monta el simulador, con algo en todas las tablas, más la 1 y una empresa real. */
  async function sembrar() {
    const { LINEAS } = requerir(resolve(RAIZ, 'scripts/planta-dos-lineas.cjs'));
    const { prepararPlanta } = requerir(resolve(RAIZ, 'scripts/preparar-planta-dos-lineas.cjs'));
    const clave = m.login.hashPassword('kavana');
    await filas('DELETE FROM manufacturing_models');
    await filas('DELETE FROM tenants');
    await filas(
      `INSERT INTO tenants (id, name, subdomain, status, feature_matrix, ai_config)
       VALUES (100, 'SnackPro', 'demo', 'active', $1, '{"api_key_encrypted":"secreta"}'), (1, 'Solar', NULL, 'active', $1, '{}'), (${REAL}, 'Empresa real', 'real', 'active', $1, '{}')`,
      [JSON.stringify({ modular_matrix: { core_mes: { enabled: true, features: {} } } })]);

    await filas(`INSERT INTO toolings (tenant_id, code, name) VALUES (100, 'UT-1', 'Cuchilla')`);
    for (const codigo of new Set<string>([...LINEAS.flatMap((l: any) => [l.mezcladora, ...l.puestos]), 'CTL-01', 'LAB-01'])) {
      await filas(`INSERT INTO workstations (tenant_id, code, name, tooling_id) SELECT 100, $1::text, $1::text, id FROM toolings WHERE tenant_id = 100`, [codigo]);
    }
    for (const modelo of LINEAS.flatMap((l: any) => l.modelos)) {
      await filas(`INSERT INTO manufacturing_models (tenant_id, name, workstation_id) SELECT 100, $1, id FROM workstations WHERE tenant_id = 100 AND code = 'PES-01'`, [modelo.nombre]);
    }
    const operarios = ['1094', 'maint01', 'maint02', 'op04', 'op05', 'op06', 'op07', 'op08', 'op09', 'op10', 'op11'];
    for (const [usuario, rol] of [...operarios.map((u) => [u, 'operario']), ['047', 'supervisor'], ['admin', 'tenant_admin']]) {
      await filas(
        `INSERT INTO users (tenant_id, username, password_hash, role, created_at, default_workstation_id)
         SELECT 100, $1, $2, $3, '2026-08-01', id FROM workstations WHERE tenant_id = 100 AND code = 'PES-01'`, [usuario, clave, rol]);
    }
    await prepararPlanta(db);
    await escribirPlanta(db, new Date(), { todo: true });
    // Con la última semana basta: aquí se copia la planta unas cuarenta veces.
    await filas(`DELETE FROM quality_checks q USING orders o WHERE o.id = q.order_id AND o.updated_at < now() - interval '8 days'`);
    await filas(`DELETE FROM orders WHERE updated_at < now() - interval '8 days'`);

    const de100 = (tabla: string, columnas: string, valores: string, desde: string) =>
      filas(`INSERT INTO ${tabla} (tenant_id, ${columnas}) SELECT 100, ${valores} FROM ${desde}`);
    await filas(`INSERT INTO raw_materials (tenant_id, code, name, unit) VALUES (100, 'MP-1', 'Maíz', 'kg')`);
    await de100('bom_items', 'model_id, material_id, quantity', 'x.id, r.id, 1', 'manufacturing_models x, raw_materials r WHERE x.tenant_id = 100');
    await de100('cost_entries', 'order_id, category, amount', `id, 'labor', 12.5`, 'orders WHERE tenant_id = 100');
    await de100('workstation_calculators', 'workstation_id, name, pieces_per_pack, packs_per_row, rows_per_pallet', `id, 'Palé', 1, 2, 3`, 'workstations WHERE tenant_id = 100');
    await de100('oee_metrics', 'workstation_id, period_start, period_end', 'id, now(), now()', 'workstations WHERE tenant_id = 100');
    await de100('orders', 'code, quantity, workstation_id, created_by', `'DEL-047', 5, default_workstation_id, id::text`, `users WHERE tenant_id = 100 AND username = '047'`);
    await de100('work_block_changes', 'work_block_id, order_id, action, old_values, new_values, reason, author_id, author_name',
      `b.id, b.order_id, 'corregido', to_jsonb(b), to_jsonb(b), 'Prueba', b.operator_id::text, 'Alguien'`, 'production_work_blocks b WHERE b.tenant_id = 100 LIMIT 3');
    await de100('tenant_config_audit', 'actor_user_id, action, previous_value, new_value', `id, 'feature_matrix', '{}', '{}'`, `users WHERE tenant_id = 100 AND username = 'admin'`);
    await de100('incidencia_uploads', 'session_id, created_by, expires_at', `gen_random_uuid(), id, now() + interval '1 hour'`, `users WHERE tenant_id = 100 AND username = 'admin'`);

    for (const planta of [1, REAL]) {
      await filas(`INSERT INTO workstations (tenant_id, code, name) VALUES ($1, 'P-1', 'Puesto')`, [planta]);
      await filas(`INSERT INTO users (tenant_id, username, password_hash, role, created_at) VALUES ($1, 'jefa', $2, 'tenant_admin', '2026-08-01')`, [planta, clave]);
      await filas(`INSERT INTO manufacturing_models (tenant_id, name) VALUES ($1, 'Modelo')`, [planta]);
      await filas(`INSERT INTO orders (tenant_id, code, quantity, workstation_id, created_by) SELECT tenant_id, 'OF-1', 5, id, 'system' FROM workstations WHERE tenant_id = $1`, [planta]);
    }
  }

  afterAll(async () => {
    await m?.pool.end();
    await db?.end();
    await admin?.query(`DROP DATABASE IF EXISTS ${BASE} WITH (FORCE)`);
    await admin?.end();
  });

  beforeEach(async () => {
    await filas(`UPDATE tenants SET demo_copy_expires_at = now() - interval '1 second' WHERE demo_copy_expires_at IS NOT NULL`);
    await m.copias.borrarCopiasCaducadas(); // puede ser la que dejó en marcha la prueba anterior
    await m.copias.borrarCopiasCaducadas();
    expect(await cuantasCopias()).toBe(0);
  });

  describe('la copia está completa y cuadra con la original', () => {
    it('no se ha olvidado ninguna tabla con tenant_id', async () => {
      const enLaBase = (await filas(
        `SELECT table_name AS t FROM information_schema.columns JOIN information_schema.tables USING (table_schema, table_name)
          WHERE table_schema = 'public' AND column_name = 'tenant_id' AND table_type = 'BASE TABLE'`)).map((r) => r.t);
      // Su tenant_id es UUID y no apunta a ninguna planta; ninguna pantalla las lee.
      const aparte = ['ai_context_chunks', 'ai_context_documents'];
      expect([...(await tablas()), ...aparte].sort()).toEqual(enLaBase.sort());
    });

    it('cada tabla lleva las mismas filas con los mismos valores', async () => {
      const { tenantId } = await m.login.demoLogin('operario');
      for (const { tabla, copiar } of await filas('SELECT tabla, copiar FROM demo_copia_tablas()')) {
        // Los identificadores cambian a propósito; todo lo demás tiene que ser igual.
        const [{ c }] = await filas(
          `SELECT string_agg(quote_ident(column_name), ', ') AS c FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = $1 AND data_type <> 'uuid'
              AND column_name NOT IN ('id', 'tenant_id', 'password_hash', 'created_by', 'inspector_id', 'author_id', 'old_values', 'new_values')`, [tabla]);
        const resumen = async (planta: string) =>
          (await filas(`SELECT count(*)::int AS n, md5(string_agg(f, '|' ORDER BY f)) AS h FROM (SELECT ROW(${c})::text AS f FROM ${tabla} WHERE tenant_id = $1) s`, [planta]))[0];
        const original = await resumen('100');
        expect(original.n, `la prueba necesita filas en ${tabla}`).toBeGreaterThan(0);
        expect(await resumen(tenantId), tabla).toEqual(copiar ? original : { n: 0, h: null });
      }
    });

    it('no queda en la copia ni un identificador de la original', async () => {
      const { tenantId } = await m.login.demoLogin('operario');
      const conId = (await tablas()).filter((t) => t !== 'oee_metrics').map((t) => `SELECT id::text FROM ${t} WHERE tenant_id = 100`);
      await filas(`CREATE TEMP TABLE originales AS ${conId.join(' UNION ')}`);
      await filas('ANALYZE originales');
      for (const tabla of await tablas()) {
        const r = await filas(
          `SELECT x[1] AS id FROM ${tabla} t, regexp_matches(t::text, '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}', 'g') x
            WHERE t.tenant_id = $1 AND x[1] IN (SELECT id FROM originales) LIMIT 3`, [tenantId]);
        expect(r, tabla).toEqual([]);
      }
    });

    it('cada parte, control, coste y receta sigue colgando de lo suyo', async () => {
      const { tenantId } = await m.login.demoLogin('operario');
      const relaciones = (planta: string) => filas(
        `SELECT 'parte' AS que, o.code AS a, w.code AS b, u.username AS c, sum(p.produced_quantity) AS n FROM production_work_blocks p
           JOIN orders o ON o.id = p.order_id JOIN workstations w ON w.id = p.workstation_id JOIN users u ON u.id = p.operator_id WHERE p.tenant_id = $1::bigint GROUP BY 2, 3, 4
         UNION ALL SELECT 'control', o.code, w.code, u.username, count(*) FROM quality_checks q
           JOIN orders o ON o.id = q.order_id JOIN workstations w ON w.id = q.workstation_id JOIN users u ON u.id::text = q.inspector_id WHERE q.tenant_id = $1::bigint GROUP BY 2, 3, 4
         UNION ALL SELECT 'coste', o.code, NULL, NULL, sum(c.amount) FROM cost_entries c JOIN orders o ON o.id = c.order_id WHERE c.tenant_id = $1::bigint GROUP BY 2
         UNION ALL SELECT 'autor', o.code, NULL, u.username, 1 FROM orders o JOIN users u ON u.id::text = o.created_by WHERE o.tenant_id = $1::bigint
         UNION ALL SELECT 'utillaje', t.code, w.code, NULL, 1 FROM workstations w JOIN toolings t ON t.id = w.tooling_id WHERE w.tenant_id = $1::bigint
         UNION ALL SELECT 'receta', x.name, r.code, NULL, b.quantity FROM bom_items b
           JOIN manufacturing_models x ON x.id = b.model_id JOIN raw_materials r ON r.id = b.material_id WHERE b.tenant_id = $1::bigint
         UNION ALL SELECT 'correccion', o.code, NULL, u.username, 1 FROM work_block_changes h JOIN orders o ON o.id = (h.old_values->>'order_id')::uuid
           JOIN users u ON u.id::text = h.author_id WHERE h.tenant_id = $1::bigint AND (h.new_values->>'tenant_id')::bigint = $1::bigint
         ORDER BY 1, 2, 3, 4, 5`, [planta]);
      const original = await relaciones('100');
      expect(new Set(original.map((r) => r.que)).size).toBe(7);
      expect(await relaciones(tenantId)).toEqual(original);
    });

    it('las pantallas dan lo mismo que la original, aunque haya otra copia a la vez', async () => {
      const copia = (await m.login.demoLogin('supervisor')).token;
      await m.login.demoLogin('supervisor');
      const original = (await m.login.loginByTenant('demo', '047', 'kavana')).token;
      const hasta = new Date().toISOString();
      const desde = new Date(Date.now() - 7 * 86_400_000).toISOString();
      // La línea en vivo enseña un turno; el último con datos, porque hoy puede ser festivo.
      const [{ fin }] = await filas('SELECT max(end_time) AS fin FROM production_work_blocks WHERE tenant_id = 100');
      const turno = [new Date(fin.getTime() - 8 * 3_600_000).toISOString(), fin.toISOString()] as const;
      // Sin identificadores ni orden: lo que se compara es lo que se ve.
      const visible = (v: unknown): unknown => {
        const limpio = JSON.parse(JSON.stringify(v, (_c, x) => (typeof x === 'bigint' ? null : x)).replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, 'id'));
        const quitar = (x: any): any => {
          if (Array.isArray(x)) return x.map(quitar).map((y) => JSON.stringify(y)).sort();
          if (x && typeof x === 'object') return Object.fromEntries(Object.entries(x).filter(([c]) => c !== 'tenant_id').map(([c, y]) => [c, quitar(y)]));
          return x;
        };
        return quitar(limpio);
      };
      const pantallas = (token: string) => como(token, async () => {
        const { tenantId } = sesion(token);
        return {
          cuentas: visible(await m.ordenes.getStatusCounts()),
          puestos: visible(await m.ordenes.getWorkstationStatus()),
          enVivo: visible(await m.oee.getLiveTimeline(...turno)),
          oee: visible(await m.oee.getOeeByWorkstation(desde, hasta)),
          paradas: visible(await m.analitica.getDowntimePareto(7)),
          diaria: visible(await m.analitica.getProductionDaily(7)),
          oeeDiario: visible(await m.analitica.getOeeDaily(7)),
          incidencias: visible(await m.incidencias.getStats(tenantId)),
          materiales: visible(await m.materiales.listMaterials(tenantId)),
          recetas: visible(await m.materiales.getAllBom(tenantId)),
          utillajes: visible(await m.utillajes.list(tenantId)),
          auditoria: visible(await m.capacidades.getConfigAudit(tenantId, {})),
        };
      });
      const esperado = await pantallas(original);
      expect(Object.entries(esperado).filter(([, v]) => JSON.stringify(v).length < 10)).toEqual([]);
      expect(await pantallas(copia)).toEqual(esperado);
    });

    it('no se lleva la clave del asistente ni deja entrar con contraseña', async () => {
      const { tenantId } = await m.login.demoLogin('administrador');
      expect(await filas('SELECT ai_config, subdomain FROM tenants WHERE id = $1', [tenantId])).toEqual([{ ai_config: {}, subdomain: null }]);
      expect(await filas(`SELECT DISTINCT password_hash FROM users WHERE tenant_id = $1`, [tenantId])).toEqual([{ password_hash: 'sin-contrasena' }]);
      // Ni con un usuario que solo exista en ella y cuya contraseña sea buena.
      await filas(`INSERT INTO users (tenant_id, username, password_hash, role) VALUES ($1, 'solo-en-copia', $2, 'operario')`, [tenantId, m.login.hashPassword('kavana')]);
      await expect(m.login.login('solo-en-copia', 'kavana')).rejects.toMatchObject({ status: 401 });
      expect((await m.login.login('1094', 'kavana')).tenantId).toBe('100');
    });

    it('se niega a copiar fuera de una transacción REPEATABLE READ', async () => {
      const [{ copia }] = await filas(`SELECT copia FROM demo_copia_reservar(20, '1 hour')`);
      await expect(filas('SELECT demo_copia_rellenar($1)', [copia])).rejects.toThrow('REPEATABLE READ');
    });
  });

  describe('cada visitante, lo suyo', () => {
    it('lo que registra uno no lo ven ni el otro ni la original', async () => {
      const ana = await m.login.demoLogin('operario');
      const luis = await m.login.demoLogin('operario');
      expect(ana.tenantId).not.toBe(luis.tenantId);
      const antes = [await huella(luis.tenantId), await huella(100)];

      const dto = await registrar(ana.token);

      expect([await huella(luis.tenantId), await huella(100)]).toEqual(antes);
      expect(await como(ana.token, () => m.ordenes.getActivity(dto.order_id))).toHaveLength(1);
      // Ni pidiéndolo por su identificador.
      expect(await como(luis.token, () => m.ordenes.getActivity(dto.order_id))).toEqual([]);
    });

    it('con los tres papeles sigue en su copia: registra, lo corrige el supervisor y el operario lo ve corregido', async () => {
      const operario = await m.login.demoLogin('operario');
      const dto = await registrar(operario.token);

      const supervisor = await m.login.demoLogin('supervisor', operario.demo.pase);
      expect([supervisor.tenantId, supervisor.role]).toEqual([operario.tenantId, 'supervisor']);
      await como(supervisor.token, () => m.mes.correctWorkBlock(dto.id, { version: 1, reason: 'Mal tecleado', produced_quantity: 40 }));

      const jefatura = await m.login.demoLogin('administrador', supervisor.demo.pase);
      expect([jefatura.tenantId, jefatura.role]).toEqual([operario.tenantId, 'tenant_admin']);

      const otraVez = await m.login.demoLogin('operario', jefatura.demo.pase);
      const [parte] = await como(otraVez.token, () => m.ordenes.getActivity(dto.order_id));
      expect(Number(parte.produced_quantity)).toBe(40);
      expect(await cuantasCopias()).toBe(1);
    });

    it('un pase manipulado, caducado o de una planta real da una copia nueva, nunca la de otro', async () => {
      const ana = await m.login.demoLogin('operario');
      const pase = ana.demo.pase ?? '';
      const [datos, sello] = pase.split('.');
      const enUnaHora = new Date(Date.now() + 3_600_000);
      const conDatos = (copia: string) => `${Buffer.from(JSON.stringify({ copia, caduca: enUnaHora.getTime() })).toString('base64url')}.${sello}`;
      const malos: unknown[] = [
        conDatos(ana.tenantId), conDatos('100'), conDatos(String(REAL)), `${datos}.`, datos, 'basura', '', `${pase}x`, `${pase}.x`, ana.token, { copia: ana.tenantId }, 7,
        // Bien firmados, pero de sitios a los que un pase no puede llevar.
        m.copias.firmarPase(ana.tenantId, new Date(Date.now() - 1000)),
        m.copias.firmarPase(String(REAL), enUnaHora),
        m.copias.firmarPase('1', enUnaHora),
      ];
      for (const malo of malos) {
        const r = await m.login.demoLogin('administrador', malo);
        expect([ana.tenantId, '100', '1', String(REAL)], JSON.stringify(malo)).not.toContain(r.tenantId);
        await caducar(r.tenantId);
      }
      expect(() => sesion(pase)).toThrow(); // y un pase no sirve como sesión
    }, 30_000);

    it('con la copia caducada, el mismo pase abre otra limpia', async () => {
      const ana = await m.login.demoLogin('operario');
      await caducar(ana.tenantId);
      const nueva = await m.login.demoLogin('operario', ana.demo.pase);
      expect([ana.tenantId, '100']).not.toContain(nueva.tenantId);
    });

    it('ningún token dura más que la copia, tampoco si se vuelve a entrar a mitad', async () => {
      const contenido = (token: string) => JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());
      const ana = await m.login.demoLogin('operario');
      const [{ c }] = await filas('SELECT demo_copy_expires_at AS c FROM tenants WHERE id = $1', [ana.tenantId]);
      expect(contenido(ana.token).exp * 1000).toBeLessThanOrEqual(c.getTime());
      expect(contenido(ana.token).exp - contenido(ana.token).iat).toBeGreaterThan(2 * 3600 - 30);

      await filas(`UPDATE tenants SET demo_copy_expires_at = now() + interval '10 minutes' WHERE id = $1`, [ana.tenantId]);
      const despues = await m.login.demoLogin('supervisor', ana.demo.pase);
      expect(despues.tenantId).toBe(ana.tenantId);
      expect(contenido(despues.token).exp - contenido(despues.token).iat).toBeLessThanOrEqual(600);
    });

    it('la foto desde el móvil va a su copia, y el enlace no dura más que ella', async () => {
      const ana = await m.login.demoLogin('operario');
      const enlace = () => como(ana.token, () => m.fotos.createSession(BigInt(ana.tenantId), ana.userId));
      await filas(`UPDATE tenants SET demo_copy_expires_at = now() + interval '5 minutes' WHERE id = $1`, [ana.tenantId]);
      const primero = await enlace();
      expect(new Date(primero.expires_at).getTime() - Date.now()).toBeLessThanOrEqual(5 * 60_000);
      await m.fotos.attachPhoto(primero.session_id, PNG);
      expect(await filas('SELECT tenant_id, status FROM incidencia_uploads WHERE session_id = $1', [primero.session_id])).toEqual([{ tenant_id: ana.tenantId, status: 'uploaded' }]);

      const segundo = await enlace();
      await caducar(ana.tenantId);
      await m.copias.borrarCopiasCaducadas();
      await expect(m.fotos.attachPhoto(segundo.session_id, PNG)).rejects.toMatchObject({ status: 404 });
    });
  });

  describe('la planta original no se toca', () => {
    const ESCRITURAS = [
      ['POST', '/api/v1/orders'], ['POST', '/api/v1/production/time-logs/sync'], ['POST', '/api/v1/incidencias'], ['POST', '/api/v1/users'],
      ['PUT', `/api/v1/orders/${randomUUID()}`], ['PATCH', `/api/v1/production/time-logs/${randomUUID()}`], ['DELETE', `/api/v1/orders/${randomUUID()}`],
    ];
    const pasa = (token: string, [method, originalUrl]: string[]) => {
      const res = { status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis() } as unknown as Response;
      const next = vi.fn();
      como(token, () => m.blindaje.use({ method, originalUrl, body: { status: 'completed' } } as Request, res, next as NextFunction));
      return next.mock.calls.length === 1;
    };

    it('con usuario y contraseña de una cuenta pública se mira, pero no se escribe; en la copia rige lo de siempre', async () => {
      for (const { token, tenantId } of [await m.login.loginByTenant('demo', '047', 'kavana'), await m.login.login('admin', 'kavana')]) {
        expect(tenantId).toBe('100');
        expect(pasa(token, ['GET', '/api/v1/orders'])).toBe(true);
        expect(ESCRITURAS.filter((e) => pasa(token, e))).toEqual([]);
      }
      const copia = (await m.login.demoLogin('supervisor')).token;
      expect(ESCRITURAS.filter((e) => !pasa(copia, e)).map(([metodo]) => metodo)).toEqual(['DELETE']);
    });

    it('la cuenta propia entra en la original y escribe', async () => {
      process.env.OWNER_LOGIN_USER = 'duena';
      process.env.OWNER_LOGIN_HASH = m.login.hashPassword('solo-prueba');
      try {
        const { token, tenantId } = await m.login.login('duena', 'solo-prueba');
        expect(tenantId).toBe('100');
        expect(ESCRITURAS.filter((e) => !pasa(token, e))).toEqual([]);
      } finally {
        delete process.env.OWNER_LOGIN_USER;
        delete process.env.OWNER_LOGIN_HASH;
      }
    });

    it('el simulador y la limpieza de visitantes trabajan solo sobre ella, antes, durante y después de una copia', async () => {
      const pasada = async (dias: number) => {
        await escribirPlanta(db, new Date(Date.now() + dias * 86_400_000));
        await limpiarVisitantes(db);
      };
      const real = await huella(REAL);
      await pasada(0);
      const ana = await m.login.demoLogin('operario');
      await registrar(ana.token);
      const [copia, partes] = [await huella(ana.tenantId), await partesDe('100')];

      await pasada(3);

      expect(await huella(ana.tenantId)).toBe(copia);
      expect(await partesDe('100')).toBeGreaterThan(partes);
      await caducar(ana.tenantId);
      await m.copias.borrarCopiasCaducadas();
      await pasada(4);
      expect(await huella(REAL)).toBe(real);
    }, 30_000);
  });

  describe('borrado', () => {
    it('borra la caducada entera y respeta la viva, la 1, la 100 y una empresa real', async () => {
      const caducada = await m.login.demoLogin('operario');
      const viva = await m.login.demoLogin('operario');
      await registrar(caducada.token);
      const intactas = async () => {
        const r: string[] = [];
        for (const planta of [viva.tenantId, ...INTOCABLES]) r.push(await huella(planta));
        return r;
      };
      const antes = await intactas();
      await caducar(caducada.tenantId);

      expect(await m.copias.borrarCopiasCaducadas()).toBe(1);

      expect(await intactas()).toEqual(antes);
      expect(await existe(caducada.tenantId)).toBe(false);
      for (const tabla of await tablas()) {
        expect(await filas(`SELECT 1 FROM ${tabla} WHERE tenant_id = $1 LIMIT 1`, [caducada.tenantId]), tabla).toEqual([]);
      }
    });

    it('una planta que no es copia no se puede marcar como tal, ni descartar', async () => {
      for (const planta of INTOCABLES) {
        await expect(filas(`UPDATE tenants SET demo_copy_expires_at = now() - interval '1 day' WHERE id = $1`, [planta])).rejects.toThrow('tenants_demo_copy_check');
        await filas('SELECT demo_copia_descartar($1)', [planta]);
      }
      // Y una empresa real tampoco puede nacer entre las copias.
      await expect(filas(`INSERT INTO tenants (id, name) VALUES (1000000500, 'Real')`)).rejects.toThrow('tenants_demo_copy_check');
      expect(await m.copias.borrarCopiasCaducadas()).toBe(0);
      for (const planta of INTOCABLES) expect(await existe(planta)).toBe(true);
    });

    it('dos limpiezas a la vez no se esperan ni se pisan', async () => {
      const [a, b] = [(await m.login.demoLogin('operario')).tenantId, (await m.login.demoLogin('operario')).tenantId];
      await m.copias.borrarCopiasCaducadas();
      await caducar(a);
      await caducar(b);
      const otra = new Client({ connectionString: process.env.DATABASE_URL });
      await otra.connect();
      try {
        await otra.query('BEGIN');
        const primera = (await otra.query('SELECT demo_copia_borrar_caducada() AS c')).rows[0].c;
        await filas(`SET lock_timeout = '2s'`);
        const segunda = (await filas('SELECT demo_copia_borrar_caducada() AS c'))[0].c;
        expect([primera, segunda].sort()).toEqual([a, b].sort());
        expect((await filas('SELECT demo_copia_borrar_caducada() AS c'))[0].c).toBeNull();
        await otra.query('COMMIT');
      } finally {
        await otra.end();
        await filas('RESET lock_timeout');
      }
      expect(await cuantasCopias()).toBe(0);
    });

    it('la tarea programada borra las caducadas y solo esas', async () => {
      const [vieja, viva] = [await m.login.demoLogin('operario'), await m.login.demoLogin('operario')];
      await m.copias.borrarCopiasCaducadas();
      await caducar(vieja.tenantId);
      expect(await borrarCopias(db)).toBe(1);
      expect([await existe(vieja.tenantId), await existe(viva.tenantId), await existe(100)]).toEqual([false, true, true]);
    });

    it('al entrar otro visitante se borran las caducadas', async () => {
      const vieja = await m.login.demoLogin('operario');
      await m.copias.borrarCopiasCaducadas();
      await caducar(vieja.tenantId);
      await m.login.demoLogin('operario');
      await vi.waitFor(async () => expect(await existe(vieja.tenantId)).toBe(false), 5000);
    });
  });

  describe('tope de copias', () => {
    const llenar = (n: number, caduca = '1 hour') =>
      filas(`INSERT INTO tenants (id, name, demo_copy_expires_at) SELECT 2000000000 + g, 'Otra', now() + $2::interval FROM generate_series(1, $1::int) g`, [n, caduca]);

    it('lleno, entra en la original en solo lectura y no borra ninguna en uso', async () => {
      await llenar(m.copias.MAX_COPIAS_DEMO);
      const r = await m.login.demoLogin('supervisor');
      expect([r.tenantId, r.demo.pase, r.role]).toEqual(['100', null, 'supervisor']);
      expect(await cuantasCopias()).toBe(m.copias.MAX_COPIAS_DEMO);
    });

    it('quien ya tenía copia vuelve a la suya aunque esté lleno', async () => {
      const ana = await m.login.demoLogin('operario');
      await llenar(m.copias.MAX_COPIAS_DEMO - 1);
      expect((await m.login.demoLogin('supervisor', ana.demo.pase)).tenantId).toBe(ana.tenantId);
    });

    it('si las que ocupan sitio están caducadas, las borra y hace hueco', async () => {
      await llenar(m.copias.MAX_COPIAS_DEMO, '-1 minute');
      expect((await m.login.demoLogin('operario')).demo.pase).not.toBeNull();
    });

    it('dos entradas a la vez para el último hueco: una copia y una en solo lectura', async () => {
      await llenar(m.copias.MAX_COPIAS_DEMO - 1);
      const dos = await Promise.all([m.login.demoLogin('operario'), m.login.demoLogin('operario')]);
      expect(dos.filter((r) => r.demo.pase === null)).toHaveLength(1);
      expect(await cuantasCopias()).toBe(m.copias.MAX_COPIAS_DEMO);
    });

    it('tres entradas a la vez: tres copias distintas y completas', async () => {
      const tres = await Promise.all(['operario', 'supervisor', 'administrador'].map((papel) => m.login.demoLogin(papel)));
      expect(new Set(tres.map((r) => r.tenantId)).size).toBe(3);
      const partes = await partesDe('100');
      for (const r of tres) expect(await partesDe(r.tenantId)).toBe(partes);
    });

    it('si la copia falla a medias, entra en la original y no deja restos', async () => {
      await filas('ALTER TABLE incidencias ADD CONSTRAINT fallo_de_prueba CHECK (tenant_id < 1000000000)');
      const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      try {
        const r = await m.login.demoLogin('operario');
        expect([r.tenantId, r.demo.pase]).toEqual(['100', null]);
        expect(error).toHaveBeenCalled();
        await vi.waitFor(async () => expect(await cuantasCopias()).toBe(0), 5000);
        expect(await filas('SELECT 1 FROM orders WHERE tenant_id >= 1000000000 LIMIT 1')).toEqual([]);
      } finally {
        await filas('ALTER TABLE incidencias DROP CONSTRAINT fallo_de_prueba');
        error.mockRestore();
      }
    });
  });

  it('el panel global no enseña las copias ni las cuenta como clientes', async () => {
    await m.login.demoLogin('operario');
    expect((await m.global.listTenants()).map((t) => Number(t.id)).sort((a, b) => a - b)).toEqual(INTOCABLES);
  });

  it('todo el ciclo funciona con el rol kavana_app, que no se salta RLS (ADR-012)', async () => {
    const app = new Client({ connectionString: process.env.DATABASE_URL });
    await app.connect();
    const q = async (sql: string, params: unknown[] = []) => (await app.query(sql, params)).rows;
    try {
      await q('SET ROLE kavana_app');
      const [{ copia }] = await q(`SELECT copia FROM demo_copia_reservar(20, '1 hour')`);
      await q('BEGIN ISOLATION LEVEL REPEATABLE READ');
      await q('SELECT demo_copia_rellenar($1)', [copia]);
      await q('COMMIT');
      expect(await q(`SELECT role FROM demo_copia_usuario($1, '1094')`, [copia])).toEqual([{ role: 'operario' }]);
      // Una empresa real no se puede ni consultar por aquí, y sin planta no se ve nada.
      expect(await q(`SELECT * FROM demo_copia_usuario($1, 'jefa')`, [REAL])).toEqual([]);
      expect(await q('SELECT 1 FROM orders')).toEqual([]);
      await q('SELECT demo_copia_descartar($1)', [copia]);
      expect(await q('SELECT demo_copia_borrar_caducada() AS c')).toEqual([{ c: copia }]);
    } finally {
      await app.end();
    }
  });
});
