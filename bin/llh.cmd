@echo off
setlocal DisableDelayedExpansion
if not exist "%~dp0..\runtime\node.exe" goto :system
for %%I in ("%~dp0..\runtime") do set "LLH_RUNTIME=%%~fI"
set "PATH=%LLH_RUNTIME%;%PATH%"
if not defined LLH_PI_ENTRY set "LLH_PI_ENTRY=%LLH_RUNTIME%\node_modules\@earendil-works\pi-coding-agent\dist\bundle\cli.js"
if not defined PI_CODING_AGENT_DIR if defined LOCALAPPDATA set "PI_CODING_AGENT_DIR=%LOCALAPPDATA%\LaghariLabs\LLH\agent"
"%LLH_RUNTIME%\node.exe" --disable-warning=ExperimentalWarning "%~dp0llh.ts" %*
exit /b %ERRORLEVEL%
:system
node --disable-warning=ExperimentalWarning "%~dp0llh.ts" %*
exit /b %ERRORLEVEL%
