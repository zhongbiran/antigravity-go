@echo off
setlocal

if "%ANTIGRAVITY_GO_FORCE_NO_NODE%"=="1" (
  echo {}
  exit /b 0
)

where node >nul 2>nul
if not errorlevel 1 (
  node %*
  exit /b %errorlevel%
)

for %%C in (
  "%ProgramFiles%\nodejs\node.exe"
  "%LOCALAPPDATA%\Programs\nodejs\node.exe"
  "%NVM_SYMLINK%\node.exe"
  "%USERPROFILE%\.volta\bin\node.exe"
) do (
  if exist "%%~C" (
    "%%~C" %*
    exit /b %errorlevel%
  )
)

echo {}
exit /b 0
