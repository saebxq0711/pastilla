// WhatsApp por vinculación (como WhatsApp Web) con Baileys.
// La sesión vive en privado.whatsapp_auth; cada envío se conecta unos segundos, manda y cierra.
// La vinculación se hace una sola vez con `npm run whatsapp:vincular`.
import makeWASocket, {
  Browsers, BufferJSON, DisconnectReason, fetchLatestBaileysVersion, fetchLatestWaWebVersion,
  initAuthCreds, makeCacheableSignalKeyStore, proto,
} from '@whiskeysockets/baileys';
import crypto from 'node:crypto';
import pino from 'pino';
import { db } from './db.js';

export const logger = pino({ level: process.env.WA_LOG || 'silent' });

// libsignal imprime por consola las sesiones de cifrado (con sus claves): no deben llegar a los logs.
for (const metodo of ['info', 'warn']) {
  const original = console[metodo].bind(console);
  console[metodo] = (primero, ...resto) => {
    if (typeof primero === 'string' && /session/i.test(primero) && resto.length) return;
    original(primero, ...resto);
  };
}

/** Estado de autenticación de Baileys guardado en Postgres. */
export async function authPostgres(sql = db()) {
  const aTexto = (v) => JSON.stringify(v, BufferJSON.replacer);
  const deTexto = (t) => JSON.parse(t, BufferJSON.reviver);

  // Las escrituras van en fila para que ninguna pise a otra y se puedan esperar al cerrar.
  let cola = Promise.resolve();
  const encolar = (fn) => (cola = cola.then(fn, fn));

  const [fila] = await sql`select valor from privado.whatsapp_auth where id = 'creds'`;
  const creds = fila ? deTexto(fila.valor) : initAuthCreds();

  const keys = {
    async get(tipo, ids) {
      const datos = Object.fromEntries(ids.map((id) => [id, null]));
      if (!ids.length) return datos;
      const filas = await sql`
        select id, valor from privado.whatsapp_auth where id in ${sql(ids.map((id) => `${tipo}-${id}`))}`;
      for (const f of filas) {
        let valor = deTexto(f.valor);
        if (tipo === 'app-state-sync-key') valor = proto.Message.AppStateSyncKeyData.fromObject(valor);
        datos[f.id.slice(tipo.length + 1)] = valor;
      }
      return datos;
    },
    set(datos) {
      const guardar = [];
      const borrar = [];
      for (const tipo in datos) {
        for (const id in datos[tipo]) {
          const valor = datos[tipo][id];
          if (valor) guardar.push({ id: `${tipo}-${id}`, valor: aTexto(valor) });
          else borrar.push(`${tipo}-${id}`);
        }
      }
      return encolar(async () => {
        if (guardar.length) {
          await sql`insert into privado.whatsapp_auth ${sql(guardar, 'id', 'valor')}
                    on conflict (id) do update set valor = excluded.valor`;
        }
        if (borrar.length) await sql`delete from privado.whatsapp_auth where id in ${sql(borrar)}`;
      });
    },
  };

  return {
    state: { creds, keys },
    saveCreds: () => encolar(() => sql`
      insert into privado.whatsapp_auth (id, valor) values ('creds', ${aTexto(creds)})
      on conflict (id) do update set valor = excluded.valor`),
    pendiente: () => cola,
  };
}

const pausa = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Versión de WhatsApp Web con la que se conecta. WhatsApp rechaza las versiones viejas
 * (cierra con 405 "Connection Failure"), y la que trae Baileys de fábrica envejece en
 * semanas: así se dejaron de enviar los avisos a finales de noviembre de 2026. Por eso se
 * pregunta la vigente a WhatsApp Web y, si no responde, a Baileys en GitHub; si ninguno
 * responde, se usa la de fábrica.
 */
let versionVigente;
export async function versionWhatsApp() {
  if (versionVigente) return versionVigente;
  for (const consultar of [fetchLatestWaWebVersion, fetchLatestBaileysVersion]) {
    const { version, isLatest } = await Promise.race([
      consultar({ signal: AbortSignal.timeout(5000) }),
      new Promise((r) => setTimeout(r, 6000, {}).unref()),
    ]);
    if (isLatest) return (versionVigente = version);
  }
  console.error('No se pudo consultar la versión de WhatsApp Web; se usa la de Baileys');
  return undefined;
}

