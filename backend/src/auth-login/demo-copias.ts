import { createHmac, timingSafeEqual } from 'node:crypto';
import { postgresPool } from '../db/postgres.provider.js';
import { JWT_HMAC_SECRET } from '../auth/jwt.service.js';

/**
 * Una planta temporal para cada visitante de la demo. Copiar, caducar y borrar lo hacen
 * las funciones de la migración 050; aquí se decide cuándo.
 */

/**
 * Cuántas copias puede haber a la vez, contando las caducadas que falten por borrar. Cada
 * una ocupa unos 7 MB y la base gratuita tiene 1 GB para todo. Medidas en docs/SIMULADOR-DEMO.md.
 */
export const MAX_COPIAS_DEMO = 20;
/** Lo que vive una copia desde que se crea. Ningún token de la copia dura más. */
export const DURACION_COPIA = '2 hours';
export const PLANTA_DEMO_ORIGINAL = 100;

export interface UsuarioDemo {
  id: string;
  role: string;
  tenant_id: string;
  tenant_name: string;
  default_workstation_id: string | null;
  workstation_name: string | null;
  /** Cuándo caduca la copia; null en la original. */
  caduca: Date | null;
}

export interface EntradaDemo {
  usuario: UsuarioDemo;
  /** Lo guarda el navegador para volver a su copia con otro papel. Sin copia, null. */
  pase: string | null;
}

const firma = (datos: string) => createHmac('sha256', JWT_HMAC_SECRET).update(`pase-demo:${datos}`).digest('base64url');

/** Dos partes y firma propia: un pase no vale como token de sesión, ni al revés. */
export function firmarPase(copia: string, caduca: Date): string {
  const datos = Buffer.from(JSON.stringify({ copia, caduca: caduca.getTime() })).toString('base64url');
  return `${datos}.${firma(datos)}`;
}

/** La copia a la que da acceso un pase, o null si está manipulado o caducado. */
export function leerPase(pase: unknown): string | null {
  if (typeof pase !== 'string') return null;
  const [datos, recibida, ...resto] = pase.split('.');
  if (!datos || !recibida || resto.length > 0) return null;
  const esperada = Buffer.from(firma(datos));
  const dada = Buffer.from(recibida);
  if (dada.length !== esperada.length || !timingSafeEqual(dada, esperada)) return null;
  const { copia, caduca } = JSON.parse(Buffer.from(datos, 'base64url').toString()) as { copia: string; caduca: number };
  return caduca > Date.now() ? copia : null;
}

async function cuentaDe(planta: string | number, usuario: string): Promise<UsuarioDemo | null> {
  const r = await postgresPool.query('SELECT * FROM demo_copia_usuario($1, $2)', [planta, usuario]);
  return (r.rows[0] as UsuarioDemo | undefined) ?? null;
}

let limpieza: Promise<number> | null = null;

/** Borra las copias caducadas, una por transacción. Si ya hay una limpieza en marcha, es la misma. */
export function borrarCopiasCaducadas(): Promise<number> {
  limpieza ??= (async () => {
    let borradas = 0;
    while ((await postgresPool.query('SELECT demo_copia_borrar_caducada() AS copia')).rows[0]?.copia) borradas += 1;
    return borradas;
  })().finally(() => {
    limpieza = null;
  });
  return limpieza;
}

async function reservar(): Promise<string | null> {
  const r = await postgresPool.query('SELECT copia FROM demo_copia_reservar($1, $2::interval)', [MAX_COPIAS_DEMO, DURACION_COPIA]);
  return r.rows[0]?.copia ?? null;
}

/** Crea y llena una copia. Devuelve null si no cabe. */
async function crearCopia(): Promise<string | null> {
  let copia = await reservar();
  if (!copia) {
    await borrarCopiasCaducadas();
    copia = await reservar();
  }
  if (!copia) return null;

  const client = await postgresPool.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
    await client.query('SELECT demo_copia_rellenar($1)', [copia]);
    await client.query('COMMIT');
    return copia;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    // Queda vacía y nadie ha recibido su token: la borra la próxima limpieza.
    await postgresPool.query('SELECT demo_copia_descartar($1)', [copia]).catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Entrada de un visitante: su copia si el pase lleva a una viva; si no, una nueva. Cuando
 * no caben más, o si la copia falla, entra en la original, que es de solo lectura.
 */
export async function entrarEnDemo(cuenta: string, pase?: unknown): Promise<EntradaDemo | null> {
  const copiaPropia = leerPase(pase);
  let usuario = copiaPropia ? await cuentaDe(copiaPropia, cuenta) : null;
  if (!usuario) {
    try {
      const nueva = await crearCopia();
      usuario = nueva ? await cuentaDe(nueva, cuenta) : null;
    } catch (error) {
      console.error('[demo] No se ha podido crear la copia del visitante:', error);
    }
  }
  // Sin esperar: quien entra no tiene por qué pagar el borrado de las de antes.
  borrarCopiasCaducadas().catch((error) => console.error('[demo] No se han podido borrar las copias caducadas:', error));

  if (usuario?.caduca) return { usuario, pase: firmarPase(String(usuario.tenant_id), usuario.caduca) };
  const original = await cuentaDe(PLANTA_DEMO_ORIGINAL, cuenta);
  return original && { usuario: original, pase: null };
}
