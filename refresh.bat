@echo off
cd /d "%~dp0"
echo Refreshing daily US and Euro ETF data...
node --use-system-ca scripts\update_etfs.mjs --validate
if %ERRORLEVEL% NEQ 0 (
  echo Refresh failed. See error above.
  pause
  exit /b %ERRORLEVEL%
)
echo Done. Opening dashboard...
start "" "%~dp0index.html"
