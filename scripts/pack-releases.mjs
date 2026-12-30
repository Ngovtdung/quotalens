import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const RELEASE = join(ROOT, 'release');
const AGY_DIR = join(RELEASE, 'quotalens-antigravity');
const ORCA_DIR = join(RELEASE, 'quotalens-orca');
const AGY_ZIP = join(RELEASE, 'quotalens-antigravity.zip');
const ORCA_ZIP = join(RELEASE, 'quotalens-orca.zip');

const requiredFiles = [
  join(ROOT, 'dist', 'server.mjs'),
  join(ROOT, 'dist', 'orca-worker.mjs'),
  join(ROOT, 'dist', 'app.html'),
  join(ROOT, 'assets', 'icon.png'),
  join(ROOT, 'orca', 'orca-plugin.json'),
];

for (const file of requiredFiles) {
  if (!existsSync(file)) {
    console.error(`[pack] Missing build artifact: ${file}. Run "npm run build" first.`);
    process.exit(1);
  }
}

// Recreate release directories cleanly
rmSync(AGY_DIR, { recursive: true, force: true });
rmSync(ORCA_DIR, { recursive: true, force: true });
mkdirSync(AGY_DIR, { recursive: true });
mkdirSync(ORCA_DIR, { recursive: true });

// -------------------------------------------------------------------------
// 1. Package Antigravity Plugin Bundle (release/quotalens-antigravity)
// -------------------------------------------------------------------------
const agyFiles = [
  ['plugin.json', 'plugin.json'],
  ['mcp_config.json', 'mcp_config.json'],
  ['assets/logo.svg', 'assets/logo.svg'],
  ['skills/quota-lens/SKILL.md', 'skills/quota-lens/SKILL.md'],
  ['dist/server.mjs', 'dist/server.mjs'],
  ['dist/app.html', 'dist/app.html'],
  ['start-proxy.bat', 'start-proxy.bat'],
  ['start-proxy-hidden.vbs', 'start-proxy-hidden.vbs'],
  ['switch-antigravity-mode.bat', 'switch-antigravity-mode.bat'],
  ['README.md', 'README.md'],
];

for (const [srcRel, dstRel] of agyFiles) {
  const src = join(ROOT, srcRel);
  const dst = join(AGY_DIR, dstRel);
  mkdirSync(dirname(dst), { recursive: true });
  cpSync(src, dst, { force: true });
}

const installPs1 = `$ErrorActionPreference = 'Stop'
$srcDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$geminiRoot = if ($env:ANTIGRAVITY_GEMINI_DIR) { $env:ANTIGRAVITY_GEMINI_DIR } else { Join-Path $env:USERPROFILE '.gemini' }
$targetDir = Join-Path $geminiRoot 'config\\plugins\\quota-lens'

Write-Host "Installing QuotaLens plugin for Antigravity into: $targetDir" -ForegroundColor Cyan
New-Item -ItemType Directory -Path $targetDir -Force | Out-Null

$items = @(
  'plugin.json',
  'mcp_config.json',
  'assets\\logo.svg',
  'skills\\quota-lens\\SKILL.md',
  'dist\\server.mjs',
  'dist\\app.html',
  'start-proxy.bat',
  'start-proxy-hidden.vbs',
  'switch-antigravity-mode.bat'
)

foreach ($rel in $items) {
  $src = Join-Path $srcDir $rel
  $dst = Join-Path $targetDir $rel
  $parent = Split-Path -Parent $dst
  if (-not (Test-Path $parent)) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }
  Copy-Item -Path $src -Destination $dst -Force
}

Write-Host "Done! Installed QuotaLens cleanly (existing encrypted API vault in PLUGIN_DATA is preserved)." -ForegroundColor Green
Write-Host "Open Antigravity -> Customizations -> Installed -> quota-lens (refresh/restart UI if newly added)."
`;

const installBat = `@echo off
setlocal
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install-antigravity.ps1"
if errorlevel 1 (
  echo Installation failed.
  pause
  exit /b 1
)
echo.
pause
`;

writeFileSync(join(AGY_DIR, 'install-antigravity.ps1'), installPs1, 'utf8');
writeFileSync(join(AGY_DIR, 'install-antigravity.bat'), installBat, 'utf8');

// -------------------------------------------------------------------------
// 2. Package Orca Native Plugin Bundle (release/quotalens-orca)
//    Strictly ONLY Orca-valid plugin files!
// -------------------------------------------------------------------------
const orcaFiles = [
  ['orca/orca-plugin.json', 'orca-plugin.json'],
  ['dist/orca-worker.mjs', 'main.mjs'],
  ['dist/app.html', 'panel.html'],
  ['assets/icon.png', 'assets/icon.png'],
  ['orca/README.md', 'README.md'],
];

for (const [srcRel, dstRel] of orcaFiles) {
  const src = join(ROOT, srcRel);
  const dst = join(ORCA_DIR, dstRel);
  mkdirSync(dirname(dst), { recursive: true });
  cpSync(src, dst, { force: true });
}

// -------------------------------------------------------------------------
// 3. Zip both bundles cleanly with PowerShell Compress-Archive
// -------------------------------------------------------------------------
rmSync(AGY_ZIP, { force: true });
rmSync(ORCA_ZIP, { force: true });

function createZip(sourceDir, destZip) {
  const psCmd = `Compress-Archive -Path '${sourceDir.replace(/'/g, "''")}\\*' -DestinationPath '${destZip.replace(/'/g, "''")}' -Force`;
  try {
    execFileSync('pwsh', ['-NoProfile', '-Command', psCmd], { stdio: 'inherit' });
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
    execFileSync('powershell', ['-NoProfile', '-Command', psCmd], { stdio: 'inherit' });
  }
}

createZip(AGY_DIR, AGY_ZIP);
createZip(ORCA_DIR, ORCA_ZIP);

console.log(
  `[pack] Antigravity: ${AGY_ZIP} (${(statSync(AGY_ZIP).size / 1024).toFixed(1)} KB)`
);
console.log(
  `[pack] Orca:        ${ORCA_ZIP} (${(statSync(ORCA_ZIP).size / 1024).toFixed(1)} KB)`
);
