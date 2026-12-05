import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vite';

// Emits sw.js with the list of built files, so the service worker can cache the whole app shell.
// The list's hash is the cache version: a new build gives a new sw.js, and the browser updates.
// The maths solver's chunk (client/math.ts with MathJax, about 1.6 MB) is left out: a device loads it
// on the first "Solve maths", which needs the network anyway.
const ONLINE_ONLY = (id: string) => id.includes('/node_modules/mathjax-full/') || /\/client\/math\.ts$/.test(id);
function serviceWorker(): Plugin {
  return {
    name: 'just-write-sw',
    apply: 'build',
    generateBundle(_opts, bundle) {
      const cached = Object.values(bundle).filter(f => !(f.type === 'chunk' && f.moduleIds.some(ONLINE_ONLY)));
      const files = ['./', ...cached.map(f => './' + f.fileName), './manifest.json',
        './icon.svg', './icon-192.png', './icon-512.png', './apple-touch-icon.png'];
      const version = createHash('sha256').update(files.join('\n')).digest('hex').slice(0, 12);
      const src = readFileSync(new URL('./client/sw.js', import.meta.url), 'utf8')
        .replace('__FILES__', JSON.stringify(files))
        .replace('__VERSION__', JSON.stringify(version));
      this.emitFile({ type: 'asset', fileName: 'sw.js', source: src });
    },
  };
}

// The app version shown in the app: package.json version + short git commit, and the build time.
function appVersion() {
  const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
  // APP_COMMIT is set by a deploy that copies the files without the git folder
  let commit = process.env.APP_COMMIT ?? '';
  if (!commit) try { commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { /* no git */ }
  return commit ? `${pkg.version}+${commit}` : pkg.version;
}

export default defineConfig({
  define: { __APP_VERSION__: JSON.stringify(appVersion()), __BUILD_TIME__: JSON.stringify(new Date().toISOString()) },
  root: 'client',
  base: './',
  publicDir: 'public',
  build: { outDir: '../dist', emptyOutDir: true, target: 'es2020' },
  plugins: [serviceWorker()],
  server: {
    proxy: {
      '/api/ws': { target: `ws://127.0.0.1:${process.env.PORT ?? 8791}`, ws: true },
      '/api/assets': { target: `http://127.0.0.1:${process.env.PORT ?? 8791}` },
    },
  },
  test: { root: '.', include: ['tests/**/*.test.ts'] },
} as any);
