const express = require('express');
const http = require('http');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
app.use(express.static(__dirname));
const io = new Server(server, {
  cors: {
    origin: "*",
    methods: ["GET", "POST"]
  }
});

const salas = {};
const PUNTOS_VICTORIA = 30;
const MODOS_VALIDOS = {
  '1v1': 2,
  '2v2': 4,
  '3v3': 6
};

// ==========================================
// 1. DEFINICIÓN DE LA BARAJA ESPAÑOLA (40 CARTAS)
// ==========================================
function crearMazo() {
  const palos = ['espada', 'basto', 'oro', 'copa'];
  const numeros = [1, 2, 3, 4, 5, 6, 7, 10, 11, 12];
  const mazo = [];

  for (const palo of palos) {
    for (const numero of numeros) {
      mazo.push({
        numero,
        palo,
        poderTruco: obtenerPoderTruco(numero, palo),
        valorEnvido: numero >= 10 ? 0 : numero
      });
    }
  }
  return mazo;
}

function obtenerPoderTruco(numero, palo) {
  if (numero === 1 && palo === 'espada') return 14;
  if (numero === 1 && palo === 'basto') return 13;
  if (numero === 7 && palo === 'espada') return 12;
  if (numero === 7 && palo === 'oro') return 11;
  if (numero === 3) return 10;
  if (numero === 2) return 9;
  if (numero === 1) return 8;
  if (numero === 12) return 7;
  if (numero === 11) return 6;
  if (numero === 10) return 5;
  if (numero === 7) return 4;
  if (numero === 6) return 3;
  if (numero === 5) return 2;
  return 1;
}

function mezclar(mazo) {
  for (let i = mazo.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [mazo[i], mazo[j]] = [mazo[j], mazo[i]];
  }
  return mazo;
}

function generarCodigoSala() {
  return Math.random().toString(36).substring(2, 6).toUpperCase();
}

function normalizarModo(modo) {
  const clave = String(modo || '1v1').toLowerCase().trim();
  if (MODOS_VALIDOS[clave]) {
    return { modo: clave, maxJugadores: MODOS_VALIDOS[clave] };
  }
  return { modo: '1v1', maxJugadores: 2 };
}

function elegirEquipoParaNuevoJugador(sala) {
  const porEquipo = (sala.maxJugadores || 2) / 2;
  const cantEq1 = sala.jugadores.filter(j => j.equipo === 1).length;
  const cantEq2 = sala.jugadores.filter(j => j.equipo === 2).length;

  if (cantEq1 < porEquipo && cantEq2 < porEquipo) {
    return sala.jugadores.length % 2 === 0 ? 1 : 2;
  }
  return cantEq1 < porEquipo ? 1 : 2;
}

function formatearNivel(nivel) {
  return String(nivel || '').replace(/_/g, ' ');
}

function formatearSecuencia(secuencia) {
  return (secuencia || []).map(c => formatearNivel(c)).join(' + ');
}

function obtenerNombreEquipo(sala, equipo) {
  const integrantes = (sala?.jugadores || [])
    .filter(j => j.equipo === equipo)
    .map(j => j.nombre)
    .filter(Boolean);
  if (integrantes.length > 0) {
    return integrantes.join(' & ');
  }
  return equipo === 1 ? 'Equipo 1' : 'Equipo 2';
}

function emitirAnimacion(sala, payload) {
  if (!sala) return;
  io.to(sala.codigo).emit('animacionCanto', {
    id: Date.now() + '_' + Math.random().toString(36).slice(2, 6),
    tipo: payload.tipo || 'CANTO',
    titulo: payload.titulo || '',
    subtitulo: payload.subtitulo || '',
    equipo: payload.equipo || null
  });
}

function emitirCartelVictoria(sala, equipoGanador) {
  if (!sala || sala.victoriaAnunciada) return;
  sala.victoriaAnunciada = true;
  const nombreGanador = obtenerNombreEquipo(sala, equipoGanador);
  emitirAnimacion(sala, {
    tipo: 'QUIERO',
    titulo: `¡GANÓ ${nombreGanador}!`,
    subtitulo: `Llegó a ${PUNTOS_VICTORIA} puntos`,
    equipo: equipoGanador
  });
}

