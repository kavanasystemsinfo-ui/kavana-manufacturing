import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { triggerSyncEngine, useHmiStore } from './hmi-store.js';
import { localDb } from '../db/local-db.js';
import { ApiError, SesionCaducadaError, callApiWithTimeout } from '../api/client.js';

// Mock dependencies
vi.mock('../db/local-db.js', () => ({
  localDb: {
    offlineBlocks: {
      add: vi.fn(),
      count: vi.fn().mockResolvedValue(0),
      orderBy: vi.fn().mockReturnValue({ toArray: vi.fn().mockResolvedValue([]) }),
      delete: vi.fn(),
    },
    failedBlocks: {
      count: vi.fn().mockResolvedValue(0),
      put: vi.fn(),
      delete: vi.fn(),
      toArray: vi.fn().mockResolvedValue([]),
    },
    offlineChecks: {
      add: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
      orderBy: vi.fn().mockReturnValue({ toArray: vi.fn().mockResolvedValue([]) }),
      toArray: vi.fn().mockResolvedValue([]),
    },
    tenantConfig: {
      put: vi.fn(),
      get: vi.fn(),
    },
    snapshots: {
      put: vi.fn(),
      get: vi.fn(),
      clear: vi.fn(),
    }
  }
}));

vi.mock('../api/client.js', async (original) => ({
  ...(await original<typeof import('../api/client.js')>()),
  callApiWithTimeout: vi.fn(),
}));

function bloqueOffline(id: string, start: string): Record<string, unknown> {
  return {
    id,
    tenant_id: '1',
    order_id: 'ord-1',
    workstation_id: 'ws-1',
    operator_id: 'op-1',
    type: 'produccion',
    start_time: start,
    end_time: start,
    produced_quantity: 10,
    defect_quantity: 0,
    is_offline_event: true,
    version: 1,
    device_id: 'dev-1',
  };
}

/** Cola en memoria: se vacía solo cuando el motor borra un bloque, como la de verdad. */
function colaDeBloques(bloques: Record<string, unknown>[]) {
  let cola = [...bloques];
  vi.mocked(localDb.offlineBlocks.orderBy).mockReturnValue({ toArray: async () => [...cola] } as never);
  vi.mocked(localDb.offlineBlocks.delete).mockImplementation((async (id: string) => {
    cola = cola.filter((b) => b.id !== id);
  }) as never);
  return { ids: () => cola.map((b) => b.id) };
}

describe('Motor de sync: qué pasa cuando un parte no entra', () => {
  const b1 = bloqueOffline('b1', '2026-06-14T08:00:00.000Z');
  const b2 = bloqueOffline('b2', '2026-06-14T09:00:00.000Z');
  const b3 = bloqueOffline('b3', '2026-06-14T10:00:00.000Z');

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    vi.mocked(callApiWithTimeout).mockReset();
    useHmiStore.setState({ isOnline: true, isMutating: false, isSyncing: false, pendingCount: 0, failedCount: 0 });
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it.each([
    ['tiempo agotado', new Error('El servidor tarda en responder.')],
    ['red caída', new TypeError('Failed to fetch')],
    ['sesión caducada', new SesionCaducadaError()],
  ])('%s: nada va a «Con error», la cola queda intacta y se reintenta sola', async (_n, fallo) => {
    const cola = colaDeBloques([b1, b2]);
    vi.mocked(callApiWithTimeout).mockRejectedValueOnce(fallo).mockResolvedValue({ synced: true } as never);

    await triggerSyncEngine();
    expect(localDb.failedBlocks.put).not.toHaveBeenCalled();
    expect(cola.ids()).toEqual(['b1', 'b2']);
    expect(callApiWithTimeout).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(cola.ids()).toEqual([]);
  });

  it('un 500 deja ese parte en cola sin bloquear a los siguientes', async () => {
    const cola = colaDeBloques([b1, b2, b3]);
    vi.mocked(callApiWithTimeout)
      .mockRejectedValueOnce(new ApiError('HTTP 500', 500))
      .mockResolvedValue({ synced: true } as never);

    await triggerSyncEngine();
    expect(cola.ids()).toEqual(['b1']);
    expect(localDb.failedBlocks.put).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(cola.ids()).toEqual([]);
  });

  it('un 400 sí aparta el parte con su motivo, y la cola sigue', async () => {
    const cola = colaDeBloques([b1, b2]);
    vi.mocked(callApiWithTimeout)
      .mockRejectedValueOnce(new ApiError('Esta orden está anulada: no admite partes.', 400))
      .mockResolvedValue({ synced: true } as never);

    await triggerSyncEngine();
    expect(vi.mocked(localDb.failedBlocks.put).mock.calls[0][0]).toMatchObject({ id: 'b1', error: 'Esta orden está anulada: no admite partes.' });
    expect(cola.ids()).toEqual([]);

    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(callApiWithTimeout).toHaveBeenCalledTimes(2);
  });
});

