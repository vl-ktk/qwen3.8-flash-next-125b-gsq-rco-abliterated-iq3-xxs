@echo off
setlocal
"%~dp0bin\node.exe" "%~dp0Start-KTKLocalChat.mjs"
if errorlevel 1 pause
