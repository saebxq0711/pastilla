import {
  sumarDias, diffDias, esDescanso, diaDelBlister, fechasDelBlister, racha, mejorRacha, preguntarColicos, ACTIVAS,
} from './ciclo.js';

const $ = (id) => document.getElementById(id);
const ZONA = 'America/Bogota';
const reducir = matchMedia('(prefers-reduced-motion: reduce)');
const DIAS_ATRAS = 62;
const MAX_CORAZONES = 20;

let datos = null;    // última respuesta de /api/estado
let mesVisto = null; // 'YYYY-MM'
let ocupado = false;
let recien = null;   // fecha recién registrada, para animar su burbuja una sola vez

// ---------- Fechas ----------
const fmtHoy = new Intl.DateTimeFormat('en-CA', { timeZone: ZONA, year: 'numeric', month: '2-digit', day: '2-digit' });
const fmtHM = new Intl.DateTimeFormat('en-GB', { timeZone: ZONA, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const fmtLargo = new Intl.DateTimeFormat('es-CO', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' });
const fmtMes = new Intl.DateTimeFormat('es-CO', { timeZone: 'UTC', month: 'long', year: 'numeric' });
const fmtDiaSemana = new Intl.DateTimeFormat('es-CO', { timeZone: 'UTC', weekday: 'narrow' });
const fmtNombreMes = new Intl.DateTimeFormat('es-CO', { timeZone: 'UTC', month: 'long' });

const aDate = (f) => new Date(`${f}T00:00:00Z`);
const largo = (f) => fmtLargo.format(aDate(f)).replace(',', '');
const hoyLocal = () => fmtHoy.format(new Date());
const aMin = (hhmm) => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; };
const minutosAhora = () => aMin(fmtHM.format(new Date()));
function horaCorta(min) {
  const h = Math.floor(min / 60);
  return `${h % 12 || 12}:${String(min % 60).padStart(2, '0')} ${h < 12 ? 'a. m.' : 'p. m.'}`;
}
/** 'mañana' o 'el lunes 3 de noviembre'. */
const cuando = (f, hoy) => (diffDias(f, hoy) === 1 ? 'mañana' : `el ${largo(f)}`);
const svg = (id, clase = 'i') => `<svg class="${clase}"><use href="#${id}"/></svg>`;

// ---------- Red ----------
async function api(ruta, cuerpo, { keepalive = false } = {}) {
  const r = await fetch(`/api/${ruta}`, cuerpo === undefined
    ? { credentials: 'same-origin' }
    : { method: 'POST', credentials: 'same-origin', keepalive, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cuerpo) });
  const json = await r.json().catch(() => ({}));
  if (r.status === 401 && ruta !== 'login') { mostrar('login'); throw new Error('sesion'); }
  if (!r.ok) throw new Error(json.error || 'No se pudo conectar');
  return json;
}

// ---------- Detalles ----------
let toastTimer;
function toast(texto, { error = false } = {}) {
  const t = $('toast');
  t.querySelector('span').textContent = texto;
  t.querySelector('use').setAttribute('href', error ? '#i-alerta' : '#i-check-circulo');
  t.classList.toggle('error', error);
  t.classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('visible'), 2800);
}
const toastError = (err) => toast(navigator.onLine ? err.message : 'Sin conexión, intenta de nuevo', { error: true });

function haptico() {
  if (navigator.vibrate) navigator.vibrate(12);
  else document.querySelector('.haptico input')?.click();
}

let pantalla = 'login';
let vistaActual = location.hash === '#corazones' ? 'corazones' : 'pastilla';

function mostrar(cual) {
  pantalla = cual;
  $('login').hidden = cual !== 'login';
  $('inicio').hidden = cual !== 'inicio';
  $('barra').hidden = cual !== 'inicio' || vistaActual !== 'pastilla';
}

