import { build } from 'esbuild';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateIconPng } from './generate-icon.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const DIST = join(ROOT, 'dist');

mkdirSync(DIST, { recursive: true });

// 0. Generate 128x128 static PNG icon for Orca plugin manifest
const iconInfo = generateIconPng(join(ROOT, 'assets', 'icon.png'), 128);
console.log(
  `[build] assets/icon.png: ${iconInfo.width}x${iconInfo.height} (${(iconInfo.bytes / 1024).toFixed(1)} KB)`
);

const nodeBanner = {
  js: `import { createRequire as __qlCreateRequire } from 'node:module';\nconst require = __qlCreateRequire(import.meta.url);\n`,
};

// 1. Bundle standalone Antigravity MCP server (ESM, zero runtime node_modules needed)
await build({
  entryPoints: [join(ROOT, 'src', 'server', 'index.ts')],
  outfile: join(DIST, 'server.mjs'),
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  sourcemap: false,
  minify: false,
  banner: nodeBanner,
  logLevel: 'info',
});

// 2. Bundle standalone Orca native plugin worker (ESM, zero runtime node_modules needed)
await build({
  entryPoints: [join(ROOT, 'src', 'orca', 'worker.ts')],
  outfile: join(DIST, 'orca-worker.mjs'),
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  sourcemap: false,
  minify: false,
  banner: nodeBanner,
  logLevel: 'info',
});

// 3. Bundle standalone dual-host UI JS + CSS into a single self-contained dist/app.html
const uiJsResult = await build({
  entryPoints: [join(ROOT, 'src', 'ui', 'app.ts')],
  bundle: true,
  write: false,
  platform: 'browser',
  target: 'es2022',
  format: 'iife',
  minify: true,
  logLevel: 'info',
});

const uiCssResult = await build({
  entryPoints: [join(ROOT, 'src', 'ui', 'styles.css')],
  bundle: true,
  write: false,
  minify: true,
  logLevel: 'info',
});

const jsCode = uiJsResult.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
const cssCode = uiCssResult.outputFiles[0].text.replace(/<\/style/gi, '<\\/style');
const template = readFileSync(join(ROOT, 'src', 'ui', 'index.html'), 'utf8');

const finalHtml = template
  .replace('<!-- INLINE_STYLES -->', () => `<style>\n${cssCode}\n</style>`)
  .replace('<!-- INLINE_SCRIPT -->', () => `<script>\n${jsCode}\n</script>`);

const htmlOut = join(DIST, 'app.html');
writeFileSync(htmlOut, finalHtml, 'utf8');

const serverBytes = statSync(join(DIST, 'server.mjs')).size;
const workerBytes = statSync(join(DIST, 'orca-worker.mjs')).size;
const htmlBytes = statSync(htmlOut).size;
console.log(
  `[build] dist/server.mjs: ${(serverBytes / 1024).toFixed(1)} KB | dist/orca-worker.mjs: ${(workerBytes / 1024).toFixed(1)} KB | dist/app.html: ${(htmlBytes / 1024).toFixed(1)} KB`
);
