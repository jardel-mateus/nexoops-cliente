!macro customCheckAppRunning
  ; Ask Electron to close normally first.
  nsExec::ExecToLog '"$SYSDIR\taskkill.exe" /IM "${APP_EXECUTABLE_FILENAME}"'
  Pop $0

  ; Wait up to five seconds for normal shutdown.
  StrCpy $R1 0
  ${Do}
    Sleep 500
    ${nsProcess::FindProcess} "${APP_EXECUTABLE_FILENAME}" $R0
    ${If} $R0 != 0
      ${Break}
    ${EndIf}
    IntOp $R1 $R1 + 1
    ${If} $R1 >= 10
      ${Break}
    ${EndIf}
  ${Loop}

  ; Force-close only NexoOps.exe if it stayed in the background.
  ${nsProcess::FindProcess} "${APP_EXECUTABLE_FILENAME}" $R0
  ${If} $R0 == 0
    nsExec::ExecToLog '"$SYSDIR\taskkill.exe" /F /IM "${APP_EXECUTABLE_FILENAME}"'
    Pop $0
    StrCpy $R1 0
    ${Do}
      Sleep 500
      ${nsProcess::FindProcess} "${APP_EXECUTABLE_FILENAME}" $R0
      ${If} $R0 != 0
        ${Break}
      ${EndIf}
      IntOp $R1 $R1 + 1
      ${If} $R1 >= 10
        ${Break}
      ${EndIf}
    ${Loop}
    ${nsProcess::FindProcess} "${APP_EXECUTABLE_FILENAME}" $R0
    ${If} $R0 == 0
      MessageBox MB_OK|MB_ICONEXCLAMATION "Windows is still blocking Nexo Ops. Open Task Manager > Details, end NexoOps.exe, then run setup again."
      Quit
    ${EndIf}
  ${EndIf}
!macroend