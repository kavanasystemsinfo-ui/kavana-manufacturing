interface TourButtonProps {
  onClick: () => void;
  /** Más bajo, para la pantalla de trabajo del operario, donde el sitio es para registrar. */
  compacto?: boolean;
}

/**
 * Botón del tour guiado de la pestaña abierta. Blanco con borde azul grueso y
 * una brújula, para que destaque sobre la cabecera oscura de los dos diseños.
 */
export function TourButton({ onClick, compacto = false }: TourButtonProps) {
  return (
    <button
      type="button"
      data-tour-step="header-tour"
      onClick={onClick}
      title="Tour guiado de esta pestaña"
      className={`inline-flex items-center border-blue-500 bg-white font-extrabold text-blue-700 shadow-lg transition hover:bg-blue-50 active:scale-95 ${compacto ? 'min-h-[48px] gap-2 rounded-xl border-2 px-4 text-base' : 'min-h-[64px] gap-3 rounded-2xl border-4 px-6 py-3 text-lg'}`}
    >
      <svg
        className="h-7 w-7 shrink-0"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <circle cx="12" cy="12" r="9" />
        <path d="M15.5 8.5l-2 5-5 2 2-5 5-2z" fill="currentColor" />
      </svg>
      Tour guiado
    </button>
  );
}
