import 'fake-indexeddb/auto';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// El esquema de verdad del servidor, no una copia: la tablet enviaba una pausa que
// el servidor rechazaba siempre, y las pruebas daban por bueno ese dato (T-228).
import { syncWorkBlockSchema } from '../../../backend/src/core-mes-production/dto.js';
import type { MyTimeLog } from '../api/my-time-logs.js';
import { localDb, type OfflineWorkBlock } from '../db/local-db.js';
import { useMyShiftKPI } from '../hooks/useMyShiftKPI.js';
import { useOperatorActions } from '../hooks/useOperatorActions.js';
import { cerrarSesion } from '../utils/session.js';
import { triggerSyncEngine, useHmiStore } from './hmi-store.js';

const ORDEN = '11111111-1111-4111-8111-111111111111';
const OTRA_ORDEN = '11111111-1111-4111-8111-222222222222';
const PUESTO = '22222222-2222-4222-8222-222222222222';
const OTRO_PUESTO = '22222222-2222-4222-8222-333333333333';
const OPERARIO = '33333333-3333-4333-8333-333333333333';
const COMPANERO = '33333333-3333-4333-8333-444444444444';

const a = (hora: string) => new Date(`2026-11-02T${hora.length === 5 ? `${hora}:00` : hora}`);
const reloj = (hora: string) => vi.setSystemTime(a(hora));
const hhmmss = (iso: string) => new Date(iso).toTimeString().slice(0, 8);
const resumen = (b: Pick<MyTimeLog, 'type' | 'start_time' | 'end_time'> & { produced_quantity?: number | null }) =>
  `${b.type} ${hhmmss(b.start_time)}-${hhmmss(b.end_time)}${b.type === 'produccion' ? ` ${b.produced_quantity}` : ''}`;

/** Servidor de mentira con las reglas de verdad: su esquema y nada de solapes por operario. */
let servidor: OfflineWorkBlock[] = [];
let caido = false;
const json = (status: number, cuerpo: unknown) => new Response(JSON.stringify(cuerpo), { status });

async function responder(url: string, opciones?: RequestInit): Promise<Response> {
  if (caido) throw new TypeError('Failed to fetch');
  if (url.includes('/time-logs/mine')) return json(200, servidor.filter((b) => b.operator_id === OPERARIO));
  if (!url.includes('/time-logs/sync')) return json(404, {});
  const parte = JSON.parse(String(opciones?.body)) as OfflineWorkBlock;
  const valido = syncWorkBlockSchema.safeParse(parte);
  if (!valido.success) return json(400, { message: valido.error.issues[0].message });
  const choca = servidor.some((b) => b.operator_id === parte.operator_id && b.start_time < parte.end_time && parte.start_time < b.end_time);
  if (choca) return json(400, { message: 'El bloque de tiempo se solapa con otro registro existente para este operario.' });
  servidor.push(parte);
  return json(201, { synced: true });
}

const enServidor = () => [...servidor].sort((x, y) => x.start_time.localeCompare(y.start_time)).map(resumen);
const enCola = async () => (await localDb.offlineBlocks.orderBy('start_time').toArray()).map(resumen);
const store = () => useHmiStore.getState();
const red = (isOnline: boolean) => useHmiStore.setState({ isOnline });
const registrar = (desde: string, hasta: string, buenas: number, defectos = 0, observaciones: string | null = null) =>
  store().registerProduction({ inicio: a(desde), fin: a(hasta), buenas, defectos, observaciones });