/** Cambia entre la página de la pastilla y la de los corazones. */
function verVista(vista, { animar = true } = {}) {
  const cambio = vista !== vistaActual;
  vistaActual = vista;
  document.body.dataset.vista = vista;
  $('pestanas').dataset.vista = vista;
  for (const tab of $('pestanas').querySelectorAll('[role="tab"]')) {
    const activa = tab.dataset.vista === vista;
    tab.setAttribute('aria-selected', String(activa));
    tab.tabIndex = activa ? 0 : -1;
  }
  $('vista-pastilla').hidden = vista !== 'pastilla';
  $('vista-corazones').hidden = vista !== 'corazones';
  $('abrir-ajustes').classList.toggle('oculto', vista !== 'pastilla');
  $('barra').hidden = pantalla !== 'inicio' || vista !== 'pastilla';
  history.replaceState(null, '', vista === 'corazones' ? '#corazones' : location.pathname + location.search);
  if (!cambio || !animar) return;
  window.scrollTo(0, 0);
  if (!reducir.matches) {
    $(`vista-${vista}`).animate(
      [{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }],
      { duration: 260, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' },
    );
  }
}

// ---------- Estado derivado ----------
function derivar() {
  const { hoy, ajustes, tomas } = datos;
  const tomadas = new Set(tomas.map((t) => t.fecha));
  const colicos = new Map((datos.colicos || []).map((c) => [c.fecha, c.nivel]));
  return {
    hoy, ajustes, tomas, tomadas, colicos,
    deHoy: tomas.find((t) => t.fecha === hoy),
    descansoHoy: esDescanso(hoy, ajustes),
  };
}

function estadoDia(f, d) {
  if (d.tomadas.has(f)) return 'tomada';
  if (diffDias(f, d.hoy) > 0) return esDescanso(f, d.ajustes) ? 'descanso futuro' : 'futuro';
  if (esDescanso(f, d.ajustes)) return 'descanso';
  if (f < d.ajustes.inicioRegistro) return 'fuera';
  if (f === d.hoy) return 'pendiente';
  return 'olvidada';
}

const ETIQUETAS = {
  tomada: 'Tomada', olvidada: 'No tomada', descanso: 'Descanso', pendiente: 'Pendiente',
  futuro: 'Aún no llega', 'descanso futuro': 'Descanso', fuera: 'Sin registro',
};

const sePuedeTocar = (f, d) => { const atras = diffDias(d.hoy, f); return atras >= 0 && atras <= DIAS_ATRAS; };

// ---------- Pintar ----------
function pintar() {
  const d = derivar();
  const ahora = minutosAhora();
  const { horaToma, minutosAlerta } = datos;

  $('fecha-hoy').textContent = largo(d.hoy);
  const h = Math.floor(ahora / 60);
  $('saludo').textContent = h < 12 ? 'Buenos días' : h < 19 ? 'Buenas tardes' : 'Buenas noches';
  $('nombre').textContent = datos.nombre;
  for (const el of document.querySelectorAll('.info-el')) el.textContent = datos.nombreEl;

  const r = racha(d.tomadas, d.hoy, d.ajustes, d.ajustes.inicioRegistro);
  const diaBl = diaDelBlister(d.hoy, d.ajustes);
  const configurado = Boolean(d.ajustes.inicioBlister);
  const nuevoBlister = sumarDias(d.hoy, 29 - diaBl); // día 1 del siguiente blister
  $('bl-titulo').textContent = !configurado
    ? 'Tu blister'
    : d.descansoHoy ? `Descanso, día ${diaBl - ACTIVAS} de 7` : `Pastilla ${diaBl} de ${ACTIVAS}`;
  $('aviso-blister').hidden = configurado;
  $('racha-num').textContent = r;
  $('chip-racha').setAttribute('aria-label', `Racha de ${r} ${r === 1 ? 'día' : 'días'}`);

  // Línea de estado bajo el blister
  let icono = 'i-campana', texto, alerta = false;
  if (d.deHoy) {
    icono = 'i-check-circulo';
    texto = r > 1 ? `Vas ${r} días seguidos sin fallar, ${datos.nombre}` : `Lista por hoy, ${datos.nombre}`;
  } else if (d.descansoHoy) {
    icono = 'i-luna';
    texto = diaBl === 28 ? 'Último día de descanso: mañana empiezas blister nuevo' : `Descanso. Empiezas blister nuevo ${cuando(nuevoBlister, d.hoy)}`;
  } else if (ahora >= horaToma + minutosAlerta) {
    icono = 'i-alarma';
    texto = 'Ya pasó la hora, aún estás a tiempo';
    alerta = true;
  } else if (ahora >= horaToma) {
    icono = 'i-alarma';
    texto = `Es la hora de tu pastilla, ${datos.nombre}`;
  } else {
    texto = configurado && diaBl === 1
      ? `Hoy empiezas blister nuevo. Recordatorio a las ${horaCorta(horaToma)}`
      : `Recordatorio a las ${horaCorta(horaToma)}`;
  }
  $('estado-icono').querySelector('use').setAttribute('href', `#${icono}`);
  $('estado-texto').textContent = texto;
  $('blister-estado').classList.toggle('alerta', alerta);

  // Barra inferior
  const barra = $('barra');
  barra.dataset.modo = d.deHoy ? 'hecho' : d.descansoHoy ? 'descanso' : 'accion';
  barra.classList.toggle('tarde', alerta);
  if (d.deHoy) {
    $('hecho-titulo').textContent = 'Tomada hoy';
    $('hecho-sub').textContent = d.deHoy.tarde ? 'Registrada desde el historial' : `A las ${horaCorta(aMin(d.deHoy.hora))}`;
  }
  $('descanso-sub').textContent = `Nuevo blister ${cuando(nuevoBlister, d.hoy)}`;

  // Estadísticas
  $('st-racha').textContent = r;
  $('st-racha-lbl').textContent = r === 1 ? 'día seguido' : 'días seguidos';
  const inicioMes = `${d.hoy.slice(0, 8)}01`;
  let tocaban = 0, hechas = 0;
  for (let f = inicioMes > d.ajustes.inicioRegistro ? inicioMes : d.ajustes.inicioRegistro; f <= d.hoy; f = sumarDias(f, 1)) {
    if (esDescanso(f, d.ajustes)) continue;
    if (d.tomadas.has(f)) { hechas++; tocaban++; } else if (f !== d.hoy) tocaban++;
  }
  $('st-mes').textContent = tocaban ? `${hechas}/${tocaban}` : '—';
  const horas = d.tomas.filter((t) => !t.tarde).slice(-30).map((t) => aMin(t.hora)).sort((a, b) => a - b);
  $('st-hora').textContent = horas.length ? horaCorta(horas[Math.floor(horas.length / 2)]).replace(/ (a|p)\. m\./, ' $1m') : '—';

  const mejor = mejorRacha(d.tomadas, d.hoy, d.ajustes, d.ajustes.inicioRegistro);
  $('pie').textContent = mejor > 1 ? `Mejor racha: ${mejor} días` : '';

  pintarBlister(d);
  pintarColicos(d);
  pintarCorazones();
  pintarCalendario();
}

function pintarBlister(d) {
  const fechas = fechasDelBlister(d.hoy, d.ajustes);
  $('lamina-dias').innerHTML = fechas.slice(0, 7)
    .map((f) => `<span>${fmtDiaSemana.format(aDate(f)).toUpperCase()}</span>`).join('');

  const frag = document.createDocumentFragment();
  for (const [i, f] of fechas.entries()) {
    let est = estadoDia(f, d);
    // Bellaface siempre trae 7 días sin pastilla al final, esté o no configurado el blister.
    if (i >= ACTIVAS && est !== 'tomada' && !est.startsWith('descanso')) {
      est = diffDias(f, d.hoy) > 0 ? 'descanso futuro' : 'descanso';
    }
    const b = document.createElement('button');
    b.className = `burbuja ${est}${f === d.hoy ? ' hoy' : ''}${f === recien ? ' recien' : ''}`;
    b.dataset.fecha = f;
    b.disabled = !sePuedeTocar(f, d);
    b.setAttribute('aria-label', `${largo(f)}: ${ETIQUETAS[est]}`);
    if (est === 'tomada') b.innerHTML = svg('i-check', 'i marca-check');
    else if (est.startsWith('descanso')) b.innerHTML = svg('i-luna', 'i marca-luna');
    else b.innerHTML = `<span class="tableta"></span>${f === d.hoy && !reducir.matches ? '<span class="anillo"></span>' : ''}`;
    frag.append(b);
  }
  $('lamina-grid').replaceChildren(frag);
}

// ---------- Calendarios (pastilla y corazones) ----------
const mesMas = (mes, delta) => {
  const [y, m] = mes.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + delta, 1)).toISOString().slice(0, 7);
};

