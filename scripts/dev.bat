@echo off
rem Starts a ShaderStudio dev session: installs dependencies on first run, starts Vite and opens the browser.
cd /d "%~dp0\.."

where npm >nul 2>nul || (echo Node.js is not installed. Get v22.18 or newer from https://nodejs.org & pause & exit /b 1)

if not exist node_modules (
  echo Installing dependencies...
  call npm install || (pause & exit /b 1)
)

call npm run dev -- --open
pause
