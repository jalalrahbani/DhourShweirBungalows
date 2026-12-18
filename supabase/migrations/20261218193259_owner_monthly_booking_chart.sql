create function booking_private.owner_monthly_chart(report_year integer)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  year_start timestamptz;
  year_end timestamptz;
  first_year integer;
  last_year integer;
begin
  perform booking_private.require_owner();
  if report_year is null or report_year not between 1900 and 9998 then
    raise exception 'Choose a valid calendar year.' using errcode = '22023';
  end if;
  year_start := make_date(report_year,1,1)::timestamp at time zone 'Asia/Beirut';
  year_end := make_date(report_year+1,1,1)::timestamp at time zone 'Asia/Beirut';
  select extract(year from min(lower(b.stay)) at time zone 'Asia/Beirut'),
         extract(year from max(lower(b.stay)) at time zone 'Asia/Beirut')
    into first_year,last_year
    from booking_private.bookings b where b.kind <> 'block' and b.status = 'confirmed';
  return (
    with figures as (
      select extract(month from lower(b.stay) at time zone 'Asia/Beirut')::integer as m,
        b.cabin as unit, count(*) as num, sum(b.amount) as usd
      from booking_private.bookings b
      where b.kind <> 'block' and b.status = 'confirmed'
        and lower(b.stay) >= year_start and lower(b.stay) < year_end
      group by 1,2
    ), months as (
      select n, jsonb_object_agg(c.unit,coalesce(f.num,0)) as bookings,
        jsonb_object_agg(c.unit,coalesce(f.usd,0)) as revenue
      from generate_series(1,12) n cross join (values ('b1'),('b2'),('b3')) c(unit)
      left join figures f on f.m = n and f.unit = c.unit
      group by n
    )
    select jsonb_build_object('first_year', first_year, 'last_year', last_year,
      'months',jsonb_agg(jsonb_build_object('bookings',bookings,'revenue',revenue) order by n))
    from months
  );
end;
$$;
create function public.booking_owner_monthly_chart(report_year integer)
returns jsonb language sql stable set search_path = ''
as $$ select booking_private.owner_monthly_chart(report_year); $$;
revoke all on function public.booking_owner_monthly_chart(integer), booking_private.owner_monthly_chart(integer)
  from public, anon;
grant execute on function public.booking_owner_monthly_chart(integer), booking_private.owner_monthly_chart(integer)
  to authenticated;
