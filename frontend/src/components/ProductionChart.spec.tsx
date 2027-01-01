// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { ProductionChart } from './ProductionChart.js';
import { fetchProductionDaily } from '../api/analytics.js';
import { ultimasJornadas } from '../utils/planta-calendario.js';

vi.mock('../api/analytics.js', () => ({ fetchProductionDaily: vi.fn() }));

const ayer = () => ultimasJornadas(2)[0];

describe('producción diaria: buenas y defectuosas van aparte (T-230)', () => {
  afterEach(cleanup);

  it('apila los defectos encima de las buenas y lo dice al pasar el ratón', async () => {
    vi.mocked(fetchProductionDaily).mockResolvedValue([{ date: ayer(), produced: 80, defects: 20, target: 90 }]);
    render(<ProductionChart />);

    const dia = await screen.findByTitle(`${ayer()}: 80 buenas, 20 defectuosas (objetivo 90)`);
    // La escala es 100 (las 100 fabricadas): las buenas llegan al 80 y los defectos suman 20 encima.
    const buenas = dia.querySelector<HTMLElement>('[data-testid="barra-buenas"]');
    const defectos = dia.querySelector<HTMLElement>('[data-testid="barra-defectos"]');
    expect(buenas?.style.height).toBe('80%');
    expect(defectos?.style.height).toBe('20%');
    expect(buenas?.contains(defectos ?? null)).toBe(false);
  });

  it('un día solo de defectos se enseña, no sale como «sin producción»', async () => {
    vi.mocked(fetchProductionDaily).mockResolvedValue([{ date: ayer(), produced: 0, defects: 20, target: 0 }]);
    render(<ProductionChart />);

    expect(await screen.findByTitle(`${ayer()}: 0 buenas, 20 defectuosas (objetivo 0)`)).toBeDefined();
  });
});
