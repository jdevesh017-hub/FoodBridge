// node scripts/verify-analytics-isolation.mjs
// Local React commit checks. The test server never loads application credentials or connects to Supabase.
import { createServer } from 'vite';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const { promise, resolve, reject } = Promise.withResolvers();
const server = await createServer({
  configFile: false, envDir: false, appType: 'custom',
  define: { 'import.meta.env.VITE_BACKEND_MODE': JSON.stringify('supabase') },
  server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
  plugins: [{
    name: 'account-switch-fixture',
    enforce: 'pre',
    load(id) {
      if (id.endsWith('/backend/runtimeLoader.ts')) {
        return 'export async function getBackendProviderAsync(){return window.analyticsFixture} export function resetBackendProviderForTests(){}';
      }
    },
    configureServer(vite) {
      vite.middlewares.use((req, res, next) => {
        if (req.url === '/') {
          res.setHeader('Content-Type', 'text/html');
          res.end('<div id="test"></div><script type="module" src="/scripts/analytics-isolation.jsx"></script>');
        } else if (req.url.startsWith('/result?')) {
          res.end('ok');
          if (req.url === '/result?pass') resolve();
          else reject(Error(decodeURIComponent(req.url)));
        } else next();
      });
    },
  }],
});
const profile = await mkdtemp(path.join(tmpdir(), 'fb-account-check-'));
let chrome;
const timeout = setTimeout(() => reject(Error('Browser check timed out')), 35_000);
try {
  await server.listen();
  chrome = spawn(process.env.CHROME_BIN || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    ['--headless=new', '--no-first-run', '--disable-gpu', '--user-data-dir=' + profile, server.resolvedUrls.local[0]],
    { stdio: 'ignore', windowsHide: true });
  chrome.on('error', reject);
  await promise;
  console.log('PASS: account changes, logout and delayed responses in all three analytics views');
} finally {
  clearTimeout(timeout);
  chrome?.kill();
  await server.close();
  if (path.dirname(profile) === path.resolve(tmpdir()) && path.basename(profile).startsWith('fb-account-check-')) {
    await rm(profile, { recursive: true, force: true, maxRetries: 6 });
  }
}