/** Como recargar: se pierde lo que había en memoria y se vuelve a leer del dispositivo. */
async function recargar() {
  useHmiStore.setState({ openStop: null, ownBlocks: [], isMutating: false, isSyncing: false });
  await store().loadOwnBlocks();
}
async function enviarTodo() {
  await waitFor(async () => {
    await triggerSyncEngine();
    expect(await localDb.offlineBlocks.count()).toBe(0);
  });
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  servidor = [];
  caido = false;
  vi.stubGlobal('fetch', vi.fn(responder));
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  if (!localDb.isOpen()) await localDb.open(); // salir de verdad borra la base
  await Promise.all(localDb.tables.map((t) => t.clear()));
  useHmiStore.setState({
    isOnline: false, isMutating: false, isSyncing: false, orderId: ORDEN, workstationId: PUESTO, operatorId: OPERARIO,
    openStop: null, ownBlocks: [], pendingCount: 0, failedCount: 0,
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('pausar y reanudar', () => {
  it('pausar a las 10:20 y reanudar a las 10:40 deja una parada de 20 minutos que el servidor acepta', async () => {
    const { result } = renderHook(() => useOperatorActions([], vi.fn()));
    reloj('10:20:13');
    await act(() => result.current.handleConfirmPause('Avería de máquina'));
    reloj('10:40:35');
    await act(() => result.current.handleResume());

    const cola = await localDb.offlineBlocks.toArray();
    for (const bloque of cola) expect(syncWorkBlockSchema.safeParse(bloque).error?.issues ?? []).toEqual([]);
    expect(cola).toHaveLength(1);
    expect(cola[0]).toMatchObject({
      type: 'parada',
      downtime_reason: 'Avería de máquina',
      order_id: ORDEN,
      start_time: a('10:20:13').toISOString(),
      end_time: a('10:40:35').toISOString(),
    });
  });

  it('mientras dura no se envía nada, y sobrevive a recargar sin red', async () => {
    reloj('10:20');
    await store().startStop('Descanso');
    expect(await localDb.offlineBlocks.count()).toBe(0);
    reloj('10:30');
    await recargar();
    expect(store().openStop).toMatchObject({ downtime_reason: 'Descanso', start_time: a('10:20').toISOString() });
    reloj('10:35');
    await store().endStop();
    expect(store().openStop).toBeNull();
    expect(await enCola()).toEqual(['parada 10:20:00-10:35:00']);
  });

  it('sin red y al volver: llega al servidor sin errores', async () => {
    reloj('10:20');
    await store().startStop('Descanso');
    reloj('10:35');
    await store().endStop();
    expect(store().pendingCount).toBe(1);
    red(true);
    await enviarTodo();
    expect(enServidor()).toEqual(['parada 10:20:00-10:35:00']);
    expect(store()).toMatchObject({ pendingCount: 0, failedCount: 0 });
  });

  it('un doble toque no duplica la parada, ni al pausar ni al reanudar', async () => {
    reloj('10:20');
    await Promise.all([store().startStop('Descanso'), store().startStop('Mantenimiento')]);
    expect(await localDb.openStops.toArray()).toHaveLength(1);
    reloj('10:35');
    const cierres = await Promise.all([store().endStop(), store().endStop()]);
    expect(cierres.map((c) => c.resultado).sort()).toEqual(['guardada', 'ninguna']);
    expect(await enCola()).toEqual(['parada 10:20:00-10:35:00']);
  });

  it('reanudar en el acto también da un parte que el servidor acepta', async () => {
    reloj('10:20');
    await store().startStop('Descanso');
    await store().endStop();
    const [bloque] = await localDb.offlineBlocks.toArray();
    expect(syncWorkBlockSchema.safeParse(bloque).success).toBe(true);
    // Y pausar otra vez en el acto no choca con ese segundo.
    await store().startStop('Descanso');
    reloj('10:30');
    await store().endStop();
    red(true);
    await enviarTodo();
    expect(store().failedCount).toBe(0);
    expect(enServidor()).toEqual(['parada 10:20:00-10:20:01', 'parada 10:20:01-10:30:00']);
  });

  it('con otra orden abierta sigue parado, y la parada se guarda donde se pausó', async () => {
    reloj('10:20');
    await store().startStop('Avería de máquina');
    useHmiStore.setState({ orderId: OTRA_ORDEN, workstationId: OTRO_PUESTO });
    await store().startStop('Descanso'); // ya está parado: no abre otra
    expect(store().openStop).toMatchObject({ order_id: ORDEN, downtime_reason: 'Avería de máquina' });
    reloj('10:30');
    await store().endStop();
    expect((await localDb.offlineBlocks.toArray())[0]).toMatchObject({ order_id: ORDEN, workstation_id: PUESTO });
  });

  it('la parada de otro operario no se ve como propia ni se borra', async () => {
    reloj('10:20');
    useHmiStore.setState({ operatorId: COMPANERO });
    await store().startStop('Descanso');
    useHmiStore.setState({ operatorId: OPERARIO });
    await recargar();
    expect(store().openStop).toBeNull();
    await store().endStop();
    expect(await localDb.openStops.toArray()).toMatchObject([{ operator_id: COMPANERO }]);
    useHmiStore.setState({ operatorId: COMPANERO });
    await recargar();
    expect(store().openStop).toMatchObject({ downtime_reason: 'Descanso' });
  });

  it('si el último parte se redondeó por delante, la parada empieza donde acaba', async () => {
    reloj('10:21');
    await registrar('08:00', '10:25', 100);
    await store().startStop('Descanso');
    reloj('10:40');
    await store().endStop();
    expect(await enCola()).toEqual(['produccion 08:00:00-10:25:00 100', 'parada 10:25:00-10:40:00']);
  });

  it('si ese parte se come la parada entera, lo dice en pantalla', async () => {
    const avisar = vi.fn();
    const { result } = renderHook(() => useOperatorActions([], avisar));
    reloj('10:21');
    await registrar('08:00', '10:25', 100);
    await act(() => result.current.handleConfirmPause('Descanso'));
    reloj('10:23');
    await act(() => result.current.handleResume());
    expect(avisar).toHaveBeenLastCalledWith(expect.stringContaining('tu último parte llega hasta las 10:25'));
    expect(store().openStop).toBeNull();
    expect(await enCola()).toEqual(['produccion 08:00:00-10:25:00 100']);
  });
});

describe('registrar un parte con paradas dentro', () => {
  it('una parada que ya está en el servidor: dos trozos que entran sin chocar y cuadran con lo tecleado', async () => {
    red(true);
    reloj('10:20:13');
    await store().startStop('Avería de máquina');
    reloj('10:40:35');
    await store().endStop();
    await enviarTodo();
    reloj('12:00');
    expect(await registrar('08:00', '12:00', 1001, 7, 'Bobina cambiada')).toBeNull();
    await enviarTodo();
    expect(store().failedCount).toBe(0);
    expect(enServidor().map((l) => l.split(' ').slice(0, 2).join(' '))).toEqual([
      'produccion 08:00:00-10:20:13', 'parada 10:20:13-10:40:35', 'produccion 10:40:35-12:00:00',
    ]);
    const partes = servidor.filter((b) => b.type === 'produccion').sort((x, y) => x.start_time.localeCompare(y.start_time));
    expect(partes.reduce((n, b) => n + b.produced_quantity!, 0)).toBe(1001);
    expect(partes.reduce((n, b) => n + b.defect_quantity!, 0)).toBe(7);
    expect(partes.every((b) => Number.isInteger(b.produced_quantity) && Number.isInteger(b.defect_quantity))).toBe(true);
    expect(partes.map((b) => b.observations)).toEqual([null, 'Bobina cambiada']);
  });

  it('todo sin red: dos paradas en la cola y otra en curso; al volver no falla nada', async () => {
    for (const [desde, hasta] of [['09:00', '09:10'], ['10:00', '10:30']]) {
      reloj(desde);
      await store().startStop('Descanso');
      reloj(hasta);
      await store().endStop();
    }
    reloj('11:30');
    await store().startStop('Falta material');
    reloj('12:00');
    expect(await registrar('08:00', '12:00', 170)).toBeNull();
    expect(await enCola()).toEqual([
      'produccion 08:00:00-09:00:00 60', 'parada 09:00:00-09:10:00', 'produccion 09:10:00-10:00:00 50',
      'parada 10:00:00-10:30:00', 'produccion 10:30:00-11:30:00 60',
    ]);
    reloj('12:15');
    await store().endStop();
    red(true);
    await enviarTodo();
    expect(store().failedCount).toBe(0);
    expect(enServidor().at(-1)).toBe('parada 11:30:00-12:15:00');
  });

  it('enviada la parada y caída la red antes de releer, se sigue descontando (también tras recargar)', async () => {
    red(true);
    reloj('10:20');
    await store().startStop('Descanso');
    reloj('10:40');
    await store().endStop();
    await enviarTodo();
    caido = true;
    red(false);
    await recargar();
    reloj('11:00');
    await registrar('10:00', '11:00', 40);
    expect(await enCola()).toEqual(['produccion 10:00:00-10:20:00 20', 'produccion 10:40:00-11:00:00 20']);
  });

  it('una respuesta vieja del servidor no borra de la copia lo enviado después de pedirla', async () => {
    red(true);
    await store().loadOwnBlocks();
    let soltar!: () => void;
    vi.mocked(fetch).mockImplementationOnce(() => new Promise((r) => { soltar = () => r(json(200, [])); }));
    reloj('10:20');
    const lenta = store().loadOwnBlocks();
    await waitFor(() => expect(soltar).toBeTypeOf('function'));
    await store().startStop('Descanso');
    reloj('10:40');
    await store().endStop();
    await enviarTodo();
    soltar();
    await lenta;
    expect(store().ownBlocks.map(resumen)).toEqual(['parada 10:20:00-10:40:00']);
  });

  it('un tramo entero parado no envía nada y dice por qué', async () => {
    reloj('10:20:13');
    await store().startStop('Descanso');
    reloj('10:40');
    expect(await registrar('10:20', '10:40', 50)).toMatch(/estabas en parada/);
    expect(await localDb.offlineBlocks.count()).toBe(0);
    expect(store().openStop).not.toBeNull();
  });

  it('si falla al guardar un trozo, no se guarda ninguno', async () => {
    reloj('10:20');
    await store().startStop('Descanso');
    reloj('10:40');
    await store().endStop();
    const fallo = (_clave: unknown, b: OfflineWorkBlock) => {
      if (b.start_time === a('10:40').toISOString()) throw new Error('disco lleno');
    };
    localDb.offlineBlocks.hook('creating', fallo);
    try {
      reloj('11:00');
      await expect(registrar('10:00', '11:00', 40)).rejects.toThrow();
    } finally {
      localDb.offlineBlocks.hook('creating').unsubscribe(fallo);
    }
    expect(await enCola()).toEqual(['parada 10:20:00-10:40:00']);
  });
});

describe('cierre de turno', () => {
  it('cuenta la parada en curso hasta ahora y la cerrada que aún no ha llegado', async () => {
    reloj('10:00');
    await store().startStop('Descanso');
    reloj('10:10');
    await store().endStop();
    reloj('10:30');
    await store().startStop('Avería de máquina');
    reloj('10:45');
    const { result } = renderHook(() => useMyShiftKPI());
    expect(result.current.blocks.map(resumen)).toEqual(['parada 10:00:00-10:10:00', 'parada 10:30:00-10:45:00']);
    await waitFor(() => expect(result.current.isLoading).toBe(false));
  });
});

describe('salir con la parada abierta', () => {
  beforeEach(() => {
    localStorage.setItem('kavana_dev_token', 't');
    vi.spyOn(console, 'error').mockImplementation(() => undefined); // jsdom no recarga
  });
  afterEach(() => localStorage.clear());

  it('con red, acaba a esa hora, llega al servidor y sale sin preguntar', async () => {
    const confirmar = vi.spyOn(window, 'confirm');
    red(true);
    reloj('13:50');
    await store().startStop('Avería de máquina');
    reloj('14:00');
    await cerrarSesion();
    expect(enServidor()).toEqual(['parada 13:50:00-14:00:00']);
    expect(confirmar).not.toHaveBeenCalled();
    expect(localStorage.getItem('kavana_dev_token')).toBeNull();
  });

  it('sin red avisa contándola, y si se queda sigue en la misma parada', async () => {
    const confirmar = vi.spyOn(window, 'confirm').mockReturnValue(false);
    reloj('13:50');
    await store().startStop('Avería de máquina');
    const antes = store().openStop;
    reloj('14:00');
    await cerrarSesion();
    expect(confirmar).toHaveBeenCalledWith(expect.stringContaining('Queda 1 registro sin enviar'));
    expect(store().openStop).toEqual(antes);
    expect(await localDb.offlineBlocks.count()).toBe(0);
    expect(localStorage.getItem('kavana_dev_token')).toBe('t');
  });

  it('si se envió pero se queda por otro aviso, la parada continúa donde se cortó y no choca', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(false);
    await localDb.failedBlocks.add({ id: 'viejo', operator_id: OPERARIO, error: 'x' } as never);
    red(true);
    reloj('13:50');
    await store().startStop('Avería de máquina');
    reloj('14:00');
    await cerrarSesion();
    expect(store().openStop).toMatchObject({ downtime_reason: 'Avería de máquina', start_time: a('14:00').toISOString() });
    reloj('14:10');
    await store().endStop();
    await enviarTodo();
    expect(enServidor()).toEqual(['parada 13:50:00-14:00:00', 'parada 14:00:00-14:10:00']);
    expect(await localDb.failedBlocks.count()).toBe(1);
  });

  it('con el servidor colgado no espera más de unos segundos, y nada se duplica al quedarse', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(false);
    red(true);
    reloj('13:50');
    await store().startStop('Avería de máquina');
    let soltar!: () => void;
    vi.mocked(fetch).mockImplementation((url, op) => new Promise((r) => { soltar = () => r(responder(String(url), op)); }));
    vi.useRealTimers();
    const inicio = performance.now();
    await cerrarSesion();
    expect(performance.now() - inicio).toBeLessThan(6_500);
    // El envío seguía en el aire: la parada nueva empieza donde acabó la enviada.
    const enviada = (await localDb.offlineBlocks.toArray())[0];
    expect(store().openStop?.start_time).toBe(enviada.end_time);
    vi.mocked(fetch).mockImplementation(responder as never);
    soltar();
    await waitFor(async () => expect(await localDb.offlineBlocks.count()).toBe(0));
    await store().endStop();
    await enviarTodo();
    expect(servidor).toHaveLength(2);
    expect(await localDb.failedBlocks.count()).toBe(0);
  }, 15_000);

  it('la parada abierta de otro operario de la tablet cuenta en el aviso', async () => {
    const confirmar = vi.spyOn(window, 'confirm').mockReturnValue(false);
    reloj('10:20');
    useHmiStore.setState({ operatorId: COMPANERO });
    await store().startStop('Descanso');
    useHmiStore.setState({ operatorId: OPERARIO });
    await cerrarSesion();
    expect(confirmar).toHaveBeenCalledWith(expect.stringContaining('Queda 1 registro sin enviar'));
    expect(await localDb.openStops.count()).toBe(1);
  });
});
