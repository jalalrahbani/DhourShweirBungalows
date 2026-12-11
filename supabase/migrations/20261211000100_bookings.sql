create schema booking_private;
revoke all on schema booking_private from public, anon, authenticated;
grant usage on schema booking_private to anon, authenticated;
create extension if not exists btree_gist with schema extensions;
set search_path = public, extensions;

create table booking_private.cabins (
  id text primary key,
  capacity integer not null check (capacity > 0),
  overnight_price integer not null check (overnight_price > 0),
  day_price integer not null check (day_price > 0)
);
insert into booking_private.cabins values ('b1', 2, 100, 70), ('b2', 4, 150, 110), ('b3', 6, 200, 150);

create table booking_private.owners (email text primary key check (email = lower(email)));

create table booking_private.bookings (
  id uuid primary key,
  cabin text not null references booking_private.cabins (id),
  stay tstzrange not null check (not isempty(stay) and not lower_inf(stay) and not upper_inf(stay)),
  kind text not null check (kind in ('overnight', 'day-use', 'block')),
  status text not null check (status in ('pending', 'confirmed', 'declined', 'cancelled')),
  guest_name text not null,
  email text not null default '',
  phone text not null default '',
  guests integer not null,
  amount integer not null check (amount >= 0),
  notes text not null default '',
  created_at timestamptz not null default now(),
  payment_confirmed_at timestamptz,
  check ((kind = 'block' and guests = 0) or (kind <> 'block' and guests > 0)),
  exclude using gist (cabin with =, stay with &&) where (status = 'confirmed')
);
create index bookings_created_idx on booking_private.bookings (created_at desc, id);
create index bookings_email_idx on booking_private.bookings (email, created_at) where email <> '';
create index bookings_phone_idx on booking_private.bookings (phone, created_at) where phone <> '';

alter table booking_private.cabins enable row level security;
alter table booking_private.owners enable row level security;
alter table booking_private.bookings enable row level security;
revoke all on all tables in schema booking_private from public, anon, authenticated;
alter default privileges in schema booking_private revoke execute on functions from public;

create function booking_private.quote(cabin_id text, booking_kind text, start_date date, end_date date, arrival time)
returns table (slot tstzrange, total integer, capacity integer, available boolean)
language plpgsql stable security definer set search_path = '' as $$
declare
  cabin_record booking_private.cabins%rowtype;
  start_at timestamptz;
  end_at timestamptz;
  nights integer;
  first_local_day date;
  last_local_day date;
begin
  select * into cabin_record from booking_private.cabins where id = cabin_id;
  if not found or start_date is null or arrival is null or arrival >= '24:00'::time
     or not isfinite(start_date) or start_date > (now() at time zone 'Asia/Beirut')::date + 365 then
    raise exception 'Choose a bungalow and an arrival within the next year.' using errcode = '22023';
  end if;
  start_at := (start_date + arrival) at time zone 'Asia/Beirut';
  if start_at <= now() or (start_at at time zone 'Asia/Beirut') <> start_date + arrival then
    raise exception 'Choose a valid future arrival time in Lebanon.' using errcode = '22023';
  end if;
  if booking_kind = 'overnight' then
    if end_date is null or not isfinite(end_date) or end_date <= start_date or end_date > start_date + 30 then
      raise exception 'Choose a stay of one to thirty 24-hour periods.' using errcode = '22023';
    end if;
    nights := end_date - start_date;
    end_at := start_at + nights * interval '24 hours';
    total := cabin_record.overnight_price * nights;
  elsif booking_kind = 'day-use' then
    end_at := start_at + interval '8 hours';
    total := cabin_record.day_price;
  else
    raise exception 'Choose a valid stay type.' using errcode = '22023';
  end if;
  first_local_day := (start_at at time zone 'Asia/Beirut')::date;
  last_local_day := ((end_at - interval '1 microsecond') at time zone 'Asia/Beirut')::date;
  if exists (
    select 1 from generate_series(0, last_local_day - first_local_day) as days(offset_days)
    where to_char(first_local_day + offset_days, 'MM-DD') in ('12-24', '12-31')
  ) then
    raise exception 'Contact us on WhatsApp for Christmas Eve or New Year’s Eve pricing.' using errcode = '22023';
  end if;
  slot := tstzrange(start_at, end_at, '[)');
  capacity := cabin_record.capacity;
  available := not exists (
    select 1 from booking_private.bookings b
    where b.cabin = cabin_id and b.status = 'confirmed' and b.stay && slot
  );
  return next;
