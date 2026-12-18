set local lock_timeout='3s';
create index bookings_window_order_idx on booking_private.bookings ((status='pending') desc,created_at desc,id);
create function booking_private.owner_window(p_anchor uuid,p_newer boolean) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
 edge booking_private.bookings%rowtype;
 result jsonb;
begin
 perform booking_private.require_owner();
 if p_anchor is not null then
   select * into edge from booking_private.bookings where id=p_anchor;
   if not found then raise exception 'List changed. Refresh bookings.' using errcode='22023'; end if;
 end if;
 -- Return at most six cards plus one lookahead. Use the same order as owner_list.
 if p_newer then
   select jsonb_agg(to_jsonb(r) order by (r.status='pending') asc,r.created_at asc,r.id desc) into result from (
     select b.id,b.cabin,b.kind,b.status,b.guest_name,b.email,b.phone,b.guests,b.amount,b.notes,
 b.partial_paid,coalesce(b.payment_state,case when b.payment_confirmed_at is not null then 'paid' else 'unknown' end) payment_status,
 b.created_at,lower(b.stay) starts_at,upper(b.stay) ends_at,b.payment_confirmed_at,b.booking_source,b.cancelled_at,b.cancellation_reason
     from booking_private.bookings b
     where ((b.status='pending'),b.created_at) > ((edge.status='pending'),edge.created_at)
        or (((b.status='pending'),b.created_at) = ((edge.status='pending'),edge.created_at) and b.id<edge.id)
     order by (b.status='pending') asc,b.created_at asc,b.id desc limit 7
   ) r;
 else
   select jsonb_agg(to_jsonb(r) order by (r.status='pending') desc,r.created_at desc,r.id) into result from (
     select b.id,b.cabin,b.kind,b.status,b.guest_name,b.email,b.phone,b.guests,b.amount,b.notes,
 b.partial_paid,coalesce(b.payment_state,case when b.payment_confirmed_at is not null then 'paid' else 'unknown' end) payment_status,
 b.created_at,lower(b.stay) starts_at,upper(b.stay) ends_at,b.payment_confirmed_at,b.booking_source,b.cancelled_at,b.cancellation_reason
     from booking_private.bookings b
     where p_anchor is null or ((b.status='pending'),b.created_at) < ((edge.status='pending'),edge.created_at)
        or (((b.status='pending'),b.created_at) = ((edge.status='pending'),edge.created_at) and b.id>edge.id)
     order by (b.status='pending') desc,b.created_at desc,b.id limit 7
   ) r;
 end if;
 return coalesce(result,'[]'::jsonb);
end $$;
create function public.booking_owner_window(p_anchor uuid,p_newer boolean) returns jsonb language sql set search_path='' as $$ select booking_private.owner_window(p_anchor,p_newer); $$;
revoke all on function public.booking_owner_window(p_anchor uuid,p_newer boolean) from public,anon; grant execute on function public.booking_owner_window(p_anchor uuid,p_newer boolean) to authenticated;
revoke all on function booking_private.owner_window(p_anchor uuid,p_newer boolean) from public,anon; grant execute on function booking_private.owner_window(p_anchor uuid,p_newer boolean) to authenticated;
