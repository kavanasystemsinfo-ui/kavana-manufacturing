// Modelo de la planta de snacks de la demo: dos líneas que trabajan de verdad como
// líneas (T-202). No toca la base de datos: dado un instante devuelve las órdenes, los
// partes y las incidencias que la planta tendría hasta ese momento.
//
//   Línea 1: EXT-01, SAZ-01, PES-01      Línea 2: EXT-02, SAZ-02, PES-02
//   MEZ-01 prepara la masa de la línea 1 y MEZ-02 la de la línea 2. CTL-01 es común.
//   Solo cuentan las bolsas de PES-xx.
//
// Simula minuto a minuto desde EPOCA, siempre igual: el resultado de un minuto no
// depende de cuándo se ejecute, solo de dónde se corta. Por eso el simulador puede
// lanzarse cada hora y reescribir lo mismo.
//
// Velocidades, tiempos y plantilla son estimaciones, no datos de una fábrica real.
'use strict';
const crypto = require('node:crypto');
const cal = require('./planta-calendario.cjs');

const EPOCA = '2026-11-16'; // primera jornada simulada (lunes)
const MIN = 60000;

// velocidad: bolsas/h de la línea. lote: cantidad de las órdenes. gramos: peso neto de la bolsa.
const LINEAS = [
  {
    clave: 'L1', mezcladora: 'MEZ-01', puestos: ['EXT-01', 'SAZ-01', 'PES-01'], cola: 4,
    modelos: [
      { nombre: 'Curls Maíz Salado 40g', gramos: 40, velocidad: 5400, lote: [40000, 90000] },
      { nombre: 'Palitos Arroz Integral 35g', gramos: 35, velocidad: 5400, lote: [30000, 70000] },
      { nombre: 'Aros Maíz BBQ 45g', gramos: 45, velocidad: 5100, lote: [40000, 80000] },
      { nombre: 'Curls Maíz BBQ 40g', gramos: 40, velocidad: 5400, lote: [40000, 90000] },
      { nombre: 'Extruditos Trigo Queso 40g', gramos: 40, velocidad: 5400, lote: [40000, 60000], alergenos: true },
    ],
  },
  {
    clave: 'L2', mezcladora: 'MEZ-02', puestos: ['EXT-02', 'SAZ-02', 'PES-02'], cola: 5,
    modelos: [
      { nombre: 'Triturados Maíz Natural 50g', gramos: 50, velocidad: 3600, lote: [30000, 60000] },
      { nombre: 'Triturados Maíz Chile Limón 50g', gramos: 50, velocidad: 3600, lote: [20000, 50000] },
      { nombre: 'Sticks Patata Fina 35g', gramos: 35, velocidad: 3600, lote: [25000, 60000] },
      { nombre: 'Snacks Mix Dulce Salado 60g (bolsa)', gramos: 60, velocidad: 3000, lote: [20000, 40000] },
      // Bolsa de medio kilo: 250 kg/h son 500 bolsas/h, y por eso los pedidos son cortos.
      { nombre: 'Pellets Maíz Natural 500g (bulk)', gramos: 500, velocidad: 500, lote: [3000, 6000] },
    ],
  },
];

// Tres equipos de nueve que rotan cada semana. Posición en el equipo:
// MEZ-01, EXT-01, EXT-02, SAZ-01, SAZ-02, PES-01, PES-02, control, MEZ-02.
const EQUIPOS = [
  ['op12', 'op04', 'op13', 'op06', 'op14', 'op08', 'op15', 'op10', 'op28'],
  ['op16', 'op05', 'op17', 'op07', 'op18', 'op09', 'op19', 'op11', 'op29'],
  ['op20', 'op21', 'op22', 'op23', 'op24', 'op25', 'op26', 'op27', 'op30'],
];
const POSICION = { 'MEZ-01': 0, 'MEZ-02': 8, 'EXT-01': 1, 'EXT-02': 2, 'SAZ-01': 3, 'SAZ-02': 4, 'PES-01': 5, 'PES-02': 6, 'CTL-01': 7 };
const TURNOS = ['noche', 'manana', 'tarde'];

