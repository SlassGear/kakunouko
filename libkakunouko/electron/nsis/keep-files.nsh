; For electron-builder's nsis.include: the installer and the uninstaller never delete what they did not install.
; By default both empty the whole program folder, with the songs and models that somebody keeps there.
; Needs installed-files.cjs as afterPack. Made for `oneClick: false, perMachine: false`.
;
; The uninstaller deletes what the list names. A version from before this file has an uninstaller that empties the
; folder, and every installer runs it. So the whole folder gets another name first, and once the new version is there,
; what the list does not name goes back. If that is interrupted, the next installer does the rest.

!define OWN_LIST "resources\installed-files.txt"
!define KEEPS_FILES "KeepsFiles" ; In the registry: the uninstaller there is one of these.
!define KEPT " (kept files)"

!macro keepFilesSay TEXT_ZH TEXT_EN OUT
  ${if} $LANGUAGE == 2052
  ${orIf} $LANGUAGE == 1028
    StrCpy ${OUT} "${TEXT_ZH}"
  ${else}
    StrCpy ${OUT} "${TEXT_EN}"
  ${endIf}
!macroend

!macro keepFilesShared UN
  ; Goes through the list $R1 in the folder $R0. $R2 is "check" or "delete".
  ; $R3 is the first file that cannot be replaced now, or "". Folders go only when they are empty.
  Function ${UN}eachOwnFile
    StrCpy $R3 ""
    ClearErrors
    FileOpen $R4 $R1 r
    ${if} ${Errors}
      StrCpy $R3 $R1
      Return
    ${endIf}
    ${do}
      ClearErrors
      FileReadUTF16LE $R4 $R5
      ${if} ${Errors}
        ${break}
      ${endIf}
      StrCpy $R5 $R5 -1 ; The line break.
      ${if} $R5 == ""
        ${continue}
      ${endIf}
      StrCpy $R6 $R5 1 -1
      ${if} $R6 == "\"
        ${if} $R2 == "delete"
          StrCpy $R5 $R5 -1
          ; Python writes these next to its modules.
          Delete "$R0\$R5\__pycache__\*.pyc"
          RMDir "$R0\$R5\__pycache__"
          RMDir "$R0\$R5"
        ${endIf}
      ${elseIf} ${FileExists} "$R0\$R5"
        ${if} $R2 == "delete"
          Delete "$R0\$R5"
        ${else}
          SetFileAttributes "$R0\$R5" NORMAL
          ClearErrors
          FileOpen $R6 "$R0\$R5" a
          ${if} ${Errors}
            StrCpy $R3 "$R0\$R5"
            ${break}
          ${endIf}
          FileClose $R6
        ${endIf}
      ${endIf}
    ${loop}
    FileClose $R4
    ClearErrors
  FunctionEnd
!macroend

!macro customRemoveFiles
  Call un.removeOwnFiles
!macroend

; This switch deletes the settings and projects of the user. Nothing of ours uses it.
!macro refuseToDeleteAppData
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "--delete-app-data" $R1
  ${ifNot} ${Errors}
    SetErrorLevel 2
    Quit
  ${endIf}
  ClearErrors
!macroend
!macro customInit
  !insertmacro refuseToDeleteAppData
!macroend
!macro customUnInit
  !insertmacro refuseToDeleteAppData
!macroend

; The section below looks for running programs before anything is moved. electron-builder would ask later, when
; nobody may cancel any more.
!macro customCheckAppRunning
  !ifdef BUILD_UNINSTALLER
    !insertmacro IS_POWERSHELL_AVAILABLE
    !insertmacro _CHECK_APP_RUNNING
  !endif
!macroend
!ifdef BUILD_UNINSTALLER
  !include "getProcessInfo.nsh" ; electron-builder leaves it out because of that macro.
  Var pid
!endif

!macro customInstall
  Call putBackAll
!macroend

; ACTION gets the processes of the programs in two folders as $p.
!macro keepFilesProcesses ACTION OUT
  nsExec::Exec `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -C "$$p = @(Get-CimInstance Win32_Process | ? { $$q = $$_.Path; $$q -and $$q -ne $$env:KEEP_SELF -and ($$q.StartsWith($$env:KEEP_A, 'OrdinalIgnoreCase') -or $$q.StartsWith($$env:KEEP_B, 'OrdinalIgnoreCase')) }); ${ACTION}"`
  Pop ${OUT}
