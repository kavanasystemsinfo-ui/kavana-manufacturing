import { describe, expect, it } from 'vitest';
import { finDeParada, inicioDeParada, minutosDescontados, repartir, trozosDeProduccion, partesSinLlegar, type PartePropio } from './paradas.js';

const a = (hora: string) => new Date(`2026-11-02T${hora.length === 5 ? `${hora}:00` : hora}`);
const parada = (desde: string, hasta: string): PartePropio => ({ type: 'parada', start_time: a(desde).toISOString(), end_time: a(hasta).toISOString() });
const produccion = (desde: string, hasta: string): PartePropio => ({ ...parada(desde, hasta), type: 'produccion' });
const abierta = (desde: string, retrasada = false) => ({ start_time: a(desde).toISOString(), retrasada });

const trozos = (desde: string, hasta: string, propios: PartePropio[], enCurso: ReturnType<typeof abierta> | null = null) =>
  trozosDeProduccion({ inicio: a(desde), fin: a(hasta) }, propios, enCurso).map((t) => t.map((ms) => new Date(ms).toTimeString().slice(0, 8)).join('-'));

describe('trozosDeProduccion', () => {
  it.each<[string, string, string, PartePropio[], ReturnType<typeof abierta> | null, string[]]>([
    ['sin paradas, el tramo entero', '08:00', '12:00', [], null, ['08:00:00-12:00:00']],
    ['una parada dentro', '08:00', '12:00', [parada('10:20', '10:40')], null, ['08:00:00-10:20:00', '10:40:00-12:00:00']],
    ['dos paradas', '08:00', '12:00', [parada('11:00', '11:15'), parada('10:20', '10:40')], null, ['08:00:00-10:20:00', '10:40:00-11:00:00', '11:15:00-12:00:00']],
    ['parada en curso: no cuenta nada desde que empezó', '08:00', '12:00', [], abierta('11:30:10'), ['08:00:00-11:30:10']],
    ['una cerrada y otra en curso', '08:00', '12:00', [parada('09:00', '09:30')], abierta('11:30'), ['08:00:00-09:00:00', '09:30:00-11:30:00']],
    ['inicio en minutos y parada que acaba 35 segundos después', '10:40', '12:00', [parada('10:20:13', '10:40:35')], null, ['10:40:35-12:00:00']],
    ['inicio en el minuto en que se paró: esos 13 segundos no son producción', '10:20', '12:00', [parada('10:20:13', '10:40:35')], null, ['10:40:35-12:00:00']],
    ['inicio en el minuto en que acabó la producción anterior', '10:20', '10:50', [produccion('08:00', '10:20:13')], null, ['10:20:13-10:50:00']],
    ['se descarta un trozo de menos de un minuto si queda otro', '08:00', '12:00', [parada('11:00', '11:59:30')], null, ['08:00:00-11:00:00']],
    ['si solo queda uno corto, vale', '10:20', '10:41', [parada('10:00', '10:40:35')], null, ['10:40:35-10:41:00']],
    ['una parada que empezó antes del tramo', '10:30', '12:00', [parada('10:20', '10:40')], null, ['10:40:00-12:00:00']],
    ['tramo entero parado', '10:25', '10:35', [parada('10:20', '10:40')], null, []],
    ['tramo entero parado, escrito con los minutos que se ven en pantalla', '10:20', '10:40', [parada('10:20:13', '10:40:35')], null, []],
    ['registrar sin haber reanudado', '10:20', '11:00', [], abierta('10:20:13'), []],
    ['paradas de otro momento no tocan nada', '08:00', '09:00', [parada('10:20', '10:40')], null, ['08:00:00-09:00:00']],
    ['un parte viejo de duración cero no parte el tramo', '08:00', '09:00', [parada('08:30', '08:30')], null, ['08:00:00-09:00:00']],
  ])('%s', (_n, desde, hasta, propios, enCurso, esperado) => {
    expect(trozos(desde, hasta, propios, enCurso)).toEqual(esperado);
  });
});

