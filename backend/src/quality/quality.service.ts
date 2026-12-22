import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { postgresPool } from '../db/postgres.provider.js';
import { getTenantContext } from '../auth/tenant-context.storage.js';
import { tenantQuery } from '../db/tenant-query.js';
import { withTenantTransaction } from '../db/withTenantTransaction.js';
import { planSchema, type CreateQualityCheck } from './dto.js';
import { evaluarControl, type ControlCalidad, type MedidasCalidad, type PlanCalidad, type Veredicto } from './quality-rules.js';

export interface QualityCheck {
  id: string;
  order_id: string;
  workstation_id: string;
  inspector_id: string;
  result: 'pass' | 'fail' | 'conditional';
  defect_count: number;
  defect_type: string | null;
  notes: string | null;
  measurements: MedidasCalidad | null;
  checked_at: string;
}

export interface StationQuality {
  /** null: el puesto no pide controles. */
  plan: PlanCalidad | null;
  nominal_g: number | null;
  checks: QualityCheck[];
}

export interface QualitySummary {
  total_checks: number;
  passed: number;
  failed: number;
  conditional: number;
  pass_rate: number;
  total_defects: number;
}

const COLUMNAS = 'id, order_id, workstation_id, inspector_id, result, defect_count, defect_type, notes, measurements, checked_at';

const TITULOS: Record<ControlCalidad, string> = {
  peso: 'Bolsas con poco peso en el control',
  sellado: 'Bolsas mal selladas en el control',
  fecha_lote: 'Fecha o lote mal impresos',
};

const gramos = (n: number) => `${String(n).replace('.', ',')} g`;

@Injectable()
export class QualityService {
  async createCheck(datos: CreateQualityCheck): Promise<QualityCheck> {
    const context = getTenantContext();
    const tenant = String(context.tenantId);
    return withTenantTransaction(async (client) => {
      const { plan, nominal } = await this.leerPlan(client, tenant, datos.order_id, datos.workstation_id);
      let resultado = datos.result;
      let defectos = datos.defect_count ?? 0;
      let tipo = datos.defect_type ?? null;
      let veredicto: Veredicto | null = null;
      if (datos.measurements) {
        this.exigirMedidas(datos.measurements, plan);
        veredicto = evaluarControl(datos.measurements, nominal);
        resultado = veredicto.resultado;
        defectos = veredicto.fallos.length;
        tipo = veredicto.fallos.join(', ') || null;
      }
      if (!resultado) throw new BadRequestException('Falta el resultado o las medidas del control');

      // La hora la pone el dispositivo, que puede ir adelantado: nunca queda en el futuro.
      const r = await client.query(
        `INSERT INTO quality_checks (tenant_id, order_id, workstation_id, inspector_id, result, defect_count, defect_type, notes,
                                     measurements, client_event_id, checked_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, LEAST(COALESCE($11::timestamptz, NOW()), NOW()))
         ON CONFLICT (tenant_id, client_event_id) DO NOTHING
         RETURNING ${COLUMNAS}`,
        [tenant, datos.order_id, datos.workstation_id, context.userId, resultado, defectos, tipo, datos.notes ?? null,
          datos.measurements ? JSON.stringify(datos.measurements) : null, datos.client_event_id ?? null, datos.checked_at ?? null],
      );
      if (r.rows.length === 0) {
        const previo = await client.query(
          `SELECT ${COLUMNAS} FROM quality_checks WHERE tenant_id = $1 AND client_event_id = $2`,
          [tenant, datos.client_event_id],
        );
        return previo.rows[0];
      }
      if (veredicto?.resultado === 'fail') await this.avisar(client, tenant, context.userId, r.rows[0], veredicto);
      return r.rows[0];
    });
  }

