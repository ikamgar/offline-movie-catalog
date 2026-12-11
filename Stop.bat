@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"

sc query MovieCatalogService 2>nul | findstr /R /C:"RUNNING" /C:"START_PENDING" >nul
if %errorlevel% equ 0 goto :service-running

if not exist logs mkdir logs
echo stop> logs\stop.request

echo.
echo  Stop requested. The server will shut down in a few seconds.
echo  درخواست توقف ثبت شد؛ سرور تا چند ثانیه دیگر می‌بندد.
echo.
if not defined MOVIECATALOG_NO_PAUSE pause
exit /b 0

:service-running
echo.
echo  MovieCatalogService is running as a Windows Service.
echo  Use service\stop-service.ps1 (or run "sc stop MovieCatalogService" as Administrator) to stop it.
echo  سرویس ویندوز MovieCatalogService در حال اجراست؛ برای توقف از service\stop-service.ps1 استفاده کنید.
echo.
if not defined MOVIECATALOG_NO_PAUSE pause
exit /b 1
