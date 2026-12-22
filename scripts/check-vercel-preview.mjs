// Use in the dedicated preview project's Build Command. Local builds stay offline.
const env = process.env;
const staging = 'https://jdisncivvwdltxexwith.supabase.co';

function requireSetting(ok, message) {
  if (!ok) {
    console.error('FoodBridge preview blocked. ' + message);
    process.exit(1);
  }
}

requireSetting(env.VERCEL_GIT_COMMIT_REF === 'foodbridge-v2', 'Select foodbridge-v2.');
requireSetting(['preview', 'production'].includes(env.VERCEL_ENV), 'Use Preview or Production in the protected staging project.');
requireSetting(env.VITE_BACKEND_MODE === 'supabase', 'Set VITE_BACKEND_MODE to supabase.');
requireSetting(env.VITE_SUPABASE_URL === staging, 'Set the exact foodbridge-staging URL.');
requireSetting(/^sb_publishable_\S+$/.test(env.VITE_SUPABASE_PUBLISHABLE_KEY ?? ''), 'Set the browser publishable key.');
requireSetting(env.VITE_CARTO_API_KEY?.trim(), 'Set the browser CARTO key.');

// Verify registration policy using the public client key, only on the fixed
// staging host. Do not follow redirects or log keys or response bodies.
const settings = await fetch(staging + '/auth/v1/settings', {
  headers: { apikey: env.VITE_SUPABASE_PUBLISHABLE_KEY },
  redirect: 'error',
  signal: AbortSignal.timeout(10000),
}).then(response => response.ok ? response.json() : null).catch(() => null);
requireSetting(settings, 'Could not verify staging Auth. Check connectivity and the publishable key.');
requireSetting(settings.disable_signup === true, 'Disable public signup in foodbridge-staging before deploying.');
