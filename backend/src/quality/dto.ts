import { z } from 'zod';

/** Lo que mide el operario. El resultado lo calcula el servidor. */
export const medidasSchema = z.object({
  pesos: z.array(z.number().positive().max(100_000)).min(1).max(20).optional(),
  sellado: z.boolean().optional(),
  fecha_lote: z.boolean().optional(),
});

/** Con `measurements`, control del puesto; sin ellas, el alta manual de administración, que elige `result`. */
export const createQualityCheckSchema = z.object({
  order_id: z.string().uuid(),
  workstation_id: z.string().uuid(),
  client_event_id: z.string().uuid().optional(),
  checked_at: z.string().datetime().optional(),
  measurements: medidasSchema.optional(),
  result: z.enum(['pass', 'fail', 'conditional']).optional(),
  defect_count: z.number().int().min(0).max(1_000_000).optional(),
  defect_type: z.string().max(200).optional(),
  notes: z.string().max(1000).optional(),
});

export type CreateQualityCheck = z.infer<typeof createQualityCheckSchema>;

/**
 * No vale ParseUUIDPipe: exige la versión del UUID y hay puestos dados de alta con
 * identificadores a mano (00000000-0000-0000-0000-000000000012) que se quedaban fuera.
 */
export const planQuerySchema = z.object({ order_id: z.string().uuid(), workstation_id: z.string().uuid() });

/** El plan se guarda como JSON en el puesto: si está mal escrito, el puesto no pide controles. */
export const planSchema = z.object({
  cada_min: z.number().int().min(5).max(1440),
  repetir_min: z.number().int().min(1).max(1440),
  muestras: z.number().int().min(1).max(20),
  controles: z.array(z.enum(['peso', 'sellado', 'fecha_lote'])).min(1),
});
