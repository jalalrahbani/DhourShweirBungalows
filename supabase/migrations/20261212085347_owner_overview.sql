create function booking_private.owner_overview(month_start date)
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

create function public.booking_owner_overview(month_start date)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select booking_private.owner_overview(month_start);
$$;

revoke all on function booking_private.owner_overview(date), public.booking_owner_overview(date)
  from public, anon, authenticated;
grant execute on function booking_private.owner_overview(date), public.booking_owner_overview(date)
  to authenticated;
