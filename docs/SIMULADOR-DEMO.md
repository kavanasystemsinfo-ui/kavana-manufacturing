# Simulador de la demo de Manufacturing (SnackPro)

La demo pública (tenant 100, base `kavana_mes`) se mantiene "viva" con un simulador
sin IA, determinista y que se puede relanzar las veces que haga falta.

## Una copia para cada visitante (T-232)

Quien entra con un botón de la demo trabaja en una copia temporal de la planta 100, solo para él. La original la escriben
el simulador y la cuenta propia; para cualquier otro es de solo lectura, también entrando con usuario y contraseña.

- **Qué es**: una fila en `tenants` con `demo_copy_expires_at` y un id de 1.000.000.000 en adelante, más todas sus filas con
  identificadores nuevos. Lo hacen las funciones `demo_copia_*` de la migración 050, llamadas desde
  `backend/src/auth-login/demo-copias.ts`.
- **Volver a la suya**: el navegador guarda un pase firmado por el servidor (`kavana_demo_pase`), que sobrevive a «Salir». Con
  otro papel se sigue en la misma copia. Un pase cambiado, ajeno o caducado da una copia nueva.
- **Caducidad**: 2 horas desde que se crea. Los tokens acaban con ella.
- **Borrado**: lo lanza la API cada vez que entra alguien, sin hacerle esperar. De respaldo, `scripts/borrar-copias-demo.cjs` en cada
  pasada de GitHub Actions. Solo caen las marcadas y caducadas: una restricción impide marcar la 1, la 100 o una empresa real.
- **Tope**: 20 a la vez (`MAX_COPIAS_DEMO`), contando las caducadas sin borrar. Al llegar, se entra en la original en solo lectura.
- **Dentro de la copia** rigen las reglas de siempre de la demo (`demo-readonly.middleware.ts`).
- La copia es una foto del momento en que se entra: el simulador no la hace avanzar.

Se copia todo el histórico. Recortar a 14 días ahorraba medio segundo, pero las órdenes viejas enseñarían totales sin sus partes.

Medido en local el 2027-01-02, con 9.608 partes, 326 órdenes y 1.690 controles (en Neon no está medido):

| Qué | Cuánto |
|---|---|
| Entrar por primera vez | 0,6 a 0,7 s |
| Volver con otro papel | 0,02 s |
| Espacio de una copia | 6,7 MB |
| Borrar una copia | 0,15 s |
| Base entera con 20 copias, tras varias rondas de crear y borrar | 240 MB, estable |

El tiempo y el espacio crecen con la planta original, que gana unos 1.400 partes por semana y no se recorta. Con 30.000 partes
cada copia rondará los 20 MB: entonces toca bajar el tope o recortar la original.

**Una tabla nueva con `tenant_id`** tiene que entrar en `demo_copia_tablas()`, copiada o excluida. Si falta, falla `demo-copias.db.spec.ts`.

## Calendario de planta (hora de Madrid)

- **Jornada del día D (lunes a viernes)**: de las 22:00 de D-1 a las 22:00 de D, en tres turnos:
  Noche 22:00-06:00 (pertenece al día en que termina), Mañana 06:00-14:00, Tarde 14:00-22:00.
- La semana empieza el **domingo a las 22:00** y acaba el **viernes a las 22:00**. No hay noche de viernes.
- **Sábados de refuerzo**: 1 o 2 al mes, solo mañana (06:00-14:00) y con menos puestos. Los elige una
  semilla del mes, así que son siempre los mismos para un mes dado.
- Resto del fin de semana: planta cerrada, sin datos.

La lógica vive dos veces: `frontend/src/utils/planta-calendario.ts` (pantalla) y
`scripts/planta-calendario.cjs` (simulador). `planta-calendario.spec.ts` comprueba que dan lo mismo
durante un año entero; si cambias una, cambia la otra.

## La planta: dos líneas

El modelo vive en `scripts/planta-dos-lineas.cjs`. Las velocidades, los tiempos de parada y la plantilla son
estimaciones, no datos de una fábrica real.

- **Línea 1** (EXT-01, SAZ-01, PES-01), 5.400 bolsas/h. **Línea 2** (EXT-02, SAZ-02, PES-02), 3.600 bolsas/h.
  Control (CTL-01) alterna una hora con cada una. LAB-01 está inactivo.
- En cada parte, `produced_quantity` son las bolsas buenas y `defect_quantity` las defectuosas, aparte.
- **Mezclas**: MEZ-01 prepara la masa de la línea 1 y MEZ-02 la de la línea 2. Sus buenas son lo que gasta su
  extrusora (buenas y defectuosas de esta) y su merma (0,5 a 1,8 %) va aparte, contado en bolsas equivalentes. Un ajuste corto de la extrusora lo absorbe la tolva; si la
  extrusora se avería o cambia de producto, la mezcladora también para.
- **Solo cuentan las bolsas de PES-01 y PES-02** (`workstations.counts_output`). Los demás puestos apuntan tiempo,
  paradas y su propia cantidad para el OEE, pero no suman en la orden ni en la producción diaria.
