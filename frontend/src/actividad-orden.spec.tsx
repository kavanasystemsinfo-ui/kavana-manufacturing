// «Actividad» de una orden y corrección de partes (T-231), en los dos diseños. Decía «Sin
// actividad registrada» mientras cargaba o si el servidor fallaba, y en el Moderno el
// botón no enseñaba nada.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActivityBlock, Order } from './api/supervisor.js';
import { ClassicSupervisorPanel } from './ClassicSupervisorPanel.js';
import { SupervisorPanel } from './SupervisorPanel.js';
import { useSupervisorStore } from './store/supervisor-store.js';
import { cambiosDelFormulario, comoQuedaLaOrden, formularioDe, textoDelCambio } from './utils/correccion-parte.js';

const PARTE = 'aaaaaaaa-1111-4111-8111-111111111111';
const local = (hora: string) => new Date(`2027-01-02T${hora}`).toISOString();

const parte = (cambios: Partial<ActivityBlock> = {}): ActivityBlock => ({
  id: PARTE, type: 'produccion', start_time: local('08:00:13'), end_time: local('10:00:40'), produced_quantity: '50000.0000' as never,
  defect_quantity: '0.0000' as never, downtime_reason: null, operator_name: 'Marta Gil', version: 1, voided: false, counts_output: true,
  editable: true, changes: [], ...cambios,
});
const orden = (cambios: Partial<Order> = {}): Order => ({
  id: 'o1', code: 'ORD-7', model_id: 'm', workstation_id: 'w', quantity: 500, status: 'completed', created_by: 'x', custom_fields: {},
  produced_quantity: '50000.0000' as never, defect_quantity: '0.0000' as never, model_name: 'Curls', workstation_name: 'Envasadora',
  created_at: local('07:00:00'), updated_at: local('10:00:00'), ...cambios,
});

let ordenes: Order[];
let partes: ActivityBlock[];
let enviados: Array<{ metodo: string; ruta: string; cuerpo: any }>;
let actividad: () => Promise<Response>;
let alCambiar: (cuerpo: any) => Response;
const json = (estado: number, cuerpo: unknown) => new Response(JSON.stringify(cuerpo), { status: estado });

