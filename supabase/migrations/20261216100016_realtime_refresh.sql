-- Empty refresh hints only. Application data stays behind the existing RLS and RPCs.
-- Private subscriptions are receive-only, including the public aggregate.
create policy foodbridge_impact_refresh on realtime.messages
  for select to anon, authenticated
  using (extension = 'broadcast' and topic = (select realtime.topic()) and (select realtime.topic()) = 'fb:impact');

create policy foodbridge_workspace_refresh on realtime.messages
  for select to authenticated
  using (
    extension = 'broadcast' and topic = (select realtime.topic()) and (
      (select realtime.topic()) = 'fb:user:' || (select auth.uid())::text
      or (select realtime.topic()) = 'fb:pool:' || (select public.current_user_role())::text
    )
  );

create function public.notify_foodbridge_refresh() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  participant uuid;
begin
  if tg_table_name = 'ngo_demand_requests' then
    perform realtime.send('{}', 'demand', 'fb:user:' || new.ngo_id, true);
    return new;
  end if;

  perform realtime.send('{}', 'refresh', 'fb:user:' || new.donor_id, true);

  -- Notify both sides of a visibility change, including people who can no
  -- longer select the row. No record identifiers or statuses are broadcast.
  if new.status = 'available' or old.status = 'available' then
    perform realtime.send('{}', 'refresh', 'fb:pool:ngo', true);
  end if;
  if new.status in ('reserved', 'volunteer_cancelled')
     or old.status in ('reserved', 'volunteer_cancelled') then
    perform realtime.send('{}', 'refresh', 'fb:pool:volunteer', true);
  end if;

  -- Lifecycle RPCs update donations in the same transaction as the related
  -- rows. A release or cancellation can already have ended the active row.
  if new.status = 'reserved' or old.status not in ('available', 'locking') then
    select ngo_id into participant from public.reservations
      where donation_id = new.id order by reserved_at desc, id desc limit 1;
    if participant is not null then
      perform realtime.send('{}', 'refresh', 'fb:user:' || participant, true);
    end if;
  end if;
  if new.status = 'assigned' or old.status in (
    'assigned', 'arrived_at_donor', 'picked_up', 'in_transit',
    'awaiting_ngo_confirmation', 'delivery_issue', 'disputed'
  ) then
    select volunteer_id into participant from public.volunteer_assignments
      where donation_id = new.id order by accepted_at desc, id desc limit 1;
    if participant is not null then
      perform realtime.send('{}', 'refresh', 'fb:user:' || participant, true);
    end if;
  end if;
  if new.status = 'delivered' or old.status = 'delivered' then
    perform realtime.send('{}', 'refresh', 'fb:impact', true);
  end if;
  return new;
exception when others then
  -- A notification outage must not roll back a food handoff.
  raise warning 'FoodBridge refresh unavailable (%)', sqlstate;
  return new;
end;
$$;

revoke all on function public.notify_foodbridge_refresh() from public, anon, authenticated;

create trigger foodbridge_donation_refresh after insert or update on public.donations
  for each row when (new.origin = 'user_created')
  execute function public.notify_foodbridge_refresh();

create trigger foodbridge_demand_refresh after insert or update on public.ngo_demand_requests
  for each row when (new.origin = 'user_created')
  execute function public.notify_foodbridge_refresh();
