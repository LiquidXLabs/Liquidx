import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import { nodePolyfills } from 'vite-plugin-node-polyfills';

// The polyfill plugin injects shim imports into SDK files that live outside this package,
// so resolve the shims from this package's node_modules explicitly.
const shimsDir = fileURLToPath(new URL('./node_modules/vite-plugin-node-polyfills', import.meta.url));

/**
 * Dev-server-only endpoint that hands the browser the TESTNET demo client secret from the local
 * Stellar CLI keystore, so the demo needs no copy-pasting. Never part of a production build.
 */
function devClientSecret(): Plugin {
  return {
    name: 'liquidx-dev-client-secret',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/dev/client-secret', (req, res) => {
        const host = req.headers.host ?? '';
        if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host)) {
          res.statusCode = 403;
          res.end('local only');
          return;
        }
        try {
          const name = process.env.CLIENT_IDENTITY ?? 'liquidx-client';
          const secret = execFileSync('stellar', ['keys', 'secret', name], { encoding: 'utf8' }).trim();
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify({ identity: name, secret }));
        } catch (e) {
          res.statusCode = 500;
          res.end(String((e as Error).message));
        }
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), nodePolyfills({ include: ['buffer'], globals: { Buffer: true } }), devClientSecret()],
  resolve: {
    alias: {
      'vite-plugin-node-polyfills/shims/buffer': `${shimsDir}/shims/buffer/dist/index.js`,
      'vite-plugin-node-polyfills/shims/global': `${shimsDir}/shims/global/dist/index.js`,
      'vite-plugin-node-polyfills/shims/process': `${shimsDir}/shims/process/dist/index.js`,
      // Browser-safe SDK modules, imported from source (the package entry also pulls in Anchor).
      '@sdk': fileURLToPath(new URL('../../packages/sdk/src', import.meta.url)),
      '@deployments': fileURLToPath(new URL('../../deployments', import.meta.url)),
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: process.env.ORCHESTRATOR_URL ?? 'http://localhost:3000',
        changeOrigin: true,
        rewrite: (p) => p.replace(/^\/api/, ''),
      },
    },
  },
});
