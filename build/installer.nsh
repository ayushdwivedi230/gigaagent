!ifndef BUILD_UNINSTALLER
  !include nsDialogs.nsh

  Var CreateDesktopShortcutDialog
  Var CreateDesktopShortcutCheckbox
  Var CreateDesktopShortcutState

  !macro customInit
    StrCpy $CreateDesktopShortcutState ${BST_UNCHECKED}
  !macroend

  !macro customHeader
    Function ShortcutOptionsPageCreate
      !insertmacro MUI_HEADER_TEXT "Shortcuts" "Choose optional shortcuts for GigaAgent."
      nsDialogs::Create 1018
      Pop $CreateDesktopShortcutDialog
      ${If} $CreateDesktopShortcutDialog == error
        Abort
      ${EndIf}

      ${NSD_CreateLabel} 0 0 100% 24u "A Start Menu shortcut is created automatically. Choose whether to also add a Desktop shortcut:"
      Pop $R0

      ${NSD_CreateCheckBox} 0 32u 100% 12u "Create a Desktop shortcut"
      Pop $CreateDesktopShortcutCheckbox
      ${If} $CreateDesktopShortcutState == ${BST_CHECKED}
        ${NSD_Check} $CreateDesktopShortcutCheckbox
      ${EndIf}

      nsDialogs::Show
    FunctionEnd

    Function ShortcutOptionsPageLeave
      ${NSD_GetState} $CreateDesktopShortcutCheckbox $CreateDesktopShortcutState
    FunctionEnd
  !macroend

  !macro customPageAfterChangeDir
    PageEx custom
      PageCallbacks ShortcutOptionsPageCreate ShortcutOptionsPageLeave
    PageExEnd
  !macroend

  !macro customInstall
    ${If} $CreateDesktopShortcutState == ${BST_CHECKED}
      CreateShortCut "$newDesktopLink" "$appExe" "" "$appExe" 0 "" "" "GigaAgent Desktop AI Copilot"
      WinShell::SetLnkAUMI "$newDesktopLink" "${APP_ID}"
    ${EndIf}
  !macroend
!endif

!macro customUnInstall
  ${If} ${FileExists} "$oldDesktopLink"
    WinShell::UninstShortcut "$oldDesktopLink"
    Delete "$oldDesktopLink"
  ${EndIf}
  ${If} ${FileExists} "$newDesktopLink"
    WinShell::UninstShortcut "$newDesktopLink"
    Delete "$newDesktopLink"
  ${EndIf}
!macroend
