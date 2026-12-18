set local lock_timeout='3s';
alter table booking_private.bookings
 alter column amount type numeric(12,2) using amount::numeric(12,2),
 add column payment_state text check(payment_state in ('unknown','paid','unpaid','partial','refunded')),
 add column partial_paid numeric(12,2),
 add constraint valid_partial check(case when payment_state='partial' then partial_paid is not null and partial_paid>0 and partial_paid<amount else partial_paid is null end);
CREATE OR REPLACE FUNCTION booking_private.owner_details(p_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare result jsonb;
begin
 perform booking_private.require_owner();
 select jsonb_build_object('guest_name',b.guest_name,'email',b.email,'phone',b.phone,'guests',b.guests,'notes',b.notes,
 'arrival',to_char(lower(b.stay) at time zone 'Asia/Beirut','YYYY-MM-DD"T"HH24:MI'),
 'departure',to_char(upper(b.stay) at time zone 'Asia/Beirut','YYYY-MM-DD"T"HH24:MI'),
 'amount',b.amount,'status',b.status,'kind',b.kind,'payment_status',coalesce(b.payment_state,case when b.payment_confirmed_at is not null then 'paid' else 'unknown' end),'partial_paid',b.partial_paid,
 'email_ok',coalesce(e.allowed,false),'phone_ok',coalesce(w.allowed,false),
 'version',md5(row(b.*,e.recorded_at,w.recorded_at)::text))
 into result from booking_private.bookings b
 left join booking_private.offer_permissions e on e.channel='email' and e.contact=lower(b.email)
 left join booking_private.offer_permissions w on w.channel='whatsapp' and w.contact=regexp_replace(b.phone,'[^0-9]','','g')
 where b.id=p_id and b.kind<>'block';
 if result is null then raise exception 'Booking unavailable. Refresh and try again.' using errcode='22023'; end if;
 return result;
end $function$;
CREATE OR REPLACE FUNCTION booking_private.owner_overview(month_start date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
      select b.id, b.cabin, b.kind, b.status, b.guest_name, b.amount, b.stay, b.payment_state, b.partial_paid,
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
          'email', b.email, 'phone', b.phone, 'guests', b.guests, 'notes', b.notes, 'amount', b.amount, 'payment_status',coalesce(b.payment_state,case when b.payment_confirmed_at is not null then 'paid' else 'unknown' end),'partial_paid',b.partial_paid,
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
$function$;
CREATE OR REPLACE FUNCTION booking_private.owner_list(page_offset integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  perform booking_private.require_owner();
  return coalesce((select jsonb_agg(to_jsonb(entries)) from (
    select id, cabin, kind, status, guest_name, email, phone, guests, amount, notes, partial_paid,coalesce(payment_state,case when payment_confirmed_at is not null then 'paid' else 'unknown' end) payment_status, created_at,
      lower(stay) as starts_at, upper(stay) as ends_at, payment_confirmed_at, booking_source,
      cancelled_at, cancellation_reason
    from booking_private.bookings
    order by (status = 'pending') desc, created_at desc, id offset greatest(page_offset, 0) limit 25
  ) as entries), '[]'::jsonb);
end;
$function$;
CREATE OR REPLACE FUNCTION booking_private.owner_export(p_after uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
 perform booking_private.require_owner();
 return (select coalesce(jsonb_agg(to_jsonb(t) order by t.id),'[]'::jsonb) from (
 select b.id,b.guest_name,b.email,b.phone,b.guests,b.cabin,b.kind,b.status,b.booking_source,
 lower(b.stay) starts_at,upper(b.stay) ends_at,b.amount,b.partial_paid,coalesce(b.payment_state,case when b.payment_confirmed_at is not null then 'paid' else 'unknown' end) payment_status,b.created_at,b.payment_confirmed_at,b.cancelled_at,
 coalesce(e.allowed,false) email_opt_in,e.recorded_at email_updated,
 coalesce(w.allowed,false) whatsapp_opt_in,w.recorded_at whatsapp_updated
 from booking_private.bookings b
 left join booking_private.offer_permissions e on e.channel='email' and e.contact=lower(b.email)
 left join booking_private.offer_permissions w on w.channel='whatsapp' and w.contact=regexp_replace(b.phone,'[^0-9]','','g')
 where b.kind<>'block' and (p_after is null or b.id>p_after)
 order by b.id limit 250) t);
end $function$;
CREATE OR REPLACE FUNCTION booking_private.owner_action(booking_id uuid, action text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  perform booking_private.require_owner();
  if action = 'confirm' then
    update booking_private.bookings set status = 'confirmed', payment_confirmed_at = now(), payment_state='paid', partial_paid=null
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
$function$;
create function booking_private.owner_correct(p_id uuid,p_version text,p_name text,p_email text,p_phone text,p_guests integer,p_notes text,p_arrival timestamp,p_departure timestamp,p_total numeric,p_payment text,p_partial numeric) returns void
language plpgsql security definer set search_path='' as $$
declare
 b booking_private.bookings;
 a timestamptz;
 d timestamptz;
begin
 perform booking_private.require_owner();
 -- Reuse the existing row lock, version check, contact and capacity validation.
 perform booking_private.owner_edit(p_id,p_version,p_name,p_email,p_phone,p_guests,p_notes,null,null);
 select * into strict b from booking_private.bookings where id=p_id;
 if p_total is null or p_total not between 0 and 9999999999.99 or round(p_total,2)<>p_total
    or p_payment is null or p_payment not in ('unknown','paid','unpaid','partial','refunded')
    or (p_payment='partial' and (p_partial is null or p_partial<=0 or p_partial>=p_total or round(p_partial,2)<>p_partial))
    or (p_payment<>'partial' and p_partial is not null) then
   raise exception 'Check the total and amount paid. A partial payment must be above zero and below the price.' using errcode='22023';
 end if;
 a:=p_arrival at time zone 'Asia/Beirut';
 d:=p_departure at time zone 'Asia/Beirut';
 if p_arrival is null or p_departure is null or not isfinite(a) or not isfinite(d)
    or p_departure<=p_arrival or a at time zone 'Asia/Beirut'<>p_arrival or d at time zone 'Asia/Beirut'<>p_departure then
   raise exception 'Choose valid Lebanon times with departure after arrival.' using errcode='22023';
 end if;
 if date_trunc('minute',lower(b.stay) at time zone 'Asia/Beirut')=p_arrival then a:=lower(b.stay); end if;
 if date_trunc('minute',upper(b.stay) at time zone 'Asia/Beirut')=p_departure then d:=upper(b.stay); end if;
 if d<=a or (b.kind='day-use' and d-a>interval '8 hours' and b.stay<>tstzrange(a,d,'[)')) then
   raise exception 'Day use cannot exceed eight hours.' using errcode='22023';
 end if;
 update booking_private.bookings set stay=tstzrange(a,d,'[)'), amount=p_total,
 payment_state=p_payment,partial_paid=p_partial,
 payment_confirmed_at=case when p_payment='paid' then coalesce(b.payment_confirmed_at,now()) end
 where id=p_id;
exception when exclusion_violation then
 raise exception 'Dates overlap another confirmed stay or owner block. Nothing was saved.' using errcode='23P01';
end $$;
create function public.booking_owner_correct(p_id uuid,p_version text,p_name text,p_email text,p_phone text,p_guests integer,p_notes text,p_arrival timestamp,p_departure timestamp,p_total numeric,p_payment text,p_partial numeric) returns void language sql set search_path='' as $$ select booking_private.owner_correct(p_id,p_version,p_name,p_email,p_phone,p_guests,p_notes,p_arrival,p_departure,p_total,p_payment,p_partial); $$;
revoke all on function public.booking_owner_correct(p_id uuid,p_version text,p_name text,p_email text,p_phone text,p_guests integer,p_notes text,p_arrival timestamp,p_departure timestamp,p_total numeric,p_payment text,p_partial numeric) from public,anon; grant execute on function public.booking_owner_correct(p_id uuid,p_version text,p_name text,p_email text,p_phone text,p_guests integer,p_notes text,p_arrival timestamp,p_departure timestamp,p_total numeric,p_payment text,p_partial numeric) to authenticated;
revoke all on function booking_private.owner_correct(p_id uuid,p_version text,p_name text,p_email text,p_phone text,p_guests integer,p_notes text,p_arrival timestamp,p_departure timestamp,p_total numeric,p_payment text,p_partial numeric) from public,anon; grant execute on function booking_private.owner_correct(p_id uuid,p_version text,p_name text,p_email text,p_phone text,p_guests integer,p_notes text,p_arrival timestamp,p_departure timestamp,p_total numeric,p_payment text,p_partial numeric) to authenticated;
