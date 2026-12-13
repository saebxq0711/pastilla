// Respuesta de hoy a "¿tienes cólicos?" (0 no, 1 un poco, 2 fuertes). A él le llega por WhatsApp.
// La app manda el día que tenía en pantalla: si ya pasó la medianoche, no se guarda en otro día.
import { waitUntil } from '@vercel/functions';
import { responder, leerJson, ruta } from './_lib/http.js';
import { haySesion } from './_lib/sesion.js';
import { db, leerAjustes } from './_lib/db.js';
import { hoyColombia } from './_lib/hora.js';
import { estado } from './_lib/estado.js';
import { preguntarColicos } from '../public/ciclo.js';

export default ruta(['POST'], async (req, res) => {
  if (!haySesion(req)) return responder(res, 401, { error: 'Sin sesión' });

  const { fecha, nivel } = await leerJson(req);
  if (![0, 1, 2].includes(nivel)) return responder(res, 400, { error: 'Respuesta inválida' });

  const hoy = hoyColombia();
  if (fecha !== hoy) return responder(res, 409, { error: 'Ya cambió el día, vuelve a responder' });
  if (!preguntarColicos(hoy, await leerAjustes())) return responder(res, 400, { error: 'Hoy no toca esta pregunta' });
  const [fila] = await db()`
    with previo as (select nivel from colicos where fecha = ${hoy})
    insert into colicos (fecha, nivel) values (${hoy}, ${nivel})
    on conflict (fecha) do update set nivel = excluded.nivel, respondido_en = now()
    returning (select nivel from previo) as antes`;

  responder(res, 200, await estado());

  if (fila.antes !== nivel) {
    waitUntil(import('./_lib/whatsapp.js')
      .then((wa) => wa.enviarWhatsApp(wa.mensajeColicos({ nivel, cambio: fila.antes !== null })))
      .catch((err) => console.error('No se pudo avisar de los cólicos por WhatsApp', err)));
  }
});
