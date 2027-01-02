/** Qué plantas son de la demo: la original y las copias temporales de los visitantes. */
const PLANTA_ORIGINAL = '100';
/** Las copias van de aquí en adelante; el mismo número que en la migración 050. */
const PRIMERA_COPIA = 1_000_000_000;

export const esCopiaDemo = (tenantId: string): boolean => Number(tenantId) >= PRIMERA_COPIA;
export const esPlantaDemo = (tenantId: string): boolean => tenantId === PLANTA_ORIGINAL || esCopiaDemo(tenantId);

/** Lo lanza el cliente de la API cuando el servidor ya no acepta la sesión. */
export const SESION_RECHAZADA = 'kavana:sesion-rechazada';