function calcularTantoMano(mano) {
  if (!Array.isArray(mano) || mano.length === 0) return 0;

  const porPalo = {};
  for (const carta of mano) {
    const palo = carta.palo;
    if (!porPalo[palo]) porPalo[palo] = [];
    porPalo[palo].push(Number(carta.valorEnvido) || 0);
  }

  let mejorTanto = 0;
  for (const palo in porPalo) {
    const valores = porPalo[palo].sort((a, b) => b - a);
    if (valores.length >= 2) {
      mejorTanto = Math.max(mejorTanto, 20 + valores[0] + valores[1]);
    } else if (valores.length === 1) {
      mejorTanto = Math.max(mejorTanto, valores[0]);
    }
  }
  return mejorTanto;
}

function obtenerObjetivoPuntos(puntosActuales) {
  const maxPts = Math.max(puntosActuales.equipo1 || 0, puntosActuales.equipo2 || 0);
  return maxPts >= 15 ? 30 : 15;
}

function obtenerFaltanteParaGanar(sala, equipoReceptor) {
  const objetivo = obtenerObjetivoPuntos(sala.puntos);
  const puntosEquipoReceptor = equipoReceptor === 1 ? sala.puntos.equipo1 : sala.puntos.equipo2;
  return Math.max(1, objetivo - puntosEquipoReceptor);
}

function calcularPuntosEnvido(sala, secuencia, esNoQuiero, equipoReceptor) {
  const lista = Array.isArray(secuencia) && secuencia.length > 0 ? secuencia : ['ENVIDO'];
  const faltante = obtenerFaltanteParaGanar(sala, equipoReceptor);

  if (esNoQuiero) {
    if (lista.length === 1) {
      return 1;
    }
    const previosAceptados = lista.slice(0, -1);
    let puntosPrevios = 0;
    for (const canto of previosAceptados) {
      if (canto === 'ENVIDO') puntosPrevios += 2;
      else if (canto === 'REAL_ENVIDO') puntosPrevios += 3;
      else if (canto === 'FALTA_ENVIDO') puntosPrevios += faltante;
    }
    return puntosPrevios;
  }

  let total = 0;
  for (const canto of lista) {
    if (canto === 'ENVIDO') total += 2;
    else if (canto === 'REAL_ENVIDO') total += 3;
    else if (canto === 'FALTA_ENVIDO') total += faltante;
  }
  return total;
}

function obtenerPuntosTrucoNivel(nivel) {
  if (nivel === 'VALE_CUATRO') return 4;
  if (nivel === 'RETRUCO') return 3;
  if (nivel === 'TRUCO') return 2;
  return 1;
}

function resolverGanadorEnvido(sala) {
  const ordenMano = [];
  for (let i = 0; i < sala.jugadores.length; i++) {
    const idx = ((sala.manoIndex || 0) + i) % sala.jugadores.length;
    ordenMano.push(sala.jugadores[idx]);
  }

  let mejorEquipo = 1;
  let mejorTanto = -1;

  for (const jugador of ordenMano) {
    const tanto = calcularTantoMano(jugador.mano);
    if (tanto > mejorTanto) {
      mejorTanto = tanto;
      mejorEquipo = jugador.equipo;
    }
  }

  return { equipoGanador: mejorEquipo, tanto: mejorTanto };
}

function verificarVictoria(sala) {
  if (sala.puntos.equipo1 >= PUNTOS_VICTORIA) {
    sala.puntos.equipo1 = PUNTOS_VICTORIA;
    sala.estado = 'finalizada';
    sala.ganadorEquipo = 1;
    return true;
  }
  if (sala.puntos.equipo2 >= PUNTOS_VICTORIA) {
    sala.puntos.equipo2 = PUNTOS_VICTORIA;
    sala.estado = 'finalizada';
    sala.ganadorEquipo = 2;
    return true;
  }
  return false;
}

