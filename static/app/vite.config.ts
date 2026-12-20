import path from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { manifestScopes } from './manifestScopes';

export default defineConfig(({ command }) => {
  // Local visual preview only: swap the Forge bridge for a stub that rejects.
  // Production builds always use the real bridge.
  const stubBridge = command === 'serve' && process.env.SF_PREVIEW === '1';
  return {
    plugins: [react()],
    // Settings lists the scopes this build's manifest requests (never "granted").
    define: {
      'import.meta.env.VITE_SF_DECLARED_SCOPES': JSON.stringify(manifestScopes().join(',')),
    },
    // Forge serves the bundle from a nested path, so assets must be relative.
    base: './',
    resolve: {
      alias: {
        '@shared': path.resolve(import.meta.dirname, '../../shared'),
        ...(stubBridge
          ? {
              '@forge/bridge': path.resolve(import.meta.dirname, 'src/dev/bridgeStub.ts'),
              // The Crisis room preview runs the real resolvers in the browser.
              'node:crypto': path.resolve(import.meta.dirname, 'src/dev/nodeCryptoShim.ts'),
            }
          : {}),
      },
    },
    server: {
      port: 3000,
      fs: { allow: ['../..'] },
    },
    build: {
      outDir: 'build',
      sourcemap: false,
      // Every asset (the Help screenshots) is emitted as a same-origin file, never a data: URI.
      // Forge's docs (Custom UI, Security) say assets must come from the app's own resource
      // directory and do not mention data: images, so none is relied on.
      assetsInlineLimit: 0,
    },
  };
});
