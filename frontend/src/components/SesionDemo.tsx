import { useEffect, useState, type ReactNode } from 'react';
import { useThemeStore } from '../store/theme-store.js';
import { demoLlena } from '../utils/demo-copia.js';
import { esCopiaDemo, esPlantaDemo, SESION_RECHAZADA } from '../utils/demo-planta.js';
import { leerSesionDelToken } from '../utils/sesion-inicial.js';
import { salirSinPreguntar } from '../utils/session.js';

const REVISAR_CADA_MS = 15_000;

interface Props {
  token: string;
  children: ReactNode;
}

/**
 * Envuelve los paneles. En la demo dice dónde está el visitante y, cuando su sesión caduca
 * con la pantalla abierta, quita el panel y lo explica. Fuera de la demo no pinta nada.
 */
export function SesionDemo({ token, children }: Props) {
  const { tenantId, owner, caduca } = leerSesionDelToken(token);
  const esVisitante = esPlantaDemo(tenantId) && !owner;
  const isClassic = useThemeStore((s) => s.theme) === 'classic';
  const [terminada, setTerminada] = useState(false);

  useEffect(() => {
    if (!esVisitante) return;
    const terminar = () => setTerminada(true);
    const revisar = () => { if (Date.now() >= caduca) terminar(); };
    revisar();
    // Con la pestaña escondida o el equipo suspendido el reloj se para: se mira también al volver.
    const reloj = window.setInterval(revisar, REVISAR_CADA_MS);
    document.addEventListener('visibilitychange', revisar);
    window.addEventListener(SESION_RECHAZADA, terminar);
    return () => {
      window.clearInterval(reloj);
      document.removeEventListener('visibilitychange', revisar);
      window.removeEventListener(SESION_RECHAZADA, terminar);
    };
  }, [esVisitante, caduca]);

  if (!esVisitante) return <>{children}</>;

  const enCopia = esCopiaDemo(tenantId);
  if (terminada) {
    return (
      <main className={`flex min-h-screen items-center justify-center p-4 ${isClassic ? 'bg-gray-50 text-gray-900' : 'bg-kavana-dark text-slate-100'}`}>
        <div role="alert" className={`w-full max-w-md rounded-xl border p-6 text-center shadow-lg sm:p-8 ${isClassic ? 'border-gray-200 bg-white' : 'border-kavana-steel/40 bg-kavana-panel'}`}>
          <h1 className="text-xl font-bold">{enCopia ? 'Tu copia de la demo ha caducado' : 'Tu visita a la demo ha terminado'}</h1>
          <p className={`mt-3 text-base ${isClassic ? 'text-gray-600' : 'text-slate-300'}`}>
            {enCopia
              ? 'Cada copia dura 2 horas y después se borra con todo lo que hayas hecho en ella. Vuelve a entrar y tendrás una nueva.'
              : 'Vuelve a entrar para seguir probando.'}
          </p>
          <button
            type="button"
            autoFocus
            onClick={() => void salirSinPreguntar()}
            className="mt-6 min-h-[64px] w-full rounded-lg bg-kavana-orange px-5 text-base font-bold text-white"
          >
            Volver a la entrada
          </button>
        </div>
      </main>
    );
  }

  const hora = new Date(caduca).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
  return (
    <>
      <p
        role="note"
        aria-label="Aviso de la demo"
        className={`px-4 py-2 text-center text-sm font-medium ${isClassic ? 'bg-blue-50 text-blue-900' : 'bg-slate-800 text-slate-100'}`}
      >
        {enCopia
          ? `Estás en tu copia de la demo: solo la ves tú y se borra sola a las ${hora}.`
          : demoLlena()
            ? 'Ahora hay demasiadas visitas para darte una copia: puedes mirar la demo, pero no cambiar nada. Prueba a entrar otra vez en un rato.'
            : 'Estás en la demo original: puedes mirar, pero no cambiar nada. Para probar, sal y entra con uno de los botones de la demo.'}
      </p>
      {children}
    </>
  );
}
