import { useCallback, useEffect, useState } from 'react';
import { fetchStationQuality, type StationQuality } from '../api/quality.js';
import { localDb } from '../db/local-db.js';
import { guardarCopia, leerCopia, useHmiStore } from '../store/hmi-store.js';
import type { MedidasCalidad, ResultadoCalidad } from '../utils/quality-rules.js';

export interface StationCheck {
  id: string;
  result: ResultadoCalidad;
  checked_at: string;
  measurements: MedidasCalidad | null;
}

export interface StationQualityState extends Omit<StationQuality, 'checks'> {
  checks: StationCheck[];
}

/**
 * Plan de control del puesto en la orden abierta y los controles hechos, incluidos los
 * que siguen en el dispositivo sin enviar. null si la planta no tiene el módulo de
 * calidad o el puesto no pide controles. Sin red vale la última copia guardada.
 */
export function useStationQuality(orderId: string | null, workstationId: string | null): StationQualityState | null {
  const activo = useHmiStore((s) => s.capabilities?.modules?.quality_assurance?.enabled === true);
  const pendingCount = useHmiStore((s) => s.pendingCount);
  const isSyncing = useHmiStore((s) => s.isSyncing);
  const [estado, setEstado] = useState<{ clave: string; datos: StationQualityState } | null>(null);
  const clave = activo && orderId && workstationId ? `calidad:${orderId}:${workstationId}` : null;

  const refrescar = useCallback(async (vigente: () => boolean) => {
    if (!clave || !orderId || !workstationId) return;
    let datos: StationQuality | null = null;
    try {
      datos = await fetchStationQuality(orderId, workstationId);
      await guardarCopia(clave, datos);
    } catch {
      datos = await leerCopia<StationQuality>(clave);
    }
    if (!datos || !vigente()) return;
    const locales = (await localDb.offlineChecks.where('order_id').equals(orderId).toArray()).filter((c) => c.workstation_id === workstationId);
    const enviados = datos.checks;
    const checks: StationCheck[] = [
      ...locales.map((c) => ({ id: c.id, result: c.result, checked_at: c.checked_at, measurements: c.measurements })),
      ...enviados,
    ];
    if (vigente()) setEstado({ clave, datos: { ...datos, checks } });
  }, [clave, orderId, workstationId]);

  useEffect(() => {
    let sigue = true;
    void refrescar(() => sigue);
    return () => {
      sigue = false;
    };
  }, [refrescar, pendingCount, isSyncing]);

  return estado && estado.clave === clave && estado.datos.plan ? estado.datos : null;
}
