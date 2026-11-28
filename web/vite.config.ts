import { defineConfig, type Plugin } from 'vite';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';

// `base: './'` keeps every asset URL relative, so the build works on GitHub Pages
// (served from /<repo>/) and from any other static host or sub-path.
export default defineConfig({
  base: './',
  plugins: [serviceWorker()],
  build: {
    target: 'es2022',
    sourcemap: true,
    chunkSizeWarningLimit: 1200,
  },
  worker: { format: 'es' },
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
  },
} as any);

// MARK: Offline support
//
// After the build has been written (bundle + worker chunks + copied public files), this walks
// the output directory and writes dist/sw.js with the complete file list baked in. The cache
// name contains a hash of every precached file, so each deploy that changes anything installs
// a fresh cache and drops the old one. Dependency-free; see SERVICE_WORKER below for behaviour.

const SW_FILE = 'sw.js';
const CACHE_PREFIX = 'jigsaw-precache-';

function serviceWorker(): Plugin {
  let root = process.cwd();
  let outDir = 'dist';
  let log = (message: string) => console.log(message);
  return {
    name: 'jigsaw:service-worker',
    apply: 'build',
    configResolved(config) {
      root = config.root;
      outDir = config.build.outDir;
      log = (message) => config.logger.info(message);
    },
    writeBundle: {
      order: 'post',
      sequential: true,
      handler(options) {
        const dir = options.dir ?? resolve(root, outDir);
        const files = listFiles(dir)
          .map((file) => relative(dir, file).split(sep).join('/'))
          .filter((path) => path !== SW_FILE && !path.endsWith('.map') && !path.split('/').some((part) => part.startsWith('.')))
          .sort();
        const hash = createHash('sha256');
        let bytes = 0;
        for (const path of files) {
          const content = readFileSync(join(dir, path));
          bytes += content.length;
          hash.update(path).update('\0').update(content).update('\0');
        }
        hash.update(SERVICE_WORKER('', files)); // a change to the worker logic alone also renames the cache
        const cacheName = CACHE_PREFIX + hash.digest('hex').slice(0, 12);
        writeFileSync(join(dir, SW_FILE), SERVICE_WORKER(cacheName, files));
        log(`${SW_FILE}: precaching ${files.length} files (${(bytes / 1024).toFixed(1)} kB) in ${cacheName}`);
      },
    },
  };
}

function listFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? listFiles(path) : entry.isFile() ? [path] : [];
  });
}

const SERVICE_WORKER = (cacheName: string, files: string[]) => `// Generated at build time by vite.config.ts. Do not edit.
'use strict';

const CACHE = ${JSON.stringify(cacheName)};
const CACHE_PREFIX = ${JSON.stringify(CACHE_PREFIX)};
const PRECACHE = ${JSON.stringify(files, null, 2)};
const NAVIGATION_TIMEOUT_MS = 4000;

const scoped = (path) => new URL(path, self.registration.scope).href;
const INDEX = scoped('index.html');

// Install: fetch every file of this build (bypassing the HTTP cache so unhashed files such as
// index.html are never stale), then take over immediately.
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => cache.addAll(PRECACHE.map((path) => new Request(scoped(path), { cache: 'reload' }))))
      .then(() => self.skipWaiting()),
  );
});

// Activate: drop the caches of previous builds and control already-open pages.
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  if (new URL(request.url).origin !== self.location.origin) return;
  event.respondWith(request.mode === 'navigate' ? navigate(request) : cacheFirst(request));
});

// Matching ignores Vary: a host may send e.g. \`Vary: Origin\`, and module scripts and
// crossorigin stylesheets carry an Origin header that the precache requests did not.
const MATCH = { ignoreVary: true };

async function cacheFirst(request) {
  const cache = await caches.open(CACHE);
  return (await cache.match(request, MATCH)) || fetch(request);
}

// Navigations: network first so a new deploy is picked up whenever the device is online;
// offline (or on a network that stalls) the precached app shell opens instead.
async function navigate(request) {
  const network = fetch(request);
  network.catch(() => {});
  try {
    return await Promise.race([
      network,
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), NAVIGATION_TIMEOUT_MS)),
    ]);
  } catch {
    const cached = await cachedIndex();
    return cached || network;
  }
}

async function cachedIndex() {
  const cache = await caches.open(CACHE);
  const response = (await cache.match(INDEX, MATCH)) || (await caches.match(INDEX, MATCH));
  // Safari refuses to serve a redirected response for a navigation; re-wrap it if needed.
  if (!response || !response.redirected) return response;
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers: response.headers });
}
`;