/** Celdas de un mes, lunes primero. celda(fecha, numero) crea el botón de cada día. */
function celdasDelMes(mes, celda) {
  const primero = `${mes}-01`;
  const huecos = (aDate(primero).getUTCDay() + 6) % 7;
  const [y, m] = mes.split('-').map(Number);
  const diasMes = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const frag = document.createDocumentFragment();
  for (let i = 0; i < huecos; i++) {
    const v = document.createElement('span');
    v.className = 'dia vacio';
    frag.append(v);
  }
  for (let n = 1; n <= diasMes; n++) frag.append(celda(`${mes}-${String(n).padStart(2, '0')}`, n));
  return frag;
}

function animarMes(grid, direccion) {
  if (!direccion || reducir.matches) return;
  grid.animate(
    [{ opacity: 0, transform: `translateX(${direccion * 18}px)` }, { opacity: 1, transform: 'none' }],
    { duration: 240, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' },
  );
}

/** Deslizar la tarjeta del calendario hacia los lados cambia de mes. */
function deslizarMeses(tarjeta, ant, sig, cambiar) {
  let x0 = null, y0 = 0;
  tarjeta.addEventListener('pointerdown', (e) => { x0 = e.clientX; y0 = e.clientY; });
  tarjeta.addEventListener('pointerup', (e) => {
    if (x0 === null) return;
    const dx = e.clientX - x0, dy = e.clientY - y0;
    x0 = null;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5 && !(dx < 0 ? sig : ant).disabled) cambiar(dx < 0 ? 1 : -1);
  });
  tarjeta.addEventListener('pointercancel', () => { x0 = null; });
  ant.addEventListener('click', () => cambiar(-1));
  sig.addEventListener('click', () => cambiar(1));
}

function pintarCalendario(direccion = 0) {
  const d = derivar();
  mesVisto ??= d.hoy.slice(0, 7);
  const primero = `${mesVisto}-01`;
  $('cal-titulo').textContent = fmtMes.format(aDate(primero)).replace(' de ', ' ');
  const grid = $('cal-grid');
  grid.replaceChildren(celdasDelMes(mesVisto, (f, n) => {
    const est = estadoDia(f, d);
    const b = document.createElement('button');
    b.className = `dia ${est}${f === d.hoy ? ' hoy' : ''}`;
    b.textContent = n;
    b.dataset.fecha = f;
    b.disabled = !sePuedeTocar(f, d);
    b.setAttribute('aria-label', `${largo(f)}: ${ETIQUETAS[est]}`);
    return b;
  }));
  $('mes-sig').disabled = diffDias(primero, d.hoy) > 40;
  $('mes-ant').disabled = diffDias(d.hoy, primero) > 365;
  animarMes(grid, direccion);
}

