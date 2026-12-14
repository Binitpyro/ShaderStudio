@echo off
rem Builds the standalone ShaderStudio.exe into this folder (needs Node.js 22.18+ and Rust).
cd /d "%~dp0"

where npm >nul 2>nul || (echo Node.js is not installed. Get v22.18 or newer from https://nodejs.org & pause & exit /b 1)
where cargo >nul 2>nul || (echo Rust is not installed. Get it from https://rustup.rs & pause & exit /b 1)

if not exist node_modules (
  echo Installing dependencies...
  call npm install || (pause & exit /b 1)
)

call npm run build:exe
if errorlevel 1 (
  echo.
  echo Build failed, see the output above.
  pause
  exit /b 1
)

echo.
echo Done: %~dp0ShaderStudio.exe
explorer /select,"%~dp0ShaderStudio.exe"
pause
