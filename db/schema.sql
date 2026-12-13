-- Tablas de Pastillita. Se puede correr varias veces sin romper nada.

create table if not exists tomas (
  fecha            date primary key,                 -- día en hora de Colombia
  tomada_en        timestamptz not null default now(),
  registrada_tarde boolean not null default false    -- marcada después desde el calendario
);

-- Un aviso por día y tipo: evita mensajes repetidos aunque el cron llame dos veces.
create table if not exists avisos (
  fecha      date not null,
  tipo       text not null,
  enviado_en timestamptz not null default now(),
  primary key (fecha, tipo)
);
-- 'colicos' es la pregunta de los días cerca del descanso; se reemplaza la regla vieja.
alter table avisos drop constraint if exists avisos_tipo_check;
alter table avisos add constraint avisos_tipo_check check (tipo in ('recordatorio', 'alerta', 'colicos'));

-- Corazones que ella pone cada día (también en días pasados).
create table if not exists corazones (
  fecha          date primary key,
  cantidad       int not null check (cantidad between 1 and 20),
  actualizado_en timestamptz not null default now()
);

-- Respuesta a "¿tienes cólicos?": 0 no, 1 un poco, 2 fuertes. Una por día.
create table if not exists colicos (
  fecha         date primary key,
  nivel         smallint not null check (nivel between 0 and 2),
  respondido_en timestamptz not null default now()
);

create table if not exists ajustes (
  id              int primary key default 1 check (id = 1),
  blister         text not null default '21' check (blister in ('28', '21')),
  inicio_blister  date,                                -- día 1 del blister actual
  inicio_registro date not null default (now() at time zone 'America/Bogota')::date
);

insert into ajustes (id) values (1) on conflict do nothing;

-- Sesión de WhatsApp vinculado. Va en un esquema que la API de Supabase no publica.
create schema if not exists privado;
revoke all on schema privado from public;
do $$ begin
  -- Los roles de la API solo existen en Supabase.
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on schema privado from anon, authenticated;
  end if;
end $$;
create table if not exists privado.whatsapp_auth (
  id    text primary key,
  valor text not null
);
-- Turno para usar WhatsApp: dos conexiones a la vez con la misma sesión se pisan.
create table if not exists privado.whatsapp_turno (
  id    int primary key default 1 check (id = 1),
  dueno text not null,
  hasta timestamptz not null
);
-- Mensajes por enviar: si WhatsApp está ocupado, esperan aquí al siguiente envío.
create table if not exists privado.whatsapp_cola (
  id     bigserial primary key,
  numero text not null,
  texto  text not null,
  creado timestamptz not null default now()
);

-- Supabase publica el esquema public por su API. Con RLS activo y sin políticas,
-- nadie entra por ahí; la web se conecta como postgres, que no pasa por RLS.
alter table tomas   enable row level security;
alter table avisos  enable row level security;
alter table ajustes enable row level security;
alter table corazones enable row level security;
alter table colicos enable row level security;
