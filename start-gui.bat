@echo off
cd /d "%~dp0"
echo Dang khoi dong bang dieu khien CLIProxyAPI tai http://127.0.0.1:8318 ...
start "" "http://127.0.0.1:8318"
node "%~dp0gui\server.mjs"
pause