export function crearSocket(auth, version) {
  const sock = makeWASocket({
    ...(version && { version }),
    auth: { creds: auth.state.creds, keys: makeCacheableSignalKeyStore(auth.state.keys, logger) },
    logger,
    browser: Browsers.macOS('Pastillita'),
    markOnlineOnConnect: false,
    syncFullHistory: false,
    shouldSyncHistoryMessage: () => false,
    generateHighQualityLinkPreview: false,
  });
  sock.ev.on('creds.update', auth.saveCreds);
  return sock;
}

function esperarApertura(sock, ms = 25000) {
  return new Promise((ok, mal) => {
    const reloj = setTimeout(() => mal(new Error('WhatsApp no conectó a tiempo')), ms);
    sock.ev.on('connection.update', ({ connection, lastDisconnect }) => {
      if (connection === 'open') {
        clearTimeout(reloj);
        ok();
      } else if (connection === 'close') {
        clearTimeout(reloj);
        const codigo = lastDisconnect?.error?.output?.statusCode;
        const err = new Error(codigo === DisconnectReason.loggedOut
          ? 'WhatsApp se desvinculó: hay que volver a escanear el QR'
          : `WhatsApp cerró la conexión (${codigo})`);
        err.codigo = codigo;
        mal(err);
      }
    });
  });
}

// Tiempos del turno. Las funciones de Vercel que envían mueren a los 60 s: esperar el turno
// más el trabajo con él debe caber ahí, y el turno debe durar más que ese trabajo.
const TURNO_S = 50;        // si su dueño se cae sin soltarlo, el turno se libera solo
const TRABAJO_MS = 36000;  // lo máximo que el dueño trabaja con el turno
const ESPERA_MS = 15000;   // lo máximo que se espera a que otro suelte el turno

/**
 * Turno para usar WhatsApp. Si dos funciones se conectan a la vez con la misma sesión
 * (por ejemplo, ella registra la pastilla y pone un corazón seguido), WhatsApp cierra una
 * de las dos y las claves de cifrado guardadas se pueden pisar. Con el turno van en fila.
 * fn recibe el momento límite (Date.now()) hasta el que puede trabajar.
 */
export async function enTurno(fn, { esperaMs = ESPERA_MS } = {}) {
  const sql = db();
  const yo = crypto.randomUUID();
  const hastaCuando = Date.now() + esperaMs;
  for (;;) {
    const [tomado] = await sql`
      insert into privado.whatsapp_turno (id, dueno, hasta)
      values (1, ${yo}, now() + make_interval(secs => ${TURNO_S}))
      on conflict (id) do update set dueno = excluded.dueno, hasta = excluded.hasta
        where privado.whatsapp_turno.hasta < now()
      returning dueno`;
    if (tomado) break;
    if (Date.now() > hastaCuando) {
      const err = new Error('WhatsApp siguió ocupado con otro envío');
      err.ocupado = true;
      throw err;
    }
    await pausa(1500);
  }
  try {
    return await fn(Date.now() + TRABAJO_MS);
  } finally {
    await sql`delete from privado.whatsapp_turno where dueno = ${yo}`;
  }
}

/**
 * Envía mensajes a él o a ella. mensajes: [{ numero: '57311…', texto }].
 * Primero quedan en una cola en la base de datos y luego se envía todo lo que haya en ella.
 * Si otro envío tiene el turno demasiado tiempo, no se pierden: salen con el siguiente envío
 * (o con el cron de la noche). Devuelve cuántos mensajes salieron.
 */
export async function enviarWhatsApp(mensajes) {
  const destinos = juntarMensajes(mensajes.filter((m) => m.numero));
  if (!destinos.length) return 0;
  await db()`insert into privado.whatsapp_cola ${db()(destinos, 'numero', 'texto')}`;
  try {
    return await enTurno((limite) => vaciarCola(limite));
  } catch (err) {
    if (!err.ocupado) throw err;
    console.warn('WhatsApp ocupado: el mensaje queda en cola y sale con el siguiente envío');
    return 0;
  }
}