end;
$$;

create function booking_private.submit(request_id uuid, cabin_id text, booking_kind text,
  start_date date, end_date date, arrival time, name text, contact_email text,
  contact_phone text, party_size integer, guest_notes text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  offer record;
  existing booking_private.bookings%rowtype;
  clean_email text := lower(btrim(coalesce(contact_email, '')));
  clean_phone text := regexp_replace(coalesce(contact_phone, ''), '[^0-9+]', '', 'g');
  clean_name text := btrim(coalesce(name, ''));
  clean_notes text := btrim(coalesce(guest_notes, ''));
begin
  if request_id is null or char_length(clean_name) not between 2 and 100
     or char_length(clean_email) > 254 or char_length(clean_notes) > 800
     or (clean_email = '' and clean_phone = '')
     or (clean_email <> '' and clean_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$')
     or (clean_phone <> '' and clean_phone !~ '^\+?[0-9]{7,15}$') then
    raise exception 'Enter your name and a valid phone number or email.' using errcode = '22023';
  end if;
  -- Serialize exact retries and limit repetitive requests per contact in the database.
  perform pg_advisory_xact_lock(hashtextextended(request_id::text, 11));
  select * into existing from booking_private.bookings where id = request_id;
  if found then
    if existing.kind <> 'block' and existing.email = clean_email and existing.phone = clean_phone then
      return jsonb_build_object('id', existing.id, 'total', existing.amount);
    end if;
    raise exception 'This request reference is already in use.' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(coalesce(nullif(clean_email, ''), clean_phone), 12));
  if (select count(*) from booking_private.bookings b where b.created_at > now() - interval '1 hour'
      and ((clean_email <> '' and b.email = clean_email) or (clean_phone <> '' and b.phone = clean_phone))) >= 6 then
    raise exception 'Too many recent requests. Please contact us on WhatsApp.' using errcode = '22023';
  end if;
  select * into offer from booking_private.quote(cabin_id, booking_kind, start_date, end_date, arrival);
  if party_size is null or party_size not between 1 and offer.capacity then
    raise exception 'The guest count exceeds the bungalow capacity.' using errcode = '22023';
  end if;
  if not offer.available then
    raise exception 'That time is unavailable. Please choose another slot.' using errcode = '22023';
  end if;
  insert into booking_private.bookings (id, cabin, stay, kind, status, guest_name, email, phone, guests, amount, notes)
  values (request_id, cabin_id, offer.slot, booking_kind, 'pending', clean_name, clean_email, clean_phone,
    party_size, offer.total, clean_notes);
  return jsonb_build_object('id', request_id, 'total', offer.total);
end;
$$;

create function booking_private.require_owner()
returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists (
    select 1 from auth.users u join booking_private.owners o on o.email = lower(u.email)
    where u.id = auth.uid() and u.email_confirmed_at is not null
  ) then
    raise exception 'Owner access is required.' using errcode = '42501';
  end if;
end;
$$;

create function booking_private.owner_list(page_offset integer)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform booking_private.require_owner();
  return coalesce((select jsonb_agg(to_jsonb(entries)) from (
    select id, cabin, kind, status, guest_name, email, phone, guests, amount, notes, created_at,
      lower(stay) as starts_at, upper(stay) as ends_at, payment_confirmed_at
    from booking_private.bookings
    order by (status = 'pending') desc, created_at desc, id offset greatest(page_offset, 0) limit 25
  ) as entries), '[]'::jsonb);
end;
$$;

create function booking_private.owner_action(booking_id uuid, action text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform booking_private.require_owner();
  if action = 'confirm' then
    update booking_private.bookings set status = 'confirmed', payment_confirmed_at = now()
    where id = booking_id and status = 'pending' and lower(stay) > now();
  elsif action = 'decline' then
    update booking_private.bookings set status = 'declined' where id = booking_id and status = 'pending';
  elsif action = 'cancel' then
    update booking_private.bookings set status = 'cancelled' where id = booking_id and status = 'confirmed';
  else
    raise exception 'Unknown booking action.' using errcode = '22023';
  end if;
  if not found then
    raise exception 'The booking changed or is no longer eligible. Refresh the list.' using errcode = '22023';
  end if;
exception when exclusion_violation then
  raise exception 'Another confirmation or owner block overlaps this stay.' using errcode = '23P01';
end;
$$;

create function booking_private.owner_block(cabin_id text, starts_at timestamp, ends_at timestamp, reason text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform booking_private.require_owner();
  if starts_at is null or ends_at is null or not isfinite(starts_at) or not isfinite(ends_at)
     or starts_at >= ends_at or char_length(coalesce(reason, '')) > 800
     or not exists (select 1 from booking_private.cabins where id = cabin_id) then
    raise exception 'Choose a bungalow and a valid start and end time.' using errcode = '22023';
  end if;
  insert into booking_private.bookings (id, cabin, stay, kind, status, guest_name, guests, amount, notes)
  values (gen_random_uuid(), cabin_id, tstzrange(starts_at at time zone 'Asia/Beirut', ends_at at time zone 'Asia/Beirut', '[)'),
    'block', 'confirmed', 'Owner block', 0, 0, coalesce(reason, ''));
exception when exclusion_violation then
  raise exception 'The block overlaps an existing confirmation or block.' using errcode = '23P01';
end;
$$;

create function public.booking_quote(cabin_id text, booking_kind text, start_date date, end_date date, arrival time)
returns table (starts_at timestamptz, ends_at timestamptz, total integer, capacity integer, available boolean)
language sql stable security invoker set search_path = '' as $$
  select lower(q.slot), upper(q.slot), q.total, q.capacity, q.available
  from booking_private.quote(cabin_id, booking_kind, start_date, end_date, arrival) q;
$$;
create function public.booking_submit(request_id uuid, cabin_id text, booking_kind text, start_date date,
  end_date date, arrival time, name text, contact_email text, contact_phone text, party_size integer, guest_notes text)
returns jsonb language sql security invoker set search_path = '' as $$
  select booking_private.submit(request_id, cabin_id, booking_kind, start_date, end_date, arrival,
    name, contact_email, contact_phone, party_size, guest_notes);
$$;
create function public.booking_owner_list(page_offset integer)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select booking_private.owner_list(page_offset);
$$;
create function public.booking_owner_action(booking_id uuid, action text)
returns void language sql security invoker set search_path = '' as $$
  select booking_private.owner_action(booking_id, action);
$$;
create function public.booking_owner_block(cabin_id text, starts_at timestamp, ends_at timestamp, reason text)
returns void language sql security invoker set search_path = '' as $$
  select booking_private.owner_block(cabin_id, starts_at, ends_at, reason);
$$;

revoke execute on all functions in schema booking_private from public, anon, authenticated;
revoke all on function public.booking_quote(text,text,date,date,time),
  public.booking_submit(uuid,text,text,date,date,time,text,text,text,integer,text),
  public.booking_owner_list(integer), public.booking_owner_action(uuid,text),
  public.booking_owner_block(text,timestamp,timestamp,text) from public, anon, authenticated;
grant execute on function booking_private.quote(text,text,date,date,time),
  booking_private.submit(uuid,text,text,date,date,time,text,text,text,integer,text),
  public.booking_quote(text,text,date,date,time),
  public.booking_submit(uuid,text,text,date,date,time,text,text,text,integer,text) to anon, authenticated;
grant execute on function booking_private.owner_list(integer), booking_private.owner_action(uuid,text),
  booking_private.owner_block(text,timestamp,timestamp,text), public.booking_owner_list(integer),
  public.booking_owner_action(uuid,text), public.booking_owner_block(text,timestamp,timestamp,text) to authenticated;
reset search_path;
