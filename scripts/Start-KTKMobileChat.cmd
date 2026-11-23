@echo off
setlocal
rem Manual mobile-panel launch ONLY. No key creation, no service, no GPU autoload.
rem Node performs medium-integrity original-user + ACL checks before listening.
if not exist "%~dp0bin\node.exe" (
  echo KTK_MOBILE_RUNTIME_MISSING
  exit /b 1
)
if not exist "%~dp0runtime\mobile-panel\launcher.mjs" (
  echo KTK_MOBILE_LAUNCHER_MISSING
  exit /b 1
)
"%~dp0bin\node.exe" "%~dp0runtime\mobile-panel\launcher.mjs"
exit /b %errorlevel%