// ---------- Animación al registrar ----------
/** La tableta de hoy salta de su burbuja. Devuelve una promesa que termina con la animación. */
function sacarTableta(fecha) {
  const burbuja = document.querySelector(`.burbuja[data-fecha="${fecha}"]`);
  const tableta = burbuja?.querySelector('.tableta');
  if (!tableta || reducir.matches) return Promise.resolve();
  burbuja.querySelector('.anillo')?.remove();
  chispas(burbuja);
  return tableta.animate(
    [
      { transform: 'none', opacity: 1 },
      { transform: 'translateY(-6px) scale(1.3)', opacity: 1, offset: 0.4 },
      { transform: 'translateY(-26px) scale(0.5) rotate(40deg)', opacity: 0 },
    ],
    { duration: 380, easing: 'cubic-bezier(0.23, 1, 0.32, 1)', fill: 'forwards' },
  ).finished;
}

function chispas(origen) {
  const caja = origen.getBoundingClientRect();
  const capa = $('chispas');
  capa.style.transform = `translate(${caja.left + caja.width / 2}px, ${caja.top + caja.height / 2}px)`;
  const total = 12;
  for (let i = 0; i < total; i++) {
    const c = document.createElement('i');
    c.className = 'chispa';
    capa.append(c);
    const ang = (i / total) * 360 + Math.random() * 12;
    const dist = 30 + Math.random() * 18;
    c.animate(
      [
        { transform: `rotate(${ang}deg) translateY(-10px) scaleY(0.4)`, opacity: 0 },
        { transform: `rotate(${ang}deg) translateY(-${dist * 0.7}px) scaleY(1)`, opacity: 1, offset: 0.35 },
        { transform: `rotate(${ang}deg) translateY(-${dist}px) scaleY(0.2)`, opacity: 0 },
      ],
      { duration: 560, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' },
    ).finished.then(() => c.remove());
  }
}

// ---------- Acciones ----------
async function marcar(fecha, tomada) {
  if (ocupado) return;
  ocupado = true;
  const antes = datos;
  const esHoy = fecha === datos.hoy;

  // La petición sale ya; la pantalla cambia cuando la tableta termina de saltar.
  const peticion = api('dia', { fecha, tomada }).then((r) => ({ r }), (e) => ({ e }));
  if (tomada && esHoy) {
    haptico();
    await sacarTableta(fecha);
  }

  datos = {
    ...datos,
    tomas: tomada
      ? [...datos.tomas, { fecha, hora: fmtHM.format(new Date()), tarde: !esHoy }]
      : datos.tomas.filter((t) => t.fecha !== fecha),
  };
  recien = tomada ? fecha : null;
  pintar();
  setTimeout(() => { recien = null; }, 900);

  const { r, e } = await peticion;
  if (e) {
    if (e.message !== 'sesion') {
      datos = antes;
      pintar();
      toastError(e);
    }
  } else {
    datos = r;
    pintar();
    if (esHoy && tomada) toast(`Registrada. Le avisamos a ${datos.nombreEl}`);
    else if (esHoy) toast('Registro de hoy deshecho');
    else toast(tomada ? 'Día marcado como tomado' : 'Registro quitado');
  }
  ocupado = false;
}

$('btn-tomar').addEventListener('click', () => {
  if (!derivar().deHoy) marcar(datos.hoy, true);
});
$('deshacer').addEventListener('click', () => marcar(datos.hoy, false));
deslizarMeses($('cal-grid').closest('.historial'), $('mes-ant'), $('mes-sig'), (delta) => {
  mesVisto = mesMas(mesVisto, delta);
  pintarCalendario(delta);
});

// ---------- Hojas ----------
function abrirHoja(hoja) {
  // showModal enfoca el panel (autofocus); se vuelve a enfocar sin desplazar nada por si
  // el navegador ignoró el autofocus, y el panel empieza arriba.
  hoja.showModal();
  const panel = hoja.querySelector('.hoja-panel');
  panel.scrollTop = 0;
  panel.focus({ preventScroll: true });
  requestAnimationFrame(() => requestAnimationFrame(() => hoja.classList.add('abierta')));
}
function cerrarHoja(hoja) {
  if (!hoja.open) return;
  hoja.classList.remove('abierta');
  const fin = () => hoja.open && hoja.close();
  if (reducir.matches) return setTimeout(fin, 200);
  hoja.querySelector('.hoja-panel').addEventListener('transitionend', fin, { once: true });
  setTimeout(fin, 400);
}
for (const hoja of document.querySelectorAll('.hoja')) {
  hoja.addEventListener('click', (e) => { if (e.target.closest('[data-cerrar]')) cerrarHoja(hoja); });
  hoja.addEventListener('cancel', (e) => { e.preventDefault(); cerrarHoja(hoja); });
}

let diaAbierto = null;
function abrirDia(f) {
  const d = derivar();
  // Hoy pendiente: tocar su burbuja es lo mismo que el botón principal.
  if (f === d.hoy && !d.deHoy && !d.descansoHoy) return marcar(f, true);

  const est = estadoDia(f, d);
  const toma = d.tomas.find((t) => t.fecha === f);
  diaAbierto = f;

  const chip = $('dia-chip');
  chip.className = `hoja-chip ${est.split(' ')[0]}`;
  chip.querySelector('use').setAttribute('href', {
    tomada: '#i-check-circulo', olvidada: '#i-alerta', descanso: '#i-luna',
  }[est.split(' ')[0]] || '#i-reloj');
  chip.querySelector('span').textContent = est === 'tomada'
    ? (toma.tarde ? 'Tomada, registrada después' : `Tomada a las ${horaCorta(aMin(toma.hora))}`)
    : ETIQUETAS[est];
  $('dia-titulo').textContent = f === d.hoy ? `Hoy, ${largo(f)}` : largo(f);
  $('dia-texto').textContent = est === 'tomada'
    ? 'Si se marcó por error, puedes quitar el registro.'
    : est.startsWith('descanso')
      ? 'Es un día de descanso del blister. Si igual te la tomaste, puedes marcarla.'
      : 'Si te la tomaste y no la registraste, márcala aquí.';
  $('dia-si').hidden = est === 'tomada';
  $('dia-no').hidden = est !== 'tomada';
  const nivel = d.colicos.get(f);
  $('dia-colicos').hidden = nivel === undefined;
  if (nivel !== undefined) $('dia-colicos').querySelector('span').textContent = `Cólicos: ${NIVELES[nivel]}`;
  abrirHoja($('hoja-dia'));
}

for (const id of ['cal-grid', 'lamina-grid']) {
  $(id).addEventListener('click', (e) => {
    const b = e.target.closest('[data-fecha]');
    if (b && !b.disabled) abrirDia(b.dataset.fecha);
  });
}
$('dia-si').addEventListener('click', () => { cerrarHoja($('hoja-dia')); marcar(diaAbierto, true); });
$('dia-no').addEventListener('click', () => { cerrarHoja($('hoja-dia')); marcar(diaAbierto, false); });

// ---------- Corazones ----------
// Cada toque cambia el número al instante y se guarda un momento después del último:
// así, varios toques seguidos son un solo WhatsApp para él.
const ESPERA_CORAZONES = 1200;
const corazonesPendientes = new Map(); // fecha -> cantidad que aún no se ha guardado
const relojesCorazones = new Map();

const textoCorazones = (n) => (n === 1 ? '1 corazón' : `${n} corazones`);

function corazonesDe(f) {
  if (corazonesPendientes.has(f)) return corazonesPendientes.get(f);
  return (datos.corazones || []).find((c) => c.fecha === f)?.cantidad ?? 0;
}

/** Corazones por día: lo guardado más lo que aún está pendiente. */
function corazonesPorDia() {
  const porDia = new Map((datos.corazones || []).map((c) => [c.fecha, c.cantidad]));
  for (const [f, n] of corazonesPendientes) porDia.set(f, n);
  return porDia;
}

function sumaCorazones(prefijo) {
  let total = 0;
  for (const [f, n] of corazonesPorDia()) if (f.startsWith(prefijo)) total += n;
  return total;
}

function pintarContadorCorazones(contador, salida, f) {
  const n = corazonesDe(f);
  salida.textContent = n;
  contador.dataset.fecha = f;
  contador.classList.toggle('vacio', n === 0);
  contador.querySelector('[data-paso="-1"]').disabled = n <= 0;
  contador.querySelector('[data-paso="1"]').disabled = n >= MAX_CORAZONES;
  const unidad = contador.querySelector('small');
  if (unidad) unidad.textContent = n === 1 ? 'corazón' : 'corazones';
}

let mesCorazones = null; // 'YYYY-MM' del historial de corazones

function pintarCorazones(direccion = 0) {
  const { hoy } = datos;
  $('cor-fecha').textContent = `Hoy · ${largo(hoy)}`;
  pintarContadorCorazones($('cor-contador'), $('cor-num'), hoy);
  $('cor-nota').textContent = `Cada vez que pones uno, le llega a ${datos.nombreEl}.`;

  const mes = hoy.slice(0, 7);
  const pasado = mesMas(mes, -1);
  $('cs-mes').textContent = sumaCorazones(mes);
  $('cs-pasado').textContent = sumaCorazones(pasado);
  $('cs-pasado-lbl').textContent = `en ${fmtNombreMes.format(aDate(`${pasado}-01`))}`;
  $('cs-anio').textContent = sumaCorazones(hoy.slice(0, 4));
  $('cs-anio-lbl').textContent = `en ${hoy.slice(0, 4)}`;

  // Historial de corazones
  const d = derivar();
  mesCorazones ??= mes;
  const primero = `${mesCorazones}-01`;
  $('cc-titulo').textContent = fmtMes.format(aDate(primero)).replace(' de ', ' ');
  const grid = $('cc-grid');
  grid.replaceChildren(celdasDelMes(mesCorazones, (f, numero) => {
    const n = corazonesDe(f);
    const b = document.createElement('button');
    b.className = `dia cor-dia${n ? ' con' : ''}${f === hoy ? ' hoy' : ''}${f > hoy ? ' futuro' : ''}`;
    b.textContent = numero;
    if (n) b.insertAdjacentHTML('beforeend', `<span class="dia-cor">${svg('i-corazon', 'i i-lleno')}${n > 1 ? `<b>${n}</b>` : ''}</span>`);
    b.dataset.fecha = f;
    b.disabled = !sePuedeTocar(f, d);
    b.setAttribute('aria-label', `${largo(f)}: ${n ? textoCorazones(n) : 'sin corazones'}`);
    return b;
  }));
  $('cc-sig').disabled = mesCorazones >= mes;
  $('cc-ant').disabled = diffDias(hoy, primero) > 365;
  animarMes(grid, direccion);
}

deslizarMeses($('historial-corazones'), $('cc-ant'), $('cc-sig'), (delta) => {
  mesCorazones = mesMas(mesCorazones, delta);
  pintarCorazones(delta);
});

let diaCorazones = null;
function abrirDiaCorazones(f) {
  diaCorazones = f;
  $('hc-titulo').textContent = f === datos.hoy ? `Hoy, ${largo(f)}` : largo(f);
  $('hc-texto').textContent = `Si pones más, a ${datos.nombreEl} le llega un WhatsApp.`;
  pintarContadorCorazones($('hc-contador'), $('hc-num'), f);
  abrirHoja($('hoja-corazones'));
}

$('cc-grid').addEventListener('click', (e) => {
  const b = e.target.closest('[data-fecha]');
  if (b && !b.disabled) abrirDiaCorazones(b.dataset.fecha);
});

function repintarCorazones(f) {
  pintarCorazones();
  if ($('hoja-corazones').open && diaCorazones === f) pintarContadorCorazones($('hc-contador'), $('hc-num'), f);
}

/** Un corazón sale flotando del botón. */
function latido(boton) {
  if (reducir.matches) return;
  boton.animate(
    [{ transform: 'scale(1)' }, { transform: 'scale(1.18)', offset: 0.35 }, { transform: 'scale(1)' }],
    { duration: 320, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' },
  );
  const caja = boton.getBoundingClientRect();
  const h = document.createElement('span');
  h.className = 'corazon-vuela';
  h.innerHTML = svg('i-corazon', 'i i-lleno');
  h.style.left = `${caja.left + caja.width / 2}px`;
  h.style.top = `${caja.top}px`;
  document.body.append(h);
  const dx = (Math.random() - 0.5) * 28;
  h.animate(
    [
      { transform: 'translate(0, 0) scale(0.6)', opacity: 0 },
      { transform: `translate(${dx * 0.4}px, -18px) scale(1.1)`, opacity: 1, offset: 0.3 },
      { transform: `translate(${dx}px, -58px) scale(0.9)`, opacity: 0 },
    ],
    { duration: 720, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' },
  ).finished.then(() => h.remove());
}

function cambiarCorazones(f, paso, boton) {
  const actual = corazonesDe(f);
  const n = Math.min(MAX_CORAZONES, Math.max(0, actual + paso));
  if (n === actual) return;
  corazonesPendientes.set(f, n);
  if (paso > 0) {
    haptico();
    latido(boton);
  }
  repintarCorazones(f);
  clearTimeout(relojesCorazones.get(f));
  relojesCorazones.set(f, setTimeout(() => guardarCorazones(f), ESPERA_CORAZONES));
}

const enVuelo = new Set(); // fechas con un guardado en camino: uno a la vez por día
const corazonesGuardados = (f) => (datos.corazones || []).find((c) => c.fecha === f)?.cantidad ?? 0;

async function guardarCorazones(f, opciones) {
  clearTimeout(relojesCorazones.get(f));
  relojesCorazones.delete(f);
  // Si ya va uno en camino, este se guarda cuando ese termine (ver finally).
  if (enVuelo.has(f) || !corazonesPendientes.has(f)) return;
  const cantidad = corazonesPendientes.get(f);
  const antes = corazonesGuardados(f);
  if (cantidad === antes) {
    corazonesPendientes.delete(f);
    return;
  }
  enVuelo.add(f);
  let sinSesion = false;
  try {
    const r = await api('corazones', { fecha: f, cantidad }, opciones);
    // Si siguió tocando mientras se guardaba, lo nuevo sigue pendiente.
    if (corazonesPendientes.get(f) === cantidad) corazonesPendientes.delete(f);
    datos = { ...datos, corazones: r.corazones };
    if (cantidad > antes) toast(`Le avisamos a ${datos.nombreEl}`);
  } catch (err) {
    // Sin sesión se queda pendiente y se guarda al volver a entrar (ver cargar).
    sinSesion = err.message === 'sesion';
    if (!sinSesion) {
      if (corazonesPendientes.get(f) === cantidad) corazonesPendientes.delete(f);
      toastError(err);
    }
  } finally {
    enVuelo.delete(f);
    repintarCorazones(f);
    if (!sinSesion && corazonesPendientes.has(f) && !relojesCorazones.has(f)) guardarCorazones(f);
  }
}

/** Guarda ya lo que esté pendiente (al volver a entrar o al salir de la app). */
function guardarCorazonesPendientes(opciones) {
  for (const f of [...corazonesPendientes.keys()]) guardarCorazones(f, opciones);
}

for (const id of ['cor-contador', 'hc-contador']) {
  $(id).addEventListener('click', (e) => {
    const b = e.target.closest('[data-paso]');
    if (b && !b.disabled) cambiarCorazones($(id).dataset.fecha, Number(b.dataset.paso), b);
  });
}

// Si cierra la app justo después de tocar, lo pendiente se guarda igual.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') guardarCorazonesPendientes({ keepalive: true });
});

// ---------- Cólicos ----------
const NIVELES = ['no', 'un poco', 'fuertes'];
let colicoEnCurso = false;

function pintarColicos(d) {
  const preguntar = preguntarColicos(d.hoy, d.ajustes);
  $('colicos').hidden = !preguntar;
  if (!preguntar) return;
  const nivel = d.colicos.get(d.hoy);
  $('col-etiqueta').textContent = d.descansoHoy ? 'Semana de descanso' : 'Se acerca tu descanso';
  for (const b of $('col-opciones').children) {
    b.setAttribute('aria-pressed', String(Number(b.dataset.nivel) === nivel));
  }
  $('col-nota').textContent = nivel === undefined
    ? `Tu respuesta le llega a ${datos.nombreEl}.`
    : `Ya le contamos a ${datos.nombreEl}. Si cambia cómo te sientes, toca otra opción.`;
}

$('col-opciones').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-nivel]');
  if (!b || colicoEnCurso) return;
  const nivel = Number(b.dataset.nivel);
  const { hoy } = datos;
  if (derivar().colicos.get(hoy) === nivel) return;

  colicoEnCurso = true;
  const previo = datos.colicos;
  datos = { ...datos, colicos: [...(datos.colicos || []).filter((c) => c.fecha !== hoy), { fecha: hoy, nivel }] };
  haptico();
  pintarColicos(derivar());
  try {
    const r = await api('colicos', { fecha: hoy, nivel });
    datos = { ...datos, colicos: r.colicos };
    pintarColicos(derivar());
    toast(`Le avisamos a ${datos.nombreEl}`);
  } catch (err) {
    if (err.message !== 'sesion') {
      datos = { ...datos, colicos: previo };
      pintarColicos(derivar());
      toastError(err);
      if (hoyLocal() !== hoy) cargar(); // pasó la medianoche: trae el día nuevo
    }
  } finally {
    colicoEnCurso = false;
  }
});

