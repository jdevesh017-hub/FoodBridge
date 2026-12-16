import { createClient } from '@supabase/supabase-js';
import { expect, it } from 'vitest';

const env = process.env;
const url = env.SUPABASE_TEST_URL;
const key = env.SUPABASE_TEST_PUBLISHABLE_KEY;
const service = env.SUPABASE_TEST_SERVICE_ROLE_KEY;
const staging = url === 'https://jdisncivvwdltxexwith.supabase.co' && key && service &&
  env.SUPABASE_TEST_TARGET_ENV === 'staging' && env.SUPABASE_TEST_ALLOW_REMOTE === 'true';

it.runIf(Boolean(staging))('enforces admin membership, review transitions and receipt-free dispute closure', async () => {
  const client = (token: string) => createClient(url!, token, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const fixture = client(service!);
  const portal = client(key!);
  const participant = client(key!);
  const users: string[] = [];
  let donation: string | undefined;
  async function provision(donor: boolean) {
    const email = 'qa12-' + crypto.randomUUID() + '@foodbridge.test';
    const password = crypto.randomUUID() + 'Aa8!';
    const { data, error } = await fixture.auth.admin.createUser({
      email, password, email_confirm: true,
      user_metadata: donor ? {
        role: 'donor', full_name: 'Test donor', organization_name: 'Test Kitchen',
        phone: '9820011111', address: 'Test Street', lat: 19, lng: 72,
      } : { role: 'admin', is_admin: true },
    });
    expect(error).toBeNull();
    const id = data.user!.id;
    users.push(id);
    const session = donor ? participant : portal;
    expect((await session.auth.signInWithPassword({email, password})).error).toBeNull();
    return id;
  }
  try {
    expect((await portal.rpc('admin_dashboard')).error).toBeTruthy();
    const actor = await provision(false);
    const donor = await provision(true);
    const review = (action: string, reason = 'Identity checked') => ({
      p_user: donor, p_action: action, p_reason: reason,
    });
    expect((await portal.rpc('admin_dashboard')).error?.code).toBe('42501');
    expect((await portal.from('admin_members').insert({ user_id: actor })).error).toBeTruthy();
    expect((await participant.rpc('admin_review_account', review('approve'))).error?.code).toBe('42501');
    expect((await participant.from('profiles').update({verified: true}).eq('id',donor)).error).toBeTruthy();
    expect((await fixture.from('admin_members').insert({user_id: actor})).error).toBeNull();
    expect((await portal.rpc('admin_dashboard')).error).toBeNull();
    expect((await portal.rpc('admin_review_account',review('approve','   '))).error).toBeTruthy();
    for (const action of ['reject','approve','suspend','reactivate']) {
      expect((await portal.rpc('admin_review_account',review(action))).error).toBeNull();
      const enabled = action === 'approve' || action === 'reactivate';
      const {data} = await participant.from('profiles').select('verified').eq('id', donor).single();
      expect(data?.verified).toBe(enabled);
      const org = await participant.from('donor_organizations').select('verified').eq('owner_user_id',donor).single();
      expect(org.data?.verified).toBe(enabled);
      if (action === 'suspend') {
        expect((await portal.rpc('admin_review_account',review('approve'))).error).toBeTruthy();
        expect((await participant.from('profiles').update({review_hold:null}).eq('id',donor)).error).toBeTruthy();
      }
    }
    // Start at pickup to exercise the real participant reporting RPC.
    const lot = await fixture.from('donations').insert({
      donor_id: donor, donor_type: 'restaurant', donor_name_snapshot: 'Test Kitchen',
      donor_address: 'Test Street', donor_lat: 19, donor_lng: 72, food_name: 'Test rice',
      food_category: 'prepared_meals', donor_estimated_kg: 5, servings_estimate: 14,
      pickup_window_start: new Date().toISOString(), pickup_window_end: new Date(Date.now()+3600000).toISOString(),
      pickup_confirmed_kg: 5, status: 'picked_up',
    }).select('id').single();
    expect(lot.error).toBeNull();
    donation = lot.data!.id;
    expect((await portal.rpc('admin_review_account',review('suspend'))).error?.message).toContain('active donations');
    const report = await participant.rpc('report_delivery_discrepancy', {
      p_donation_id: donation, p_issue_type: 'damaged_food', p_details: 'Damaged in transit', p_actual_weight_kg: null,
    });
    expect(report.data?.success).toBe(true);
    const close = {p_donation: donation, p_reason: 'Food discarded after transport damage'};
    expect((await participant.rpc('admin_resolve_dispute', close)).error?.code).toBe('42501');
    const before = await portal.rpc('get_public_impact_summary');
    expect((await portal.rpc('admin_resolve_dispute', close)).error).toBeNull();
    expect((await portal.rpc('admin_resolve_dispute', close)).error).toBeTruthy();
    expect((await portal.rpc('get_public_impact_summary')).data).toEqual(before.data);
    const snapshot = await portal.rpc('admin_dashboard');
    expect(snapshot.data.donations.find((d: {id: string}) => d.id === donation)).toMatchObject({
      status: 'disputed', resolution_status: 'resolved', receipt_code: null,
    });
    const audit = await fixture.from('audit_logs').select('event_type').eq('actor_id',actor);
    expect(audit.data).toHaveLength(5);
    await fixture.from('admin_members').delete().eq('user_id',actor);
    expect((await portal.rpc('admin_dashboard')).error?.code).toBe('42501');
  } finally {
    if (donation) await fixture.from('donations').delete().eq('id',donation);
    if (users.length) await fixture.from('audit_logs').delete().in('actor_id',users);
    for (const id of users) await fixture.auth.admin.deleteUser(id);
  }
}, 120000);
