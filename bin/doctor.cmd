@echo off
setlocal
rem Laghari Labs Harness office doctor. Double-click or run from a terminal.
rem Pause at the end only when launched from Explorer (cmd.exe /c "<this file>").
set "LLH_PAUSE=0"
setlocal EnableDelayedExpansion
set "LLH_CMD=!cmdcmdline!"
set "LLH_CMD=!LLH_CMD:"=!"
if /i not "!LLH_CMD: /c =!"=="!LLH_CMD!" if /i not "!LLH_CMD:%~nx0=!"=="!LLH_CMD!" set "LLH_PAUSE=1"
for %%P in (!LLH_PAUSE!) do (
	endlocal
	set "LLH_PAUSE=%%P"
)
for %%I in ("%~dp0..\runtime") do set "LLH_RUNTIME=%%~fI"
if exist "%LLH_RUNTIME%\node.exe" goto :bundled
where node >nul 2>&1
if errorlevel 1 goto :node_missing
node --disable-warning=ExperimentalWarning "%~dp0office.ts" doctor %*
set "LLH_EXIT=%ERRORLEVEL%"
goto :finish
:bundled
set "LLH_NODE=%LLH_RUNTIME%\node.exe"
set "PATH=%LLH_RUNTIME%;%PATH%"
if not defined LLH_PI_ENTRY set "LLH_PI_ENTRY=%~dp0..\runtime\node_modules\@earendil-works\pi-coding-agent\dist\bundle\cli.js"
if not defined PI_CODING_AGENT_DIR set "PI_CODING_AGENT_DIR=%LOCALAPPDATA%\LaghariLabs\LLH\agent"
"%LLH_NODE%" --disable-warning=ExperimentalWarning "%~dp0office.ts" doctor %*
set "LLH_EXIT=%ERRORLEVEL%"
goto :finish
:node_missing
echo Node.js 24 or newer is required but node was not found on PATH.
echo Install Node.js from nodejs.org, open a new terminal, then run doctor again.
set "LLH_EXIT=1"
:finish
if "%LLH_PAUSE%"=="1" pause
exit /b %LLH_EXIT%
