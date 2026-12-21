/**
 * Comprobación del esquema al arrancar la API.
 *
 * Por qué existe: el 18-11-2026 se desplegó código que leía `orders.quantity_unit`
 * sin haber aplicado la migración 045 en producción. El registro de partes estuvo
 * devolviendo 400 más de un mes con el CI en verde, porque las bases del CI se crean
 * desde la cadena de migraciones. Si faltan tablas o columnas, la API no arranca y
 * Render mantiene en vivo la versión anterior.
 *
 * Solo la deriva confirmada impide arrancar. Si la base no contesta o no está el
 * fichero de referencia, se avisa y se sigue: un corte pasajero no debe tirar la API.
 *
 * Mismo criterio que `database/scripts/comprobar-esquema.cjs`; lo que hay de más en
 * la base no rompe nada y no se señala.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export type Esquema = Record<string, Record<string, string>>;

export type ResultadoEsquema =
  | { estado: 'ok' }
  | { estado: 'deriva'; diferencias: string[] }
  | { estado: 'sin-comprobar'; motivo: string };

interface Consultable {
  query(sql: string): Promise<{ rows: unknown[] }>;
}

interface Opciones {
  ruta?: string;
  intentos?: number;
  esperaMs?: number;
}

const AQUI = dirname(fileURLToPath(import.meta.url));

// Desde backend/{src,dist}/db en el repo (Render) y desde /app/dist/db en la imagen Docker.
const RUTAS = [
  resolve(AQUI, '..', '..', '..', 'database', 'expected-schema.json'),
  resolve(AQUI, '..', '..', 'database', 'expected-schema.json'),
];

const normalizarTipo = (tipo: string): string => (tipo === 'character varying' ? 'text' : tipo);

export function compararEsquema(esperado: Esquema, real: Esquema): string[] {
  const diferencias: string[] = [];
  for (const [tabla, columnas] of Object.entries(esperado)) {
    const tablaReal = real[tabla];
    if (!tablaReal) {
      diferencias.push(`falta la tabla ${tabla}`);
      continue;
    }
    for (const [columna, tipo] of Object.entries(columnas)) {
      const tipoReal = tablaReal[columna];
      if (tipoReal === undefined) {
        diferencias.push(`falta la columna ${tabla}.${columna}`);
      } else if (normalizarTipo(tipoReal) !== normalizarTipo(tipo)) {
        diferencias.push(`${tabla}.${columna} es ${tipoReal}, se espera ${tipo}`);
      }
    }
  }
  return diferencias;
}

async function leerEsquema(db: Consultable): Promise<Esquema> {
  const { rows } = await db.query(`
    SELECT c.table_name, c.column_name, c.data_type
      FROM information_schema.columns c
      JOIN information_schema.tables t
        ON t.table_schema = c.table_schema AND t.table_name = c.table_name
     WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE'
  `);
  const esquema: Esquema = {};
  for (const fila of rows as { table_name: string; column_name: string; data_type: string }[]) {
    (esquema[fila.table_name] ??= {})[fila.column_name] = fila.data_type;
  }
  return esquema;
}

export async function comprobarEsquema(db: Consultable, opciones: Opciones = {}): Promise<ResultadoEsquema> {
  const { intentos = 3, esperaMs = 2_000 } = opciones;
  const ruta = opciones.ruta ?? RUTAS.find((candidata) => existsSync(candidata));
  if (!ruta || !existsSync(ruta)) {
    return { estado: 'sin-comprobar', motivo: 'no se encuentra database/expected-schema.json' };
  }
  const esperado = JSON.parse(readFileSync(ruta, 'utf8')) as Esquema;

  // Varios intentos: la base gratuita de Neon puede tardar en despertar.
  let motivo = '';
  for (let intento = 1; intento <= intentos; intento++) {
    try {
      const diferencias = compararEsquema(esperado, await leerEsquema(db));
      return diferencias.length > 0 ? { estado: 'deriva', diferencias } : { estado: 'ok' };
    } catch (error) {
      // El AggregateError de una conexión rechazada llega con el mensaje vacío.
      const { message, code } = error as { message?: string; code?: string };
      motivo = message || code || String(error);
      if (intento < intentos) await new Promise((seguir) => setTimeout(seguir, esperaMs));
    }
  }
  return { estado: 'sin-comprobar', motivo: `la base de datos no contesta: ${motivo}` };
}
