import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { OeeAdvancedTab } from './OeeAdvancedTab.js';
import { fetchOeeHourly, fetchOeeWorkstations } from '../api/analytics.js';

vi.mock('../api/analytics.js', () => ({
  fetchOeeDaily: vi.fn(),
  fetchOeeHourly: vi.fn(),
  fetchOeeWorkstations: vi.fn(),
}));

const HORA = 3_600_000;
const serie = (horas: number, oee: (i: number) => number) => {
  const enCurso = Math.floor(Date.now() / HORA) * HORA;
  return Array.from({ length: horas }, (_, i) => ({
    date: new Date(enCurso - (horas - 1 - i) * HORA).toISOString(),
    availability: 90,
    performance: 90,
    quality: 99,
    oee: oee(i),
  }));
};

describe('OeeAdvancedTab', () => {
  beforeEach(() => {
    vi.mocked(fetchOeeWorkstations).mockResolvedValue([]);
  });
  afterEach(cleanup);

  it('dibuja el objetivo del 85 % a la altura de un OEE de 0,85', async () => {
    vi.mocked(fetchOeeHourly).mockResolvedValue(serie(25, () => 85));
    render(<OeeAdvancedTab />);

    const objetivo = await screen.findByTestId('oee-objetivo');
    const y = document.querySelector('polyline[stroke="#6366f1"]')?.getAttribute('points')?.split(' ')[0].split(',')[1];

    // El eje va de 1,00 arriba a 0,00 abajo: la línea del OEE y la del objetivo coinciden.
    expect(Number(y)).toBe(15);
    expect(objetivo.style.top).toBe('15%');
    expect(objetivo.style.bottom).toBe('');
  });

  it('no enseña un porcentaje disparado cuando la primera hora casi no tiene datos', async () => {
    vi.mocked(fetchOeeHourly).mockResolvedValue(serie(25, (i) => (i === 0 ? 12.72 : 84.43)));
    render(<OeeAdvancedTab />);
    await screen.findByTestId('oee-objetivo');

    expect(screen.getByTestId('oee-variacion').textContent).toBe('OEE sin cambios2.ª mitad del periodo frente a la 1.ª');
  });

  it('no dibuja la primera hora, que llega recortada, y sí la hora en curso', async () => {
    vi.mocked(fetchOeeHourly).mockResolvedValue(serie(25, (i) => (i === 0 ? 0 : i === 24 ? 70 : 85)));
    render(<OeeAdvancedTab />);
    await screen.findByTestId('oee-objetivo');
    const puntos = document.querySelector('polyline[stroke="#6366f1"]')?.getAttribute('points')?.split(' ') ?? [];

    expect(puntos).toHaveLength(24);
    expect(puntos[0]).toBe('0.00,15.00');
    expect(puntos[23]).toBe('100.00,30.00');
  });

  it('dice que no hay base cuando faltan horas completas para comparar', async () => {
    vi.mocked(fetchOeeHourly).mockResolvedValue(serie(4, (i) => 20 + i * 20));
    render(<OeeAdvancedTab />);
    await screen.findByTestId('oee-objetivo');

    expect(screen.getByTestId('oee-variacion').textContent).toBe('Aún sin base para comparar');
  });
});
