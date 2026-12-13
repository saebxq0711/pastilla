// Corazones de un día: ella fija cuántos hay (de 0 a 20), hoy o en los últimos dos meses.
// Si quedaron más que antes, a él le llega un WhatsApp; quitar corazones no avisa.
import { waitUntil } from '@vercel/functions';
import { responder, leerJson, ruta } from './_lib/http.js';
import { haySesion } from './_lib/sesion.js';
import { db } from './_lib/db.js';
import { hoyColombia } from './_lib/hora.js';
import { estado } from './_lib/estado.js';
import { diffDias, esFecha } from '../public/ciclo.js';

const DIAS_ATRAS = 62;
const MAX_CORAZONES = 20;

export default ruta(['POST'], async (req, res) => {
  if (!haySesion(req)) return responder(res, 401, { error: 'Sin sesión' });

  const { fecha, cantidad } = await leerJson(req);
  if (!esFecha(fecha) || !Number.isInteger(cantidad) || cantidad < 0 || cantidad > MAX_CORAZONES) {
    return responder(res, 400, { error: 'Datos inválidos' });
  }
  const atras = diffDias(hoyColombia(), fecha);
  if (atras < 0) return responder(res, 400, { error: 'Ese día todavía no llega' });
  if (atras > DIAS_ATRAS) return responder(res, 400, { error: 'Solo se pueden poner en los últimos dos meses' });

  const sql = db();
  // Una sola consulta guarda y devuelve cuántos había, para saber si se pusieron más.
  const [fila] = cantidad === 0
    ? await sql`delete from corazones where fecha = ${fecha} returning cantidad as antes`
    : await sql`
        with previo as (select cantidad from corazones where fecha = ${fecha})
        insert into corazones (fecha, cantidad) values (${fecha}, ${cantidad})
        on conflict (fecha) do update set cantidad = excluded.cantidad, actualizado_en = now()
        returning (select cantidad from previo) as antes`;
  const antes = fila?.antes ?? 0;

  const datos = await estado();
  responder(res, 200, datos);

  if (cantidad > antes) {
    const mes = fecha.slice(0, 7);
    const totalMes = datos.corazones.filter((c) => c.fecha.startsWith(mes)).reduce((s, c) => s + c.cantidad, 0);
    waitUntil(import('./_lib/whatsapp.js')
      .then((wa) => wa.enviarWhatsApp(wa.mensajeCorazones({ fecha, atras, puestos: cantidad - antes, total: cantidad, totalMes })))
      .catch((err) => console.error('No se pudo avisar de los corazones por WhatsApp', err)));
  }
});
