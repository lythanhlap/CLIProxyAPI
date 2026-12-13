@echo off
cd /d "%~dp0"
rem Web dashboard: http://127.0.0.1:8318/usage
rem To view from other devices on the LAN, uncomment the two lines below and pick a token:
rem set CLIPROXY_GUI_HOST=0.0.0.0
rem set CLIPROXY_GUI_TOKEN=doi-token-nay
echo Dang khoi dong dashboard usage tai http://127.0.0.1:8318/usage ...
start "" "http://127.0.0.1:8318/usage"
node "%~dp0gui\server.mjs"
pause