function sumarPuntos(sala, equipo, cantidad) {
  const pts = Math.max(0, Number(cantidad) || 0);
  if (equipo === 1) {
    sala.puntos.equipo1 = Math.min(PUNTOS_VICTORIA, sala.puntos.equipo1 + pts);
  } else if (equipo === 2) {
    sala.puntos.equipo2 = Math.min(PUNTOS_VICTORIA, sala.puntos.equipo2 + pts);
  }
  return verificarVictoria(sala);
}

function programarSiguienteMano(sala) {
  if (sala.timerSiguienteMano) {
    clearTimeout(sala.timerSiguienteMano);
    sala.timerSiguienteMano = null;
  }
  if (sala.estado === 'finalizada') return;

  sala.estado = 'cerrando_mano';
  const codigo = sala.codigo;

  sala.timerSiguienteMano = setTimeout(() => {
    if (salas[codigo] && salas[codigo].estado !== 'finalizada') {
      salas[codigo].timerSiguienteMano = null;
      salas[codigo].manoIndex = ((salas[codigo].manoIndex || 0) + 1) % salas[codigo].jugadores.length;
      iniciarMano(salas[codigo]);
    }
  }, 1550);
}

function finalizarManoPorPuntos(sala, equipoGanador, puntosSumados) {
  if (sala.estado === 'cerrando_mano' || sala.estado === 'finalizada') return;

  const ganoPartida = sumarPuntos(sala, equipoGanador, puntosSumados);
  sala.ganadasEq1 = 0;
  sala.ganadasEq2 = 0;
  sala.resultadosVueltas = [];
  sala.cantoPendiente = null;

  io.to(sala.codigo).emit('actualizarSala', obtenerEstadoPublico(sala));
  if (ganoPartida) {
    emitirCartelVictoria(sala, equipoGanador);
    return;
  }
  programarSiguienteMano(sala);
}

function determinarGanadorManoPorVueltas(sala) {
  const v = sala.resultadosVueltas || [];
  const v1 = v[0] || null;
  const v2 = v[1] || null;
  const v3 = v[2] || null;

  // 1) Si empatan la 1.a vuelta: quien gane la 2.a vuelta gana la ronda directo (sin ir a 3.a)
  if (v1 === 'EMPATE') {
    if (v2 && v2 !== 'EMPATE') return v2;
    if (v3 && v3 !== 'EMPATE') return v3;
  }

  // 2) Si alguien ganó la 1.a vuelta y empatan la 2.a vuelta: termina la ronda y gana quien ganó la 1.a (sin ir a 3.a)
  if (v1 && v1 !== 'EMPATE' && v2 === 'EMPATE') {
    return v1;
  }

  // 3) Si uno gana la 1.a y el otro gana la 2.a -> define la 3.a (o quien ganó la 1.a si empatan la 3.a)
  if (v1 && v1 !== 'EMPATE' && v2 && v2 !== 'EMPATE' && v1 !== v2) {
    if (v3 && v3 !== 'EMPATE') return v3;
    if (v3 === 'EMPATE') return v1;
    return null;
  }

  // 4) Caso normal: gana quien gane 2 vueltas
  if (sala.ganadasEq1 >= 2) return 1;
  if (sala.ganadasEq2 >= 2) return 2;

  const sinCartas = sala.jugadores.every(j => j.mano.length === 0);
  if (sinCartas || v.length >= 3) {
    if (v1 && v1 !== 'EMPATE') return v1;
    const jugadorMano = sala.jugadores[sala.manoIndex || 0];
    return jugadorMano ? jugadorMano.equipo : 1;
  }

  return null;
}

