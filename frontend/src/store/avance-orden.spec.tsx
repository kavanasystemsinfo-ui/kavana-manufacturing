// El avance de la orden en el panel de operario (T-229): la tablet tiraba la
// respuesta del envío y seguía en «0 de 500» hasta recargar, así que el operario
// creía que el parte no había entrado y lo repetía.
import 'fake-indexeddb/auto';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OfflineWorkBlock } from '../db/local-db.js';
import { localDb } from '../db/local-db.js';
import { ClassicOperatorPanel } from '../ClassicOperatorPanel.js';
import { OperatorPanel } from '../OperatorPanel.js';
import { useMyShiftKPI } from '../hooks/useMyShiftKPI.js';
import { triggerSyncEngine, useHmiStore } from './hmi-store.js';

const ORDEN = '11111111-1111-4111-8111-111111111111';
const OTRA = '11111111-1111-4111-8111-222222222222';
const PUESTO = '22222222-2222-4222-8222-222222222222';
const OPERARIO = '33333333-3333-4333-8333-333333333333';

const a = (hora: string) => new Date(`2026-11-02T${hora}:00`);
const reloj = (hora: string) => vi.setSystemTime(a(hora));

// ─── Servidor de mentira ────────────────────────────────────────────────────
interface Orden {
  id: string;
  code: string;
  quantity: number;
  produced_quantity: string;
  defect_quantity: string;
  status: string;
  workstation_id: string;
  custom_fields: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

let ordenes: Record<string, Orden>;
let partes: OfflineWorkBlock[];
let peticiones: string[];
let caido = false;
let rechazar = false;
let version = 0;
/** Respuestas retenidas: el cuerpo ya está calculado (envejece) y sale al soltarlas. */
let retenciones: Array<{ patron: RegExp; espera: Promise<void> }> = [];

const sello = () => new Date(Date.UTC(2026, 10, 2, 7, 0, ++version)).toISOString();
const json = (status: number, cuerpo: unknown) => new Response(JSON.stringify(cuerpo), { status });

function nuevaOrden(id: string, code: string, quantity: number): Orden {
  return {
    id, code, quantity, produced_quantity: '0', defect_quantity: '0', status: 'pending',
    workstation_id: PUESTO, custom_fields: {}, created_at: sello(), updated_at: sello(),
  };
}

/** Lo que apunta otra tablet u otro turno. */
function fabrica(id: string, uds: number) {
  const o = ordenes[id];
  const total = Number(o.produced_quantity) + uds;
  ordenes[id] = { ...o, produced_quantity: String(total), status: total >= o.quantity ? 'completed' : 'in_progress', updated_at: sello() };
}

/** Un supervisor corrige las buenas del primer parte de una orden, o lo anula con null. */
function supervisorCambia(id: string, buenas: number | null) {
  const parte = partes.find((p) => p.order_id === id)!;
  const o = ordenes[id];
  const total = Number(o.produced_quantity) - (parte.produced_quantity ?? 0) + (buenas ?? 0);
  ordenes[id] = { ...o, produced_quantity: String(total), status: total >= o.quantity ? 'completed' : 'in_progress', updated_at: sello() };
  partes = partes.flatMap((p) => (p !== parte ? [p] : buenas === null ? [] : [{ ...p, produced_quantity: buenas }]));
}

function cuerpoDe(url: string, opciones?: RequestInit): Response {
  const ruta = new URL(url, 'http://planta.test').pathname;
  if (ruta.endsWith('/operator/context')) {
    return json(200, { operatorId: OPERARIO, operatorName: 'Marta', workstationId: PUESTO, workstationName: 'Envasadora 1' });
  }
  if (ruta.endsWith('/orders/available')) {
    return json(200, Object.values(ordenes)
      .filter((o) => o.status === 'pending' || o.status === 'in_progress')
      .map((o) => ({ ...o, model_id: 'm1', created_by: 'x', model_name: `Curls ${o.code}`, workstation_name: 'Envasadora 1' })));
  }
  if (ruta.endsWith('/time-logs/mine')) return json(200, partes);
  if (ruta.endsWith('/time-logs/sync')) {
    if (rechazar) return json(400, { message: 'Esta orden está anulada: no admite partes.' });
    const parte = JSON.parse(String(opciones?.body)) as OfflineWorkBlock;
    partes.push(parte);
    if (parte.type === 'produccion') fabrica(parte.order_id, parte.produced_quantity ?? 0);
    return json(201, { synced: true, client_event_id: parte.id, order: ordenes[parte.order_id] });
  }
  const deOrden = /\/production\/orders\/([^/]+)(\/logs)?$/.exec(ruta);
  if (deOrden) {
    return deOrden[2] ? json(200, partes.filter((p) => p.order_id === deOrden[1])) : json(200, ordenes[deOrden[1]]);
  }
  return json(404, {});
}

async function responder(url: string, opciones?: RequestInit): Promise<Response> {
  if (caido) throw new TypeError('Failed to fetch');
  peticiones.push(new URL(url, 'http://planta.test').pathname);
  const retencion = retenciones.find((r) => r.patron.test(url));
  const respuesta = cuerpoDe(url, opciones);
  if (retencion) {
    retenciones = retenciones.filter((r) => r !== retencion);
    await retencion.espera;
  }
  return respuesta;
}

/** Retiene la próxima respuesta que case con el patrón; devuelve cómo soltarla. */
function retener(patron: RegExp): () => void {
  let soltar!: () => void;
  retenciones.push({ patron, espera: new Promise<void>((r) => { soltar = r; }) });
  return soltar;
}

const pedidas = (final: string) => peticiones.filter((p) => p.endsWith(final)).length;

// ─── Ayudas ─────────────────────────────────────────────────────────────────
const store = () => useHmiStore.getState();

function cortarRed() {
  caido = true;
  act(() => { window.dispatchEvent(new Event('offline')); });
}
function volverRed() {
  caido = false;
  act(() => { window.dispatchEvent(new Event('online')); });
}

const registrar = (desde: string, hasta: string, buenas: number) =>
  store().registerProduction({ inicio: a(desde), fin: a(hasta), buenas, defectos: 0, observaciones: null });

async function enviarTodo() {
  await waitFor(async () => {
    await triggerSyncEngine();
    expect(await localDb.offlineBlocks.count()).toBe(0);
    expect(store().isSyncing).toBe(false);
  });
}

/** Como recargar la página: se pierde la memoria y queda lo del dispositivo. */
function olvidar() {
  cleanup();
  useHmiStore.setState(useHmiStore.getInitialState(), true);
  useHmiStore.setState({ isOnline: !caido, operatorId: OPERARIO });
}

const paso = (nombre: string) => document.querySelector<HTMLElement>(`[data-tour-step="${nombre}"]`);
const cifras = () => paso('orden-cifras')?.textContent ?? '';
const tarjeta = (code: string) => screen.queryByRole('button', { name: new RegExp(`Orden ${code}`) });

async function abrir(code: string) {
  fireEvent.click(await screen.findByRole('button', { name: new RegExp(`Orden ${code}`) }));
  await waitFor(() => expect(store().activeOrder?.code).toBe(code));
}

/** El registro como lo hace el operario, con el formulario. */
async function registrarEnPantalla(buenas: number, desde = '08:00') {
  const formulario = within(paso('orden-formulario')!);
  const cambiar = formulario.queryByRole('button', { name: 'Cambiar horas' });
  if (cambiar) fireEvent.click(cambiar);
  fireEvent.change(paso('orden-formulario')!.querySelector('input[type="time"]')!, { target: { value: desde } });
  fireEvent.change(within(paso('orden-produccion')!).getByRole('spinbutton'), { target: { value: String(buenas) } });
  // Mientras envía algo, el botón dice «Guardando...».
  fireEvent.click(await formulario.findByRole('button', { name: 'Registrar producción' }));
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  reloj('10:00');
  ordenes = { [ORDEN]: nuevaOrden(ORDEN, '4465', 500), [OTRA]: nuevaOrden(OTRA, '4466', 2000) };
  partes = [];
  peticiones = [];
  retenciones = [];
  caido = false;
  rechazar = false;
  vi.stubGlobal('fetch', vi.fn(responder));
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  sessionStorage.setItem('kavana-tour-operario-visto', '1');
  if (!localDb.isOpen()) await localDb.open();
  await Promise.all(localDb.tables.map((t) => t.clear()));
  useHmiStore.setState(useHmiStore.getInitialState(), true);
  useHmiStore.setState({ isOnline: true, operatorId: OPERARIO });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// ─── En pantalla, con los dos diseños ───────────────────────────────────────
describe.each([
  ['Clásico', ClassicOperatorPanel],
  ['Moderno', OperatorPanel],
])('avance de la orden en el panel %s', (_nombre, Panel) => {
  const pintar = () => render(createElement(Panel));

  it('al registrar se ve el avance sin recargar, en la orden y en la cola', async () => {
    pintar();
    await abrir('4465');
    await registrarEnPantalla(200);

    await waitFor(() => expect(cifras()).toContain('200 uds de 500 uds · 40 %'));
    expect(cifras()).not.toContain('por enviar');
    await waitFor(() => expect(screen.getByText('Por enviar: 0')).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: /Volver a la cola/ }));
    expect(tarjeta('4465')?.textContent).toContain('200 uds hechas · 40 %');
    expect(tarjeta('4465')?.textContent).toContain('Curls 4465');
  });

  it('al completar dice «Completada», no expulsa al operario y sale de la cola', async () => {
    pintar();
    await abrir('4465');
    await registrarEnPantalla(500);

    await waitFor(() => expect(cifras()).toContain('500 uds de 500 uds · 100 %'));
    const resumen = paso('orden-resumen')!;
    expect(resumen.textContent).toContain('Completada');
    expect(resumen.textContent).not.toContain('Produciendo');
    expect(paso('orden-formulario')).not.toBeNull();

    // La lista que se vuelve a pedir se retiene: lo que se ve es lo que ya sabe la tablet.
    const soltar = retener(/orders\/available/);
    fireEvent.click(screen.getByRole('button', { name: /Volver a la cola/ }));
    expect(tarjeta('4465')).toBeNull();
    expect(tarjeta('4466')).not.toBeNull();
    expect(screen.queryByText('Cargando órdenes...')).toBeNull();
    await act(async () => soltar());
  });

  it('sin red enseña lo que falta por enviar, aguanta una recarga y al volver la red cuadra', async () => {
    pintar();
    await abrir('4465');
    cortarRed();
    await registrarEnPantalla(111);

    await waitFor(() => expect(cifras()).toContain('0 uds de 500 uds · 0 % · 111 uds por enviar'));
    expect(paso('orden-ultimos')!.textContent).toMatch(/08:00–10:00 · 111 buenas · por enviar/);

    olvidar();
    pintar();
    await waitFor(() => expect(screen.getByRole('button', { name: /Orden 4465/ })).toBeTruthy());
    await abrir('4465');
    await waitFor(() => expect(cifras()).toContain('0 uds de 500 uds · 0 % · 111 uds por enviar'));
    expect(screen.getByText('Por enviar: 1')).toBeTruthy();
    expect(paso('orden-ultimos')!.textContent).toContain('111 buenas · por enviar');

    volverRed();
    await waitFor(() => expect(cifras()).toContain('111 uds de 500 uds'));
    await waitFor(() => expect(screen.getByText('Por enviar: 0')).toBeTruthy());
    expect(cifras()).not.toContain('por enviar');
    // Lo enviado sigue en la lista una sola vez y ya sin la marca.
    await waitFor(() => expect(paso('orden-ultimos')!.textContent).not.toContain('por enviar'));
    expect(paso('orden-ultimos')!.querySelectorAll('li')).toHaveLength(1);
  });

  it('un parte rechazado no cuenta como pendiente de enviar', async () => {
    pintar();
    await abrir('4465');
    rechazar = true;
    await registrarEnPantalla(111);

    await waitFor(() => expect(screen.getByRole('button', { name: 'Con error: 1' })).toBeTruthy());
    await waitFor(() => expect(cifras()).toContain('0 uds de 500 uds'));
    // El contador de errores se pinta un instante antes que la cola: hay que esperar.
    await waitFor(() => expect(cifras()).not.toContain('por enviar'));
    expect(paso('orden-ultimos')!.textContent).not.toContain('111 buenas');
  });

  it('al volver a la cola trae lo que ha hecho otra tablet', async () => {
    pintar();
    await abrir('4465');
    fabrica(ORDEN, 300);

    fireEvent.click(screen.getByRole('button', { name: /Volver a la cola/ }));

    await waitFor(() => expect(tarjeta('4465')?.textContent).toContain('300 uds hechas · 60 %'));
  });

  it('al volver a verse la pestaña trae la orden abierta y la lista, sin pedirlas dos veces', async () => {
    pintar();
    await abrir('4465');
    await waitFor(() => expect(store().isSyncing).toBe(false));
    fabrica(ORDEN, 500);
    const antes = { lista: pedidas('/orders/available'), orden: pedidas(`/orders/${ORDEN}`) };

    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('online'));
    });

