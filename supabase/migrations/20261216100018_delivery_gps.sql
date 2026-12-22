-- One short-lived consent per assignment. No direct client access, publication,
-- audit payloads or movement history. Times and expiry are checked on the server.
create table public.delivery_gps (
  assignment_id uuid primary key references public.volunteer_assignments on delete cascade,
  session_id uuid not null,
  consent uuid not null default gen_random_uuid(),
  lat double precision check (lat between -90 and 90),
  lng double precision check (lng between -180 and 180),
  accuracy double precision check (accuracy > 0 and accuracy <= 5000),
  measured_at timestamptz,
  refreshed_at timestamptz not null default clock_timestamp()
);
alter table public.delivery_gps enable row level security;
revoke all on public.delivery_gps from public, anon, authenticated;

-- Bind to both the session and a fresh per-start secret. A late request after
-- Stop cannot recreate a row. Serialize writes with delivery transitions.
create function public.delivery_location(
  p_assignment uuid, p_action text, p_consent uuid default null,
  p_lat double precision default null, p_lng double precision default null,
  p_accuracy double precision default null, p_measured_at timestamptz default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  sid uuid := (auth.jwt()->>'session_id')::uuid;
  trip record;
  fix public.delivery_gps;
  t timestamptz;
  age_ms double precision;
begin
  if not exists (select 1 from auth.sessions s join public.profiles p on p.id = s.user_id
    where s.id = sid and p.id = actor and p.verified and (s.not_after is null or s.not_after > now())) then
    raise exception 'Inactive session' using errcode = '42501';
  end if;
  select d.donor_id, r.ngo_id, a.volunteer_id into trip
    from public.volunteer_assignments a
    join public.donations d on d.id = a.donation_id
    join public.reservations r on r.donation_id = d.id and r.status = 'active'
    join public.profiles v on v.id = a.volunteer_id and v.verified and v.role = 'volunteer'
    where a.id = p_assignment and a.status = 'active' and d.origin = 'user_created'
      and d.status in ('assigned','arrived_at_donor','picked_up','in_transit')
      and (actor = a.volunteer_id or (p_action = 'read' and actor in (d.donor_id, r.ngo_id)))
    for update of d;
  if not found then
    raise exception 'Active delivery access required' using errcode = '42501';
  end if;

  select * into fix from public.delivery_gps where assignment_id = p_assignment;
  t := clock_timestamp();
  if fix.assignment_id is not null and (
    fix.refreshed_at <= t - interval '60 seconds' or fix.measured_at <= t - interval '60 seconds'
    or not exists (select 1 from auth.sessions s where s.id = fix.session_id
      and s.user_id = trip.volunteer_id and (s.not_after is null or s.not_after > t))
  ) then
    delete from public.delivery_gps where assignment_id = p_assignment;
    fix := null;
  end if;

  if p_action = 'start' then
    if fix.assignment_id is not null then return jsonb_build_object('state','busy'); end if;
    insert into public.delivery_gps (assignment_id, session_id) values (p_assignment, sid)
      returning * into fix;
    return jsonb_build_object('state','started','consent',fix.consent);
  elsif p_action = 'read' then
    if fix.measured_at is null then return jsonb_build_object('state','stopped'); end if;
  elsif fix.session_id is distinct from sid or fix.consent is distinct from p_consent then
    raise exception 'Sharing expired or withdrawn' using errcode = '42501';
  elsif p_action = 'stop' then
    delete from public.delivery_gps where assignment_id = p_assignment;
    return jsonb_build_object('state','stopped');
  elsif p_action = 'publish' then
    if p_lat is null or p_lng is null or p_accuracy is null or p_measured_at is null
      or p_lat not between -90 and 90 or p_lng not between -180 and 180
      or not (p_accuracy > 0 and p_accuracy <= 5000)
      or p_measured_at not between t - interval '20 seconds' and t + interval '5 seconds'
      or p_measured_at <= fix.measured_at then
      raise exception 'Invalid or outdated GPS reading' using errcode = '22023';
    end if;
    if fix.measured_at is not null and fix.refreshed_at > t - interval '10 seconds' then
      return jsonb_build_object('state','throttled');
    end if;
    update public.delivery_gps set lat = p_lat, lng = p_lng, accuracy = p_accuracy,
      measured_at = p_measured_at, refreshed_at = t where assignment_id = p_assignment
      returning * into fix;
  else
    raise exception 'Invalid action' using errcode = '22023';
  end if;
  age_ms := greatest(0, extract(epoch from (t - least(fix.refreshed_at, fix.measured_at))) * 1000);
  return jsonb_build_object('state','position','lat',fix.lat,'lng',fix.lng,
    'accuracy',fix.accuracy,'measuredAt',fix.measured_at,'ageMs',age_ms);
end;
$$;

-- Private account channels from 016 carry only a hint to recheck authorization.
create function public.delivery_gps_hint() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  participant uuid;
begin
  for participant in
    select unnest(array[d.donor_id, r.ngo_id]) from public.volunteer_assignments a
    join public.donations d on d.id = a.donation_id
    left join public.reservations r on r.donation_id = d.id and r.status = 'active'
    where a.id = old.assignment_id
  loop
    if participant is not null then
      perform realtime.send('{}','gps','fb:user:' || participant,true);
    end if;
  end loop;
  return null;
exception when others then
  raise warning 'Delivery refresh unavailable (%)', sqlstate;
  return null;
end;
$$;
create trigger delivery_gps_changed after update or delete on public.delivery_gps
  for each row execute function public.delivery_gps_hint();

-- End sharing at arrival, before NGO confirmation. Include exceptions, release
-- and reassignment even if a later stage could otherwise become eligible again.
create function public.end_delivery_gps() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_table_name = 'volunteer_assignments' then
    delete from public.delivery_gps where assignment_id = new.id;
  else
    delete from public.delivery_gps g using public.volunteer_assignments a
      where g.assignment_id = a.id and a.donation_id = new.id;
  end if;
  return null;
end;
$$;
create trigger end_assignment_gps after update of status on public.volunteer_assignments
  for each row when (new.status <> 'active') execute function public.end_delivery_gps();
create trigger end_trip_gps after update of status on public.donations
  for each row when (new.status not in ('assigned','arrived_at_donor','picked_up','in_transit'))
  execute function public.end_delivery_gps();

-- Keep the profile and organization pins consistent for future snapshots.
-- Use the participant's existing RLS policies and column grants from 005.
create function public.save_location_pin(p_user uuid, p_lat double precision, p_lng double precision)
returns void language plpgsql security invoker set search_path = '' as $$
declare
  participant public.user_role;
begin
  update public.profiles set lat = p_lat, lng = p_lng
    where id = auth.uid() and id = p_user returning role into participant;
  if not found then raise exception 'Profile unavailable'; end if;
  if participant = 'donor' then
    update public.donor_organizations set lat = p_lat, lng = p_lng where owner_user_id = p_user;
  elsif participant = 'ngo' then
    update public.ngo_organizations set lat = p_lat, lng = p_lng where owner_user_id = p_user;
  end if;
  if not found then raise exception 'Organization unavailable'; end if;
end;
$$;

revoke all on function public.delivery_gps_hint(), public.end_delivery_gps(),
  public.delivery_location(uuid,text,uuid,double precision,double precision,double precision,timestamptz),
  public.save_location_pin(uuid,double precision,double precision) from public, anon, authenticated;
grant execute on function public.delivery_location(uuid,text,uuid,double precision,double precision,double precision,timestamptz),
  public.save_location_pin(uuid,double precision,double precision) to authenticated;
