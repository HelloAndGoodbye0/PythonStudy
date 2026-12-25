@echo off
setlocal
chcp 65001 >nul
pushd "%~dp0..\..\salary-web" || exit /b 1
if not exist "node_modules\tsx" (
  echo Please run npm ci from salary-web first.
  pause
  exit /b 1
)
if not exist "dist\index.html" (
  call npm.cmd run build
  if errorlevel 1 exit /b 1
)
node --import tsx scripts/november-payroll.mjs --serve
popd
pause
