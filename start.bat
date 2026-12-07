@echo off
rem Startet die KI-Zentrale auf diesem Rechner und im Tailscale-Netz.
cd /d "%~dp0"
for /f "delims=" %%i in ('tailscale ip -4 2^>nul') do if not defined TSIP set TSIP=%%i
if defined TSIP (set HOST=127.0.0.1,%TSIP%) else (set HOST=127.0.0.1)
if not defined PORT set PORT=4321
if not defined EXTRA_DIRS if exist "..\ki-agentur" for %%d in ("..\ki-agentur") do set EXTRA_DIRS=%%~fd
node server.js
pause
