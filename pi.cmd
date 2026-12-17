@echo off
setlocal
"%~dp0node_modules\node-win-x64\bin\node.exe" "%~dp0harness\launch.mjs" %*