    await waitFor(() => expect(cifras()).toContain('500 uds de 500 uds'));
    expect(paso('orden-resumen')!.textContent).toContain('Completada');
    expect(pedidas('/orders/available') - antes.lista).toBe(1);
    expect(pedidas(`/orders/${ORDEN}`) - antes.orden).toBe(1);
  });
});

// ─── Corregir un parte (T-231) ──────────────────────────────────────────────
describe.each([
  ['Clásico', ClassicOperatorPanel],
  ['Moderno', OperatorPanel],
])('un cero de más en el panel %s', (_nombre, Panel) => {
  const pintar = () => render(createElement(Panel));
  /** El operario vuelve a la tablet cinco minutos después, con todo lo anterior ya contestado. */
  const volverAMirar = async () => {
    await waitFor(() => expect(store().isSyncing).toBe(false));
    await act(() => new Promise((seguir) => setTimeout(seguir, 50)));
    reloj('10:05');
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
  };
  const ventana = () => screen.queryByRole('dialog', { name: 'Comprueba el parte' });
  const buenas = () => (within(paso('orden-produccion')!).getByRole('spinbutton') as HTMLInputElement).value;

  async function confirmar50000() {
    await registrarEnPantalla(50_000);
    fireEvent.click(await screen.findByRole('button', { name: 'Es correcto, registrar' }));
    await waitFor(() => expect(cifras()).toContain('50.000 uds de 500 uds'));
  }

  it('avisa antes de guardar; «Revisar» vuelve con todo lo tecleado y no registra nada', async () => {
    pintar();
    await abrir('4465');
    await registrarEnPantalla(50_000);

    expect(ventana()!.textContent).toContain('Vas a registrar 50.000 buenas.');
    expect(ventana()!.textContent).toContain('A la orden le faltan 500.');
    expect(await localDb.offlineBlocks.count()).toBe(0);

    fireEvent.click(screen.getByRole('button', { name: 'Revisar' }));
    expect(ventana()).toBeNull();
    expect(buenas()).toBe('50000');
    expect(paso('orden-formulario')!.querySelector<HTMLInputElement>('input[type="time"]')!.value).toBe('08:00');
    expect(partes).toHaveLength(0);
  });

  it('si es correcto, se registra una vez y con las horas que enseñaba la ventana', async () => {
    pintar();
    await abrir('4465');
    await registrarEnPantalla(50_000);
    await screen.findByRole('button', { name: 'Es correcto, registrar' });
    reloj('10:07');
    fireEvent.click(screen.getByRole('button', { name: 'Es correcto, registrar' }));
    await waitFor(() => expect(partes).toHaveLength(1));
    expect(partes[0]).toMatchObject({ produced_quantity: 50_000, end_time: a('10:00').toISOString() });
    await waitFor(() => expect(buenas()).toBe(''));
  });

  it('sin red avisa igual y cuenta lo que está por enviar', async () => {
    pintar();
    await abrir('4465');
    cortarRed();
    await registrarEnPantalla(400);
    await waitFor(() => expect(cifras()).toContain('400 uds por enviar'));
    await waitFor(() => expect(buenas()).toBe(''));
    expect(ventana()).toBeNull();
    reloj('11:00');
    await registrarEnPantalla(400, '10:00');
    expect(ventana()!.textContent).toContain('A la orden le faltan 100, contando 400 que tienes por enviar.');
  });

  it('un parte normal no pregunta nada', async () => {
    pintar();
    await abrir('4465');
    await registrarEnPantalla(200);
    expect(ventana()).toBeNull();
    await waitFor(() => expect(partes).toHaveLength(1));
  });

  it('corregido por el supervisor: la orden vuelve a la cola con las cifras buenas', async () => {
    pintar();
    await abrir('4465');
    await confirmar50000();
    fireEvent.click(screen.getByRole('button', { name: /Volver a la cola/ }));
    await waitFor(() => expect(tarjeta('4465')).toBeNull());

    supervisorCambia(ORDEN, 400);
    await volverAMirar();
    await waitFor(() => expect(tarjeta('4465')?.textContent).toContain('400 uds hechas · 80 %'));
    await abrir('4465');
    await waitFor(() => expect(paso('orden-ultimos')!.textContent).toContain('400 buenas'));
    expect(paso('orden-ultimos')!.textContent).not.toContain('50.000');
    expect(paso('orden-ultimos')!.querySelectorAll('li')).toHaveLength(1);
  });

  it('con la orden abierta, al volver a mirar se corrigen la cabecera y los últimos partes', async () => {
    pintar();
    await abrir('4465');
    await confirmar50000();
    supervisorCambia(ORDEN, 400);
    await volverAMirar();
    await waitFor(() => expect(cifras()).toContain('400 uds de 500 uds'));
    expect(paso('orden-resumen')!.textContent).toContain('Produciendo');
    await waitFor(() => expect(paso('orden-ultimos')!.textContent).toContain('400 buenas'));
  });

  it('un parte anulado no reaparece como si faltara por llegar, ni en la orden ni al cerrar turno', async () => {
    pintar();
    await abrir('4465');
    await confirmar50000();
    supervisorCambia(ORDEN, null);
    await volverAMirar();
    await waitFor(() => expect(paso('orden-ultimos')!.textContent).toContain('todavía no ha registrado nada'));
    fireEvent.click(screen.getByRole('button', { name: /Volver a la cola/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cerrar turno' }));
    await waitFor(() => expect(paso('turno-cierre')!.textContent).toContain('Hoy no has registrado ningún bloque todavía.'));

    // Y tras recargar sin red, la copia del dispositivo tampoco lo tiene.
    olvidar();
    cortarRed();
    act(() => useHmiStore.setState({ isOnline: false }));
    pintar();
    await abrir('4465');
    await waitFor(() => expect(paso('orden-ultimos')!.textContent).toContain('todavía no ha registrado nada'));
  });
});

// ─── Por debajo ─────────────────────────────────────────────────────────────
describe('la respuesta del envío', () => {
  async function situar() {
    await store().loadAvailableOrders();
    store().selectOrder(store().availableOrders.find((o) => o.id === ORDEN)!);
    await store().loadOrder(ORDEN);
  }
  const enLista = (id: string) => store().availableOrders.find((o) => o.id === id);
  const copia = async <T,>(id: string) => (await localDb.snapshots.get(id))?.payload as T;

  it('actualiza la orden abierta, su entrada en la lista y las copias del dispositivo', async () => {
    await situar();
    await registrar('08:00', '09:00', 200);
    await enviarTodo();

    await waitFor(() => expect(Number(store().activeOrder?.produced_quantity)).toBe(200));
    expect(store().currentStatus).toBe('in_progress');
    expect(enLista(ORDEN)).toMatchObject({ produced_quantity: '200', status: 'in_progress', model_name: 'Curls 4465', workstation_name: 'Envasadora 1' });
    await waitFor(async () => expect(await copia<Orden>(`orden:${ORDEN}`)).toMatchObject({ produced_quantity: '200' }));
    const lista = await copia<Orden[]>('ordenes-disponibles');
    expect(lista.find((o) => o.id === ORDEN)).toMatchObject({ produced_quantity: '200', model_name: 'Curls 4465' });
  });

  it('un parte partido por una parada (dos envíos) deja el avance completo', async () => {
    await situar();
    cortarRed();
    reloj('09:00');
    await store().startStop('Descanso');
    reloj('09:30');
    await store().endStop();
    reloj('10:00');
    await registrar('08:00', '10:00', 300);
    expect((await localDb.offlineBlocks.toArray()).filter((b) => b.type === 'produccion')).toHaveLength(2);
    volverRed();
    await enviarTodo();

    await waitFor(() => expect(Number(store().activeOrder?.produced_quantity)).toBe(300));
    expect(enLista(ORDEN)?.produced_quantity).toBe('300');
  });

  it('el envío de una orden que no es la abierta actualiza la lista sin tocar la pantalla', async () => {
    await situar();
    cortarRed();
    await registrar('08:00', '09:00', 200);
    store().leaveOrder();
    store().selectOrder(enLista(OTRA)!);
    await store().loadOrder(OTRA);
    volverRed();
    await enviarTodo();

    await waitFor(() => expect(enLista(ORDEN)?.produced_quantity).toBe('200'));
    expect(store().activeOrder?.id ?? OTRA).toBe(OTRA);
  });

  it('sin orden en la respuesta no se rompe nada', async () => {
    await situar();
    vi.stubGlobal('fetch', vi.fn(async (url: string, o?: RequestInit) => (url.endsWith('/sync') ? json(201, { synced: true }) : responder(url, o))));
    await registrar('08:00', '09:00', 200);
    await enviarTodo();

    expect(store().failedCount).toBe(0);
    expect(Number(store().activeOrder?.produced_quantity)).toBe(0);
  });

  it('una orden pedida antes y contestada tarde no pisa lo que ya se sabe', async () => {
    await situar();
    const soltar = retener(new RegExp(`orders/${ORDEN}$`));
    const lenta = store().loadOrder(ORDEN);
    await registrar('08:00', '09:00', 200);
    await enviarTodo();
    soltar();
    await lenta;

    expect(Number(store().activeOrder?.produced_quantity)).toBe(200);
    expect(await copia<Orden>(`orden:${ORDEN}`)).toMatchObject({ produced_quantity: '200' });
  });

  it('una lista pedida antes y contestada tarde no devuelve a la cola una orden completada', async () => {
    await situar();
    const soltar = retener(/orders\/available/);
    const lenta = store().loadAvailableOrders();
    await registrar('08:00', '09:00', 500);
    await enviarTodo();
    soltar();
    await lenta;

    expect(enLista(ORDEN)).toBeUndefined();
    expect(enLista(OTRA)).toBeDefined();
    expect((await copia<Orden[]>('ordenes-disponibles')).map((o) => o.id)).toEqual([OTRA]);
    expect(store().orderId).toBe(ORDEN);
  });

  it('lo traído con la lista también se ve al abrir la orden sin red', async () => {
    await situar();
    store().leaveOrder();
    fabrica(ORDEN, 300);
    await store().loadAvailableOrders();
    cortarRed();
    store().selectOrder(enLista(ORDEN)!);
    await store().loadOrder(ORDEN);

    expect(Number(store().activeOrder?.produced_quantity)).toBe(300);
  });
});

describe('cierre de turno', () => {
  it('suma la producción que aún no ha llegado, una sola vez cuando llega', async () => {
    await store().loadAvailableOrders();
    store().selectOrder(store().availableOrders.find((o) => o.id === ORDEN)!);
    cortarRed();
    await registrar('08:00', '09:00', 111);
    caido = false; // el servidor responde, pero la tablet aún no ha enviado
    const { result } = renderHook(() => useMyShiftKPI());

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.kpi.buenas).toBe(111);

    volverRed();
    await act(enviarTodo);
    await waitFor(() => expect(result.current.blocks).toHaveLength(1));
    expect(result.current.kpi.buenas).toBe(111);
  });
});
