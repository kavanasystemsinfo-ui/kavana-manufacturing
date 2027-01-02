/**
 * Cuentas y textos de la ventana con la que un supervisor corrige o anula un parte (T-231).
 * Quien decide es el servidor; aquí se adelanta lo que va a pasar para enseñarlo antes.
 */
import type { ActivityBlock, BlockChange, CorrectBlockData, Order } from '../api/supervisor.js';
import { formatMiles } from './parte-dudoso.js';

/** Los motivos de siempre, de un toque. El que falte se escribe. */
export const MOTIVOS_DEL_CAMBIO = ['Cantidad mal tecleada', 'Hora equivocada', 'Parte repetido'];

/** Lo que se escribe en la ventana, tal cual sale de los campos. */
export interface FormularioParte {
  buenas: string;
  defectos: string;
  inicio: string;
  fin: string;
}

const dos = (n: number) => String(n).padStart(2, '0');

/** «2027-01-02T10:15», el formato de los campos datetime-local, en la hora de la pantalla. */
export function paraCampo(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${dos(d.getMonth() + 1)}-${dos(d.getDate())}T${dos(d.getHours())}:${dos(d.getMinutes())}`;
}

export function formularioDe(parte: ActivityBlock): FormularioParte {
  return {
    buenas: String(Number(parte.produced_quantity ?? 0)),
    defectos: String(Number(parte.defect_quantity ?? 0)),
    inicio: paraCampo(parte.start_time),
    fin: paraCampo(parte.end_time),
  };
}

/**
 * Solo lo que ha cambiado. El campo va en minutos y el parte en segundos: mandar una hora
 * sin tocar la redondearía y podría pisar al parte de al lado.
 */
export function cambiosDelFormulario(parte: ActivityBlock, form: FormularioParte): { cambios: Omit<CorrectBlockData, 'version' | 'reason'> } | { error: string } {
  const antes = formularioDe(parte);
  const cambios: Omit<CorrectBlockData, 'version' | 'reason'> = {};
  if (!form.inicio || !form.fin) return { error: 'Pon la hora de inicio y la de fin.' };
  if (form.inicio !== antes.inicio) cambios.start_time = new Date(form.inicio).toISOString();
  if (form.fin !== antes.fin) cambios.end_time = new Date(form.fin).toISOString();
  if (parte.type === 'produccion') {
    for (const [texto, previo, campo] of [
      [form.buenas, antes.buenas, 'produced_quantity'],
      [form.defectos, antes.defectos, 'defect_quantity'],
    ] as const) {
      const n = Number(texto);
      if (texto.trim() === '' || !Number.isFinite(n) || n < 0) return { error: 'Pon las cantidades con números, de cero en adelante.' };
      if (n !== Number(previo)) cambios[campo] = n;
    }
  }
  if (Date.parse(cambios.end_time ?? parte.end_time) <= Date.parse(cambios.start_time ?? parte.start_time)) {
    return { error: 'La hora de fin tiene que ser posterior a la de inicio.' };
  }
  return Object.keys(cambios).length > 0 ? { cambios } : { error: 'No has cambiado nada en este parte.' };
}

/** Las mismas reglas que estadoTrasCorregir en el servidor. `nuevo` es null al anular. */
export function comoQuedaLaOrden(
  orden: Pick<Order, 'quantity' | 'produced_quantity' | 'defect_quantity' | 'status'>,
  parte: ActivityBlock,
  nuevo: { buenas: number; defectos: number } | null,
): { buenas: number; defectos: number; status: Order['status'] } {
  const antes = Number(orden.produced_quantity);
  const suma = parte.counts_output ? 1 : 0;
  const buenas = Math.max(0, antes + suma * ((nuevo?.buenas ?? 0) - Number(parte.produced_quantity ?? 0)));
  const defectos = Math.max(0, Number(orden.defect_quantity) + suma * ((nuevo?.defectos ?? 0) - Number(parte.defect_quantity ?? 0)));
  const llegaba = antes >= orden.quantity;
  const llega = buenas >= orden.quantity;
  let status = orden.status;
  if (status === 'completed' && llegaba && !llega) status = 'in_progress';
  else if ((status === 'pending' || status === 'in_progress') && !llegaba && llega) status = 'completed';
  return { buenas, defectos, status };
}

/** «2 ene» */
export function diaCorto(iso: string): string {
  return new Date(iso).toLocaleDateString('es-ES', { day: 'numeric', month: 'short' });
}

export function horaCorta(iso: string): string {
  const d = new Date(iso);
  return `${dos(d.getHours())}:${dos(d.getMinutes())}`;
}

function cambioDeHora(nombre: string, antes: string, despues: string): string | null {
  if (Date.parse(antes) === Date.parse(despues)) return null;
  const mismoDia = diaCorto(antes) === diaCorto(despues);
  const texto = (iso: string) => (mismoDia ? horaCorta(iso) : `${diaCorto(iso)} ${horaCorta(iso)}`);
  return `${nombre} de ${texto(antes)} a ${texto(despues)}`;
}

/** «Corregido por Ana el 2 ene a las 10:15: 50.000 a 5.000 buenas. Cantidad mal tecleada» */
export function textoDelCambio(cambio: BlockChange): string {
  const quien = `${cambio.action === 'anulado' ? 'Anulado' : 'Corregido'} por ${cambio.author_name} el ${diaCorto(cambio.created_at)} a las ${horaCorta(cambio.created_at)}`;
  const { before, after } = cambio;
  if (!after) return `${quien}. ${cambio.reason}`;
  const cantidad = (campo: 'produced_quantity' | 'defect_quantity', nombre: string) => {
    const [a, b] = [Number(before[campo] ?? 0), Number(after[campo] ?? 0)];
    return a === b ? null : `${formatMiles(a)} a ${formatMiles(b)} ${nombre}`;
  };
  const que = [
    cantidad('produced_quantity', 'buenas'),
    cantidad('defect_quantity', 'con defecto'),
    cambioDeHora('inicio', before.start_time, after.start_time),
    cambioDeHora('fin', before.end_time, after.end_time),
  ].filter(Boolean);
  return `${quien}: ${que.join(', ')}. ${cambio.reason}`;
}
