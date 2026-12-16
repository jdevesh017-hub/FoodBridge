# FoodBridge administrator portal

Use the dedicated `/admin` path on a Supabase-backed deployment. Serve the application entry point for this path, as Vite does. No administrator link or sign-up option appears in the participant portals. Local demo mode cannot sign in.

## Provisioning on foodbridge-staging

1. Confirm you are in the **foodbridge-staging** project with migration 017. A project owner should invite a dedicated user in Supabase Authentication. Verify the recipient through a trusted channel. Have them confirm their email and set a unique password. Keep this identity separate from normal FoodBridge registration.
2. In Authentication, copy the confirmed user's UUID and independently verify the email. Never select an existing public registration based on a claimed name or metadata.
3. In the staging SQL editor, replace both placeholders and run the following as the database owner. Verify exactly one returned UUID. Zero rows means no grant was made.

```sql
insert into public.admin_members (user_id)
select u.id from auth.users u
where u.id = '<confirmed-auth-uuid>'::uuid
  and lower(u.email) = lower('<verified-email>')
  and u.email_confirmed_at is not null
  and not exists (select 1 from public.profiles p where p.id = u.id)
returning user_id;
```

4. Sign in at `/admin`. The portal keeps its session in memory. Reloading requires signing in again. Use **Refresh** to fetch the current snapshot. Sign out when finished.

To revoke access, run the following on the same project. The next administrator read or action checks membership again. Revoke the Auth sessions as well if the identity is compromised.

```sql
delete from public.admin_members
where user_id = '<confirmed-auth-uuid>'::uuid
returning user_id;
```

Never place privileged keys in browser code, Vite variables or source control. The portal uses only the existing public client configuration. Membership changes require trusted server access.

## Decisions

- Review contact, organization or volunteer details before approving. Rejected requests can be approved after further review. Suspension is for verified participants. Reactivation is a separate decision.
- Suspension disables verified operations. Participants retain their ordinary read access. Finish or release active commitments first. Participants can refresh Account Status to see decisions.
- Resolve an open dispute only after establishing that the handoff should close without credit. This closes the report and cancels the reservation, retaining the disputed history. It cannot create a receipt, approve food or edit weights. Only NGO-confirmed receipts count toward impact.
- Use factual reasons without credentials or unnecessary personal details. The audit log stores the authenticated administrator UUID, decision, target, timestamp and reason.
