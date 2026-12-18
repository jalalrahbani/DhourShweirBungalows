CREATE FUNCTION booking_private.owner_analytics(month_start date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  month_window tstzrange;
  month_seconds numeric;
  first_month date;
  last_month date;
begin
  perform booking_private.require_owner();
  if month_start is not null and (not isfinite(month_start) or extract(day from month_start) <> 1) then
    raise exception 'Choose the first day of a calendar month.' using errcode = '22023';
  end if;

  select date_trunc('month',least(min(lower(stay)),min(cancelled_at),now()) at time zone 'Asia/Beirut')::date,
         date_trunc('month',greatest(max(upper(stay))-interval '1 microsecond',max(cancelled_at),now()) at time zone 'Asia/Beirut')::date
    into first_month,last_month from booking_private.bookings;
  month_window := tstzrange(
    coalesce(month_start,first_month)::timestamp at time zone 'Asia/Beirut',
    (coalesce(month_start,last_month) + interval '1 month') at time zone 'Asia/Beirut', '[)'
  );
  month_seconds := extract(epoch from upper(month_window) - lower(month_window));

  return (
    with month_bookings as (
      select b.id, b.cabin, b.kind, b.status, b.guest_name, b.amount, b.stay,
        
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
      'first_month',first_month,'last_month',last_month,
      'totals', (
        select jsonb_build_object(
          'confirmed', count(*) filter (where b.status = 'confirmed'),
          'pending', count(*) filter (where b.status = 'pending'),
          'average_value', round(avg(b.amount) filter (where b.status='confirmed'),2),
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
create function public.booking_owner_analytics(month_start date) returns jsonb language sql set search_path='' as $$ select booking_private.owner_analytics(month_start); $$;
revoke all on function public.booking_owner_analytics(month_start date) from public,anon; grant execute on function public.booking_owner_analytics(month_start date) to authenticated;
revoke all on function booking_private.owner_analytics(month_start date) from public,anon; grant execute on function booking_private.owner_analytics(month_start date) to authenticated;