/** Envía lo que esté en la cola. Solo se llama con el turno tomado. */
export async function vaciarCola(limite) {
  const sql = db();
  // Un aviso de hace horas ya no sirve ("puso un corazón hoy" al día siguiente).
  const viejos = await sql`delete from privado.whatsapp_cola where creado < now() - interval '3 hours' returning id`;
  if (viejos.length) console.error(`Se descartaron ${viejos.length} mensajes de WhatsApp que no salieron a tiempo`);
  const filas = await sql`select id, numero, texto from privado.whatsapp_cola order by id`;
  if (!filas.length) return 0;
  return enviarYa(filas, limite, (fila) => sql`delete from privado.whatsapp_cola where id = ${fila.id}`);
}

/**
 * Se conecta, envía y cierra, sin pasarse del momento límite.
 * alSalir(m) se llama por cada mensaje que ya no hay que reintentar.
 */
export async function enviarYa(destinos, limite, alSalir = () => {}) {
  if (!destinos.length) return 0;
  const auth = await authPostgres();
  if (!auth.state.creds.me) throw new Error('WhatsApp no está vinculado (npm run whatsapp:vincular)');

  const version = await versionWhatsApp();
  const resta = () => limite - Date.now();
  const listos = new Set(); // si se reintenta, no se repite lo que ya salió
  let enviados = 0;
  for (let intento = 1; ; intento++) {
    if (resta() < 8000) throw new Error('No alcanzó el tiempo para enviar por WhatsApp');
    const sock = crearSocket(auth, version);
    try {
      await esperarApertura(sock, Math.min(25000, resta() - 5000));
      for (const m of destinos) {
        if (listos.has(m)) continue;
        const [r] = await sock.onWhatsApp(m.numero);
        if (!r?.exists) {
          console.error(`El número ${m.numero} no tiene WhatsApp`);
        } else {
          await sock.sendMessage(r.jid, { text: m.texto });
          enviados++;
        }
        listos.add(m);
        await alSalir(m);
      }
      await pausa(2500); // deja salir los mensajes antes de cerrar
      return enviados;
    } catch (err) {
      // WhatsApp a veces pide reiniciar la conexión al abrirla, o la cierra porque otra
      // sesión (como el script de prueba) estaba conectada: se reintenta.
      const reintentable = [DisconnectReason.restartRequired, DisconnectReason.connectionReplaced];
      if (reintentable.includes(err.codigo) && intento < 3) {
        await pausa(err.codigo === DisconnectReason.restartRequired ? 0 : 3000);
        continue;
      }
      throw err;
    } finally {
      sock.end(undefined);
      await auth.pendiente();
    }
  }
}

/** Varios mensajes para el mismo número salen como uno solo, con un único encabezado. */
export function juntarMensajes(mensajes) {
  const porNumero = new Map();
  for (const { numero, texto } of mensajes) {
    const previo = porNumero.get(numero);
    porNumero.set(numero, previo ? `${previo}\n\n${texto.replace(/^\*Pastillita\*\n/, '')}` : texto);
  }
  return [...porNumero].map(([numero, texto]) => ({ numero, texto }));
}

// ---------- Mensajes ----------
const ELLA = () => process.env.NOMBRE_ELLA || 'ella';
const TRATO = process.env.TRATO_ELLA || 'mi amor'; // cómo se le habla a ella
const Trato = TRATO.charAt(0).toUpperCase() + TRATO.slice(1);
const EL = () => process.env.NOMBRE_EL || '';
/** URL de la app: APP_URL o, si falta o quedó el ejemplo, la de producción que da Vercel. */
function urlApp() {
  const propia = process.env.APP_URL;
  if (propia && !propia.includes('TU-APP')) return propia.replace(/\/$/, '');
  const vercel = process.env.VERCEL_PROJECT_PRODUCTION_URL;
  return vercel ? `https://${vercel}` : '';
}
const url = () => (urlApp() ? `\n${urlApp()}` : '');

/** 'Buenos días' / 'Buenas tardes' / 'Buenas noches' según la hora de Colombia. */
function saludo() {
  const h = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Bogota', hour: '2-digit', hourCycle: 'h23' }).format(new Date()));
  return h < 12 ? 'Buenos días' : h < 19 ? 'Buenas tardes' : 'Buenas noches';
}

