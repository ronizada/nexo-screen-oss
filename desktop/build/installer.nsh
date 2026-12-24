; Nexo Screen: tema Soft Dark para o instalador assistido NSIS/MUI2.
; Mantemos os passos de instalação, elevação, atalhos e upgrade geridos
; pelo electron-builder. Os botões nativos ainda dependem do tema do Windows.

!define MUI_BGCOLOR "191B24"
!define MUI_TEXTCOLOR "ECEAF8"
!define MUI_INSTFILESPAGE_COLORS "ECEAF8 191B24"
!define MUI_INSTFILESPAGE_PROGRESSBAR colored
!define MUI_INSTALLCOLORS "B9A6FA 292B38"

!define MUI_WELCOMEPAGE_TITLE "Bem-vindo ao Nexo Screen"
!define MUI_WELCOMEPAGE_TITLE_3LINES
!define MUI_WELCOMEPAGE_TEXT "Compartilhe sua tela e o áudio com seus amigos em um espaço só seu.$\r$\n$\r$\nO assistente instalará o Nexo Screen. Clique em Próximo para continuar."

!define MUI_FINISHPAGE_TITLE "Nexo Screen está pronto"
!define MUI_FINISHPAGE_TEXT "A instalação foi concluída.$\r$\n$\r$\nAbra o Nexo Screen para começar a compartilhar sua tela."

!define MUI_CUSTOMFUNCTION_GUIINIT NexoSetupGuiInit

!macro customWelcomePage
  ; Em upgrades, preserva o mesmo fluxo de atualização da versão anterior.
  !insertmacro skipPageIfUpdated
  !insertmacro MUI_PAGE_WELCOME
!macroend

Function NexoSetupGuiInit
  ; Windows 10/11: título escuro quando suportado, com fallback natural.
  ; DWMWA_USE_IMMERSIVE_DARK_MODE = 20 (19 em builds antigas).
  System::Call 'dwmapi::DwmSetWindowAttribute(p $HWNDPARENT, i 20, *i 1, i 4) i .r0'
  StrCmp $0 0 +2
  System::Call 'dwmapi::DwmSetWindowAttribute(p $HWNDPARENT, i 19, *i 1, i 4) i .r0'
FunctionEnd
