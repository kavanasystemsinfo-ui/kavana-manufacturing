import { useEffect, useState } from 'react';
import { localDb, type FailedOfflineWorkBlock, type OfflineQualityCheck } from '../../db/local-db.js';
import { reintentarFallidos } from '../../store/hmi-store.js';
import { Modal } from '../ui/Modal.js';

interface FailedEventsModalProps {
  isOpen: boolean;
  onClose: () => void;
  onClearAll: () => void;
}

const typeLabel: Record<string, string> = {
  produccion: '▶ Producción',
  parada: '⏸ Parada',
};

export function FailedEventsModal({ isOpen, onClose, onClearAll }: FailedEventsModalProps) {
  const [failedBlocks, setFailedBlocks] = useState<FailedOfflineWorkBlock[]>([]);

  const [failedChecks, setFailedChecks] = useState<OfflineQualityCheck[]>([]);
  const total = failedBlocks.length + failedChecks.length;

  useEffect(() => {
    if (isOpen) {
      localDb.offlineChecks.toArray().then((todos) => setFailedChecks(todos.filter((c) => c.error)));
      localDb.failedBlocks.toArray().then(setFailedBlocks);
    }
  }, [isOpen]);

  const quitar = (id: string) => {
    setFailedBlocks((prev) => prev.filter((block) => block.id !== id));
    setFailedChecks((prev) => prev.filter((c) => c.id !== id));
  };

  const handleClearAll = async () => {
    await localDb.failedBlocks.clear();
    await localDb.offlineChecks.bulkDelete(failedChecks.map((c) => c.id));
    setFailedBlocks([]);
    setFailedChecks([]);
    onClearAll();
    onClose();
  };

  const handleDeleteOne = async (id: string) => {
    await localDb.failedBlocks.delete(id);
    await localDb.offlineChecks.delete(id);
    quitar(id);
    onClearAll();
  };

  const handleRetryOne = async (id: string) => {
    await reintentarFallidos([id]);
    quitar(id);
    onClearAll();
  };

  const handleRetryAll = async () => {
    await reintentarFallidos();
    setFailedBlocks([]);
    setFailedChecks([]);
    onClearAll();
  };

  const emptyState = (
    <div className="flex flex-col items-center justify-center py-16 text-center">
      <p className="text-6xl">✅</p>
      <p className="mt-4 text-xl font-bold text-slate-300">Sin fallos pendientes</p>
      <p className="mt-2 text-sm text-slate-400">Todos los eventos se han sincronizado correctamente.</p>
    </div>
  );

  const listContent = (
    <div className="space-y-4">
      {failedChecks.map((c) => (
        <div key={c.id} className="rounded-2xl border border-rose-500/20 bg-kavana-surface p-5">
          <p className="font-bold text-slate-200">Control de calidad · {new Date(c.checked_at).toLocaleString('es-ES')}</p>
          <p className="mt-3 rounded-xl bg-rose-500/10 px-4 py-3 text-sm text-rose-300">{c.error}</p>
          <div className="mt-3 flex gap-2">
            <button type="button" onClick={() => void handleRetryOne(c.id)} className="rounded-xl bg-kavana-orange px-3 py-2 text-sm font-bold text-white hover:bg-kavana-orange-light">Reintentar</button>
            <button type="button" onClick={() => void handleDeleteOne(c.id)} className="rounded-xl bg-kavana-dark px-3 py-2 text-sm font-bold text-slate-300 ring-1 ring-kavana-steel/30 hover:text-rose-300">Eliminar</button>
          </div>
        </div>
      ))}
      {failedBlocks.map((block) => (
        <div
          key={block.id}
          className="rounded-2xl border border-rose-500/20 bg-kavana-surface p-5 transition hover:border-rose-500/40"
        >
          <div className="flex items-start justify-between gap-4">
            <div className="flex-1 min-w-0">
              <div className="flex flex-wrap items-center gap-3">
                <span className="rounded-lg bg-kavana-dark px-3 py-1 text-sm font-bold text-slate-200">
                  {typeLabel[block.type] ?? block.type}
                </span>
                <span className="text-xs text-slate-400">
                  {new Date(block.start_time).toLocaleString('es-ES')} — {new Date(block.end_time).toLocaleTimeString('es-ES')}
                </span>
              </div>
              <p className="mt-3 rounded-xl bg-rose-500/10 px-4 py-3 font-mono text-sm text-rose-300 break-all">
                ❌ {block.error || 'Error desconocido'}
              </p>
              <div className="mt-3 flex flex-wrap gap-x-6 gap-y-1 text-xs text-slate-400">
                <span>Orden: <code className="text-slate-300">{block.order_id.slice(0, 8)}...</code></span>
                <span>Estación: <code className="text-slate-300">{block.workstation_id.slice(0, 8)}...</code></span>
                <span>Operario: <code className="text-slate-300">{block.operator_id.slice(0, 8)}...</code></span>
              </div>
            </div>
            <div className="flex shrink-0 gap-2">
              <button
                type="button"
                onClick={() => void handleRetryOne(block.id)}
                className="rounded-xl bg-kavana-orange px-3 py-2 text-sm font-bold text-white transition hover:bg-kavana-orange-light"
                title="Reintentar este evento"
              >
                🔁 Reintentar
              </button>
              <button
                type="button"
                onClick={() => void handleDeleteOne(block.id)}
                className="rounded-xl bg-kavana-dark px-3 py-2 text-sm font-bold text-slate-400 ring-1 ring-kavana-steel/30 transition hover:bg-rose-500/20 hover:text-rose-300"
                title="Eliminar este evento"
              >
                🗑
              </button>
            </div>
          </div>
        </div>
      ))}
    </div>
  );

  const footer = (
    <div className="flex gap-4">
      <button
        type="button"
        onClick={onClose}
        className="flex-1 rounded-2xl bg-kavana-surface py-5 text-xl font-bold uppercase text-white ring-1 ring-kavana-steel/50 transition hover:bg-slate-700 min-h-[64px]"
      >
        Cerrar
      </button>
      {total > 0 && (
        <>
          <button
            type="button"
            onClick={() => void handleRetryAll()}
            className="flex-1 rounded-2xl bg-kavana-orange py-5 text-xl font-black uppercase text-white shadow-lg transition hover:bg-kavana-orange-light min-h-[64px]"
          >
            🔁 Reintentar todos
          </button>
          <button
            type="button"
            onClick={() => void handleClearAll()}
            className="flex-1 rounded-2xl bg-rose-600 py-5 text-xl font-black uppercase text-white shadow-lg transition hover:bg-rose-500 min-h-[64px]"
          >
            Limpiar Todos
          </button>
        </>
      )}
    </div>
  );

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Eventos Fallidos"
      maxWidthClass="max-w-3xl"
      footer={footer}
    >
      {total === 0 ? emptyState : listContent}
    </Modal>
  );
}