// Run with npm test -- scripts/check-vercel-preview.test.mjs. No live requests.
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

const staging = {
  VERCEL_PROJECT_PRODUCTION_URL: 'foodbridge-staging-preview.vercel.app',
  VERCEL_PROJECT_NAME: 'foodbridge-staging-preview',
  VERCEL_ENV: 'production', VERCEL_GIT_COMMIT_REF: 'foodbridge-v2',
  VITE_BACKEND_MODE: 'supabase',
  VITE_SUPABASE_URL: 'https://jdisncivvwdltxexwith.supabase.co',
  VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_fixture', VITE_CARTO_API_KEY: 'fixture',
};
const closed = { disable_signup: true };
const open = { disable_signup: false, external: { email: true }, mailer_autoconfirm: false };

function check(env, settings, allowed, requested = true, expired = false) {
  const mock = `
    Date.now = () => Date.parse('${expired ? '2026-12-25' : '2026-12-23'}T00:00:00+05:30');
    globalThis.fetch = async (url, options) => {
      if (options.redirect !== 'error') process.exit(2);
      console.log(url);
      if (!${Boolean(settings)}) throw Error('offline');
      return Response.json(${JSON.stringify(settings)});
    };
    await import('./scripts/check-vercel-preview.mjs');
  `;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', mock], { env, encoding: 'utf8' });
  assert.equal(result.status, allowed ? 0 : 1, result.stderr);
  assert.equal(result.stdout.trim(), requested ? env.VITE_SUPABASE_URL + '/auth/v1/settings' : '');
  assert.doesNotMatch(result.stderr, /fixture/);
}

const confirmed = { ...staging, FOODBRIDGE_DEMO_SIGNUP: 'confirmed' };
const synthetic = { ...staging, FOODBRIDGE_DEMO_SIGNUP: 'synthetic' };
const auto = { ...open, mailer_autoconfirm: true };

test('normal builds require closed signup and demo builds require the exact Auth mode', () => {
  check(staging, closed, true);
  check({ ...staging, VERCEL_ENV: 'preview' }, closed, true);
  check(staging, open, false);
  check(staging, auto, false);
  check(confirmed, open, true);
  check(confirmed, auto, false);
  check(synthetic, auto, true);
  check(synthetic, open, false);
  check(synthetic, closed, false);
  check(synthetic, null, false);
  check(synthetic, {}, false);
  check(synthetic, { ...auto, external: { email: false } }, false);
});

test('reject expired or incorrectly targeted demo builds before any request', () => {
  check(synthetic, auto, false, false, true);
  for (const change of [
    { VERCEL_GIT_COMMIT_REF: 'main' }, { VERCEL_ENV: 'preview' },
    { VITE_SUPABASE_URL: 'https://wrong.supabase.co' }, { VITE_BACKEND_MODE: 'local_demo' },
    { VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_secret_fixture' }, { VITE_CARTO_API_KEY: '' },
    { VERCEL_PROJECT_PRODUCTION_URL: 'other.vercel.app' }, { FOODBRIDGE_DEMO_SIGNUP: 'yes' },
  ]) check({ ...synthetic, ...change }, auto, false, false);
});