// Paradas propias de cada máquina: cada cuántas horas de marcha y cuánto duran (min).
const PARADAS = {
  EXT: [['averia_menor', 100, 30, 80], ['ajuste_linea', 16, 8, 18]],
  SAZ: [['averia_menor', 220, 25, 60], ['limpieza', 24, 8, 18]],
  PES: [['averia_menor', 130, 25, 60], ['ajuste_linea', 11, 6, 16], ['falta_material', 30, 6, 14]],
};

const MANTENIMIENTO = {
  EXT: [
    ['Sube la presión en la boquilla de la extrusora', 'La presión pasa de 120 bar y la línea se para por seguridad. Se desmonta y limpia la boquilla.'],
    ['Fuga de vapor en la camisa del cañón', 'Se ve vapor por la junta de la zona 3. Hay que cambiar la junta.'],
    ['Ruido en la reductora del tornillo', 'Golpeteo al arrancar en frío. Se revisa el nivel de aceite y el acoplamiento.'],
    ['Cuchilla de corte mellada', 'Las piezas salen con rebaba. Se cambia la cuchilla.'],
  ],
  SAZ: [
    ['El tambor patina al arrancar', 'La correa resbala con el tambor lleno. Se tensa y se deja en observación.'],
    ['Boquilla de aceite obstruida', 'El aceite cae solo por un lado y el sazonado no agarra. Se limpia la boquilla.'],
    ['El dosificador de sazonador da tirones', 'La dosis no es constante. Se desmonta el sinfín.'],
  ],
  PES: [
    ['La mordaza no sella bien la bolsa', 'Salen bolsas abiertas por arriba. Se limpia el teflón y se ajusta la temperatura.'],
    ['Una cabeza de la pesadora no descarga', 'La cabeza 7 se queda abierta. Se anula y se avisa a mantenimiento.'],
    ['El film se descentra en el formador', 'El dibujo de la bolsa sale movido. Se alinea la bobina.'],
  ],
};
const CALIDAD = [
  ['Rechazos seguidos en el detector de metales', 'Cinco bolsas apartadas en diez minutos. Se pasan las piezas patrón y se revisa el lote.'],
  ['Bolsas con poco peso en el control', 'La media baja 2 g del nominal. Se ajusta la pesadora y se separa el palé.'],
  ['Fecha de caducidad mal impresa', 'El marcador deja el día a medias. Se limpia el cabezal y se revisa lo impreso.'],
  ['Producto tostado de más', 'Color más oscuro que la muestra. Se baja la temperatura de la última zona.'],
];
const SEGURIDAD = [
  ['Suelo resbaladizo junto al tambor sazonador', 'Hay aceite en el paso. Se señaliza y se limpia.', 'SAZ-01'],
  ['Resguardo de la cinta sin cerrar', 'Falta un tornillo en el resguardo de la salida.', 'PES-02'],
  ['Palé mal apilado cerca de la salida de emergencia', 'Se retira y se recuerda la zona libre.', 'CTL-01'],
];

/** Número entre 0 y 1 que depende solo de la clave. */
function azar(...clave) {
  return crypto.createHash('sha1').update(clave.join('|')).digest().readUInt32BE(0) / 4294967296;
}
const rango = (min, max, r) => min + (max - min) * r;

