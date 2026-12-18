create table booking_private.offer_permissions (
 channel text not null check(channel in ('email','whatsapp')),
 contact text not null, allowed boolean not null, recorded_at timestamptz not null default clock_timestamp(),
 primary key(channel,contact)
);
alter table booking_private.offer_permissions enable row level security;
revoke all on booking_private.offer_permissions from public,anon,authenticated;

create function booking_private.owner_details(p_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare result jsonb;
begin
 perform booking_private.require_owner();
 select jsonb_build_object('guest_name',b.guest_name,'email',b.email,'phone',b.phone,'guests',b.guests,'notes',b.notes,
 'email_ok',coalesce(e.allowed,false),'phone_ok',coalesce(w.allowed,false),
 'version',md5(row(b.*,e.recorded_at,w.recorded_at)::text))
 into result from booking_private.bookings b
 left join booking_private.offer_permissions e on e.channel='email' and e.contact=lower(b.email)
 left join booking_private.offer_permissions w on w.channel='whatsapp' and w.contact=regexp_replace(b.phone,'[^0-9]','','g')
 where b.id=p_id and b.kind<>'block';
 if result is null then raise exception 'Booking unavailable. Refresh and try again.' using errcode='22023'; end if;
 return result;
end $$;

create function booking_private.owner_edit(p_id uuid,p_version text,p_name text,p_email text,p_phone text,p_guests integer,p_notes text,p_email_ok boolean,p_phone_ok boolean) returns void
language plpgsql security definer set search_path='' as $$
declare
 capacity integer;
 n text:=btrim(p_name);
 e text:=lower(btrim(p_email));
 p text:=regexp_replace(p_phone,'[ ().-]','','g');
begin
 perform booking_private.require_owner();
 perform pg_advisory_xact_lock(58132407);
 select c.capacity into capacity from booking_private.bookings b join booking_private.cabins c on c.id=b.cabin
 where b.id=p_id and b.kind<>'block' for update of b;
 if capacity is null or p_version is null or p_version is distinct from (booking_private.owner_details(p_id)->>'version') then
 raise exception 'Booking or preferences changed. Reopen the editor.' using errcode='22023'; end if;
 if n is null or length(n) not between 2 and 100 or p_guests is null or p_guests not between 1 and capacity or p_notes is null or length(p_notes)>800
 or e is null or length(e)>254 or (e<>'' and e !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$')
 or p is null or (p<>'' and p !~ '^[+]?[0-9]{7,15}$') or (p_email_ok and e='') or (p_phone_ok and p='')
 then raise exception 'Check guest name, capacity and contact details.' using errcode='22023'; end if;
 update booking_private.bookings set guest_name=n,email=e,phone=p,guests=p_guests,notes=btrim(p_notes) where id=p_id;
 insert into booking_private.offer_permissions as old(channel,contact,allowed)
 select * from (values ('email',e,p_email_ok),('whatsapp',ltrim(p,'+'),p_phone_ok)) v(ch,addr,ok)
 where addr<>'' and ok is not null
 on conflict(channel,contact) do update set allowed=excluded.allowed,recorded_at=clock_timestamp() where old.allowed<>excluded.allowed;
end $$;
create function public.booking_owner_details(p_id uuid) returns jsonb language sql set search_path='' as $$ select booking_private.owner_details(p_id); $$;
revoke all on function public.booking_owner_details(p_id uuid) from public,anon; grant execute on function public.booking_owner_details(p_id uuid) to authenticated;
revoke all on function booking_private.owner_details(p_id uuid) from public,anon; grant execute on function booking_private.owner_details(p_id uuid) to authenticated;
create function public.booking_owner_edit(p_id uuid,p_version text,p_name text,p_email text,p_phone text,p_guests integer,p_notes text,p_email_ok boolean,p_phone_ok boolean) returns void language sql set search_path='' as $$ select booking_private.owner_edit(p_id,p_version,p_name,p_email,p_phone,p_guests,p_notes,p_email_ok,p_phone_ok); $$;
revoke all on function public.booking_owner_edit(p_id uuid,p_version text,p_name text,p_email text,p_phone text,p_guests integer,p_notes text,p_email_ok boolean,p_phone_ok boolean) from public,anon; grant execute on function public.booking_owner_edit(p_id uuid,p_version text,p_name text,p_email text,p_phone text,p_guests integer,p_notes text,p_email_ok boolean,p_phone_ok boolean) to authenticated;
revoke all on function booking_private.owner_edit(p_id uuid,p_version text,p_name text,p_email text,p_phone text,p_guests integer,p_notes text,p_email_ok boolean,p_phone_ok boolean) from public,anon; grant execute on function booking_private.owner_edit(p_id uuid,p_version text,p_name text,p_email text,p_phone text,p_guests integer,p_notes text,p_email_ok boolean,p_phone_ok boolean) to authenticated;
create function booking_private.owner_export(p_after uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
 perform booking_private.require_owner();
 return (select coalesce(jsonb_agg(to_jsonb(t) order by t.id),'[]'::jsonb) from (
 select b.id,b.guest_name,b.email,b.phone,b.guests,b.cabin,b.kind,b.status,b.booking_source,
 lower(b.stay) starts_at,upper(b.stay) ends_at,b.amount,b.created_at,b.payment_confirmed_at,b.cancelled_at,
 coalesce(e.allowed,false) email_opt_in,e.recorded_at email_updated,
 coalesce(w.allowed,false) whatsapp_opt_in,w.recorded_at whatsapp_updated
 from booking_private.bookings b
 left join booking_private.offer_permissions e on e.channel='email' and e.contact=lower(b.email)
 left join booking_private.offer_permissions w on w.channel='whatsapp' and w.contact=regexp_replace(b.phone,'[^0-9]','','g')
 where b.kind<>'block' and (p_after is null or b.id>p_after)
 order by b.id limit 250) t);
end $$;
create function public.booking_owner_export(p_after uuid) returns jsonb language sql set search_path='' as $$ select booking_private.owner_export(p_after); $$;
revoke all on function public.booking_owner_export(p_after uuid) from public,anon; grant execute on function public.booking_owner_export(p_after uuid) to authenticated;
revoke all on function booking_private.owner_export(p_after uuid) from public,anon; grant execute on function booking_private.owner_export(p_after uuid) to authenticated;
