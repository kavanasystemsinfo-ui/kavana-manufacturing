import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { callApiWithTimeout } from '../api/client.js';
import { useThemeStore } from '../store/theme-store.js';
import { SesionDemo } from './SesionDemo.js';

const COPIA = 1_000_000_005;
const token = (tenant_id: number, otros = {}, duraMs = 2 * 3_600_000) =>
  `x.${btoa(JSON.stringify({ sub: 'u', role: 'operario', tenant_id, exp: Math.floor((Date.now() + duraMs) / 1000), ...otros }))}.x`;
const pintar = (t: string) => render(<SesionDemo token={t}><p>El panel</p></SesionDemo>);

describe('SesionDemo', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.useFakeTimers({ now: new Date('2027-01-04T10:00:00') });
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it.each(['classic', 'modern'] as const)('en el diseño %s dice que es su copia y a qué hora se borra', (theme) => {
    useThemeStore.setState({ theme });
    pintar(token(COPIA));
    expect(screen.getByRole('note').textContent).toBe('Estás en tu copia de la demo: solo la ves tú y se borra sola a las 12:00.');
    expect(screen.getByText('El panel')).toBeTruthy();
  });

  it('en la original distingue a quien no le tocó copia de quien entró con contraseña', () => {
    pintar(token(100));
    expect(screen.getByRole('note').textContent).toContain('entra con uno de los botones');
    cleanup();
    localStorage.setItem('kavana_demo_llena', '1');
    pintar(token(100));
    expect(screen.getByRole('note').textContent).toContain('demasiadas visitas');
  });

  it.each([['una empresa real', token(7)], ['la cuenta propia', token(100, { owner: true })]])('no dice nada en %s', (_n, t) => {
    pintar(t);
    expect(screen.queryByRole('note')).toBeNull();
    expect(screen.getByText('El panel')).toBeTruthy();
  });

  it('al caducar con la pantalla abierta quita el panel y lleva a la entrada', () => {
    pintar(token(COPIA));
    act(() => void vi.advanceTimersByTime(2 * 3_600_000 - 20_000));
    expect(screen.getByText('El panel')).toBeTruthy();
    act(() => void vi.advanceTimersByTime(40_000));
    expect(screen.queryByText('El panel')).toBeNull();
    expect(screen.getByRole('alert').textContent).toContain('Tu copia de la demo ha caducado');
    expect(screen.getByRole('button', { name: 'Volver a la entrada' })).toBeTruthy();
  });

  it('si el servidor rechaza la sesión antes de esa hora, lo mismo', async () => {
    pintar(token(COPIA));
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 401, json: async () => ({}) }));
    await act(async () => { await callApiWithTimeout('/api/v1/orders').catch(() => undefined); });
    expect(screen.getByRole('alert')).toBeTruthy();
  });

  it('en una empresa real un 401 no cambia la pantalla', async () => {
    pintar(token(7));
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 401, json: async () => ({}) }));
    await act(async () => { await callApiWithTimeout('/api/v1/orders').catch(() => undefined); });
    expect(screen.getByText('El panel')).toBeTruthy();
  });
});
