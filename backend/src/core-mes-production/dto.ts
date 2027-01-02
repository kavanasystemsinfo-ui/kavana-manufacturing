import { z } from 'zod';

export const PRODUCTION_ORDER_STATUSES = ['pending', 'in_progress', 'completed', 'cancelled'] as const;
export const WORK_BLOCK_TYPES = ['produccion', 'parada'] as const;

export const createProductionOrderSchema = z.object({
  code: z.string().min(1).max(100),
  target_quantity: z.number().positive(),
  workstation_id: z.string().uuid().nullable().optional(),
  custom_fields: z.record(z.unknown()).default({}),
});

// Ahora el supervisor solo puede cambiar el estado manual si es necesario,
// pero lo normal es que avance automáticamente al meter partes de trabajo.
export const transitionProductionOrderSchema = z.object({
  target_status: z.enum(PRODUCTION_ORDER_STATUSES).refine((value) => value !== 'pending', {
    message: 'target_status cannot be pending.',
  }),
  workstation_id: z.string().uuid().nullable().optional(),
});

export const syncWorkBlockSchema = z.object({
  id: z.string().uuid(),
  tenant_id: z
    .string()
    .regex(/^\d+$/, 'tenant_id must be numeric.')
    .transform((value) => BigInt(value)),
  order_id: z.string().uuid(),
  workstation_id: z.string().uuid(),
  operator_id: z.string().uuid(),
  type: z.enum(WORK_BLOCK_TYPES),
  start_time: z.string().datetime({ offset: true }),
  end_time: z.string().datetime({ offset: true }),
  downtime_reason: z.string().min(1).max(255).nullable().optional(),
  // La cantidad puede llevar decimales (p. ej. metros en una perfiladora):
  // el requisito de entero se exige en el servicio, donde se conoce la
  // unidad de la orden (quantity_unit = 'piezas' | 'm').
  produced_quantity: z.number().nonnegative().optional(),
  defect_quantity: z.number().nonnegative().optional(),
  observations: z.string().max(1000).nullable().optional(),
  is_offline_event: z.boolean().optional().default(false),
  client_device_id: z.string().max(500).nullable().optional(),
}).refine((value) => value.type !== 'parada' || value.downtime_reason, {
  message: 'downtime_reason is required when type is parada.',
  path: ['downtime_reason'],
}).refine((value) => value.type !== 'produccion' || value.produced_quantity !== undefined, {
  message: 'produced_quantity is required when type is produccion.',
  path: ['produced_quantity'],
}).refine((value) => new Date(value.end_time) > new Date(value.start_time), {
  message: 'end_time must be strictly after start_time.',
  path: ['end_time'],
});

const motivoDelCambio = z.string().trim().min(1, 'Indica el motivo.').max(300, 'El motivo es demasiado largo.');
/** La versión del parte que se estaba viendo: si ya no es la suya, otra persona lo ha cambiado. */
const versionVista = z.number().int().positive();

/** Solo viaja lo que cambia. El resto de reglas dependen del parte y de la orden, y están en el servicio. */
export const correctWorkBlockSchema = z.object({
  version: versionVista,
  reason: motivoDelCambio,
  start_time: z.string().datetime({ offset: true }).optional(),
  end_time: z.string().datetime({ offset: true }).optional(),
  produced_quantity: z.number().nonnegative().optional(),
  defect_quantity: z.number().nonnegative().optional(),
});

export const voidWorkBlockSchema = z.object({
  version: versionVista,
  reason: motivoDelCambio,
});

export const updateCustomFieldsSchema = z.object({
  custom_fields: z.record(z.unknown()),
});

/** Tope de rango para la consulta del turno: evita barridos sin límite. */
export const MAX_TIME_LOG_RANGE_DAYS = 31;

export const listMyTimeLogsQuerySchema = z
  .object({
    from: z.string().datetime({ offset: true }),
    to: z.string().datetime({ offset: true }),
  })
  .refine((value) => new Date(value.to) > new Date(value.from), {
    message: 'to must be strictly after from.',
    path: ['to'],
  })
  .refine(
    (value) =>
      new Date(value.to).getTime() - new Date(value.from).getTime() <=
      MAX_TIME_LOG_RANGE_DAYS * 24 * 60 * 60 * 1000,
    {
      message: `The requested range cannot exceed ${MAX_TIME_LOG_RANGE_DAYS} days.`,
      path: ['to'],
    },
  );

export type CreateProductionOrderDto = z.infer<typeof createProductionOrderSchema>;
export type TransitionProductionOrderDto = z.infer<typeof transitionProductionOrderSchema>;
export type SyncWorkBlockDto = z.infer<typeof syncWorkBlockSchema>;
export type CorrectWorkBlockDto = z.infer<typeof correctWorkBlockSchema>;
export type VoidWorkBlockDto = z.infer<typeof voidWorkBlockSchema>;
export type UpdateCustomFieldsDto = z.infer<typeof updateCustomFieldsSchema>;
export type ListMyTimeLogsDto = z.infer<typeof listMyTimeLogsQuerySchema>;

export const listCalculatorsQuerySchema = z.object({
  workstation_id: z.string().uuid(),
});

export const createCalculatorSchema = z.object({
  workstation_id: z.string().uuid(),
  name: z.string().trim().min(1).max(120),
  pieces_per_pack: z.number().int().min(1).max(100000),
  packs_per_row: z.number().int().min(1).max(100000),
  rows_per_pallet: z.number().int().min(1).max(100000),
});

export type ListCalculatorsDto = z.infer<typeof listCalculatorsQuerySchema>;
export type CreateCalculatorDto = z.infer<typeof createCalculatorSchema>;