!macroend

!macro setAsideOf ROOT OUT
  ReadRegStr $R0 ${ROOT} "${INSTALL_REGISTRY_KEY}" InstallLocation
  ${if} $R0 == ""
    ReadRegStr $R0 ${ROOT} "${UNINSTALL_REGISTRY_KEY}" UninstallString ; Which the next section does too.
    ${if} $R0 != ""
      StrCpy $R0 $R0 "" 1
      ${GetParent} $R0 $R0
    ${endIf}
  ${endIf}
  ${if} $R0 != ""
    Call waitUntilClosed
  ${endIf}
  ReadRegStr $R1 ${ROOT} "${INSTALL_REGISTRY_KEY}" ${KEEPS_FILES}
  ${if} $R1 == ""
  ${orIfNot} ${FileExists} "$R0\${OWN_LIST}"
    Call setAside
    StrCpy ${OUT} $R0
  ${else}
    Call waitUntilFree
  ${endIf}
!macroend

!macro customHeader
  !ifdef BUILD_UNINSTALLER
    !insertmacro keepFilesShared "un."

    Function un.cannotRemove
      !insertmacro keepFilesSay "没有删除任何文件：$R3 正在使用。请关闭 ${PRODUCT_NAME} 后重试。" "Nothing was deleted: $R3 is in use. Close ${PRODUCT_NAME} and try again." $R4
      DetailPrint $R4
      MessageBox MB_OK|MB_ICONSTOP $R4 /SD IDOK
      SetErrorLevel 2
      Quit
    FunctionEnd

    Function un.removeOwnFiles
      SetOutPath $TEMP ; Nobody can delete the folder that a process works in.
      ${ifNot} ${FileExists} "$INSTDIR\${OWN_LIST}"
        DetailPrint "$INSTDIR\${OWN_LIST}?" ; Nobody knows what is ours.
        Return
      ${endIf}
      InitPluginsDir
      StrCpy $R0 $INSTDIR
      StrCpy $R1 "$PLUGINSDIR\installed-files.txt"
      CopyFiles /SILENT "$INSTDIR\${OWN_LIST}" $R1
      StrCpy $R2 "check"
      StrCpy $R7 0
      ${do}
        Call un.eachOwnFile
        ${if} $R3 == ""
          ${break}
        ${endIf}
        IntOp $R7 $R7 + 1
        ${if} $R7 > 10
          Call un.cannotRemove
        ${endIf}
        Sleep 500
      ${loop}
      ; First of all: an older version in this folder must not be taken for one that has a list.
      Delete "$INSTDIR\${OWN_LIST}"
      ${if} ${FileExists} "$INSTDIR\${OWN_LIST}"
        StrCpy $R3 "$INSTDIR\${OWN_LIST}"
        Call un.cannotRemove
      ${endIf}
      Delete "$INSTDIR\${UNINSTALL_FILENAME}"
      Delete "$INSTDIR\uninstallerIcon.ico"
      StrCpy $R2 "delete"
      Call un.eachOwnFile
      RMDir $INSTDIR
    FunctionEnd
  !else
    !insertmacro keepFilesShared ""
    Var keptOfUser
    Var keptOfAll

    ; $R0: a folder, which becomes its real path. Programs that save space put links to other drives in its place.
    Function realFolder
      System::Call 'kernel32::CreateFileW(w R0, i 0, i 7, p 0, i 3, i 0x02000000, p 0) p.R1'
      ${if} $R1 == -1
        Return
      ${endIf}
      System::Call 'kernel32::GetFinalPathNameByHandleW(p R1, w .R2, i ${NSIS_MAX_STRLEN}, i 0) i.R3'
      System::Call 'kernel32::CloseHandle(p R1)'
      ${if} $R3 > 4
      ${andIf} $R3 < ${NSIS_MAX_STRLEN}
        StrCpy $R1 $R2 8
        ${if} $R1 == "\\?\UNC\"
          StrCpy $R0 $R2 "" 8
          StrCpy $R0 "\\$R0"
        ${else}
          StrCpy $R0 $R2 "" 4
        ${endIf}
      ${endIf}
    FunctionEnd

    ; $R0: a folder. Goes on once no program in it runs. Only an update, for which the tool has closed itself, ends
    ; what that left behind.
    Function waitUntilClosed
      ${ifNot} ${FileExists} "$R0\*.*"
        Return
      ${endIf}
      Push $R0
      ; Not in the command line, where a quote in the name would end the text.
      System::Call 'kernel32::SetEnvironmentVariableW(w "KEEP_SELF", w "$EXEPATH")'
      System::Call 'kernel32::SetEnvironmentVariableW(w "KEEP_A", w "$R0\")'
      Call realFolder
      System::Call 'kernel32::SetEnvironmentVariableW(w "KEEP_B", w "$R0\")'
      again:
      StrCpy $R3 0
      ${do}
        !insertmacro keepFilesProcesses "if ($$p.Count) { exit 3 } else { exit 0 }" $R1
        ; Also without PowerShell: nobody can write to a program that runs.
        ${if} $R1 != 3
        ${andIf} ${FileExists} "$R0\${APP_EXECUTABLE_FILENAME}"
          SetFileAttributes "$R0\${APP_EXECUTABLE_FILENAME}" NORMAL
          ClearErrors
          FileOpen $R2 "$R0\${APP_EXECUTABLE_FILENAME}" a
          ${if} ${Errors}
            StrCpy $R1 3
          ${else}
            FileClose $R2
          ${endIf}
        ${endIf}
        ${if} $R1 != 3
          ${break}
        ${endIf}
        IntOp $R3 $R3 + 1
        ${if} $R3 == 10
        ${andIf} ${isUpdated}
          !insertmacro keepFilesProcesses "$$p | % { Stop-Process -Id $$_.ProcessId -Force }" $R1
        ${elseIf} $R3 > 15
          !insertmacro keepFilesSay "${PRODUCT_NAME} 正在运行。请保存并关闭它，再重试。目前什么也没有改动。" "${PRODUCT_NAME} is running. Save your work and close it, then try again. Nothing was changed." $R4
          MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION $R4 /SD IDCANCEL IDRETRY again
          SetErrorLevel 2
          Quit
        ${endIf}
        Sleep 500
      ${loop}
      Pop $R0
      ClearErrors
    FunctionEnd

    ; $R0: the folder of a version with a list. Its uninstaller looks too, but what the installer says then is an
    ; error that waits for somebody, also in a silent update.
    Function waitUntilFree
      StrCpy $R1 "$PLUGINSDIR\older-files.txt"
      CopyFiles /SILENT "$R0\${OWN_LIST}" $R1
      StrCpy $R2 "check"
      again:
      StrCpy $R7 0
      ${do}
        Call eachOwnFile
        ${if} $R3 == ""
          ${break}
        ${endIf}
        IntOp $R7 $R7 + 1
        ${if} $R7 > 10
          !insertmacro keepFilesSay "$R0 里有文件正在使用。请关闭 ${PRODUCT_NAME} 和打开这个文件夹的程序，再重试。目前什么也没有改动。" "Files in $R0 are in use. Close ${PRODUCT_NAME} and whatever has this folder open, then try again. Nothing was changed." $R4
          MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION $R4 /SD IDCANCEL IDRETRY again
          SetErrorLevel 2
          Quit
        ${endIf}
        Sleep 500
      ${loop}
    FunctionEnd

    ; $R0: the folder of an older version, which becomes its real path, or "" when there is none.
    Function setAside
      ${if} $R0 == ""
        Return
      ${endIf}
      ${ifNot} ${FileExists} "$R0\*.*"
        StrCpy $R0 ""
        Return
      ${endIf}
      Call realFolder
      StrCpy $R1 1
      ${doWhile} ${FileExists} "$R0${KEPT} $R1"
        IntOp $R1 $R1 + 1
      ${loop}
      StrCpy $R2 "$R0${KEPT} $R1"
      again:
      StrCpy $R3 0
      ${do}
        ClearErrors
        Rename $R0 $R2
        ${ifNot} ${Errors}
          ${break}
        ${endIf}
        IntOp $R3 $R3 + 1
        ${if} $R3 > 20
          !insertmacro keepFilesSay "$R0 里有文件正在使用。请关闭 ${PRODUCT_NAME} 和打开这个文件夹的程序，再重试。目前什么也没有改动。" "Files in $R0 are in use. Close ${PRODUCT_NAME} and whatever has this folder open, then try again. Nothing was changed." $R4
          MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION $R4 /SD IDCANCEL IDRETRY again
          SetErrorLevel 2
          Quit
        ${endIf}
        Sleep 500
      ${loop}
      ; The old uninstaller still removes the shortcuts and its entry in Windows. These two are all that it finds.
      CreateDirectory $R0
      Rename "$R2\${UNINSTALL_FILENAME}" "$R0\${UNINSTALL_FILENAME}"
      Rename "$R2\${APP_EXECUTABLE_FILENAME}" "$R0\${APP_EXECUTABLE_FILENAME}"
      ClearErrors
    FunctionEnd

    ; Moves everything in the first folder on the stack into the second. What is there already stays where it was.
    Function moveInto
      Exch $R1
      Exch
      Exch $R0
      Push $R2
      Push $R3
      CreateDirectory $R1
      FindFirst $R2 $R3 "$R0\*.*"
      ${doWhile} $R3 != ""
        ${if} $R3 != "."
        ${andIf} $R3 != ".."
          ClearErrors
          Rename "$R0\$R3" "$R1\$R3"
          ${if} ${Errors}
          ${andIf} ${FileExists} "$R0\$R3\*.*"
          ${andIf} ${FileExists} "$R1\$R3\*.*"
            Push "$R0\$R3"
            Push "$R1\$R3"
            Call moveInto
          ${endIf}
        ${endIf}
        FindNext $R2 $R3
      ${loop}
      FindClose $R2
      RMDir $R0
      RMDir $R1 ; If there was nothing to move.
      ClearErrors
      Pop $R3
      Pop $R2
      Pop $R0
      Pop $R1
    FunctionEnd

    ; $R9: the real path of a folder. Brings back what was next to it, also from an earlier installer that was interrupted.
    Function putBack
      ${if} $R9 == ""
        Return
      ${endIf}
      StrCpy $R8 99 ; The latest first: of two files with one name the one that was seen last takes the place.
      ${doWhile} $R8 > 0
        StrCpy $R0 "$R9${KEPT} $R8"
        ${if} ${FileExists} "$R0\*.*"
          StrCpy $R1 "$INSTDIR\${OWN_LIST}"
          StrCpy $R2 "delete"
          Delete "$R0\${UNINSTALL_FILENAME}"
          Delete "$R0\uninstallerIcon.ico"
          Call eachOwnFile
          Push $R0
          Push $R9
          Call moveInto
        ${endIf}
        IntOp $R8 $R8 - 1
      ${loop}
    FunctionEnd

    Function putBackAll
      SetOutPath $INSTDIR
      StrCpy $R0 $INSTDIR
      Call realFolder
      StrCpy $R9 $R0
      Call putBack
      StrCpy $R9 $keptOfUser
      Call putBack
      StrCpy $R9 $keptOfAll
      Call putBack
      ${if} ${FileExists} "$INSTDIR\${OWN_LIST}"
        WriteRegStr SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" ${KEEPS_FILES} "1"
      ${endIf}
      ClearErrors
    FunctionEnd

    ; Runs before the section that replaces the older version.
    Section "-keepFiles"
      InitPluginsDir
      SetOutPath $PLUGINSDIR ; It is the program folder until now, which nobody can rename while a process works in it.
      StrCpy $R9 $installMode
      ${if} ${Silent}
      ${andIf} $hasPerMachineInstallation == "1"
        StrCpy $R9 "all" ; That section decides so too, and first starts itself again as administrator.
      ${endIf}
      ${if} $R9 != "all"
      ${orIf} ${UAC_IsAdmin}
        !insertmacro setAsideOf HKCU $keptOfUser
        ${if} $R9 == "all"
          !insertmacro setAsideOf HKLM $keptOfAll
        ${endIf}
      ${endIf}
    SectionEnd
  !endif
!macroend