describe('reintentarFallidos', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useHmiStore.setState({ isOnline: true, isMutating: false, isSyncing: false });
  });

  it('mueve el evento de failedBlocks a offlineBlocks y dispara el motor de sync', async () => {
    const fallido = { ...bloqueOffline('b1', '2026-06-14T08:00:00.000Z'), error: 'HTTP 500' };
    vi.mocked(localDb.failedBlocks.toArray).mockResolvedValue([fallido] as never);
    vi.mocked(localDb.failedBlocks.delete).mockResolvedValue(undefined as never);
    vi.mocked(localDb.offlineBlocks.add).mockResolvedValue(undefined as never);
    // La cola devuelve el bloque reenganchado y luego undefined: el motor lo sync
    const reenganchado = { ...bloqueOffline('b1', '2026-06-14T08:00:00.000Z') };
    colaDeBloques([reenganchado]);
    vi.mocked(callApiWithTimeout).mockResolvedValue({ synced: true } as never);

    const { reintentarFallidos } = await import('./hmi-store.js');
    await reintentarFallidos(['b1']);
    for (let i = 0; i < 10 && !vi.mocked(callApiWithTimeout).mock.calls.length; i++) {
      await new Promise((r) => setTimeout(r, 0));
    }

    expect(localDb.offlineBlocks.add).toHaveBeenCalledTimes(1);
    const copia = vi.mocked(localDb.offlineBlocks.add).mock.calls[0][0] as unknown as Record<string, unknown>;
    expect(copia.id).toBe('b1');
    expect(copia.error).toBeUndefined();
    expect(localDb.failedBlocks.delete).toHaveBeenCalledWith('b1');
    expect(callApiWithTimeout).toHaveBeenCalledWith(
      '/api/v1/production/time-logs/sync',
      expect.objectContaining({ method: 'POST' }),
    );
  });
});