- Una orden en marcha por línea, de 20.000 a 90.000 bolsas, que cruza turnos y se cierra al llegar a su cantidad.
  La excepción son los Pellets de 500 g: 250 kg/h son 500 bolsas/h, así que sus órdenes son de 3.000 a 6.000.
- Cambio de producto: 30 minutos. Tras el producto con alérgenos (queso), 90 minutos de limpieza; va al final de la semana.
- Una parada larga en una máquina para a las que van detrás.
- 27 operarios en tres equipos de nueve que rotan de turno cada semana. Los sábados de refuerzo abre solo la línea 1.
- Las incidencias salen de las averías largas, más una o dos de calidad por semana. Como mucho hay una bloqueante abierta.
- Las envasadoras hacen un control de calidad al arrancar la orden, cada hora de marcha y a los 15 minutos si hay que
  repetir: cinco pesos, sellado, fecha y lote. Los no conformes son los que ya cuentan las incidencias de peso y de fecha.

El modelo empieza siempre el 2026-11-16 y da siempre lo mismo: solo cambia hasta dónde llega.
`frontend/src/utils/planta-dos-lineas.spec.ts` comprueba estas reglas.

## Qué hace el cron

`5 * * * *` en el VPS (UTC) lanza `simulate-manufacturing-demo.cjs` (desplegado como
`simulate-daily-manufacturing.cjs` en `/root/.hermes/profiles/kavana/scripts/manufacturing-sim/`, junto a `db.cjs`,
`planta-calendario.cjs` y `planta-dos-lineas.cjs`):

1. Retira los partes, los controles de calidad y las órdenes sin partes que las cuentas públicas crearon hace más de 24 horas.
   Desde que cada visitante tiene su copia ya no los crean: queda por lo que hubiera de antes.
2. Escribe los últimos 3 días. Cada fila tiene un identificador fijo, así que relanzarlo no duplica nada y
   repone las órdenes, partes e incidencias de la planta que un visitante haya cambiado o borrado.

En su copia, un visitante solo puede corregir o anular los partes de las cuentas públicas (`1094`, `047`, `admin`), nunca los de los
operarios simulados (T-231). La regla viene de
cuando todos compartían la planta y mover esas horas hacía fallar el cron. Lo que queda en `work_block_changes` no lo borra ninguna limpieza, pero en la demo deja de verse a las 24 horas.

## El mismo cron en GitHub Actions (T-217)

`.github/workflows/simulador-demo.yml` lanza lo mismo sin el VPS: la simulación cada hora (minuto 23) y la limpieza de
visitantes con 15 intentos entre la 01:08 y las 05:48 UTC (basta con uno; repetirla no toca los datos de la planta).
En todas las pasadas borra además las copias caducadas de los visitantes.
Está apagado hasta que se configure en el repo (Settings, Secrets and variables, Actions):

- Secretos `DEMO_PGHOST`, `DEMO_PGUSER` y `DEMO_PGPASSWORD`: los mismos valores que usa el VPS.
- Variable `SIMULADOR_ACTIVO` con valor `true`. Cualquier otro valor lo apaga.

GitHub se salta muchas pasadas (el 2026-12-25 habían salido 2 de unas 17); la siguiente rellena el hueco (hasta
3 días). En un repo público desactiva los cron tras 60 días sin actividad: se reactivan en la pestaña Actions.

## Montar la planta en una base

Con las migraciones 047 y 048 aplicadas:

```bash
export PGHOST=... PGPASSWORD=... PGDATABASE=kavana_mes
node scripts/preparar-planta-dos-lineas.cjs            # ritmos, plantilla y puestos; no borra nada
node scripts/preparar-planta-dos-lineas.cjs --calidad  # solo enciende el control de calidad en una planta ya montada; no borra nada
node scripts/preparar-planta-dos-lineas.cjs --nombres  # solo los nombres de mezcladoras y sazonadores; no borra nada
node scripts/preparar-planta-dos-lineas.cjs --mezclas  # planta ya montada: alta de los tres operarios y BORRA los partes simulados de MEZ-01 y MEZ-02 (copia antes, y --todo después)
node scripts/preparar-planta-dos-lineas.cjs --rehacer  # además BORRA las órdenes del simulador y las pendientes viejas (sacar copia antes)
node scripts/simulate-manufacturing-demo.cjs --todo    # carga desde el 2026-11-16
node scripts/simulate-manufacturing-demo.cjs           # lo que lanza el cron
```

`scripts/simulate-daily-manufacturing.cjs` (planta solar, tenant 1) es el simulador antiguo y no corre en el VPS.
Los `seed-*.cjs` son de la planta anterior: no hay que lanzarlos sobre esta.

## La pestaña "Línea en vivo"

Lee los partes reales de cada puesto con `GET /oee/live-timeline?startDate&endDate` (un turno) y el OEE
con `GET /oee/workstations`. No inventa nada: lo que no tiene parte se pinta como "sin parte registrado".
La franja llega hasta el último dato disponible; el simulador de la demo lo avanza cada hora.