export function mensajesRecordatorio(hora) {
  return [
    {
      numero: process.env.WHATSAPP_ELLA,
      texto: `*Pastillita*\n${saludo()}, ${TRATO}. Son las ${hora}: es hora de tu pastilla.\nCuando te la tomes, regístrala aquí:${url()}`,
    },
    {
      numero: process.env.WHATSAPP_EL,
      texto: `*Pastillita*\n${EL() ? `${EL()}, s` : 'S'}on las ${hora} y ${ELLA()} aún no ha registrado la pastilla de hoy. Ya le llegó su recordatorio.`,
    },
  ];
}

export function mensajeTomada({ hora, racha, tarde }) {
  const detalle = [
    tarde ? 'Fue después de la hora del recordatorio.' : '',
    racha > 1 ? `Lleva ${racha} días seguidos.` : '',
  ].filter(Boolean).join(' ');
  return [{
    numero: process.env.WHATSAPP_EL,
    texto: `*Pastillita*\n${ELLA()} se tomó la pastilla de hoy a las ${hora}.${detalle ? `\n${detalle}` : ''}`,
  }];
}

export function mensajeDeshecha() {
  return [{
    numero: process.env.WHATSAPP_EL,
    texto: `*Pastillita*\n${ELLA()} quitó el registro de hoy porque lo había marcado por error. Por ahora la pastilla aparece como no tomada.`,
  }];
}

export function mensajesAlerta(hora) {
  return [
    {
      numero: process.env.WHATSAPP_ELLA,
      texto: `*Pastillita*\n${Trato}, ya son las ${hora} y tu pastilla de hoy sigue sin registrarse. Tómatela y márcala aquí:${url()}`,
    },
    {
      numero: process.env.WHATSAPP_EL,
      texto: `*Pastillita*\n${EL() ? `${EL()}, y` : 'Y'}a son las ${hora} y ${ELLA()} todavía no registra la pastilla de hoy. Recuérdale con cariño.`,
    },
  ];
}

// ---------- Corazones y cólicos ----------
const fmtDia = new Intl.DateTimeFormat('es-CO', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' });
const fmtMes = new Intl.DateTimeFormat('es-CO', { timeZone: 'UTC', month: 'long' });
const aDate = (f) => new Date(`${f}T00:00:00Z`);
const corazones = (n) => (n === 1 ? 'un corazón' : `${n} corazones`);

/** A él, cada vez que ella pone corazones. atras: 0 hoy, 1 ayer, etc. */
export function mensajeCorazones({ fecha, atras, puestos, total, totalMes }) {
  const cuando = atras === 0 ? 'hoy' : atras === 1 ? 'ayer' : `el ${fmtDia.format(aDate(fecha)).replace(',', '')}`;
  const ese = atras === 0 ? 'Hoy ya van' : 'Ese día quedaron';
  return [{
    numero: process.env.WHATSAPP_EL,
    texto: `*Pastillita*\n${ELLA()} puso ${corazones(puestos)} ${cuando} ❤️\n`
      + `${total > puestos ? `${ese} ${total}. ` : ''}En ${fmtMes.format(aDate(fecha))} llevan ${totalMes}.`,
  }];
}

const COMO_ESTA = [
  'no tiene cólicos hoy.',
  'tiene un poco de cólicos hoy. Un mimo no le cae mal.',
  'tiene cólicos fuertes hoy. Consiéntela mucho y pregúntale si necesita algo.',
];

/** A él, con lo que ella respondió. cambio: ya había respondido hoy y cambió la respuesta. */
export function mensajeColicos({ nivel, cambio }) {
  return [{
    numero: process.env.WHATSAPP_EL,
    texto: `*Pastillita*\n${cambio ? `${ELLA()} actualizó cómo se siente: ` : `${ELLA()} respondió que `}${COMO_ESTA[nivel]}`,
  }];
}

/**
 * A ella, en los días cerca del descanso si no ha respondido en la app.
 * conRecordatorio: sale pegada al recordatorio de la pastilla, que ya trae el enlace.
 */
export function mensajePreguntaColicos({ conRecordatorio = false } = {}) {
  return [{
    numero: process.env.WHATSAPP_ELLA,
    texto: conRecordatorio
      ? '*Pastillita*\nY cuando entres, cuéntame si hoy tienes cólicos.'
      : `*Pastillita*\n${saludo()}, ${TRATO}. ¿Cómo te sientes hoy? ¿Tienes cólicos?\nCuéntame aquí y le aviso a ${EL() || 'él'}:${url()}`,
  }];
}
