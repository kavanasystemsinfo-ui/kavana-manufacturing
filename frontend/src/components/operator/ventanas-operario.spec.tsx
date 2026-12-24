import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { HelpModal } from '../HelpModal.js';
import { FailedEventsModal } from './FailedEventsModal.js';
import { IncidenciaModal } from './IncidenciaModal.js';
import { PauseModal } from './PauseModal.js';

vi.mock('../../api/incidencias.js', () => ({
  createUploadSession: vi.fn(() => new Promise(() => {})),
  getUploadSession: vi.fn(),
}));

vi.mock('../../db/local-db.js', () => ({
  localDb: {
    offlineChecks: { toArray: () => Promise.resolve([]) },
    failedBlocks: { toArray: () => Promise.resolve([]) },
  },
}));

vi.mock('../../store/hmi-store.js', () => ({ reintentarFallidos: vi.fn() }));

/**
 * styles.css oscurece los textos claros de todo lo que cuelga de
 * `.min-h-screen.text-slate-900` (diseño Clásico). Una ventana de fondo oscuro
 * dentro de ese panel sale con texto oscuro sobre oscuro: tiene que pintarse fuera.
 */
const enClasico = (ventana: React.ReactNode) =>
  render(<div className="min-h-screen text-slate-900">{ventana}</div>);

const fueraDelPanel = (texto: string) =>
  screen.getByRole('heading', { name: texto, level: 2 }).closest('.min-h-screen') === null;

describe('ventanas del operario en el diseño Clásico', () => {
  afterEach(cleanup);

  it('Pausar producción', async () => {
    const onConfirm = vi.fn().mockResolvedValue(undefined);
    enClasico(<PauseModal isOpen onClose={() => {}} onConfirm={onConfirm} />);

    expect(fueraDelPanel('Pausar producción')).toBe(true);
    expect(screen.getByRole('dialog', { name: 'Pausar producción' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Otro motivo…' }));
    fireEvent.change(screen.getByPlaceholderText('Escribe el motivo'), { target: { value: 'Falta film' } });
    fireEvent.click(screen.getByRole('button', { name: 'Parar' }));
    await vi.waitFor(() => expect(onConfirm).toHaveBeenCalledWith('Falta film'));
  });

  it('Reportar Incidencia', () => {
    enClasico(<IncidenciaModal isOpen onClose={() => {}} operatorId={null} workstationId={null} orderId={null} isClassic />);
    expect(fueraDelPanel('Reportar Incidencia')).toBe(true);
  });

  it('Eventos Fallidos', () => {
    enClasico(<FailedEventsModal isOpen onClose={() => {}} onClearAll={() => {}} />);
    expect(fueraDelPanel('Eventos Fallidos')).toBe(true);
  });

  it('Ayuda', () => {
    enClasico(<HelpModal title="Ayuda del operario" sections={[]} theme="classic" />);
    fireEvent.click(screen.getByRole('button', { name: 'Ayuda' }));
    expect(fueraDelPanel('Ayuda del operario')).toBe(true);
  });
});
