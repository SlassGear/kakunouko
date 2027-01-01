; For electron-builder's nsis.include: the installer and the uninstaller never delete what they did not install.
; By default both empty the whole program folder, with the songs and models that somebody keeps there.
; Needs installed-files.cjs as afterPack. Made for `oneClick: false, perMachine: false`.
;
; The uninstaller deletes what its list names. Every installer first runs the uninstaller of the version that is there,
; which may be one from before this file that empties the folder, and then writes over whatever has the same name. So the
; folder gets another name before that. In the end what the older version brought is deleted there, and the rest goes
; back without replacing anything. If that is interrupted, the next installer does the rest.

!define OWN_LIST "resources\installed-files.txt"
!define EARLIER_LIST "resources\earlier-files.txt" ; What the versions without a list brought.
!define EARLIER_MARK "earlier-version.tmp" ; A version of this tool was in this folder, and not another one with such a list.
!define KEPT " (kept files)"
!define KEPT_KEY "${INSTALL_REGISTRY_KEY} kept files" ; The folders with something next to them. The uninstaller deletes the other key.

!macro keepFilesSay TEXT_ZH TEXT_EN OUT
  ${if} $LANGUAGE == 2052
  ${orIf} $LANGUAGE == 1028
    StrCpy ${OUT} "${TEXT_ZH}"
  ${else}
    StrCpy ${OUT} "${TEXT_EN}"
  ${endIf}
!macroend

!macro keepFilesShared UN
  Var behindLink

  ; $R6: a path, which becomes "1" when it is a link, and "" otherwise.
  Function ${UN}isLink
    System::Call 'kernel32::GetFileAttributesW(w R6) i.R6'
    ${if} $R6 == -1
      StrCpy $R6 ""
      Return
    ${endIf}
    IntOp $R6 $R6 & 0x400
    ${if} $R6 == 0
      StrCpy $R6 ""
    ${else}
      StrCpy $R6 "1"
    ${endIf}
  FunctionEnd

  ; $behindLink: whether a folder on the way from $R0 to $R5 is a link. What is there belongs to somebody else.
  Function ${UN}lookForLink
    Push $R1
    Push $R2
    StrCpy $behindLink ""
    StrCpy $R1 0
    ${do}
      StrCpy $R2 $R5 1 $R1
      ${if} $R2 == ""
        ${break}
      ${endIf}
      ${if} $R2 == "\"
        StrCpy $R6 $R5 $R1
        StrCpy $R6 "$R0\$R6"
        Call ${UN}isLink
        ${if} $R6 != ""
          StrCpy $behindLink "1"
          ${break}
        ${endIf}
      ${endIf}
      IntOp $R1 $R1 + 1
    ${loop}
    Pop $R2
    Pop $R1
  FunctionEnd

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
      Call ${UN}lookForLink
      ${if} $behindLink != ""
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

; electron-builder would only tell the code and leave.
!macro customUnInstallCheck
  ${ifNot} ${Errors} ; With an error there was no uninstaller to run, which is none here.
  ${andIf} $R0 != 0
    Call giveUp
  ${endIf}
!macroend
!macro customUnInstallCheckCurrentUser
  !insertmacro customUnInstallCheck
!macroend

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
  StrCpy $R6 $R0
  Call isLink
  StrCpy ${OUT} $R6
  Call setAside
  ${if} ${OUT} != ""
  ${andIf} $R0 != ""
    WriteRegStr ${ROOT} "${INSTALL_REGISTRY_KEY}" InstallLocation $R0 ; Or the older uninstaller deletes the link.
  ${endIf}
  StrCpy ${OUT} $R0
!macroend

!macro putNotedBack ROOT
  StrCpy $keepAt 0
  ${do}
    ClearErrors
    EnumRegValue $R9 ${ROOT} "${KEPT_KEY}" $keepAt
    ${if} ${Errors}
    ${orIf} $R9 == ""
      ${break}
    ${endIf}
    ; Somebody else may have written it, or changed the folder since: only a real path, as it was.
    StrCpy $R0 $R9
    Call realFolder
    StrCpy $keepLeft "?"
    ${GetParent} $R9 $R1
    ${if} $R0 == $R9
    ${andIf} ${FileExists} "$R1\*.*" ; Its disk may be away.
      StrCpy $keepLeft ""
      Call putBack
    ${endIf}
    ${if} $keepLeft == ""
      ClearErrors
      DeleteRegValue ${ROOT} "${KEPT_KEY}" $R9
      ${if} ${Errors}
        IntOp $keepAt $keepAt + 1
      ${endIf}
    ${else}
      ${if} $keepLeft != "?"
        StrCpy $R7 $keepLeft
      ${endIf}
      IntOp $keepAt $keepAt + 1
    ${endIf}
  ${loop}
  ClearErrors
  EnumRegValue $R9 ${ROOT} "${KEPT_KEY}" 0
  ${if} $R9 == ""
    DeleteRegKey ${ROOT} "${KEPT_KEY}" ; /ifempty would not look at the values.
  ${endIf}
  ClearErrors
