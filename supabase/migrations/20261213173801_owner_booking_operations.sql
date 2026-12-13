alter table booking_private.bookings
  add column booking_source text not null default 'website' check (booking_source in ('website', 'phone')),
  add column cancelled_at timestamptz,
  add column cancellation_reason text check (char_length(cancellation_reason) between 1 and 800);

create index bookings_cancellations_idx on booking_private.bookings (cancelled_at)
where status = 'cancelled' and kind <> 'block';

create function booking_private.owner_phone_booking(request_id uuid, cabin_id text, booking_kind text,
  starts_at timestamp, ends_at timestamp, name text, contact_email text, contact_phone text,
  party_size integer, agreed_total integer, guest_notes text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  capacity integer;
  local_start timestamptz;
  local_end timestamptz;
  existing booking_private.bookings%rowtype;
  clean_name text := btrim(coalesce(name, ''));
  clean_email text := lower(btrim(coalesce(contact_email, '')));
  clean_phone text := regexp_replace(coalesce(contact_phone, ''), '[^0-9+]', '', 'g');
  clean_notes text := btrim(coalesce(guest_notes, ''));
begin
  perform booking_private.require_owner();
  select c.capacity into capacity from booking_private.cabins c where c.id = cabin_id;
  if capacity is null or booking_kind is null or booking_kind not in ('overnight', 'day-use')
     or request_id is null or starts_at is null or ends_at is null
     or not isfinite(starts_at) or not isfinite(ends_at) or ends_at <= starts_at then
    raise exception 'Choose a bungalow, stay type and valid start and end times.' using errcode = '22023';
  end if;
  local_start := starts_at at time zone 'Asia/Beirut';
  local_end := ends_at at time zone 'Asia/Beirut';
  if local_end <= local_start or (local_start at time zone 'Asia/Beirut') <> starts_at
     or (local_end at time zone 'Asia/Beirut') <> ends_at
     or (booking_kind = 'day-use' and local_end - local_start > interval '8 hours') then
    raise exception 'Choose valid Lebanon times. Day use can last up to 8 hours.' using errcode = '22023';
  end if;
  if party_size is null or party_size not between 1 and capacity or agreed_total is null or agreed_total < 0 then
    raise exception 'Enter a guest count within bungalow capacity and a valid agreed total.' using errcode = '22023';
  end if;
  if char_length(clean_name) not between 2 and 100 or char_length(clean_notes) > 800
     or char_length(clean_email) > 254
     or (clean_email <> '' and clean_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$')
     or (clean_phone <> '' and clean_phone !~ '^\+?[0-9]{7,15}$') then
    raise exception 'Enter the guest name and valid contact details if provided.' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(request_id::text, 11));
  select * into existing from booking_private.bookings where id = request_id;
  if found then
    if existing.booking_source = 'phone' and existing.cabin = cabin_id and existing.kind = booking_kind
       and existing.stay = tstzrange(local_start, local_end, '[)') and existing.guest_name = clean_name
       and existing.email = clean_email and existing.phone = clean_phone and existing.guests = party_size
       and existing.amount = agreed_total and existing.notes = clean_notes then
      return request_id;
    end if;
    raise exception 'This booking reference is already in use.' using errcode = '22023';
  end if;
  insert into booking_private.bookings (id, cabin, stay, kind, status, guest_name, email, phone, guests,
    amount, notes, booking_source)
  values (request_id, cabin_id, tstzrange(local_start, local_end, '[)'), booking_kind, 'confirmed',
    clean_name, clean_email, clean_phone, party_size, agreed_total, clean_notes, 'phone');
  return request_id;
exception when exclusion_violation then
  raise exception 'The stay overlaps an existing confirmation or owner block.' using errcode = '23P01';
end;
$$;

create function booking_private.owner_cancel(booking_id uuid, reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  clean_reason text := btrim(coalesce(reason, ''));
begin
  perform booking_private.require_owner();
  if char_length(clean_reason) not between 1 and 800 then
    raise exception 'Enter a cancellation reason.' using errcode = '22023';
  end if;
  update booking_private.bookings
  set status = 'cancelled', cancelled_at = now(), cancellation_reason = clean_reason
  where id = booking_id and status = 'confirmed' and kind <> 'block';
  if not found and not exists (select 1 from booking_private.bookings
    where id = booking_id and status = 'cancelled' and kind <> 'block' and cancellation_reason = clean_reason) then
    raise exception 'The booking changed or is no longer eligible. Refresh the list.' using errcode = '22023';
  end if;
end;
$$;

create or replace function booking_private.owner_action(booking_id uuid, action text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform booking_private.require_owner();
  if action = 'confirm' then
    update booking_private.bookings set status = 'confirmed', payment_confirmed_at = now()
    where id = booking_id and status = 'pending' and lower(stay) > now();
  elsif action = 'decline' then
    update booking_private.bookings set status = 'declined' where id = booking_id and status = 'pending';
  elsif action = 'cancel' then
    if exists (select 1 from booking_private.bookings where id = booking_id and kind <> 'block') then
      raise exception 'Refresh the dashboard to enter a cancellation reason.' using errcode = '22023';
    end if;
    update booking_private.bookings set status = 'cancelled', cancelled_at = now()
    where id = booking_id and status = 'confirmed' and kind = 'block';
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

create or replace function booking_private.owner_list(page_offset integer)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform booking_private.require_owner();
  return coalesce((select jsonb_agg(to_jsonb(entries)) from (
    select id, cabin, kind, status, guest_name, email, phone, guests, amount, notes, created_at,
      lower(stay) as starts_at, upper(stay) as ends_at, payment_confirmed_at, booking_source,
      cancelled_at, cancellation_reason
    from booking_private.bookings
    order by (status = 'pending') desc, created_at desc, id offset greatest(page_offset, 0) limit 25
  ) as entries), '[]'::jsonb);
end;
$$;

create function public.booking_owner_phone_booking(request_id uuid, cabin_id text, booking_kind text,
  starts_at timestamp, ends_at timestamp, name text, contact_email text, contact_phone text,
  party_size integer, agreed_total integer, guest_notes text)
returns uuid language sql security invoker set search_path = '' as $$
  select booking_private.owner_phone_booking(request_id, cabin_id, booking_kind, starts_at, ends_at, name,
    contact_email, contact_phone, party_size, agreed_total, guest_notes);
$$;

create function public.booking_owner_cancel(booking_id uuid, reason text)
returns void language sql security invoker set search_path = '' as $$
  select booking_private.owner_cancel(booking_id, reason);
$$;

revoke all on function
  booking_private.owner_phone_booking(uuid,text,text,timestamp,timestamp,text,text,text,integer,integer,text),
  public.booking_owner_phone_booking(uuid,text,text,timestamp,timestamp,text,text,text,integer,integer,text),
  booking_private.owner_cancel(uuid,text), public.booking_owner_cancel(uuid,text)
from public, anon, authenticated;
grant execute on function
  booking_private.owner_phone_booking(uuid,text,text,timestamp,timestamp,text,text,text,integer,integer,text),
  public.booking_owner_phone_booking(uuid,text,text,timestamp,timestamp,text,text,text,integer,integer,text),
  booking_private.owner_cancel(uuid,text), public.booking_owner_cancel(uuid,text)
to authenticated;

create or replace function booking_private.owner_overview(month_start date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  month_window tstzrange;
  month_seconds numeric;
begin
  perform booking_private.require_owner();
  if month_start is null or not isfinite(month_start) or extract(day from month_start) <> 1 then
    raise exception 'Choose the first day of a calendar month.' using errcode = '22023';
  end if;

  month_window := tstzrange(
    month_start::timestamp at time zone 'Asia/Beirut',
    (month_start + interval '1 month') at time zone 'Asia/Beirut', '[)'
  );
  month_seconds := extract(epoch from upper(month_window) - lower(month_window));

  return (
    with month_bookings as (
      select b.id, b.cabin, b.kind, b.status, b.guest_name, b.amount, b.stay,
        b.email, b.phone, b.guests, b.notes, b.payment_confirmed_at, b.booking_source,
        lower(b.stay) as starts_at, upper(b.stay) as ends_at
      from booking_private.bookings b
      where b.stay && month_window and b.status in ('pending', 'confirmed')
    ),
    time_by_cabin as (
      select b.cabin,
        sum(extract(epoch from upper(b.stay * month_window) - lower(b.stay * month_window)))
          filter (where b.kind <> 'block') as booked_seconds,
        sum(extract(epoch from upper(b.stay * month_window) - lower(b.stay * month_window)))
          filter (where b.kind = 'block') as blocked_seconds
      from month_bookings b
      where b.status = 'confirmed'
      group by b.cabin
    )
    select jsonb_build_object(
      'events', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', b.id, 'cabin', b.cabin, 'kind', b.kind, 'status', b.status,
          'guest_name', b.guest_name, 'starts_at', b.starts_at, 'ends_at', b.ends_at,
          'email', b.email, 'phone', b.phone, 'guests', b.guests, 'notes', b.notes, 'amount', b.amount,
          'payment_confirmed_at', b.payment_confirmed_at, 'booking_source', b.booking_source,
          'starts_on', (b.starts_at at time zone 'Asia/Beirut')::date,
          'ends_on', ((b.ends_at - interval '1 microsecond') at time zone 'Asia/Beirut')::date
        ) order by b.starts_at, b.cabin, b.id)
        from month_bookings b
      ), '[]'::jsonb),
      'totals', (
        select jsonb_build_object(
          'confirmed', count(*) filter (where b.status = 'confirmed'),
          'pending', count(*) filter (where b.status = 'pending'),
          'confirmed_value', coalesce(sum(b.amount) filter (where b.status = 'confirmed'), 0)
        )
        from month_bookings b
        where b.kind <> 'block' and b.starts_at <@ month_window
      ),
      'cancellations', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', b.id, 'cabin', b.cabin, 'guest_name', b.guest_name, 'cancelled_at', b.cancelled_at,
          'starts_at', lower(b.stay), 'ends_at', upper(b.stay), 'reason', b.cancellation_reason
        ) order by b.cancelled_at desc, b.id)
        from booking_private.bookings b
        where b.status = 'cancelled' and b.kind <> 'block' and b.cancelled_at <@ month_window
      ), '[]'::jsonb),
      'occupancy', (
        select jsonb_agg(jsonb_build_object(
          'cabin', c.id,
          'percent', round(100 * coalesce(t.booked_seconds, 0) /
            nullif(month_seconds - coalesce(t.blocked_seconds, 0), 0), 1),
          'booked_hours', round(coalesce(t.booked_seconds, 0) / 3600, 1)
        ) order by c.id)
        from booking_private.cabins c
        left join time_by_cabin t on t.cabin = c.id
      )
    )
  );
end;
$$;