// ---------- Ajustes: en qué va del blister ----------
const formAj = $('form-ajustes');
let ajNumero = 1;

/** Día 1 del blister según lo que ella eligió. */
function inicioElegido() {
  if (formAj.fase.value === 'tomando') return sumarDias(datos.hoy, 1 - ajNumero);
  const ultima = $('aj-ultima').value;
  return ultima ? sumarDias(ultima, 1 - ACTIVAS) : null;
}

function resumenCiclo(inicio) {
  const hoy = datos.hoy;
  const dia = diaDelBlister(hoy, { ...datos.ajustes, inicioBlister: inicio });
  const nuevo = sumarDias(hoy, 29 - dia);
  if (dia <= ACTIVAS) {
    const ultima = sumarDias(hoy, ACTIVAS - dia);
    return `Tu última pastilla de este blister es ${diffDias(ultima, hoy) === 0 ? 'hoy' : `el ${largo(ultima)}`}. Luego descansas 7 días y empiezas el siguiente el ${largo(nuevo)}.`;
  }
  return `Hoy es tu día ${dia - ACTIVAS} de descanso. Empiezas el blister nuevo ${cuando(nuevo, hoy)}.`;
}

function pintarAjustes() {
  const fase = formAj.fase.value;
  $('campo-tomando').hidden = fase !== 'tomando';
  $('campo-descanso').hidden = fase !== 'descanso';
  $('aj-numero').textContent = ajNumero;
  for (const b of formAj.querySelectorAll('.contador-btn')) {
    b.disabled = b.dataset.paso === '-1' ? ajNumero <= 1 : ajNumero >= ACTIVAS;
  }
  const inicio = inicioElegido();
  $('aj-resumen').textContent = inicio ? resumenCiclo(inicio) : '';
}

