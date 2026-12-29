import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

function resolveTargetDir() {
  const idx = process.argv.indexOf('--target');
  if (idx !== -1 && process.argv[idx + 1]) {
    return resolve(process.argv[idx + 1]);
  }
  const geminiRoot = process.env.ANTIGRAVITY_GEMINI_DIR || join(homedir(), '.gemini');
  return join(geminiRoot, 'config', 'plugins', 'quota-lens');
}

const targetDir = resolveTargetDir();
const requiredBuilt = [join(ROOT, 'dist', 'server.mjs'), join(ROOT, 'dist', 'app.html')];
for (const file of requiredBuilt) {
  if (!existsSync(file)) {
    console.error(`[install-plugin] Missing build artifact: ${file}. Run "npm run build" first.`);
    process.exit(1);
  }
}

mkdirSync(targetDir, { recursive: true });

const filesToCopy = [
  ['plugin.json', 'plugin.json'],
  ['mcp_config.json', 'mcp_config.json'],
  ['assets/logo.svg', 'assets/logo.svg'],
  ['skills/quota-lens/SKILL.md', 'skills/quota-lens/SKILL.md'],
  ['dist/server.mjs', 'dist/server.mjs'],
  ['dist/app.html', 'dist/app.html'],
  ['start-proxy.bat', 'start-proxy.bat'],
  ['start-proxy-hidden.vbs', 'start-proxy-hidden.vbs'],
  ['switch-antigravity-mode.bat', 'switch-antigravity-mode.bat'],
];

for (const [srcRel, dstRel] of filesToCopy) {
  const src = join(ROOT, srcRel);
  const dst = join(targetDir, dstRel);
  mkdirSync(dirname(dst), { recursive: true });
  cpSync(src, dst, { force: true });
}

// Clean any legacy stale files if present (never touches PLUGIN_DATA)
const stale = join(targetDir, 'node_modules');
if (existsSync(stale)) {
  rmSync(stale, { recursive: true, force: true });
}

console.log(`[install-plugin] Installed QuotaLens plugin to: ${targetDir}`);

if (!process.argv.includes('--skip-orca')) {
  const res = spawnSync('orca', ['plugin', 'update', 'local.quota-lens'], {
    encoding: 'utf8',
    shell: process.platform === 'win32',
    timeout: 10_000,
  });
  if (res.status === 0) {
    console.log('[install-plugin] Auto-updated Orca plugin: local.quota-lens');
  } else {
    const out = `${res.stdout || ''} ${res.stderr || ''}`.trim();
    if (out.includes("isn't running") || res.error) {
      console.log('[install-plugin] Orca not running (skipped live Orca plugin update).');
    } else if (out) {
      console.log(`[install-plugin] Orca plugin update note: ${out.split(/\r?\n/)[0]}`);
    }
  }
}