describe('repartir', () => {
  const partes = (...minutos: number[]): [number, number][] => {
    let t = 0;
    return minutos.map((m) => [t, (t += m * 60_000)]);
  };

  it('reparte en proporción al tiempo', () => {
    expect(repartir(220, partes(140, 80))).toEqual([140, 80]);
  });

  it('cuadra con lo tecleado y da enteros, también con cantidades que no dividen bien', () => {
    for (const total of [0, 1, 2, 7, 100, 999, 12_345]) {
      for (const t of [partes(1, 1, 1), partes(140, 80), partes(7, 13, 2, 59), partes(240)]) {
        const r = repartir(total, t);
        expect(r.reduce((x, y) => x + y, 0)).toBe(total);
        expect(r.every((n) => Number.isInteger(n) && n >= 0)).toBe(true);
      }
    }
  });

  it('con decimales (metros) suma lo tecleado con los cuatro de la base', () => {
    const r = repartir(10.5, partes(1, 1, 1));
    expect(r).toEqual([3.5, 3.5, 3.5]);
    expect(repartir(10, partes(1, 2)).every(Number.isInteger)).toBe(true);
    expect(repartir(0.1, partes(1, 1, 1)).reduce((x, y) => x + y, 0)).toBeCloseTo(0.1, 10);
  });

  it('en ningún momento van acumulados más defectos que buenas si en el total no los hay', () => {
    for (const t of [partes(1, 1), partes(7, 13, 2, 59)]) {
      const buenas = repartir(5, t);
      const defectos = repartir(5, t);
      let b = 0;
      let d = 0;
      t.forEach((_, i) => {
        b += buenas[i];
        d += defectos[i];
        expect(d).toBeLessThanOrEqual(b);
      });
    }
  });
});

describe('inicio y fin de una parada', () => {
  it('empieza al pulsar', () => {
    expect(inicioDeParada(a('10:20:13'), [produccion('08:00', '10:20')])).toEqual({ inicio: a('10:20:13'), retrasada: false });
  });

  it('si el último parte se redondeó por delante, empieza donde acaba', () => {
    expect(inicioDeParada(a('10:21'), [produccion('08:00', '10:25')])).toEqual({ inicio: a('10:25'), retrasada: true });
  });

  it('acaba al reanudar, y siempre después de empezar', () => {
    expect(finDeParada(abierta('10:20:13'), a('10:40:35'))).toEqual(a('10:40:35'));
    expect(finDeParada(abierta('10:20:13'), a('10:20:13'))).toEqual(a('10:20:14'));
  });

  it('si el parte se la come entera, no hay parada que guardar', () => {
    expect(finDeParada(abierta('10:25', true), a('10:23'))).toBeNull();
    expect(finDeParada(abierta('10:25', true), a('10:31'))).toEqual(a('10:31'));
  });
});

describe('minutosDescontados', () => {
  it('suma las paradas del tramo, cerradas y en curso', () => {
    const ahora = a('12:00');
    expect(minutosDescontados('08:00', '12:00', [parada('10:20', '10:40')], null, ahora)).toBe(20);
    expect(minutosDescontados('08:00', '12:00', [parada('10:20', '10:40')], abierta('11:45'), ahora)).toBe(35);
    expect(minutosDescontados('08:00', '09:00', [parada('10:20', '10:40')], null, ahora)).toBe(0);
    expect(minutosDescontados('', '12:00', [parada('10:20', '10:40')], null, ahora)).toBe(0);
  });
});

describe('partesSinLlegar', () => {
  const propio = (id: string, enviado?: number) => ({ id, enviado }) as never;
  const cola = [{ id: 'en-cola' }];
  const propios = [propio('en-cola'), propio('recien-enviado', 200), propio('enviado-antes', 50), propio('anulado')];
  const ids = (pedido: number | null) => partesSinLlegar(propios, [], pedido, cola).map((p) => p.id);

  it('si el servidor ya ha contestado y no trae uno antiguo, es que lo han anulado (T-231)', () => {
    expect(ids(100)).toEqual(['en-cola', 'recien-enviado']);
  });
  it('sin respuesta del servidor vale todo lo que guarda la tablet', () => {
    expect(ids(null)).toHaveLength(4);
  });
  it('lo que ya trae el servidor no se repite', () => {
    expect(partesSinLlegar(propios, [propio('en-cola')], 100, cola).map((p) => p.id)).toEqual(['recien-enviado']);
  });
});
