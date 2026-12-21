import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from 'pg';
import { comprobarEsquema, compararEsquema } from './schema-check.js';

const ESPERADO = { orders: { id: 'uuid', code: 'text', quantity_unit: 'text' } };
const ruta = join(mkdtempSync(join(tmpdir(), 'esquema-')), 'expected-schema.json');
writeFileSync(ruta, JSON.stringify(ESPERADO));

const fila = (column_name: string, data_type: string) => ({ table_name: 'orders', column_name, data_type });
const COMPLETAS = [fila('id', 'uuid'), fila('code', 'character varying'), fila('quantity_unit', 'text')];

describe('compararEsquema', () => {
  it('no señala nada si coincide, aunque haya columnas y tablas de más', () => {
    const real = { orders: { ...ESPERADO.orders, code: 'character varying', extra: 'text' }, otra: { id: 'uuid' } };
    expect(compararEsquema(ESPERADO, real)).toEqual([]);
  });

  it('señala tablas y columnas que faltan y tipos distintos', () => {
    expect(compararEsquema(ESPERADO, {})).toEqual(['falta la tabla orders']);
    expect(compararEsquema(ESPERADO, { orders: { id: 'bigint', code: 'text' } })).toEqual([
      'orders.id es bigint, se espera uuid',
      'falta la columna orders.quantity_unit',
    ]);
  });
});

describe('comprobarEsquema', () => {
  it('detecta la migración 045 sin aplicar (fallo del 18-11-2026)', async () => {
    const db = { query: vi.fn().mockResolvedValue({ rows: COMPLETAS.slice(0, 2) }) };
    expect(await comprobarEsquema(db, { ruta })).toEqual({
      estado: 'deriva',
      diferencias: ['falta la columna orders.quantity_unit'],
    });
  });

  it('reintenta si la base tarda en despertar', async () => {
    const query = vi.fn().mockRejectedValueOnce(new Error('timeout')).mockResolvedValue({ rows: COMPLETAS });
    expect(await comprobarEsquema({ query }, { ruta, esperaMs: 0 })).toEqual({ estado: 'ok' });
    expect(query).toHaveBeenCalledTimes(2);
  });

  it('no da por mala una base que no contesta', async () => {
    const query = vi.fn().mockRejectedValue(new Error('ECONNREFUSED'));
    const resultado = await comprobarEsquema({ query }, { ruta, esperaMs: 0 });
    expect(resultado).toEqual({ estado: 'sin-comprobar', motivo: 'la base de datos no contesta: ECONNREFUSED' });
    expect(query).toHaveBeenCalledTimes(3);
  });

  it('avisa sin consultar la base si falta el fichero de referencia', async () => {
    const query = vi.fn();
    expect((await comprobarEsquema({ query }, { ruta: `${ruta}.no-existe` })).estado).toBe('sin-comprobar');
    expect(query).not.toHaveBeenCalled();
  });
});

describe.skipIf(!process.env.DATABASE_URL)('comprobarEsquema contra PostgreSQL', () => {
  it('acepta la cadena completa y detecta una columna quitada', async () => {
    const client = new Client({ connectionString: process.env.DATABASE_URL });
    await client.connect();
    try {
      expect(await comprobarEsquema(client)).toEqual({ estado: 'ok' });
      await client.query('BEGIN');
      await client.query('ALTER TABLE orders DROP COLUMN quantity_unit');
      expect(await comprobarEsquema(client)).toEqual({
        estado: 'deriva',
        diferencias: ['falta la columna orders.quantity_unit'],
      });
    } finally {
      await client.query('ROLLBACK');
      await client.end();
    }
  });
});
