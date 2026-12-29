@echo off
setlocal
title QuotaLens Mode Switcher
set "CFG=%USERPROFILE%\.gemini\config\config.json"
set "DATA_DIR=%USERPROFILE%\.gemini\antigravity\plugin_data\quota-lens"

node -e "const fs=require('fs'),p=process.env.CFG;let o={};try{o=JSON.parse(fs.readFileSync(p,'utf8'))}catch{}if(!o.gateway||!o.gateway.url){console.log('Chua co cau hinh gateway trong config.json. Hay gan API trong QuotaLens truoc.');process.exit(2);}const next=!o.gateway.enabled;o.gateway.enabled=next;const tmp=p+'.tmp';fs.writeFileSync(tmp,JSON.stringify(o,null,2),'utf8');fs.renameSync(tmp,p);console.log(next?'DA BAT: Che do API ngoai (QuotaLens Gateway)':'DA TAT: Quay lai goi Antigravity mac dinh (day du model Gemini/Claude)');"
if errorlevel 2 (
  pause
  exit /b 1
)

echo.
echo Dang khoi dong lai Proxy (neu can)...
powershell -NoProfile -WindowStyle Hidden -Command "try { Invoke-RestMethod 'http://127.0.0.1:4319/health' -TimeoutSec 1 | Out-Null } catch { Start-Process -WindowStyle Hidden -FilePath 'node' -ArgumentList '\"%~dp0dist\server.mjs\"','--proxy-only','--data-dir','%DATA_DIR%' }"
echo Hay dong han roi mo lai Antigravity de ap dung!
timeout /t 4 >nul