  /** Un control no conforme avisa al supervisor. Si ya hay un aviso igual sin resolver, no abre otro. */
  private async avisar(client: PoolClient, tenant: string, userId: string, control: QualityCheck, v: Veredicto): Promise<void> {
    const bueno = await client.query(
      `SELECT to_char(checked_at AT TIME ZONE 'Europe/Madrid', 'DD/MM HH24:MI') AS hora FROM quality_checks
        WHERE tenant_id = $1 AND order_id = $2 AND workstation_id = $3 AND result <> 'fail' AND checked_at < $4
        ORDER BY checked_at DESC LIMIT 1`,
      [tenant, control.order_id, control.workstation_id, control.checked_at],
    );
    const desde = bueno.rows[0]?.hora;
    const detalle: string[] = [];
    if (v.fallos.includes('peso')) {
      detalle.push(`Pesos: ${(control.measurements?.pesos ?? []).map(gramos).join(', ')}. Mínimo por bolsa: ${gramos(v.minimo ?? 0)}.`);
    }
    detalle.push(desde ? `Hay que revisar lo hecho desde el último control bueno (${desde}).` : 'Hay que revisar lo hecho desde que empezó la orden.');
    const titulo = v.fallos.length === 1 ? TITULOS[v.fallos[0]] : `Control no conforme: ${v.fallos.map((f) => f.replace('_', ' y ')).join(', ')}`;
    await client.query(
      `INSERT INTO incidencias (tenant_id, workstation_id, order_id, reported_by, type, title, description)
       SELECT $1::bigint, $2::uuid, $3::uuid, $4::uuid, 'calidad', $5::text, $6::text
        WHERE NOT EXISTS (SELECT 1 FROM incidencias WHERE tenant_id = $1::bigint AND order_id = $3::uuid AND workstation_id = $2::uuid
                             AND title = $5::text AND status IN ('abierto', 'en_progreso'))`,
      [tenant, control.workstation_id, control.order_id, userId, titulo, detalle.join(' ')],
    );
  }

  private exigirMedidas(m: MedidasCalidad, plan: PlanCalidad | null): void {
    if (!plan) throw new BadRequestException('Este puesto no tiene plan de control');
    const faltan = plan.controles.filter((c) => (c === 'peso' ? m.pesos?.length !== plan.muestras : m[c] === undefined));
    if (faltan.length > 0) throw new BadRequestException(`Faltan medidas del control: ${faltan.join(', ')}`);
  }

  private async leerPlan(client: PoolClient, tenant: string, orderId: string, workstationId: string) {
    const r = await client.query(
      `SELECT w.quality_plan, m.net_weight_g
         FROM orders o
         JOIN workstations w ON w.tenant_id = o.tenant_id AND w.id = $3
         LEFT JOIN manufacturing_models m ON m.tenant_id = o.tenant_id AND m.id = o.model_id
        WHERE o.tenant_id = $1 AND o.id = $2`,
      [tenant, orderId, workstationId],
    );
    if (r.rows.length === 0) throw new NotFoundException('No existe esa orden o ese puesto');
    const nominal = r.rows[0].net_weight_g === null ? null : Number(r.rows[0].net_weight_g);
    const leido = planSchema.safeParse(r.rows[0].quality_plan);
    if (!leido.success) return { plan: null, nominal };
    // Sin el peso del envase no hay con qué comparar: se controla lo demás.
    const controles = leido.data.controles.filter((c) => c !== 'peso' || nominal !== null);
    return { plan: controles.length > 0 ? { ...leido.data, controles } : null, nominal };
  }

  async getStationPlan(orderId: string, workstationId: string): Promise<StationQuality> {
    const tenant = String(getTenantContext().tenantId);
    return withTenantTransaction(async (client) => {
      const { plan, nominal } = await this.leerPlan(client, tenant, orderId, workstationId);
      const checks = await client.query(
        `SELECT ${COLUMNAS} FROM quality_checks
          WHERE tenant_id = $1 AND order_id = $2 AND workstation_id = $3
          ORDER BY checked_at DESC LIMIT 20`,
        [tenant, orderId, workstationId],
      );
      return { plan, nominal_g: nominal, checks: checks.rows };
    });
  }

  async listChecks(orderId: string): Promise<QualityCheck[]> {
    const context = getTenantContext();
    const r = await tenantQuery(
      postgresPool,
      `SELECT ${COLUMNAS}
       FROM quality_checks
       WHERE tenant_id = $1 AND order_id = $2
       ORDER BY checked_at DESC`,
      [String(context.tenantId), orderId],
    );
    return r.rows;
  }

  async getSummary(orderId: string): Promise<QualitySummary> {
    const context = getTenantContext();
    const r = await tenantQuery(
      postgresPool,
      `SELECT
         COUNT(*)::int as total_checks,
         COUNT(*) FILTER (WHERE result = 'pass')::int as passed,
         COUNT(*) FILTER (WHERE result = 'fail')::int as failed,
         COUNT(*) FILTER (WHERE result = 'conditional')::int as conditional,
         COALESCE(SUM(defect_count), 0)::int as total_defects
       FROM quality_checks
       WHERE tenant_id = $1 AND order_id = $2`,
      [String(context.tenantId), orderId],
    );
    const row = r.rows[0];
    return {
      total_checks: row.total_checks,
      passed: row.passed,
      failed: row.failed,
      conditional: row.conditional,
      pass_rate: row.total_checks > 0 ? Math.round((row.passed / row.total_checks) * 10000) / 100 : 0,
      total_defects: row.total_defects,
    };
  }
}