// ==========================================
// 2. EVENTOS EN TIEMPO REAL (SOCKET.IO)
// ==========================================
io.on('connection', (socket) => {
  console.log(`Jugador conectado: ${socket.id}`);

  socket.on('crearSala', ({ nombre, modo }) => {
    const codigo = generarCodigoSala();
    const cfgModo = normalizarModo(modo);

    salas[codigo] = {
      codigo,
      modo: cfgModo.modo,
      maxJugadores: cfgModo.maxJugadores,
      jugadores: [
        { id: socket.id, nombre: nombre || 'Jugador 1', equipo: 1, mano: [] }
      ],
      puntos: { equipo1: 0, equipo2: 0 },
      ganadasEq1: 0,
      ganadasEq2: 0,
      resultadosVueltas: [],
      manoIndex: 0,
      mesa: [],
      turnoIndex: 0,
      estado: 'esperando',
      ganadorEquipo: null,
      victoriaAnunciada: false,
      cantoPendiente: null,
      envidoJugado: false,
      trucoActual: {
        nivel: null,
        puntos: 1,
        ultimoCantoEquipo: null
      },
      timerSiguienteMano: null
    };

    socket.join(codigo);
    socket.emit('salaCreada', {
      codigo,
      equipo: 1,
      modo: cfgModo.modo,
      maxJugadores: cfgModo.maxJugadores
    });
    io.to(codigo).emit('actualizarSala', obtenerEstadoPublico(salas[codigo]));
    console.log(`Sala ${codigo} (${cfgModo.modo}) creada por ${nombre}`);
  });

  socket.on('unirseSala', ({ codigo, nombre }) => {
    const code = codigo?.toUpperCase().trim();
    const sala = salas[code];

    if (!sala) {
      socket.emit('errorSala', 'La sala no existe.');
      return;
    }
    if (sala.jugadores.length >= sala.maxJugadores) {
      socket.emit('errorSala', `La sala (${sala.modo}) ya está llena.`);
      return;
    }

    const equipoAsignado = elegirEquipoParaNuevoJugador(sala);
    sala.jugadores.push({
      id: socket.id,
      nombre: nombre || `Jugador ${sala.jugadores.length + 1}`,
      equipo: equipoAsignado,
      mano: []
    });

    socket.join(code);
    socket.emit('unidoASala', {
      codigo: code,
      equipo: equipoAsignado,
      modo: sala.modo,
      maxJugadores: sala.maxJugadores
    });

    if (sala.jugadores.length === sala.maxJugadores) {
      sala.puntos = { equipo1: 0, equipo2: 0 };
      sala.ganadorEquipo = null;
      sala.victoriaAnunciada = false;
      sala.manoIndex = 0;
      sala.turnoIndex = 0;
      iniciarMano(sala);
    } else {
      io.to(code).emit('actualizarSala', obtenerEstadoPublico(sala));
    }
  });

  socket.on('reiniciarPartida', ({ codigo }) => {
    const code = codigo?.toUpperCase().trim();
    const sala = salas[code];
    if (!sala) return;

    sala.puntos = { equipo1: 0, equipo2: 0 };
    sala.ganadorEquipo = null;
    sala.victoriaAnunciada = false;
    sala.ganadasEq1 = 0;
    sala.ganadasEq2 = 0;
    sala.resultadosVueltas = [];
    sala.manoIndex = 0;
    sala.turnoIndex = 0;
    sala.cantoPendiente = null;
    sala.envidoJugado = false;
    sala.trucoActual = { nivel: null, puntos: 1, ultimoCantoEquipo: null };

    if (sala.jugadores.length === sala.maxJugadores) {
      iniciarMano(sala);
    } else {
      sala.estado = 'esperando';
      io.to(code).emit('actualizarSala', obtenerEstadoPublico(sala));
    }
  });

  socket.on('cantar', ({ codigo, tipo, nivel }) => {
    const code = codigo?.toUpperCase().trim();
    const sala = salas[code];
    if (!sala || sala.estado !== 'jugando' || sala.cantoPendiente) return;

    const jugador = sala.jugadores.find(j => j.id === socket.id);
    if (!jugador) return;

    const turnoActual = sala.jugadores[sala.turnoIndex];
    if (!turnoActual || turnoActual.id !== socket.id) {
      socket.emit('errorSala', 'Todavía no es tu turno para cantar.');
      return;
    }

    const rival = sala.jugadores.find(j => j.equipo !== jugador.equipo);
    if (!rival) return;
    const nombreResponde = obtenerNombreEquipo(sala, rival.equipo);

    if (tipo === 'ENVIDO') {
      if (sala.mesa.length > 1 || sala.envidoJugado) {
        socket.emit('errorSala', 'El envido solo se puede cantar antes de que se juegue la segunda carta de la primera ronda.');
        return;
      }

      const nivelEnvido = ['ENVIDO', 'REAL_ENVIDO', 'FALTA_ENVIDO'].includes(nivel) ? nivel : 'ENVIDO';
      sala.cantoPendiente = {
        tipo: 'ENVIDO',
        nivel: nivelEnvido,
        secuencia: [nivelEnvido],
        cantadoPorEquipo: jugador.equipo,
        respondeEquipo: rival.equipo
      };

      const textoNivel = formatearNivel(nivelEnvido);
      io.to(code).emit('avisoCanto', `${jugador.nombre} cantó ${textoNivel}!`);
      emitirAnimacion(sala, {
        tipo: 'ENVIDO',
        titulo: `¡${textoNivel}!`,
        subtitulo: `Cantó ${jugador.nombre} · Responde ${nombreResponde}`,
        equipo: jugador.equipo
      });
      io.to(code).emit('actualizarSala', obtenerEstadoPublico(sala));
      return;
    }

    if (tipo === 'TRUCO') {
      const nivelActual = sala.trucoActual?.nivel || null;
      const ultimoEq = sala.trucoActual?.ultimoCantoEquipo || null;

      let nivelNuevo = null;
      if (!nivelActual && nivel === 'TRUCO') {
        nivelNuevo = 'TRUCO';
      } else if (nivelActual === 'TRUCO' && nivel === 'RETRUCO' && ultimoEq !== jugador.equipo) {
        nivelNuevo = 'RETRUCO';
      } else if (nivelActual === 'RETRUCO' && nivel === 'VALE_CUATRO' && ultimoEq !== jugador.equipo) {
        nivelNuevo = 'VALE_CUATRO';
      }

      if (!nivelNuevo) {
        socket.emit('errorSala', 'Ese canto de Truco no está disponible ahora.');
        return;
      }

      sala.cantoPendiente = {
        tipo: 'TRUCO',
        nivel: nivelNuevo,
        cantadoPorEquipo: jugador.equipo,
        respondeEquipo: rival.equipo
      };

      const textoNivel = formatearNivel(nivelNuevo);
      io.to(code).emit('avisoCanto', `${jugador.nombre} cantó ${textoNivel}!`);
      emitirAnimacion(sala, {
        tipo: 'TRUCO',
        titulo: `¡${textoNivel}!`,
        subtitulo: `Cantó ${jugador.nombre} · Responde ${nombreResponde}`,
        equipo: jugador.equipo
      });
      io.to(code).emit('actualizarSala', obtenerEstadoPublico(sala));
    }
  });

  socket.on('responderCanto', ({ codigo, respuesta, nivelSubida }) => {
    const code = codigo?.toUpperCase().trim();
    const sala = salas[code];
    const pendiente = sala?.cantoPendiente;
    if (!sala || sala.estado !== 'jugando' || !pendiente) return;

    const jugador = sala.jugadores.find(j => j.id === socket.id);
    if (!jugador || jugador.equipo !== pendiente.respondeEquipo) {
      socket.emit('errorSala', 'No te corresponde responder este canto.');
      return;
    }

    if (respuesta === 'SUBIR' && nivelSubida) {
      if (pendiente.tipo === 'ENVIDO') {
        if (!Array.isArray(pendiente.secuencia) || pendiente.secuencia.length === 0) {
          pendiente.secuencia = [pendiente.nivel];
        }
        pendiente.secuencia.push(nivelSubida);
      }

      pendiente.nivel = nivelSubida;
      pendiente.cantadoPorEquipo = jugador.equipo;
      pendiente.respondeEquipo = jugador.equipo === 1 ? 2 : 1;

      const textoSubida = formatearNivel(nivelSubida);
      const nombreResponde = obtenerNombreEquipo(sala, pendiente.respondeEquipo);
      io.to(code).emit('avisoCanto', `${jugador.nombre} subió a ${textoSubida}!`);
      emitirAnimacion(sala, {
        tipo: pendiente.tipo,
        titulo: `¡${textoSubida}!`,
        subtitulo: `Subió ${jugador.nombre} · Responde ${nombreResponde}`,
        equipo: jugador.equipo
      });
      io.to(code).emit('actualizarSala', obtenerEstadoPublico(sala));
      return;
    }

    if (pendiente.tipo === 'ENVIDO') {
      sala.envidoJugado = true;
      const equipoCanto = pendiente.cantadoPorEquipo;
      const nombreCanto = obtenerNombreEquipo(sala, equipoCanto);
      const secuencia = Array.isArray(pendiente.secuencia) && pendiente.secuencia.length > 0
        ? pendiente.secuencia
        : [pendiente.nivel];
      const textoSecuencia = formatearSecuencia(secuencia);

      if (respuesta === 'NO_QUIERO') {
        const ptsRechazo = calcularPuntosEnvido(sala, secuencia, true, jugador.equipo);
        const ganoPartida = sumarPuntos(sala, equipoCanto, ptsRechazo);

        sala.cantoPendiente = null;
        io.to(code).emit('avisoCanto', `${jugador.nombre} no quiso. +${ptsRechazo} para ${nombreCanto}.`);
        emitirAnimacion(sala, {
          tipo: 'RECHAZO',
          titulo: 'NO QUIERO',
          subtitulo: `${textoSecuencia}: +${ptsRechazo} pt(s) para ${nombreCanto}`,
          equipo: equipoCanto
        });
        io.to(code).emit('actualizarSala', obtenerEstadoPublico(sala));
        if (ganoPartida) {
          emitirCartelVictoria(sala, equipoCanto);
        }
        return;
      }

      if (respuesta === 'QUIERO') {
        const ptsJuego = calcularPuntosEnvido(sala, secuencia, false, jugador.equipo);
        const resultado = resolverGanadorEnvido(sala);
        const nombreGanador = obtenerNombreEquipo(sala, resultado.equipoGanador);
        const ganoPartida = sumarPuntos(sala, resultado.equipoGanador, ptsJuego);

        sala.cantoPendiente = null;

        const resumen = `Envido querido: ${nombreGanador} gana con ${resultado.tanto} tantos (+${ptsJuego} pts).`;
        io.to(code).emit('avisoCanto', resumen);
        emitirAnimacion(sala, {
          tipo: 'QUIERO',
          titulo: `¡QUIERO · ${resultado.tanto} TANTOS!`,
          subtitulo: `${textoSecuencia}: +${ptsJuego} pts para ${nombreGanador}`,
          equipo: resultado.equipoGanador
        });
        io.to(code).emit('actualizarSala', obtenerEstadoPublico(sala));
        if (ganoPartida) {
          emitirCartelVictoria(sala, resultado.equipoGanador);
        }
      }
      return;
    }

    if (pendiente.tipo === 'TRUCO') {
      const equipoCanto = pendiente.cantadoPorEquipo;
      const nombreCanto = obtenerNombreEquipo(sala, equipoCanto);
      const textoNivel = formatearNivel(pendiente.nivel);

      if (respuesta === 'NO_QUIERO') {
        const ptsGanados = obtenerPuntosTrucoNivel(
          pendiente.nivel === 'VALE_CUATRO' ? 'RETRUCO' : pendiente.nivel === 'RETRUCO' ? 'TRUCO' : null
        );
        io.to(code).emit(
          'avisoCanto',
          `${jugador.nombre} no quiso ${textoNivel}. ${nombreCanto} gana +${ptsGanados} pt(s).`
        );
        emitirAnimacion(sala, {
          tipo: 'RECHAZO',
          titulo: `NO QUIERO ${textoNivel}`,
          subtitulo: `+${ptsGanados} pt(s) para ${nombreCanto}`,
          equipo: equipoCanto
        });
        finalizarManoPorPuntos(sala, equipoCanto, ptsGanados);
        return;
      }

      if (respuesta === 'QUIERO') {
        const ptsNivel = obtenerPuntosTrucoNivel(pendiente.nivel);
        sala.trucoActual = {
          nivel: pendiente.nivel,
          puntos: ptsNivel,
          ultimoCantoEquipo: equipoCanto
        };
        sala.cantoPendiente = null;

        io.to(code).emit('avisoCanto', `¡${textoNivel} QUERIDO! Vale ${ptsNivel} puntos.`);
        emitirAnimacion(sala, {
          tipo: 'QUIERO',
          titulo: `¡${textoNivel} QUERIDO!`,
          subtitulo: `La mano ahora vale ${ptsNivel} puntos`,
          equipo: jugador.equipo
        });
        io.to(code).emit('actualizarSala', obtenerEstadoPublico(sala));
      }
    }
  });

  socket.on('jugarCarta', ({ codigo, indiceCarta }) => {
    const code = codigo?.toUpperCase().trim();
    const sala = salas[code];
    if (!sala || sala.estado !== 'jugando') return;

    if (sala.cantoPendiente) {
      socket.emit('errorSala', 'Primero deben responder el canto pendiente.');
      return;
    }

    const turnoActual = sala.jugadores[sala.turnoIndex];
    if (!turnoActual || turnoActual.id !== socket.id) {
      socket.emit('errorSala', 'Todavía no es tu turno.');
      return;
    }

    const carta = turnoActual.mano[indiceCarta];
    if (!carta) return;

    turnoActual.mano.splice(indiceCarta, 1);

    sala.mesa.push({
      jugadorId: turnoActual.id,
      nombre: turnoActual.nombre,
      equipo: turnoActual.equipo,
      carta
    });

    sala.turnoIndex = (sala.turnoIndex + 1) % sala.jugadores.length;
    socket.emit('repartirMano', turnoActual.mano);

    const tamanoVuelta = sala.jugadores.length;
    if (sala.mesa.length > 0 && sala.mesa.length % tamanoVuelta === 0) {
      const ultimas = sala.mesa.slice(-tamanoVuelta);

      let maxPoderEq1 = -1;
      let mejorJugadaEq1 = null;
      let maxPoderEq2 = -1;
      let mejorJugadaEq2 = null;

      for (const jugada of ultimas) {
        const poder = Number(jugada.carta?.poderTruco) || 0;
        if (jugada.equipo === 1 && poder > maxPoderEq1) {
          maxPoderEq1 = poder;
          mejorJugadaEq1 = jugada;
        } else if (jugada.equipo === 2 && poder > maxPoderEq2) {
          maxPoderEq2 = poder;
          mejorJugadaEq2 = jugada;
        }
      }

      let ganadorBazaJugadorId = ultimas[0]?.jugadorId || null;
      let resultadoVuelta = 'EMPATE';

      if (maxPoderEq1 > maxPoderEq2 && mejorJugadaEq1) {
        sala.ganadasEq1 = (sala.ganadasEq1 || 0) + 1;
        ganadorBazaJugadorId = mejorJugadaEq1.jugadorId;
        resultadoVuelta = 1;
      } else if (maxPoderEq2 > maxPoderEq1 && mejorJugadaEq2) {
        sala.ganadasEq2 = (sala.ganadasEq2 || 0) + 1;
        ganadorBazaJugadorId = mejorJugadaEq2.jugadorId;
        resultadoVuelta = 2;
      } else {
        resultadoVuelta = 'EMPATE';
      }

      sala.resultadosVueltas.push(resultadoVuelta);

      if (ganadorBazaJugadorId) {
        const idxGanador = sala.jugadores.findIndex(j => j.id === ganadorBazaJugadorId);
        if (idxGanador !== -1) {
          sala.turnoIndex = idxGanador;
        }
      }
    }

    const equipoGanadorMano = determinarGanadorManoPorVueltas(sala);
    if (equipoGanadorMano) {
      const ptsMano = sala.trucoActual?.puntos || 1;
      finalizarManoPorPuntos(sala, equipoGanadorMano, ptsMano);
      return;
    }

    io.to(code).emit('actualizarSala', obtenerEstadoPublico(sala));
  });

  socket.on('disconnect', () => {
    console.log(`Jugador desconectado: ${socket.id}`);
    for (const codigo in salas) {
      const sala = salas[codigo];
      const index = sala.jugadores.findIndex(j => j.id === socket.id);
      if (index !== -1) {
        if (sala.timerSiguienteMano) {
          clearTimeout(sala.timerSiguienteMano);
          sala.timerSiguienteMano = null;
        }
        sala.jugadores.splice(index, 1);
        if (sala.jugadores.length === 0) {
          delete salas[codigo];
        } else {
          sala.estado = 'esperando';
          sala.ganadorEquipo = null;
          sala.victoriaAnunciada = false;
          sala.manoIndex = 0;
          sala.turnoIndex = 0;
          sala.mesa = [];
          sala.ganadasEq1 = 0;
          sala.ganadasEq2 = 0;
          sala.resultadosVueltas = [];
          sala.cantoPendiente = null;
          sala.envidoJugado = false;
          sala.trucoActual = { nivel: null, puntos: 1, ultimoCantoEquipo: null };
          io.to(codigo).emit('jugadorSalio', 'Un jugador abandonó la sala.');
          io.to(codigo).emit('actualizarSala', obtenerEstadoPublico(sala));
        }
        break;
      }
    }
  });
});

