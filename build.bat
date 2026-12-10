@echo off
rem Build on Windows: the Scheme app with skomp (native and WebAssembly),
rem and the desktop host with MSVC.
rem   SKOMP  path to skomp.exe       (default: ..\skomp\skomp.exe)
rem   WEBUI  path to the WebUI tree  (default: vendor\webui, built with nmake)
setlocal
cd /d "%~dp0"
if "%SKOMP%"=="" set SKOMP=..\skomp\skomp.exe
if "%WEBUI%"=="" set WEBUI=vendor\webui

where cl >nul 2>&1 || call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1

echo [1/3] Scheme app, native: app.scm -^> app.exe
"%SKOMP%" -o app.exe app.scm >nul || exit /b 1

echo [2/3] Scheme app, WebAssembly: app.scm -^> docs\app.wasm
"%SKOMP%" -t wcpl -o docs\app.wasm app.scm >nul 2>&1 || exit /b 1

if not exist "%WEBUI%\dist\webui-2-static.lib" (
  echo [3/3] Skipped the desktop host: no "%WEBUI%\dist\webui-2-static.lib".
  echo       See README.md to fetch and build WebUI, or set WEBUI.
  goto :clean
)
echo [3/3] Desktop host: host.c + WebUI -^> scheme-demo.exe
rem /SUBSYSTEM:WINDOWS: a GUI program, so no console window opens with it;
rem /ENTRY:mainCRTStartup keeps main() as the entry point.
cl /nologo /O2 /W3 /D_CRT_SECURE_NO_WARNINGS /I"%WEBUI%\include" host.c ^
   /Fe:scheme-demo.exe /link /SUBSYSTEM:WINDOWS /ENTRY:mainCRTStartup ^
   "%WEBUI%\dist\webui-2-static.lib" ^
   user32.lib advapi32.lib shell32.lib ole32.lib ws2_32.lib >nul || exit /b 1

:clean
del /q host.obj marv_*.obj scmrt.obj scmi.obj scheme-demo.lib scheme-demo.exp 2>nul
echo Done.