function abrirAjustes() {
  const { ajustes, hoy } = datos;
  const enDescanso = esDescanso(hoy, ajustes);
  formAj.fase.value = enDescanso ? 'descanso' : 'tomando';
  ajNumero = ajustes.inicioBlister && !enDescanso ? diaDelBlister(hoy, ajustes) : 1;
  // Si ya registró la de hoy, lo más probable es que la última haya sido hoy.
  const ultimaPorDefecto = datos.tomas.some((t) => t.fecha === hoy) ? hoy : sumarDias(hoy, -1);
  $('aj-ultima').value = enDescanso ? sumarDias(hoy, ACTIVAS - diaDelBlister(hoy, ajustes)) : ultimaPorDefecto;
  $('aj-ultima').max = hoy;
  pintarAjustes();
  abrirHoja($('hoja-ajustes'));
}

$('abrir-ajustes').addEventListener('click', abrirAjustes);
$('aviso-blister').addEventListener('click', abrirAjustes);
formAj.addEventListener('change', pintarAjustes);
$('aj-ultima').addEventListener('input', pintarAjustes);
formAj.querySelector('.contador').addEventListener('click', (e) => {
  const b = e.target.closest('.contador-btn');
  if (!b || b.disabled) return;
  ajNumero = Math.min(ACTIVAS, Math.max(1, ajNumero + Number(b.dataset.paso)));
  pintarAjustes();
});
formAj.addEventListener('submit', async (e) => {
  e.preventDefault();
  const inicioBlister = inicioElegido();
  if (!inicioBlister) return toast('Elige el día de tu última pastilla', { error: true });
  const boton = formAj.querySelector('[type="submit"]');
  boton.disabled = true;
  try {
    datos = await api('ajustes', { inicioBlister });
    cerrarHoja($('hoja-ajustes'));
    pintar();
    toast('Blister actualizado');
  } catch (err) {
    if (err.message !== 'sesion') toastError(err);
  } finally {
    boton.disabled = false;
  }
});

