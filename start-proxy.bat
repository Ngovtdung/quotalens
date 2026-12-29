@echo off
setlocal
title QuotaLens Metering Proxy (127.0.0.1:4319)
set "DATA_DIR=%USERPROFILE%\.gemini\antigravity\plugin_data\quota-lens"
echo Starting QuotaLens Standalone Metering Proxy...
echo Data dir: %DATA_DIR%
node "%~dp0dist\server.mjs" --proxy-only --data-dir "%DATA_DIR%" %*
if errorlevel 1 (
  echo.
  echo [QuotaLens] Proxy stopped with an error.
  pause
)
