// Lo llama pg_cron (Supabase) a las 9:00 pm y a las 9:30 pm, hora de Colombia.
// Avisa de la pastilla si no se ha registrado y, en los días cerca del descanso, le pregunta
// a ella por los cólicos si no respondió en la app. Lo que toque a la vez sale en un solo mensaje.
// Cada llamada hace lo que ya esté vencido y la tabla `avisos` evita mensajes repetidos,
// así que da igual si llega dos veces o si el respaldo de Vercel también la llama.
import crypto from 'node:crypto';
import { responder, ruta } from './_lib/http.js';
import { db, leerAjustes } from './_lib/db.js';
import { hoyColombia, segundosDelDia, horaBonita, HORA_TOMA, MINUTOS_ALERTA } from './_lib/hora.js';
import {
  enTurno, enviarYa, juntarMensajes, vaciarCola, mensajesRecordatorio, mensajesAlerta, mensajePreguntaColicos,
} from './_lib/whatsapp.js';
import { esDescanso, preguntarColicos } from '../public/ciclo.js';

const TOLERANCIA_S = 60; // por si el reloj del cron se adelanta unos segundos

function autorizado(req) {
  const esperado = `Bearer ${process.env.CRON_SECRET}`;
  const recibido = req.headers.authorization || '';
  return Boolean(process.env.CRON_SECRET)
    && recibido.length === esperado.length
    && crypto.timingSafeEqual(Buffer.from(recibido), Buffer.from(esperado));
}

function hhmm(minutos) {
  return horaBonita(`${Math.floor(minutos / 60)}:${minutos % 60}`);
}

export default ruta(['GET', 'POST'], async (req, res) => {
  if (!autorizado(req)) return responder(res, 401, { error: 'No autorizado' });

  const sql = db();
  const hoy = hoyColombia();
  const ahora = segundosDelDia();
  const ajustes = await leerAjustes();

  const descanso = esDescanso(hoy, ajustes);
  const [[toma], [colico]] = await Promise.all([
    sql`select 1 from tomas where fecha = ${hoy}`,
    sql`select 1 from colicos where fecha = ${hoy}`,
  ]);

  const tareas = [];
  if (!descanso && !toma) {
    tareas.push(
      { tipo: 'recordatorio', desde: HORA_TOMA, mensajes: () => mensajesRecordatorio(hhmm(HORA_TOMA)) },
      { tipo: 'alerta', desde: HORA_TOMA + MINUTOS_ALERTA, mensajes: () => mensajesAlerta(hhmm(HORA_TOMA + MINUTOS_ALERTA)) },
    );
  }
  if (preguntarColicos(hoy, ajustes) && !colico) {
    tareas.push({
      tipo: 'colicos',
      desde: HORA_TOMA,
      mensajes: (tipos) => mensajePreguntaColicos({ conRecordatorio: tipos.includes('recordatorio') }),
    });
  }
  if (!tareas.length) return responder(res, 200, { hoy, hecho: descanso ? 'día de descanso' : 'ya se la tomó' });

  const vencidas = tareas.filter((t) => ahora >= t.desde * 60 - TOLERANCIA_S);
  if (!vencidas.length) return responder(res, 200, { hoy, hecho: [], fallos: [] });

  let hecho = [];
  let fallos = [];
  try {
    // Primero el turno de WhatsApp y después la reserva: así un aviso nunca queda reservado
    // sin haber intentado enviarse. Si no sale, se libera para que el respaldo reintente.
    await enTurno(async (limite) => {
      const reservados = [];
      for (const t of vencidas) {
        const [r] = await sql`
          insert into avisos (fecha, tipo) values (${hoy}, ${t.tipo})
          on conflict do nothing returning tipo`;
        if (r) reservados.push(t);
      }
      if (!reservados.length) return;

      const tipos = reservados.map((t) => t.tipo);
      try {
        const mensajes = juntarMensajes(reservados.flatMap((t) => t.mensajes(tipos)).filter((m) => m.numero));
        if (!(await enviarYa(mensajes, limite))) throw new Error('Ningún mensaje salió');
        hecho = tipos;
      } catch (err) {
        console.error(`Avisos ${tipos.join(', ')} fallaron`, err);
        await sql`delete from avisos where fecha = ${hoy} and tipo in ${sql(tipos)}`;
        fallos = tipos;
        return;
      }
      // Aprovecha la conexión del turno para sacar lo que haya quedado en cola.
      await vaciarCola(limite).catch((err) => console.error('No se pudo vaciar la cola de WhatsApp', err));
    }, { esperaMs: 10000 });
  } catch (err) {
    if (!err.ocupado) throw err;
    console.error('El cron no consiguió el turno de WhatsApp; reintentará el siguiente');
    fallos = vencidas.map((t) => t.tipo);
  }

  responder(res, fallos.length ? 502 : 200, { hoy, hecho, fallos });
});
