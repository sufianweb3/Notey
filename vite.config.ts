import tailwindcss from '@tailwindcss/vite';
import { tanstackRouter } from '@tanstack/router-plugin/vite';
import react from '@vitejs/plugin-react';
import { cpSync, createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

/**
 * Writes dist/web-chunks.json: each JS chunk with its static and dynamic
 * imports and the npm packages inside it. `pnpm budget` reads it to check
 * the first-load size and that heavy engines stay lazy (CLAUDE.md rule 9).
 */
function chunkReport(): Plugin {
  return {
    name: 'notey-chunk-report',
    apply: 'build',
    generateBundle(_options, bundle) {
      const chunks = Object.values(bundle)
        .filter((c) => c.type === 'chunk')
        .map((c) => ({
          file: c.fileName,
          isEntry: c.isEntry,
          imports: c.imports,
          dynamicImports: c.dynamicImports,
          packages: [
            ...new Set(
              c.moduleIds
                .map((id) => /node_modules[\\/](?:\.pnpm[\\/][^\\/]+[\\/]node_modules[\\/])?((?:@[^\\/]+[\\/])?[^\\/]+)/.exec(id)?.[1]?.replace(/\\/g, '/'))
                .filter((x): x is string => !!x),
            ),
          ].sort(),
        }));
      mkdirSync('dist', { recursive: true });
      writeFileSync('dist/web-chunks.json', JSON.stringify(chunks, null, 1));
    },
  };
}

/**
 * The installable app (PRD §6.16). The service worker precaches only the files
 * the first screen needs (what index.html links), not the 24 MB of lazy
 * chunks: editors, languages and locales are cached the first time they load.
 * Pages are network-first, so a refresh always gets the deployed version and
 * the cached shell is only the offline fallback; open tabs are offered Reload.
 * The API is never cached; Notey isn't an offline app (PRD §4).
 */
function pwa() {
  return VitePWA({
    registerType: 'prompt',
    injectRegister: false,
    manifest: {
      name: 'Notey',
      short_name: 'Notey',
      description: 'Docs, tasks, canvas and mindmaps, built to work with AI.',
      id: '/',
      start_url: '/',
      scope: '/',
      display: 'standalone',
      background_color: '#F3F3EF',
      theme_color: '#F3F3EF',
      icons: [
        { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
        { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
        { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
      ],
      shortcuts: [
        { name: 'New task', url: '/?launch=task' },
        { name: 'Search', url: '/?launch=search' },
      ],
    },
    workbox: {
      // index.html isn't precached: precache answers first, and pages must come from the network.
      globPatterns: ['favicon.svg', 'assets/*.{js,css}'],
      // Keep only index.html's own files (entry, preloads, CSS) from the glob.
      manifestTransforms: [
        async (entries) => {
          const html = readFileSync('dist/web/index.html', 'utf8');
          const linked = new Set([...html.matchAll(/\/(assets\/[^"']+)/g)].map((m) => m[1]));
          return { manifest: entries.filter((e) => !e.url.startsWith('assets/') || linked.has(e.url)), warnings: [] };
        },
      ],
      maximumFileSizeToCacheInBytes: 3 * 1024 * 1024,
      navigateFallback: null,
      cleanupOutdatedCaches: true,
      runtimeCaching: [
        {
          // App pages (never the server's own paths): network first, the last copy offline.
          urlPattern: ({ request, url }) => request.mode === 'navigate' && !/^\/(api|mcp|oauth|ai|\.well-known|excalidraw-assets)(\/|$)/.test(url.pathname),
          handler: 'NetworkFirst',
          options: { cacheName: 'notey-pages', networkTimeoutSeconds: 4, expiration: { maxEntries: 5 } },
        },
        {
          // Hashed file names never change, so a cached copy is always right.
          urlPattern: ({ url, sameOrigin }) => sameOrigin && url.pathname.startsWith('/assets/'),
          handler: 'CacheFirst',
          options: { cacheName: 'notey-assets', expiration: { maxEntries: 400, maxAgeSeconds: 60 * 60 * 24 * 60 } },
        },
        {
          urlPattern: ({ url, sameOrigin }) => sameOrigin && url.pathname.startsWith('/excalidraw-assets/'),
          handler: 'CacheFirst',
          options: { cacheName: 'notey-canvas-fonts', expiration: { maxEntries: 60, maxAgeSeconds: 60 * 60 * 24 * 365 } },
        },
      ],
    },
  });
}

/**
 * Excalidraw loads its fonts from a CDN unless told otherwise. Serve them
 * from our own origin instead (dev: middleware, build: copied into dist).
 */
function excalidrawAssets(): Plugin {
  const src = fileURLToPath(new URL('./node_modules/@excalidraw/excalidraw/dist/prod/fonts', import.meta.url));
  const prefix = '/excalidraw-assets/fonts/';
  return {
    name: 'notey-excalidraw-assets',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (!req.url?.startsWith(prefix)) return next();
        const file = normalize(join(src, decodeURIComponent(req.url.slice(prefix.length).split('?')[0]!)));
        if (!file.startsWith(src) || !existsSync(file) || !statSync(file).isFile()) return next();
        res.setHeader('content-type', 'font/woff2');
        createReadStream(file).pipe(res);
      });
    },
    writeBundle(options) {
      cpSync(src, join(options.dir!, 'excalidraw-assets/fonts'), { recursive: true });
    },
  };
}

export default defineConfig({
  root: '.',
  plugins: [
    tanstackRouter({
      target: 'react',
      routesDirectory: './src/web/routes',
      generatedRouteTree: './src/web/routeTree.gen.ts',
      autoCodeSplitting: true,
    }),
    react(),
    tailwindcss(),
    excalidrawAssets(),
    pwa(),
    chunkReport(),
  ],
  resolve: {
    alias: {
      '@web': fileURLToPath(new URL('./src/web', import.meta.url)),
      '@shared': fileURLToPath(new URL('./src/shared', import.meta.url)),
    },
  },
  server: {
    port: 5173,
    proxy: { '/api': 'http://localhost:8787' },
  },
  build: {
    outDir: 'dist/web',
    emptyOutDir: true,
    sourcemap: false,
    reportCompressedSize: true,
  },
});