describe('HmiStore (Zustand) - Work Blocks', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useHmiStore.setState({
      currentStatus: 'pending',
      isOnline: true,
      pendingCount: 0,
      failedCount: 0,
      orderId: 'ord-1',
      workstationId: 'ws-1',
      operatorId: 'op-1',
    });
  });

  it('debería registrar un bloque de producción en offlineBlocks y actualizar cola', async () => {
    const { registerWorkBlock } = useHmiStore.getState();
    const startTime = new Date().toISOString();
    const endTime = new Date(Date.now() + 3600000).toISOString();

    await registerWorkBlock(
      'produccion', 
      startTime, endTime, 
      null, 500, 10
    );

    expect(localDb.offlineBlocks.add).toHaveBeenCalledTimes(1);
    const addedBlock = vi.mocked(localDb.offlineBlocks.add).mock.calls[0][0];
    
    expect(addedBlock.type).toBe('produccion');
    expect(addedBlock.order_id).toBe('ord-1');
    expect(addedBlock.workstation_id).toBe('ws-1');
    expect(addedBlock.operator_id).toBe('op-1');
    expect(addedBlock.produced_quantity).toBe(500);
    expect(addedBlock.defect_quantity).toBe(10);
    expect(addedBlock.start_time).toBe(startTime);
    expect(addedBlock.end_time).toBe(endTime);
  });

  it('debería registrar un bloque de parada en offlineBlocks con motivo', async () => {
    const { registerWorkBlock } = useHmiStore.getState();
    const startTime = new Date().toISOString();
    const endTime = new Date(Date.now() + 3600000).toISOString();

    await registerWorkBlock(
      'parada', 
      startTime, endTime, 
      'Avería máquina', undefined, undefined
    );

    expect(localDb.offlineBlocks.add).toHaveBeenCalledTimes(1);
    const addedBlock = vi.mocked(localDb.offlineBlocks.add).mock.calls[0][0];
    
    expect(addedBlock.type).toBe('parada');
    expect(addedBlock.order_id).toBe('ord-1');
    expect(addedBlock.downtime_reason).toBe('Avería máquina');
    expect(addedBlock.produced_quantity).toBeUndefined();
  });

  it('no debería registrar bloque si falta contexto del operario', async () => {
    useHmiStore.setState({ orderId: null, workstationId: null, operatorId: null });
    const { registerWorkBlock } = useHmiStore.getState();
    const startTime = new Date().toISOString();
    const endTime = new Date(Date.now() + 3600000).toISOString();

    await registerWorkBlock('produccion', startTime, endTime, null, 500, 10);

    expect(localDb.offlineBlocks.add).not.toHaveBeenCalled();
  });
});

// El parte se firma con la identidad de la sesión, nunca con la que venga en el
// enlace: un quiosco compartido no puede atribuir producción a otra persona.
describe('HmiStore - identidad del operario', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useHmiStore.setState({
      userId: 'op-sesion',
      operatorId: null,
      orderId: null,
      workstationId: null,
      isOnline: true,
    });
  });

  afterEach(() => {
    window.history.replaceState({}, '', '/');
  });

  it('ignora el operator_id de la URL y toma el operario de la sesión', async () => {
    window.history.replaceState({}, '', '/?order_id=ord-url&workstation_id=ws-url&operator_id=op-ajeno');
    vi.mocked(callApiWithTimeout).mockResolvedValue({
      operatorId: 'op-sesion',
      operatorName: 'Operario de sesión',
      workstationId: null,
      workstationName: null,
    } as never);

    await useHmiStore.getState().loadOperatorContext();

    const state = useHmiStore.getState();
    expect(state.operatorId).toBe('op-sesion');
    // La URL sí sigue sirviendo para dejar preparados orden y puesto.
    expect(state.orderId).toBe('ord-url');
    expect(state.workstationId).toBe('ws-url');
  });

  it('sin API, cae al usuario de la sesión y no al de la URL', async () => {
    window.history.replaceState({}, '', '/?operator_id=op-ajeno');
    vi.mocked(callApiWithTimeout).mockRejectedValue(new Error('sin red') as never);

    await useHmiStore.getState().loadOperatorContext();

    expect(useHmiStore.getState().operatorId).toBe('op-sesion');
  });
});