/** UUID fijo para cada cosa simulada: la misma orden o el mismo parte siempre es la misma fila. */
function idDe(...clave) {
  const h = crypto.createHash('sha1').update(['planta-dos-lineas', ...clave].join('|')).digest();
  h[6] = (h[6] & 0x0f) | 0x50;
  h[8] = (h[8] & 0x3f) | 0x80;
  const x = h.toString('hex');
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20, 32)}`;
}

function generador(semilla) {
  let a = Math.floor(azar(semilla) * 4294967296) | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const diaDeSemana = (iso) => new Date(`${iso}T00:00:00Z`).getUTCDay();
const semanaDe = (iso) => Math.floor((Date.parse(`${iso}T00:00:00Z`) / 86400000 + 3) / 7);

function operarioDe(puesto, turno) {
  const equipo = EQUIPOS[(TURNOS.indexOf(turno.clave) + semanaDe(turno.jornada)) % EQUIPOS.length];
  return equipo[POSICION[puesto]];
}

/** Un día malo al mes: avería larga en una extrusora y ritmo bajo en su línea. */
function diaMalo(jornada, linea) {
  const mes = jornada.slice(0, 7);
  const dia = 6 + Math.floor(azar('dia-malo', mes) * 18);
  let iso = `${mes}-${String(dia).padStart(2, '0')}`;
  while ([0, 6].includes(diaDeSemana(iso))) iso = cal.sumarDias(iso, 1);
  return jornada === iso && linea.clave === (azar('linea-mala', mes) < 0.5 ? 'L1' : 'L2');
}

/** Cuándo la metió la oficina: la última mañana laborable antes de `instante`. */
function altaEnOficina(instante, clave) {
  let iso = cal.isoDeInstante(instante);
  for (;;) {
    const [y, m, d] = iso.split('-').map(Number);
    const alta = new Date(cal.instanteMadrid(y, m, d, 8, 0).getTime() + Math.floor(azar('alta', clave) * 300) * MIN);
    if (![0, 6].includes(diaDeSemana(iso)) && alta < instante) return alta;
    iso = cal.sumarDias(iso, -1);
  }
}

function simularLinea(linea, ahora) {
  const rnd = generador(`linea-${linea.clave}`);
  const ordenes = [];
  const partes = [];
  const paradasLargas = [];
  const normales = linea.modelos.filter((m) => !m.alergenos);
  const conAlergenos = linea.modelos.find((m) => m.alergenos);
  let giro = 0;
  let semanaConAlergenos = null;
  let orden = null;
  let cambio = 0; // minutos que quedan de cambio de producto
  let motivoCambio = 'cambio_formato';
  const paro = Object.fromEntries(linea.puestos.map((p) => [p, { quedan: 0, motivo: null }]));
  let enCamino = []; // paradas que llegarán aguas abajo
  const abierto = {}; // parte abierto de cada puesto
  let futuras = 0;

  function nuevaOrden(t, jornada) {
    const previa = orden;
    const semana = semanaDe(jornada);
    let modelo;
    // El que lleva trigo y leche, al final de la semana: después hay limpieza a fondo.
    if (conAlergenos && semanaConAlergenos !== semana && [4, 5].includes(diaDeSemana(jornada))) {
      modelo = conAlergenos;
      semanaConAlergenos = semana;
    } else {
      modelo = normales[giro % normales.length];
      giro += 1;
    }
    const cantidad = Math.round(rango(modelo.lote[0], modelo.lote[1], rnd()) / 500) * 500;
    orden = { n: ordenes.length + 1, modelo, cantidad, inicio: t, fin: null, hecho: 0, defectos: 0, linea };
    ordenes.push(orden);
    if (previa) {
      cambio = previa.modelo.alergenos ? 90 : 30;
      motivoCambio = previa.modelo.alergenos ? 'limpieza' : 'cambio_formato';
    }
  }

  function cerrarParte(puesto, fin) {
    const p = abierto[puesto];
    delete abierto[puesto];
    if (!p || fin <= p.inicio) return;
    const producido = p.tipo === 'produccion' ? Math.floor(p.hecho) : 0;
    const defectos = Math.round(producido * rango(0.007, 0.022, azar('defectos', puesto, p.inicio)));
    if (puesto === linea.puestos[2] && p.tipo === 'produccion') p.orden.defectos += defectos;
    partes.push({ ...p, puesto, fin, producido, defectos });
  }

  for (let jornada = EPOCA; ; jornada = cal.sumarDias(jornada, 1)) {
    // Los sábados de refuerzo solo abre la línea 1.
    const turnos = linea.clave === 'L2' && diaDeSemana(jornada) === 6 ? [] : cal.turnosDeJornada(jornada);
    const malo = diaMalo(jornada, linea);
    for (const turno of turnos) {
      const ritmo = {};
      const comun = rango(0.83, 0.95, azar('ritmo', linea.clave, turno.jornada, turno.clave)) * (malo ? 0.86 : 1);
      for (const p of linea.puestos) ritmo[p] = comun * rango(0.985, 1.015, azar('ritmo-puesto', p, turno.jornada, turno.clave));
      ritmo[linea.puestos[2]] = comun;

      for (let t = turno.inicio.getTime(), m = 0; t < turno.fin.getTime(); t += MIN, m++) {
        if (t >= ahora && Object.keys(abierto).length > 0) for (const p of linea.puestos) cerrarParte(p, ahora);
        if (!orden || orden.fin !== null) {
          if (t >= ahora) futuras += 1;
          if (futuras > linea.cola + 1) return { ordenes, partes, paradasLargas };
          nuevaOrden(t, jornada);
        }

        // Paradas programadas: preventivo del miércoles y la avería del día malo.
        const extrusora = linea.puestos[0];
        const toca = semanaDe(jornada) % 2 === (linea.clave === 'L1' ? 0 : 1);
        let forzada = null;
        if (turno.clave === 'manana' && m === 60 && diaDeSemana(jornada) === 3 && toca) forzada = ['mantenimiento_menor', 45];
        if (turno.clave === 'manana' && m === 150 && malo) forzada = ['averia_menor', 150];

        const llegan = enCamino.filter((x) => x.t <= t);
        enCamino = enCamino.filter((x) => x.t > t);
        for (const x of llegan) {
          if (paro[x.puesto].quedan < x.minutos) paro[x.puesto] = { quedan: x.minutos, motivo: 'falta_material' };
        }

        linea.puestos.forEach((puesto, i) => {
          if (cambio > 0 || paro[puesto].quedan > 0) return;
          let inicia = i === 0 ? forzada : null;
          if (!inicia) {
            for (const [motivo, cadaHoras, min, max] of PARADAS[puesto.slice(0, 3)]) {
              if (rnd() < 1 / (cadaHoras * 60)) { inicia = [motivo, Math.round(rango(min, max, rnd()))]; break; }
            }
          }
          if (!inicia) return;
          const [motivo, minutos] = inicia;
          paro[puesto] = { quedan: minutos, motivo };
          if (motivo === 'averia_menor' && t < ahora) {
            paradasLargas.push({ puesto, inicio: t, fin: t + minutos * MIN, orden, operario: operarioDe(puesto, turno) });
          }
          // Lo que va detrás aguanta unos minutos con lo que hay en la cinta y luego se para.
          if (minutos > 12) for (const p of linea.puestos.slice(i + 1)) enCamino.push({ t: t + 6 * MIN, puesto: p, minutos: minutos - 6 });
        });

        for (const puesto of linea.puestos) {
          const parado = cambio > 0 ? motivoCambio : paro[puesto].quedan > 0 ? paro[puesto].motivo : null;
          const a = abierto[puesto];
          if (t < ahora) {
            const distinto = !a || a.motivo !== parado || a.orden !== orden || a.turno !== turno.clave || (m % 60 === 0 && !parado);
            if (distinto) {
              cerrarParte(puesto, t);
              abierto[puesto] = {
                inicio: t, orden, motivo: parado, tipo: parado ? 'parada' : 'produccion', turno: turno.clave,
                operario: operarioDe(puesto, turno), hecho: 0,
              };
            }
          }
          if (parado) continue;
          let bolsas = (orden.modelo.velocidad / 60) * ritmo[puesto];
          if (puesto === linea.puestos[2]) {
            bolsas = Math.min(bolsas, orden.cantidad - orden.hecho);
            orden.hecho += bolsas;
            if (t < ahora) orden.hechoHastaAhora = orden.hecho;
          }
          if (abierto[puesto]) abierto[puesto].hecho += bolsas;
        }

        if (cambio > 0) cambio -= 1;
        for (const p of linea.puestos) if (paro[p].quedan > 0) paro[p].quedan -= 1;
        if (orden.cantidad - orden.hecho < 0.001) {
          orden.fin = t + MIN;
          for (const p of linea.puestos) cerrarParte(p, Math.min(orden.fin, ahora));
        }
      }
      for (const p of linea.puestos) cerrarParte(p, Math.min(turno.fin.getTime(), ahora));
    }
  }
}

/**
 * La mezcladora prepara la masa que gasta su extrusora (todo lo que fabrica, bueno o no): esas son
 * sus buenas, y lo que ella misma tira va aparte, como en cualquier parte. Un ajuste corto lo
 * absorbe la tolva; en las demás paradas de la extrusora la mezcladora también para.
 */
function partesDeMezcla(linea, partesDeLinea) {
  const puesto = linea.mezcladora;
  const partes = [];
  let actual = null;
  for (const p of partesDeLinea.filter((x) => x.puesto === linea.puestos[0]).sort((a, b) => a.inicio - b.inicio)) {
    const tolva = p.motivo === 'ajuste_linea';
    const sigue = actual && actual.tipo === 'produccion' && (p.tipo === 'produccion' || tolva)
      && actual.orden === p.orden && actual.turno === p.turno && actual.fin === p.inicio && p.inicio % 3600000 !== 0;
    if (sigue) {
      actual.fin = p.fin;
      actual.producido += p.producido + p.defectos;
      continue;
    }
    const tipo = tolva ? 'produccion' : p.tipo;
    const averia = p.motivo === 'averia_menor' || p.motivo === 'mantenimiento_menor';
    actual = {
      puesto, orden: p.orden, turno: p.turno, tipo, inicio: p.inicio, fin: p.fin, producido: p.producido + p.defectos, defectos: 0,
      motivo: tipo === 'produccion' ? null : averia ? 'linea_parada' : p.motivo,
      operario: EQUIPOS.find((e) => e.includes(p.operario))[POSICION[puesto]],
    };
    partes.push(actual);
  }
  for (const p of partes) {
    p.defectos = Math.round(p.producido * rango(0.005, 0.018, azar('mezcla-def', puesto, p.inicio)));
  }
  return partes;
}

/** El control trabaja para las dos líneas, una hora con cada una. */
function puestosComunes(ordenesPorLinea, ahora) {
  const partes = [];
  const activa = (clave, t) => ordenesPorLinea[clave].find((o) => o.inicio <= t && (o.fin === null || t < o.fin));
  for (let jornada = EPOCA; ; jornada = cal.sumarDias(jornada, 1)) {
    const [y, m, d] = cal.sumarDias(jornada, -1).split('-').map(Number);
    if (cal.instanteMadrid(y, m, d, 22, 0).getTime() >= ahora) return partes;
    const sabado = diaDeSemana(jornada) === 6;
    for (const turno of cal.turnosDeJornada(jornada)) {
      const ini = turno.inicio.getTime();
      const tramos = [
        ...Array.from({ length: 8 }, (_, h) => ['CTL-01', h % 2 ? 'L2' : 'L1', h * 60, h * 60 + 60]),
      ];
      for (const [puesto, linea, desde, hasta] of tramos) {
        const inicio = ini + desde * MIN;
        if (inicio >= ahora) continue;
        const orden = activa(sabado ? 'L1' : linea, inicio);
        if (!orden) continue;
        const base = { puesto, orden, operario: operarioDe(puesto, turno) };
        const limpieza = azar('comun', puesto, inicio) < 0.3 ? Math.round(rango(6, 14, azar('comun-min', puesto, inicio))) : 0;
        const corte = Math.min(inicio + limpieza * MIN, ahora);
        const fin = Math.min(ini + hasta * MIN, ahora);
        if (corte > inicio) partes.push({ ...base, tipo: 'parada', motivo: 'limpieza', inicio, fin: corte, producido: 0, defectos: 0 });
        if (fin > corte) {
          const ritmo = rango(0.82, 0.94, azar('comun-ritmo', puesto, inicio));
          const producido = Math.floor((orden.modelo.velocidad * ritmo * (fin - corte)) / 3600000);
          const defectos = Math.round(producido * rango(0.005, 0.018, azar('comun-def', puesto, inicio)));
          partes.push({ ...base, tipo: 'produccion', motivo: null, inicio: corte, fin, producido, defectos });
        }
      }
    }
  }
}

function crearIncidencias(paradasLargas, partes, ahora) {
  const lista = [];
  let anterior = null;
  for (const p of [...paradasLargas].sort((a, b) => a.inicio - b.inicio)) {
    const minutos = (p.fin - p.inicio) / MIN;
    if (minutos < 40) continue;
    const textos = MANTENIMIENTO[p.puesto.slice(0, 3)];
    let i = Math.floor(azar('texto', p.puesto, p.inicio) * textos.length);
    if (anterior === textos[i][0]) i = (i + 1) % textos.length;
    anterior = textos[i][0];
    const creada = p.inicio + 4 * MIN;
    // La mitad queda con arreglo provisional hasta que llega el recambio.
    const provisional = azar('recambio', p.inicio) < 0.5;
    lista.push({
      tipo: 'mantenimiento', titulo: textos[i][0], descripcion: textos[i][1], puesto: p.puesto, orden: p.orden, operario: p.operario,
      creada, atendida: creada + Math.round(rango(8, 25, azar('atiende', p.inicio))) * MIN,
      resuelta: p.fin + (provisional ? Math.round(rango(20, 70, azar('llega', p.inicio))) * 60 * MIN : 5 * MIN),
    });
  }
  // De calidad, una o dos por semana; de seguridad, una cada dos semanas. Las avisa quien está en el puesto.
  const semanas = new Map();
  for (const p of partes) {
    if (p.puesto !== 'CTL-01' && !p.puesto.startsWith('PES') && !p.puesto.startsWith('SAZ')) continue;
    const s = semanaDe(cal.isoDeInstante(new Date(p.inicio + 2 * 3600000)));
    if (!semanas.has(s)) semanas.set(s, []);
    semanas.get(s).push(p);
  }
  for (const [s] of semanas) {
    // El momento se elige sobre la semana entera, no sobre lo que haya hasta ahora.
    const lunes = (s * 7 - 3) * 86400000;
    const elegir = (clave, puesto) => {
      const t = lunes + Math.floor(azar(clave, s) * 6000) * MIN;
      const parte = semanas.get(s).find((p) => p.puesto === puesto && p.inicio <= t && t < p.fin);
      return parte && { t, parte };
    };
    for (let k = 0; k < (azar('cuantas', s) < 0.5 ? 1 : 2); k++) {
      const e = elegir(`calidad-${k}`, 'CTL-01');
      const texto = CALIDAD[(s + k * 2) % CALIDAD.length];
      if (e) lista.push({
        tipo: 'calidad', titulo: texto[0], descripcion: texto[1], puesto: 'CTL-01', orden: e.parte.orden, operario: e.parte.operario,
        creada: e.t, atendida: e.t + Math.round(rango(30, 150, azar('cal-at', s, k))) * MIN, resuelta: e.t + Math.round(rango(5, 48, azar('cal-res', s, k)) * 60) * MIN,
      });
    }
    if (s % 2 === 0) {
      const texto = SEGURIDAD[(s / 2) % SEGURIDAD.length];
      const e = elegir('seguridad', texto[2]);
      if (e) lista.push({
        tipo: 'seguridad', titulo: texto[0], descripcion: texto[1], puesto: texto[2], orden: null, operario: e.parte.operario,
        creada: e.t, atendida: e.t + Math.round(rango(20, 90, azar('seg-at', s))) * MIN, resuelta: e.t + Math.round(rango(2, 9, azar('seg-res', s)) * 60) * MIN,
      });
    }
  }
  lista.sort((a, b) => a.creada - b.creada);
  // Nunca dos bloqueantes abiertas a la vez: al entrar la segunda, la primera ya está atendida.
  let abierta = null;
  for (const i of lista) {
    if (i.tipo === 'calidad') continue;
    if (abierta && abierta.atendida > i.creada) abierta.atendida = i.creada;
    abierta = i;
  }
  return lista.filter((i) => i.creada < ahora).map((i) => {
    const cierre = i.resuelta + 36 * 3600000;
    const estado = ahora >= cierre ? 'cerrado' : ahora >= i.resuelta ? 'resuelto' : ahora >= i.atendida ? 'en_progreso' : 'abierto';
    return {
      id: idDe('incidencia', i.puesto, i.creada), tipo: i.tipo, titulo: i.titulo, descripcion: i.descripcion, puesto: i.puesto,
      ordenId: i.orden ? idDe('orden', i.orden.linea.clave, i.orden.n) : null, lineaClave: i.orden ? i.orden.linea.clave : null, operario: i.operario, estado,
      asignada: i.tipo === 'mantenimiento' && estado !== 'abierto' ? (azar('tecnico', i.creada) < 0.5 ? 'maint01' : 'maint02') : null,
      creada: new Date(i.creada), resuelta: ahora >= i.resuelta ? new Date(i.resuelta) : null,
      actualizada: new Date(Math.min(ahora, estado === 'cerrado' ? cierre : estado === 'resuelto' ? i.resuelta : estado === 'en_progreso' ? i.atendida : i.creada)),
    };
  });
}

// Lo que pide el control de la envasadora (T-205). Las frecuencias son estimadas.
const PLAN_CALIDAD = { cada_min: 60, repetir_min: 15, muestras: 5, controles: ['peso', 'sellado', 'fecha_lote'] };
// Las incidencias de calidad que nacen de un control de la envasadora, y qué falla en él.
const FALLO_DE = { [CALIDAD[1][0]]: 'peso', [CALIDAD[2][0]]: 'fecha_lote' };

/**
 * Controles de las envasadoras: al arrancar la orden, cada hora de marcha y otra vez a los
 * 15 minutos si no sale bien. Los no conformes son los que ya cuentan las incidencias.
 */
function crearControles(partes, incidencias) {
  const controles = [];
  for (const linea of LINEAS) {
    const puesto = linea.puestos[2];
    const fallos = incidencias
      .filter((i) => FALLO_DE[i.titulo] && i.lineaClave === linea.clave)
      .map((i) => ({ t: i.creada.getTime(), control: FALLO_DE[i.titulo] }));
    let orden = null;
    let toca = 0;
    let ultimo = 0;
    for (const p of partes) {
      if (p.puesto !== puesto || p.tipo !== 'produccion') continue;
      if (p.orden !== orden) {
        orden = p.orden;
        toca = p.inicio + 4 * MIN;
      }
      toca = Math.max(toca, p.inicio + 2 * MIN);
      for (;;) {
        const fallo = fallos.find((f) => f.t > ultimo && f.t >= p.inicio && f.t <= toca);
        const t = fallo ? fallo.t : toca;
        if (t >= p.fin) break;
        const g = orden.modelo.gramos;
        const pesos = Array.from({ length: PLAN_CALIDAD.muestras }, (_, k) => Math.round(g * rango(0.987, 1.037, azar('peso', puesto, t, k)) * 10) / 10);
        if (fallo?.control === 'peso') pesos[1] = Math.round(g * 9) / 10 - 0.3;
        const media = pesos.reduce((a, b) => a + b, 0) / pesos.length;
        const resultado = fallo ? 'fail' : media < g - 1e-9 ? 'conditional' : 'pass';
        controles.push({
          id: idDe('control', puesto, t), ordenId: idDe('orden', linea.clave, orden.n), puesto, operario: p.operario, hora: new Date(t), resultado,
          fallo: fallo ? fallo.control : null, medidas: { pesos: pesos.map((x) => Math.round(x * 10) / 10), sellado: true, fecha_lote: fallo?.control !== 'fecha_lote' },
        });
        ultimo = t;
        toca = t + (resultado === 'pass' ? PLAN_CALIDAD.cada_min : PLAN_CALIDAD.repetir_min) * MIN;
      }
    }
  }
  return controles;
}

/** Todo lo que la planta lleva hecho hasta `ahora`. */
function simularPlanta(ahoraFecha) {
  const ahora = Math.floor(ahoraFecha.getTime() / MIN) * MIN;
  const lineas = LINEAS.map((l) => ({ linea: l, ...simularLinea(l, ahora) }));
  const comunes = puestosComunes(Object.fromEntries(lineas.map((l) => [l.linea.clave, l.ordenes])), ahora);
  const partes = [...lineas.flatMap((l) => l.partes), ...lineas.flatMap((l) => partesDeMezcla(l.linea, l.partes)), ...comunes];

  const ordenes = [];
  for (const { linea, ordenes: suyas } of lineas) {
    let altaPrevia = 0;
    suyas.forEach((o, k) => {
      const alta = altaEnOficina(new Date(k >= linea.cola ? suyas[k - linea.cola].inicio : o.inicio - 3 * 86400000), `${linea.clave}-${o.n}`);
      altaPrevia = Math.max(altaPrevia + MIN, alta.getTime()); // los números van en orden de alta
      const creada = new Date(altaPrevia);
      if (altaPrevia >= ahora) return;
      const comun = {
        modelo: o.modelo.nombre, puesto: linea.puestos[2], cantidad: o.cantidad, creada,
      };
      const terminada = o.fin !== null && o.fin <= ahora;
      const empezada = o.inicio < ahora;
      ordenes.push({
        ...comun, id: idDe('orden', linea.clave, o.n), codigo: `${linea.clave}-${100 + o.n}`,
        estado: terminada ? 'completed' : empezada ? 'in_progress' : 'pending',
        producido: 0, defectos: o.defectos,
        actualizada: new Date(terminada ? o.fin : empezada ? ahora : creada.getTime()),
      });
      // De vez en cuando el cliente anula un pedido antes de fabricarlo.
      const anulada = creada.getTime() + 26 * 3600000;
      if (azar('anulada', linea.clave, o.n) < 0.07 && anulada < ahora) {
        ordenes.push({
          ...comun, id: idDe('anulada', linea.clave, o.n), codigo: `${linea.clave}-${100 + o.n}A`, estado: 'cancelled',
          producido: 0, defectos: 0, actualizada: new Date(anulada),
        });
      }
    });
  }

  // El avance de la orden es la suma de los partes de su envasadora, sin redondeos aparte.
  const porId = new Map(ordenes.map((o) => [o.id, o]));
  const filas = partes.map((p) => {
    const ordenId = idDe('orden', p.orden.linea.clave, p.orden.n);
    return { id: idDe('parte', p.puesto, p.inicio), ordenId, puesto: p.puesto, operario: p.operario, tipo: p.tipo, inicio: new Date(p.inicio), fin: new Date(p.fin), motivo: p.motivo, producido: p.producido, defectos: p.defectos };
  }).sort((a, b) => a.inicio - b.inicio);
  const ultimo = new Map();
  for (const f of filas) {
    if (!f.puesto.startsWith('PES')) continue;
    porId.get(f.ordenId).producido += f.producido;
    if (f.tipo === 'produccion') ultimo.set(f.ordenId, f);
  }
  // El último parte de una orden terminada lleva las bolsas que faltan por redondeo.
  for (const o of ordenes) {
    if (o.estado !== 'completed') continue;
    ultimo.get(o.id).producido += o.cantidad - o.producido;
    o.producido = o.cantidad;
  }
  const paradasLargas = lineas.flatMap((l) => l.paradasLargas);
  const incidencias = crearIncidencias(paradasLargas, partes, ahora);
  return { ordenes, partes: filas, incidencias, controles: crearControles(partes, incidencias) };
}

module.exports = { EPOCA, LINEAS, EQUIPOS, PLAN_CALIDAD, simularPlanta, idDe };