function iniciarMano(sala) {
  if (sala.timerSiguienteMano) {
    clearTimeout(sala.timerSiguienteMano);
    sala.timerSiguienteMano = null;
  }
  const mazo = mezclar(crearMazo());
  sala.estado = 'jugando';
  sala.mesa = [];
  sala.ganadasEq1 = 0;
  sala.ganadasEq2 = 0;
  sala.resultadosVueltas = [];
  sala.turnoIndex = sala.manoIndex || 0;
  sala.cantoPendiente = null;
  sala.envidoJugado = false;
  sala.trucoActual = {
    nivel: null,
    puntos: 1,
    ultimoCantoEquipo: null
  };

  sala.jugadores.forEach((jugador) => {
    jugador.mano = mazo.splice(0, 3);
    io.to(jugador.id).emit('repartirMano', jugador.mano);
  });

  io.to(sala.codigo).emit('actualizarSala', obtenerEstadoPublico(sala));
  console.log(`Mano iniciada en sala ${sala.codigo}`);
}

function obtenerEstadoPublico(sala) {
  return {
    codigo: sala.codigo,
    modo: sala.modo || '1v1',
    maxJugadores: sala.maxJugadores || 2,
    estado: sala.estado,
    ganadorEquipo: sala.ganadorEquipo || null,
    puntos: sala.puntos,
    mesa: sala.mesa,
    cantoPendiente: sala.cantoPendiente,
    envidoJugado: sala.envidoJugado,
    trucoActual: sala.trucoActual,
    turnoId: sala.jugadores[sala.turnoIndex]?.id || null,
    jugadores: sala.jugadores.map(j => ({
      id: j.id,
      nombre: j.nombre,
      equipo: j.equipo,
      cantidadCartas: j.mano.length
    }))
  };
}

const PORT = process.env.PORT || 3000;
server.listen(PORT, '0.0.0.0', () => {
  console.log(`🔥 Servidor de Trucardo corriendo en http://localhost:${PORT}`);
});