// ---------- Acceso con teclado numérico ----------
{
  const LARGO = 4;
  let codigo = '';
  const puntos = $('puntos');

  const pintarPuntos = () => [...puntos.children].forEach((p, i) => p.classList.toggle('lleno', i < codigo.length));

  async function enviar() {
    try {
      await api('login', { pin: codigo });
      puntos.classList.add('bien');
      await cargar();
      // Se olvida el código: si la sesión vuelve a caducar, el teclado debe empezar vacío.
      codigo = '';
      puntos.classList.remove('bien');
      pintarPuntos();
      $('pin-estado').textContent = '';
    } catch {
      $('pin-estado').textContent = 'Código incorrecto';
      puntos.classList.remove('mal');
      void puntos.offsetWidth;
      puntos.classList.add('mal');
      if (navigator.vibrate) navigator.vibrate([20, 40, 20]);
      setTimeout(() => { codigo = ''; puntos.classList.remove('mal'); pintarPuntos(); }, 450);
    }
  }

  function tecla(d) {
    if (d === 'borrar') codigo = codigo.slice(0, -1);
    else if (codigo.length < LARGO) codigo += d;
    pintarPuntos();
    if (codigo.length === LARGO) enviar();
  }

  $('teclado').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (b) tecla(b.dataset.borrar !== undefined ? 'borrar' : b.dataset.d);
  });
  document.addEventListener('keydown', (e) => {
    if ($('login').hidden) return;
    if (/^\d$/.test(e.key)) tecla(e.key);
    else if (e.key === 'Backspace') tecla('borrar');
  });
}