// La red en planta va a ratos: el operario tiene que poder elegir orden aunque
// acabe de recargar sin cobertura. La copia vive en IndexedDB y se purga al
// cerrar sesión, no en la caché del navegador.
describe('HmiStore - copia local de las órdenes', () => {
  const ORDENES = [
    {
      id: 'ord-cache',
      code: 'ORD-CACHE',
      status: 'pending',
      quantity: 100,
      workstation_id: 'ws-1',
      workstation_name: 'Puesto E2E',
    },
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    useHmiStore.setState({ isOnline: true, availableOrders: [], isLoadingOrders: false, ordersFreshSeq: 0, tenantId: '1' });
  });

  it('con red, guarda la lista para cuando no haya red', async () => {
    vi.mocked(callApiWithTimeout).mockResolvedValue(ORDENES as never);

    await useHmiStore.getState().loadAvailableOrders();

    expect(useHmiStore.getState().availableOrders).toHaveLength(1);
    expect(localDb.snapshots.put).toHaveBeenCalledTimes(1);
    const guardado = vi.mocked(localDb.snapshots.put).mock.calls[0][0] as {
      id: string;
      payload: unknown;
    };
    expect(guardado.id).toBe('ordenes-disponibles');
    expect(guardado.payload).toEqual(ORDENES);
  });

  it('sin red, la lista sale de la copia del dispositivo', async () => {
    vi.mocked(localDb.snapshots.get).mockResolvedValue({ id: 'ordenes-disponibles', payload: ORDENES } as never);
    useHmiStore.setState({ isOnline: false });

    await useHmiStore.getState().loadAvailableOrders();

    expect(useHmiStore.getState().availableOrders).toEqual(ORDENES);
    // Sin red no se llama al servidor: ni se intenta.
    expect(callApiWithTimeout).not.toHaveBeenCalled();
  });

  it('si el servidor no responde, se sigue con la copia en vez de quedarse vacío', async () => {
    vi.mocked(callApiWithTimeout).mockRejectedValue(new Error('503') as never);
    vi.mocked(localDb.snapshots.get).mockResolvedValue({ id: 'ordenes-disponibles', payload: ORDENES } as never);

    await useHmiStore.getState().loadAvailableOrders();

    expect(useHmiStore.getState().availableOrders).toEqual(ORDENES);
    expect(useHmiStore.getState().isLoadingOrders).toBe(false);
  });

  it('una petición lenta que falla no pisa con la copia vieja lo que otra ya trajo del servidor', async () => {
    const NUEVAS = [{ ...ORDENES[0], id: 'ord-nueva', code: '4469' }];
    let rechazarLenta!: (e: Error) => void;
    vi.mocked(callApiWithTimeout)
      .mockImplementationOnce(() => new Promise((_, reject) => { rechazarLenta = reject; }) as never)
      .mockResolvedValueOnce(NUEVAS as never);
    vi.mocked(localDb.snapshots.get).mockResolvedValue({ id: 'ordenes-disponibles', payload: ORDENES } as never);

    const lenta = useHmiStore.getState().loadAvailableOrders();
    await useHmiStore.getState().loadAvailableOrders();
    expect(useHmiStore.getState().availableOrders).toEqual(NUEVAS);

    rechazarLenta(new Error('timeout'));
    await lenta;

    expect(useHmiStore.getState().availableOrders).toEqual(NUEVAS);
    expect(useHmiStore.getState().isLoadingOrders).toBe(false);
  });

  it('al elegir una orden se guarda con su producto y al salir se vuelve a la cola', () => {
    const orden = { ...ORDENES[0], model_name: 'Curls Maíz BBQ 40g', custom_fields: {} };
    useHmiStore.getState().selectOrder(orden as never);
    expect(useHmiStore.getState().orderId).toBe('ord-cache');
    expect(useHmiStore.getState().selectedOrder?.model_name).toBe('Curls Maíz BBQ 40g');

    useHmiStore.getState().leaveOrder();
    expect(useHmiStore.getState().orderId).toBeNull();
    expect(useHmiStore.getState().selectedOrder).toBeNull();
    expect(useHmiStore.getState().activeOrder).toBeNull();
  });

  it('sin red y sin copia, la lista queda vacía sin errores', async () => {
    vi.mocked(localDb.snapshots.get).mockResolvedValue(undefined as never);
    useHmiStore.setState({ isOnline: false });

    await useHmiStore.getState().loadAvailableOrders();

    expect(useHmiStore.getState().availableOrders).toEqual([]);
  });

  it('la orden abierta también se guarda y se recupera sin red', async () => {
    const orden = { id: 'ord-cache', status: 'in_progress', quantity: 100 };
    vi.mocked(callApiWithTimeout).mockResolvedValue(orden as never);

    await useHmiStore.getState().loadOrder('ord-cache');

    expect(useHmiStore.getState().activeOrder).toEqual(orden);
    const guardado = vi.mocked(localDb.snapshots.put).mock.calls[0][0] as { id: string };
    expect(guardado.id).toBe('orden:ord-cache');

    // Y sin red se recupera la misma orden.
    vi.clearAllMocks();
    vi.mocked(localDb.snapshots.get).mockResolvedValue({ id: 'orden:ord-cache', payload: orden } as never);
    useHmiStore.setState({ isOnline: false, activeOrder: null, currentStatus: 'pending' });

    await useHmiStore.getState().loadOrder('ord-cache');

    expect(useHmiStore.getState().activeOrder).toEqual(orden);
    expect(useHmiStore.getState().currentStatus).toBe('in_progress');
  });
});