beforeEach(() => {
  ordenes = [orden()];
  partes = [parte()];
  enviados = [];
  actividad = async () => json(200, partes);
  alCambiar = (cuerpo) => {
    ordenes = [orden({ status: 'in_progress', produced_quantity: cuerpo.produced_quantity ?? 0 })];
    partes = [parte({ version: 2, produced_quantity: cuerpo.produced_quantity })];
    return json(200, { order: ordenes[0] });
  };
  vi.stubGlobal('fetch', vi.fn(async (url: string, opciones: RequestInit = {}) => {
    const ruta = new URL(url, 'http://planta.test').pathname;
    if (opciones.method && opciones.method !== 'GET') {
      const cuerpo = JSON.parse(String(opciones.body));
      enviados.push({ metodo: opciones.method, ruta, cuerpo });
      return alCambiar(cuerpo);
    }
    if (ruta.endsWith('/activity')) return actividad();
    if (ruta.endsWith('/orders')) return json(200, ordenes);
    if (ruta.endsWith('/status-counts')) return json(200, { pending: 0, in_progress: 0, completed: 1, cancelled: 0, total: 1 });
    return json(200, []);
  }));
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  sessionStorage.setItem('kavana-tour-supervisor-visto', '1');
  useSupervisorStore.setState(useSupervisorStore.getInitialState(), true);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe.each([
  ['Clásico', ClassicSupervisorPanel],
  ['Moderno', SupervisorPanel],
])('«Actividad» en el panel %s', (_nombre, Panel) => {
  async function abrirActividad() {
    render(createElement(Panel));
    fireEvent.click(screen.getByRole('button', { name: /ÓRDENES/i }));
    fireEvent.click(await screen.findByRole('button', { name: 'Actividad' }));
  }
  const seccion = () => screen.getByRole('region', { name: 'Actividad de la orden' });
  const queda = () => screen.getByTestId('como-queda').textContent;

  it('mientras carga lo dice, y no que la orden esté vacía; luego enseña el parte', async () => {
    let soltar!: () => void;
    const espera = new Promise<void>((r) => { soltar = r; });
    actividad = async () => { await espera; return json(200, partes); };
    await abrirActividad();
    expect(seccion().textContent).toContain('Cargando los partes de la orden...');
    expect(seccion().textContent).not.toContain('Sin actividad registrada');
    await act(async () => soltar());
    await waitFor(() => expect(seccion().textContent).toContain('Buenas: 50.000'));
    expect(seccion().textContent).toContain('2 ene, 08:00 a 10:00');
  });

  it('si el servidor falla lo dice y deja reintentar', async () => {
    actividad = async () => json(500, { message: 'x' });
    await abrirActividad();
    await waitFor(() => expect(seccion().textContent).toContain('No se han podido cargar los partes de esta orden.'));
    expect(seccion().textContent).not.toContain('Sin actividad registrada');
    actividad = async () => json(200, partes);
    fireEvent.click(within(seccion()).getByRole('button', { name: 'Reintentar' }));
    await waitFor(() => expect(seccion().textContent).toContain('Marta Gil'));
  });

  it('un parte que llega con la actividad abierta aparece al refrescar', async () => {
    partes = [];
    await abrirActividad();
    await waitFor(() => expect(seccion().textContent).toContain('Sin actividad registrada'));
    partes = [parte()];
    await act(() => useSupervisorStore.getState().loadOrderActivity('o1'));
    expect(seccion().textContent).toContain('Marta Gil');
  });

  it('corrige 50.000 a 400: enseña cómo queda, manda solo lo cambiado y se ve sin recargar', async () => {
    await abrirActividad();
    fireEvent.click(await screen.findByRole('button', { name: 'Corregir' }));
    const ventana = within(screen.getByRole('dialog', { name: 'Corregir el parte' }));
    expect(ventana.getByText('50.000 buenas y 0 con defecto')).toBeTruthy();

    fireEvent.change(ventana.getByLabelText('Buenas'), { target: { value: '400' } });
    expect(queda()).toBe('La orden queda en 400 de 500 buenas y 0 con defecto, y pasa de completada a en progreso.');
    fireEvent.click(ventana.getByRole('button', { name: 'Guardar la corrección' }));
    expect(ventana.getByRole('alert').textContent).toBe('Elige el motivo del cambio.');
    fireEvent.click(ventana.getByRole('button', { name: 'Cantidad mal tecleada' }));
    fireEvent.click(ventana.getByRole('button', { name: 'Guardar la corrección' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(enviados).toEqual([{
      metodo: 'PATCH', ruta: `/api/v1/production/time-logs/${PARTE}`,
      cuerpo: { version: 1, reason: 'Cantidad mal tecleada', produced_quantity: 400 },
    }]);
    expect(seccion().textContent).toContain('400 / 500 (80%)');
    expect(seccion().textContent).toContain('En Progreso');
    expect(seccion().textContent).toContain('Buenas: 400');
  });

  it('anula con un motivo escrito; el parte se sigue viendo, anulado y sin botones', async () => {
    alCambiar = () => {
      ordenes = [orden({ status: 'in_progress', produced_quantity: 0 })];
      partes = [parte({
        voided: true, editable: false,
        changes: [{ id: 'c1', action: 'anulado', reason: 'Era de otra orden', author_name: 'Ana', created_at: local('10:15:00'), before: parte(), after: null }],
      })];
      return json(201, { order: ordenes[0] });
    };
    await abrirActividad();
    fireEvent.click(await screen.findByRole('button', { name: 'Anular' }));
    const ventana = within(screen.getByRole('dialog', { name: 'Anular el parte' }));
    expect(queda()).toContain('La orden queda en 0 de 500 buenas');
    fireEvent.click(ventana.getByRole('button', { name: 'Otro' }));
    fireEvent.change(ventana.getByLabelText('Motivo'), { target: { value: ' Era de otra orden ' } });
    fireEvent.click(ventana.getByRole('button', { name: 'Anular el parte' }));

    await waitFor(() => expect(seccion().textContent).toContain('Anulado: no cuenta'));
    expect(enviados[0]).toMatchObject({ metodo: 'POST', ruta: `/api/v1/production/time-logs/${PARTE}/void`, cuerpo: { version: 1, reason: 'Era de otra orden' } });
    expect(seccion().textContent).toContain('Anulado por Ana el 2 ene a las 10:15. Era de otra orden');
    expect(within(seccion()).queryByRole('button', { name: 'Corregir' })).toBeNull();
  });

  it('si otra persona lo ha cambiado antes, lo dice y enseña cómo ha quedado', async () => {
    await abrirActividad();
    fireEvent.click(await screen.findByRole('button', { name: 'Corregir' }));
    alCambiar = () => {
      partes = [parte({ version: 2, produced_quantity: 300 })];
      return json(409, { message: 'Otra persona ha cambiado este parte mientras lo mirabas.' });
    };
    fireEvent.change(screen.getByLabelText('Buenas'), { target: { value: '400' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cantidad mal tecleada' }));
    fireEvent.click(screen.getByRole('button', { name: 'Guardar la corrección' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(within(seccion()).getByRole('alert').textContent).toContain('Otra persona ha cambiado este parte');
    expect(seccion().textContent).toContain('Buenas: 300');
  });

  it('un rechazo por los datos deja la ventana abierta con lo escrito', async () => {
    await abrirActividad();
    fireEvent.click(await screen.findByRole('button', { name: 'Corregir' }));
    alCambiar = () => json(400, { message: 'En esta orden se cuentan piezas enteras: 2,5 no es válido.' });
    fireEvent.change(screen.getByLabelText('Buenas'), { target: { value: '2.5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cantidad mal tecleada' }));
    fireEvent.click(screen.getByRole('button', { name: 'Guardar la corrección' }));
    await waitFor(() => expect(within(screen.getByRole('dialog')).getByRole('alert').textContent).toContain('piezas enteras'));
    expect((screen.getByLabelText('Buenas') as HTMLInputElement).value).toBe('2.5');
  });

  it('en los partes simulados de la demo lo explica en vez de enseñar botones', async () => {
    partes = [parte({ editable: false })];
    await abrirActividad();
    await waitFor(() => expect(seccion().textContent).toContain('Los partes de la planta simulada no se pueden cambiar.'));
    expect(within(seccion()).queryByRole('button', { name: 'Corregir' })).toBeNull();
    expect(within(seccion()).queryByRole('button', { name: 'Anular' })).toBeNull();
  });
});

describe('cuentas y textos de la corrección', () => {
  it('no manda las horas que no se han tocado, aunque el campo no enseñe los segundos', () => {
    const form = formularioDe(parte());
    expect(form).toEqual({ buenas: '50000', defectos: '0', inicio: '2027-01-02T08:00', fin: '2027-01-02T10:00' });
    expect(cambiosDelFormulario(parte(), { ...form, fin: '2027-01-02T09:30' })).toEqual({ cambios: { end_time: local('09:30:00') } });
  });

  it('avisa de lo que no vale antes de mandarlo', () => {
    const form = formularioDe(parte());
    expect(cambiosDelFormulario(parte(), form)).toEqual({ error: 'No has cambiado nada en este parte.' });
    expect(cambiosDelFormulario(parte(), { ...form, buenas: '' })).toHaveProperty('error');
    expect(cambiosDelFormulario(parte(), { ...form, buenas: '-1' })).toHaveProperty('error');
    expect(cambiosDelFormulario(parte(), { ...form, fin: '2027-01-02T07:00' })).toEqual({ error: 'La hora de fin tiene que ser posterior a la de inicio.' });
  });

  it('en una parada solo mira las horas', () => {
    const parada = parte({ type: 'parada', produced_quantity: 0, downtime_reason: 'averia' });
    expect(cambiosDelFormulario(parada, { ...formularioDe(parada), buenas: '99' })).toEqual({ error: 'No has cambiado nada en este parte.' });
  });

  it('adelanta el mismo estado que pondrá el servidor', () => {
    const q = (o: Partial<Order>, buenas: number | null, p: Partial<ActivityBlock> = {}) =>
      comoQuedaLaOrden(orden(o), parte(p), buenas === null ? null : { buenas, defectos: 0 });
    expect(q({}, 400)).toEqual({ buenas: 400, defectos: 0, status: 'in_progress' });
    expect(q({}, 600).status).toBe('completed');
    expect(q({ produced_quantity: 300 }, 200, { produced_quantity: 300 })).toMatchObject({ buenas: 200, status: 'completed' });
    expect(q({ produced_quantity: 50, status: 'in_progress' }, 500, { produced_quantity: 50 }).status).toBe('completed');
    expect(q({ status: 'cancelled' }, 400).status).toBe('cancelled');
    expect(q({}, null, { counts_output: false })).toMatchObject({ buenas: 50_000, status: 'completed' });
    expect(q({ produced_quantity: 20 }, null).buenas).toBe(0);
  });

  it('cuenta el cambio en una frase', () => {
    const cambio = { id: 'c', action: 'corregido' as const, reason: 'Cantidad mal tecleada', author_name: 'Ana', created_at: local('10:15:00') };
    expect(textoDelCambio({ ...cambio, before: parte(), after: parte({ produced_quantity: 5000 }) }))
      .toBe('Corregido por Ana el 2 ene a las 10:15: 50.000 a 5.000 buenas. Cantidad mal tecleada');
    expect(textoDelCambio({ ...cambio, reason: 'Hora equivocada', before: parte(), after: parte({ end_time: local('09:30:00') }) }))
      .toBe('Corregido por Ana el 2 ene a las 10:15: fin de 10:00 a 09:30. Hora equivocada');
  });
});
