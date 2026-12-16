-- Administrator access is independent of participant roles and editable Auth metadata.
create table public.admin_members (
  user_id uuid primary key references auth.users(id) on delete cascade,
  granted_at timestamptz not null default now()
);
alter table public.admin_members enable row level security;
revoke all on public.admin_members from public, anon, authenticated;
grant select, insert, delete on public.admin_members to service_role;

-- Migration 005 grants UPDATE on named profile columns only.
alter table public.profiles add column review_hold text
  check (review_hold is null or (review_hold in ('rejected', 'suspended') and not verified));

create function public.require_foodbridge_admin() returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
begin
  if not exists (
    select 1 from public.admin_members m join auth.users u on u.id = m.user_id
    where m.user_id = actor and u.email_confirmed_at is not null
      and (u.banned_until is null or u.banned_until <= now())
      and not exists (select 1 from public.profiles p where p.id = actor)
    for share of m
  ) then
    raise exception 'Administrator access required.' using errcode = '42501';
  end if;
  return actor;
end;
$$;
revoke all on function public.require_foodbridge_admin() from public, anon, authenticated;

-- Serialize new commitments against suspension even if an RPC checked
-- verification just before a concurrent admin decision.
create function public.guard_suspended_commitment() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  participant uuid;
  hold text;
begin
  if tg_table_name = 'donations' then participant := new.donor_id;
  elsif tg_table_name = 'volunteer_assignments' then participant := new.volunteer_id;
  else participant := new.ngo_id;
  end if;
  select review_hold into hold from public.profiles where id = participant for share;
  if hold is not null then raise exception 'Account is not active.'; end if;
  return new;
end;
$$;
revoke all on function public.guard_suspended_commitment() from public, anon, authenticated;
create trigger check_new_donor before insert on public.donations
  for each row execute function public.guard_suspended_commitment();
create trigger check_new_reservation before insert on public.reservations
  for each row execute function public.guard_suspended_commitment();
create trigger check_new_assignment before insert on public.volunteer_assignments
  for each row execute function public.guard_suspended_commitment();
create trigger check_new_demand before insert or update on public.ngo_demand_requests
  for each row execute function public.guard_suspended_commitment();

-- Add one event kind while retaining the original event allowlist.
alter table public.audit_logs drop constraint audit_logs_event_type_check;
alter table public.audit_logs add constraint audit_logs_event_type_check check (
  event_type in ('donation_created','donation_updated','donation_cancelled',
    'reservation_locked','reservation_confirmed','reservation_released',
    'task_accepted','volunteer_arrived','pickup_confirmed','pickup_failed',
    'delivery_confirmed','delivery_issue_reported','volunteer_cancelled',
    'dispute_raised','dispute_resolved','account_reviewed')
);

