@echo off
echo === Starting PIE V7 ===

echo [1] Starting PostgreSQL...
C:\Projects\pgsql\bin\pg_ctl.exe start -D C:\Projects\pgsql\data
timeout /t 3 /nobreak >nul

echo [2] Setting Node path...
set PATH=C:\Projects\Node-v24\node-v24.15.0-win-x64;%PATH%

echo [3] Starting PIE V7...
cd C:\Projects\artha-v7
npm run dev