// ---------- Pestañas ----------
$('pestanas').addEventListener('click', (e) => {
  const tab = e.target.closest('[role="tab"]');
  if (tab) verVista(tab.dataset.vista);
});
$('pestanas').addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
  const otra = vistaActual === 'pastilla' ? 'corazones' : 'pastilla';
  verVista(otra);
  $(`tab-${otra}`).focus();
});
verVista(vistaActual, { animar: false });

// ---------- Arranque ----------
let version = null;

async function cargar() {
  try {
    datos = await api('estado');
    // Hay una versión nueva publicada: se recarga una vez para traer el código nuevo.
    if (version && datos.version !== version) {
      let ya = null;
      try { ya = sessionStorage.getItem('recargada'); } catch {}
      if (ya !== datos.version) {
        try { sessionStorage.setItem('recargada', datos.version); } catch {}
        location.reload();
        return;
      }
    }
    version = datos.version;
    mostrar('inicio');
    pintar();
    guardarCorazonesPendientes();
  } catch (err) {
    if (err.message !== 'sesion') toastError(err);
  }
}

// Al volver a la app (o cada minuto) se refresca: cambia el día, el texto de la hora, etc.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && datos) cargar();
});
setInterval(() => {
  if (!datos || document.hidden || ocupado) return;
  if (hoyLocal() !== datos.hoy) cargar();
  else pintar();
}, 60000);

cargar();