create function public.admin_review_account(p_user uuid, p_action text, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := public.require_foodbridge_admin();
  target public.profiles%rowtype;
  enabled boolean := p_action in ('approve','reactivate');
begin
  if coalesce(char_length(regexp_replace(p_reason, '[[:space:]]', '', 'g')),0) < 3 or char_length(p_reason) > 500 then
    raise exception 'Enter a reason of 3 to 500 characters.';
  end if;
  select * into target from public.profiles where id = p_user for update;
  if not found or actor = p_user or exists (select 1 from public.admin_members where user_id = p_user) then
    raise exception 'Invalid participant.';
  end if;

  if p_action = 'suspend' and target.verified then
    -- Do not strand live listings, claims or handoffs. Failed pickups are terminal.
    if exists (
      select 1 from public.donations d
      where d.origin = 'user_created' and d.status not in
        ('delivered','cancelled_by_donor','cancelled_by_ngo','pickup_failed')
        and (d.status <> 'disputed' or exists (
          select 1 from public.discrepancy_reports x where x.donation_id = d.id and x.resolution_status = 'open'
        ))
        and (d.donor_id = p_user
          or exists (select 1 from public.reservations r where r.donation_id = d.id and r.ngo_id = p_user and r.status = 'active')
          or exists (select 1 from public.volunteer_assignments a where a.donation_id = d.id and a.volunteer_id = p_user and a.status in ('active','disputed')))
    ) then
      raise exception 'Finish or release active donations and deliveries before suspension.';
    end if;
  elsif p_action = 'reactivate' and target.review_hold = 'suspended' then null;
  elsif p_action = 'approve' and not target.verified and target.review_hold is distinct from 'suspended' then null;
  elsif p_action = 'reject' and not target.verified and target.review_hold is null then null;
  else raise exception 'Account status changed or invalid action. Refresh and review again.';
  end if;

  if enabled and not exists (select 1 from auth.users where id = p_user and email_confirmed_at is not null) then
    raise exception 'A confirmed email is required.';
  end if;
  update public.profiles set verified = enabled,
    verified_by = case when enabled then actor end,
    verified_at = case when enabled then now() end,
    review_hold = case p_action when 'reject' then 'rejected' when 'suspend' then 'suspended' end
    where id = p_user;
  if target.role = 'donor' then
    update public.donor_organizations set verified = enabled where owner_user_id = p_user;
  elsif target.role = 'ngo' then
    update public.ngo_organizations set verified = enabled where owner_user_id = p_user;
  else
    perform 1 from public.volunteer_profiles where user_id = p_user;
  end if;
  if not found and enabled then raise exception 'Incomplete participant profile.'; end if;

  insert into public.audit_logs(entity_id,entity_type,actor_id,actor_name,actor_role,event_type,metadata,note)
  values (p_user::text,'user',actor,'Administrator','system','account_reviewed',
    jsonb_build_object('action',p_action,'role',target.role),btrim(p_reason));
end;
$$;

-- Close an unsuccessful handoff. Keep its disputed lifecycle evidence and
-- never manufacture a confirmation, modify a receipt or award impact.
create function public.admin_resolve_dispute(p_donation uuid, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := public.require_foodbridge_admin();
begin
  if coalesce(char_length(regexp_replace(p_reason, '[[:space:]]', '', 'g')),0) < 3 or char_length(p_reason) > 500 then
    raise exception 'Enter a reason of 3 to 500 characters.';
  end if;
  perform 1 from public.donations where id = p_donation and origin = 'user_created'
    and status = 'disputed' for update;
  if not found or exists (select 1 from public.delivery_receipts where donation_id = p_donation)
    or exists (select 1 from public.volunteer_assignments where donation_id = p_donation and status = 'active') then
    raise exception 'This delivery cannot be closed.';
  end if;
  update public.discrepancy_reports set resolution_status = 'resolved', resolved_at = now()
    where donation_id = p_donation and resolution_status = 'open';
  if not found then raise exception 'No open report for this donation.'; end if;
  update public.reservations set status = 'cancelled', released_at = now(),
    release_reason = 'Dispute closed without a confirmed delivery'
    where donation_id = p_donation and status = 'active';
  -- Trigger the existing private refresh notifications.
  update public.donations set updated_at = now() where id = p_donation;
  insert into public.delivery_lifecycle_events(donation_id,status,actor_label,note)
    values (p_donation,'disputed','Administrator','Report resolved without receipt or impact credit.');
  -- Task audit notes are private, unlike participant-visible donation notes.
  insert into public.audit_logs(entity_id,entity_type,actor_id,actor_name,actor_role,event_type,note)
    values (p_donation::text,'task',actor,'Administrator','system','dispute_resolved',btrim(p_reason));
end;
$$;

-- One small-project snapshot. Only project the review fields used by the portal.
create function public.admin_dashboard() returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform public.require_foodbridge_admin();
  return jsonb_build_object(
    'impact', public.get_public_impact_summary(),
    'users', coalesce((
      select jsonb_agg(u order by u.created_at desc) from (
        select p.id,p.full_name,p.email,p.role,p.address,p.phone,p.created_at,
          coalesce(p.review_hold,case when p.verified then 'verified' else 'pending' end) as status,
          coalesce(d.organization_name,n.organization_name) as organization,
          d.organization_type,n.ngo_registration_number,v.service_radius_km,
          a.email_confirmed_at is not null as confirmed,
          (select note from public.audit_logs l where l.entity_type='user' and l.entity_id=p.id::text
            and l.event_type='account_reviewed' order by occurred_at desc limit 1) as last_reason
        from public.profiles p join auth.users a on a.id=p.id
        left join public.donor_organizations d on d.owner_user_id=p.id and p.role='donor'
        left join public.ngo_organizations n on n.owner_user_id=p.id and p.role='ngo'
        left join public.volunteer_profiles v on v.user_id=p.id and p.role='volunteer'
      ) u
    ),'[]'::jsonb),
    'donations', coalesce((
      select jsonb_agg(lot order by lot.created_at desc) from (
        select d.id,d.food_name,d.donor_name_snapshot as donor,d.created_at,d.status,
          d.donor_estimated_kg,d.pickup_confirmed_kg,d.pickup_window_end,
          (select jsonb_agg(jsonb_build_object('name',r.ngo_name_snapshot,'status',r.status,'at',r.reserved_at)
            order by r.reserved_at desc) from public.reservations r where r.donation_id=d.id) as reservations,
          (select jsonb_agg(jsonb_build_object('name',a.volunteer_name_snapshot,'status',a.status,'at',a.accepted_at)
            order by a.accepted_at desc) from public.volunteer_assignments a where a.donation_id=d.id) as assignments,
          rc.receipt_code,rc.delivered_kg,rc.delivered_at,rc.receiving_supervisor_name,
          x.issue_type,x.details,x.reporter_name_snapshot,x.reported_at,x.actual_weight_received_kg,
          x.resolution_status,x.resolved_at,
          (select note from public.audit_logs l where l.entity_type='task' and l.entity_id=d.id::text
            and l.event_type='dispute_resolved' order by occurred_at desc limit 1) as resolution
        from public.donations d
        left join public.delivery_receipts rc on rc.donation_id=d.id and not rc.is_demo_data
        left join public.discrepancy_reports x on x.donation_id=d.id
        where d.origin='user_created'
      ) lot
    ),'[]'::jsonb)
  );
end;
$$;

revoke all on function public.admin_dashboard(), public.admin_review_account(uuid,text,text),
  public.admin_resolve_dispute(uuid,text) from public, anon, authenticated;
grant execute on function public.admin_dashboard(), public.admin_review_account(uuid,text,text),
  public.admin_resolve_dispute(uuid,text) to authenticated;
