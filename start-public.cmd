@echo off
chcp 65001 >nul
title Классно — сервер урока (публичная ссылка)
cd /d "%~dp0"
where node >nul 2>nul || (echo Не найден Node.js. Установите его с https://nodejs.org и запустите снова. & pause & exit /b 1)
node server.js --public --open
pause
