import type { Plugin } from 'vite';
import { defineConfig } from 'vite';
// @ts-expect-error ESM backend handlers imported in dev/preview middleware
import { handleCamProxy, handleIntelProxy, handleV1Api } from './api/_handlers.mjs';

function reticleApiPlugin(): Plugin {
  const mount = (middlewares: { use: (fn: (req: any, res: any, next: () => void) => void) => void }) => {
    middlewares.use((req, res, next) => {
      const url = req.url || '';
      if (url.startsWith('/api/cam')) {
        handleCamProxy(req, res);
        return;
      }
      if (url.startsWith('/api/intel')) {
        handleIntelProxy(req, res);
        return;
      }
      if (url.startsWith('/api/v1')) {
        handleV1Api(req, res);
        return;
      }
      next();
    });
  };
  return {
    name: 'reticle-api-dev-middleware',
    configureServer(server) {
      mount(server.middlewares);
    },
    configurePreviewServer(server) {
      mount(server.middlewares);
    },
  };
}

export default defineConfig({
  plugins: [reticleApiPlugin()],
  build: {
    target: 'es2022',
    outDir: 'dist',
    modulePreload: {
      resolveDependencies: (_filename, deps) =>
        deps.filter((dep) => !/(maplibre|deckgl|GlobeWorkspace|webgl)/i.test(dep)),
    },
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('preload-helper') || id.includes('commonjsHelpers')) return 'runtime-helper';
          if (id.includes('node_modules/maplibre-gl')) return 'maplibre';
          if (id.includes('node_modules/@deck.gl') || id.includes('node_modules/@luma.gl')) return 'deckgl';
          return undefined;
        },
      },
    },
  },
});