!macroend

; An update from within the tool is silent, but somebody is there who can close what is in the way.
!macro keepFilesAskAgain
  ${if} ${isForceRun}
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION|MB_TOPMOST $R4 IDRETRY again
  ${else}
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION $R4 /SD IDCANCEL IDRETRY again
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

    ; Ends the uninstaller unless it can delete all of ours. Call it in customUnInstall before that changes anything.
    Function un.lookAtOwnFiles
      SetOutPath $TEMP ; Nobody can delete the folder that a process works in.
      ${ifNot} ${FileExists} "$INSTDIR\${OWN_LIST}"
        !insertmacro keepFilesSay "没有删除任何文件：找不到 $INSTDIR\${OWN_LIST}，分不清哪些文件属于 ${PRODUCT_NAME}。请重新安装一次，再卸载。" "Nothing was deleted: without $INSTDIR\${OWN_LIST} nobody can tell which files belong to ${PRODUCT_NAME}. Install it again, then uninstall it." $R4
        DetailPrint $R4
        MessageBox MB_OK|MB_ICONSTOP $R4 /SD IDOK
        SetErrorLevel 2
        Quit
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
    FunctionEnd

    Function un.removeOwnFiles
      Call un.lookAtOwnFiles
      StrCpy $R2 "delete"
      Call un.eachOwnFile
      Delete "$INSTDIR\uninstallerIcon.ico"
      Delete "$INSTDIR\${UNINSTALL_FILENAME}"
      StrCpy $R6 $INSTDIR
      Call un.isLink
      ${if} $R6 == ""
        RMDir $INSTDIR
      ${endIf}
    FunctionEnd
  !else
    !insertmacro keepFilesShared ""
    Var keptOfUser
    Var keptOfAll
    Var keptOfTarget
    Var keepForAll ; "1" when this installs for all users.
    Var keepSweep ; "" when everything goes back, as the older version stays.
    Var keepAt
    Var keepLeft ; A folder with files that could not go back.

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
          !insertmacro keepFilesAskAgain
          Call leave
        ${endIf}
        Sleep 500
      ${loop}
      Pop $R0
      ClearErrors
    FunctionEnd

    ; $R0: a folder, which becomes its real path, or "" when there is none. Everything in it goes to one next to it.
    Function setAside
      ${if} $R0 == ""
        Return
      ${endIf}
      ${ifNot} ${FileExists} "$R0\*.*"
        StrCpy $R0 ""
        Return
      ${endIf}
      Call realFolder
      StrLen $R1 $R0
      ${if} $R1 < 4
        !insertmacro keepFilesSay "不能直接装在 $R0，请选择一个文件夹。目前什么也没有改动。" "${PRODUCT_NAME} cannot go straight into $R0. Choose a folder. Nothing was changed." $R4
        MessageBox MB_OK|MB_ICONEXCLAMATION $R4 /SD IDOK
        Call leave
      ${endIf}
      StrCpy $R1 1
      ${doWhile} ${FileExists} "$R0${KEPT} $R1"
        IntOp $R1 $R1 + 1
      ${loop}
      StrCpy $R2 "$R0${KEPT} $R1"
      ; Before anything is moved: the uninstaller deletes the entry that says where the program was.
      ${if} $keepForAll == "1"
        WriteRegStr HKLM "${KEPT_KEY}" $R0 "1"
      ${else}
        WriteRegStr HKCU "${KEPT_KEY}" $R0 "1"
      ${endIf}
      StrCpy $R3 ""
      ${if} ${FileExists} "$R0\${UNINSTALL_FILENAME}"
        StrCpy $R3 "1"
      ${elseIf} ${FileExists} "$R0\${OWN_LIST}" ; The uninstaller comes last, so an interrupted installer leaves these two.
      ${andIf} ${FileExists} "$R0\${APP_EXECUTABLE_FILENAME}"
        StrCpy $R3 "1"
      ${endIf}
      ${if} $R3 != ""
        ClearErrors
        FileOpen $R3 "$R0\${EARLIER_MARK}" w
        ${ifNot} ${Errors}
          FileClose $R3
        ${endIf}
      ${endIf}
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
          !insertmacro keepFilesSay "$R0 里有文件正在使用，或者没有权限改动它。请关闭 ${PRODUCT_NAME} 和打开这个文件夹的程序，再重试。目前什么也没有改动。" "Files in $R0 are in use, or it may not be changed. Close ${PRODUCT_NAME} and whatever has this folder open, then try again. Nothing was changed." $R4
          !insertmacro keepFilesAskAgain
          Delete "$R0\${EARLIER_MARK}"
          Call leave
        ${endIf}
        Sleep 500
      ${loop}
      ${ifNot} ${FileExists} "$R2\${UNINSTALL_FILENAME}"
        ClearErrors
        Return
      ${endIf}
      ; The uninstaller still removes the shortcuts and its entry in Windows. This is all that it finds.
      CreateDirectory "$R0\resources"
      Rename "$R2\${UNINSTALL_FILENAME}" "$R0\${UNINSTALL_FILENAME}"
      Rename "$R2\${APP_EXECUTABLE_FILENAME}" "$R0\${APP_EXECUTABLE_FILENAME}"
      ClearErrors
      FileOpen $R3 "$R0\${OWN_LIST}" w
      ${ifNot} ${Errors}
        FileWriteUTF16LE $R3 "${APP_EXECUTABLE_FILENAME}$\n${OWN_LIST}$\nresources\$\n"
        FileClose $R3
      ${endIf}
      ClearErrors
    FunctionEnd

    ; Moves everything in the first folder on the stack into the second. What is there already stays where it was.
    Function moveInto
      Exch $R1
      Exch
      Exch $R0
      Push $R2
      Push $R3
      Push $R4
      CreateDirectory $R1
      FindFirst $R2 $R3 "$R0\*.*"
      ${doWhile} $R3 != ""
        ${if} $R3 != "."
        ${andIf} $R3 != ".."
          StrCpy $R4 0
          ${do}
            ClearErrors
            Rename "$R0\$R3" "$R1\$R3"
            ${ifNot} ${Errors}
              ${break}
            ${endIf}
            ${if} ${FileExists} "$R1\$R3"
              ${break}
            ${endIf}
            IntOp $R4 $R4 + 1
            ${if} $R4 > 10
              ${break}
            ${endIf}
            Sleep 300 ; A virus scanner may look at it just now.
          ${loop}
          ${if} ${FileExists} "$R0\$R3\*.*"
          ${andIf} ${FileExists} "$R1\$R3\*.*"
            ; A link stays as it is. What it leads to is not part of this folder.
            StrCpy $R6 "$R0\$R3"
            Call isLink
            StrCpy $R4 $R6
            StrCpy $R6 "$R1\$R3"
            Call isLink
            ${if} "$R4$R6" == ""
              Push "$R0\$R3"
              Push "$R1\$R3"
              Call moveInto
            ${endIf}
          ${endIf}
        ${endIf}
        FindNext $R2 $R3
      ${loop}
      FindClose $R2
      RMDir $R0
      RMDir $R1 ; If there was nothing to move.
      ClearErrors
      Pop $R4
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
          ; Only right after the older version: later there may be files of the user with the names of ours.
          StrCpy $R1 ""
          ${if} ${FileExists} "$R0\${EARLIER_MARK}"
            StrCpy $R1 "$INSTDIR\${EARLIER_LIST}"
            ${if} ${FileExists} "$R0\${OWN_LIST}"
              StrCpy $R1 "$R0\${OWN_LIST}"
            ${endIf}
          ${endIf}
          ${if} $R1 != ""
            ${if} $keepSweep == "1"
              CopyFiles /SILENT $R1 "$PLUGINSDIR\older-files.txt"
              StrCpy $R1 "$PLUGINSDIR\older-files.txt"
              StrCpy $R2 "delete"
              Call eachOwnFile
              Delete "$PLUGINSDIR\older-files.txt"
              Delete "$R0\${UNINSTALL_FILENAME}"
              Delete "$R0\uninstallerIcon.ico"
            ${else}
              Delete "$R9\${OWN_LIST}" ; The short one for its uninstaller.
            ${endIf}
            ${if} $keepSweep == "1"
            ${orIf} ${FileExists} "$R9\${APP_EXECUTABLE_FILENAME}"
              Delete "$R0\${EARLIER_MARK}" ; Otherwise the older version is broken, and the next installer has to know.
            ${endIf}
          ${endIf}
          Push $R0
          Push $R9
          Call moveInto
          ${if} ${FileExists} "$R0\*.*"
            StrCpy $keepLeft $R0
          ${endIf}
        ${endIf}
        IntOp $R8 $R8 - 1
      ${loop}
    FunctionEnd

    ; What was moved by this installer, and by one that did not finish.
    Function putAllBack
      StrCpy $R9 $keptOfTarget
      Call putBack
      StrCpy $R9 $keptOfUser
      Call putBack
      StrCpy $R9 $keptOfAll
      Call putBack
    FunctionEnd

    Function putBackAll
      SetOutPath $INSTDIR
      StrCpy $keepSweep "1"
      StrCpy $keepLeft ""
      StrCpy $R0 $INSTDIR
      Call realFolder
      StrCpy $R9 $R0
      Call putBack
      Call putAllBack
      StrCpy $R7 $keepLeft
      !insertmacro putNotedBack HKLM
      ${if} $keepForAll != "1" ; An administrator does not follow what a user may write.
        !insertmacro putNotedBack HKCU
      ${endIf}
      ${if} $R7 != ""
        !insertmacro keepFilesSay "你放在程序文件夹里的一些文件没能放回去，因为那里已有同名文件，或者它们正在使用。它们都在这里，没有删除：$\n$R7" "Some files that you keep in the program folder could not go back, as others have their names or they are in use. None was deleted. They are here:$\n$R7" $R4
        DetailPrint $R4
        MessageBox MB_OK|MB_ICONINFORMATION $R4 /SD IDOK
      ${endIf}
      ClearErrors
    FunctionEnd

    ; Ends the installer. What it moved goes back first, and an update starts the older version again.
    Function leave
      StrCpy $keepSweep ""
      Call putAllBack
      ${if} ${isForceRun}
      ${andIf} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
        ${StdUtils.ExecShellAsUser} $R0 "$INSTDIR\${APP_EXECUTABLE_FILENAME}" "open" ""
      ${endIf}
      SetErrorLevel 2
      Quit
    FunctionEnd

    ; The older uninstaller failed with the code $R0. The older version stays as complete as that left it.
    Function giveUp
      ${if} ${isForceRun}
        MessageBox MB_OK|MB_ICONEXCLAMATION|MB_TOPMOST "$(uninstallFailed): $R0"
      ${else}
        MessageBox MB_OK|MB_ICONEXCLAMATION "$(uninstallFailed): $R0" /SD IDOK
      ${endIf}
      Call leave
    FunctionEnd

    ; Runs before the section that replaces the older version.
    Section "-keepFiles"
      InitPluginsDir
      SetOutPath $PLUGINSDIR ; It is the program folder until now, which nobody can rename while a process works in it.
      StrCpy $keepForAll ""
      ${if} $installMode == "all"
        StrCpy $keepForAll "1"
      ${endIf}
      ${if} ${Silent}
      ${andIf} $hasPerMachineInstallation == "1"
        StrCpy $keepForAll "1" ; The next section decides so too, and first starts itself again as administrator.
      ${endIf}
      ${if} $keepForAll != "1"
      ${orIf} ${UAC_IsAdmin}
        ; Windows deletes a link with the folder that it stands for, and a new folder would be on another disk.
        StrCpy $R6 $INSTDIR
        Call isLink
        ${if} $R6 != ""
          StrCpy $R0 $INSTDIR
          Call realFolder
          StrCpy $INSTDIR $R0
        ${endIf}
        !insertmacro setAsideOf HKCU $keptOfUser
        ${if} $keepForAll == "1"
          !insertmacro setAsideOf HKLM $keptOfAll
        ${endIf}
        StrCpy $R0 $INSTDIR
        Call realFolder
        ${if} $R0 != $keptOfUser
        ${andIf} $R0 != $keptOfAll
          Call waitUntilClosed
          Call setAside
          StrCpy $keptOfTarget $R0
        ${endIf}
      ${endIf}
    SectionEnd
  !endif
!macroend