describe('Motor de sync: controles de calidad', () => {
  const control = (id: string, hora: string) => ({
    id, tenant_id: '1', order_id: 'ord-1', workstation_id: 'ws-1', checked_at: `2026-06-14T${hora}:00.000Z`,
    measurements: { sellado: true }, result: 'pass' as const,
  });
  let cola: Array<ReturnType<typeof control> & { error?: string }>;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    vi.mocked(callApiWithTimeout).mockReset();
    colaDeBloques([]);
    cola = [control('c1', '08:00'), control('c2', '09:00')];
    vi.mocked(localDb.offlineChecks.orderBy).mockReturnValue({ toArray: async () => [...cola] } as never);
    vi.mocked(localDb.offlineChecks.toArray).mockImplementation((async () => [...cola]) as never);
    vi.mocked(localDb.offlineChecks.delete).mockImplementation((async (id: string) => { cola = cola.filter((c) => c.id !== id); }) as never);
    vi.mocked(localDb.offlineChecks.update).mockImplementation((async (id: string, cambio: object) => { cola = cola.map((c) => (c.id === id ? { ...c, ...cambio } : c)); }) as never);
    useHmiStore.setState({ isOnline: true, isMutating: false, isSyncing: false, pendingCount: 0, failedCount: 0 });
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.mocked(localDb.offlineChecks.toArray).mockResolvedValue([]);
    vi.mocked(localDb.offlineChecks.orderBy).mockReturnValue({ toArray: async () => [] } as never);
  });

  it('los envía en orden con su identificador, para que el servidor no los duplique', async () => {
    vi.mocked(callApiWithTimeout).mockResolvedValue({});
    await triggerSyncEngine();
    const cuerpos = vi.mocked(callApiWithTimeout).mock.calls.map(([, init]) => JSON.parse(String(init?.body)).client_event_id);
    expect(cuerpos).toEqual(['c1', 'c2']);
    expect(cola).toEqual([]);
  });

  it('uno rechazado pasa a «Con error» y no frena al siguiente', async () => {
    vi.mocked(callApiWithTimeout).mockRejectedValueOnce(new ApiError('Faltan medidas', 400)).mockResolvedValue({});
    await triggerSyncEngine();
    expect(cola.map((c) => c.id)).toEqual(['c1']);
    expect(cola[0].error).toContain('Faltan medidas');
    expect(useHmiStore.getState()).toMatchObject({ pendingCount: 0, failedCount: 1 });
  });

  it('sin red se quedan todos en el dispositivo', async () => {
    vi.mocked(callApiWithTimeout).mockRejectedValue(new TypeError('Failed to fetch'));
    await triggerSyncEngine();
    expect(cola).toHaveLength(2);
    expect(cola.some((c) => c.error)).toBe(false);
    expect(useHmiStore.getState()).toMatchObject({ pendingCount: 2, failedCount: 0 });
  });
});
