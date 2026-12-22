import { callApiWithTimeout } from './client.js';
import type { QualityCheck } from './admin-entities.js';
import type { MedidasCalidad, PlanCalidad } from '../utils/quality-rules.js';

export interface StationQuality {
  /** null: el puesto no pide controles. */
  plan: PlanCalidad | null;
  nominal_g: number | null;
  checks: QualityCheck[];
}

export interface NewStationCheck {
  client_event_id: string;
  order_id: string;
  workstation_id: string;
  checked_at: string;
  measurements: MedidasCalidad;
}

export async function fetchStationQuality(orderId: string, workstationId: string): Promise<StationQuality> {
  const params = new URLSearchParams({ workstation_id: workstationId });
  return callApiWithTimeout<StationQuality>(`/api/v1/quality/orders/${orderId}/plan?${params.toString()}`);
}

export async function sendStationCheck(check: NewStationCheck): Promise<QualityCheck> {
  return callApiWithTimeout<QualityCheck>('/api/v1/quality/checks', { method: 'POST', body: JSON.stringify(check) });
}
