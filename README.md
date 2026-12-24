# Nexo Screen (Open Source · Self-Hosted)

> Compartilhamento de tela **WebRTC** de baixa latência (até **1440p 60 FPS**) para **Windows 11**, com captura nativa de áudio em **C++17 (WASAPI Process Loopback)** sem eco de chamadas (Discord/voz), salas permanentes, Estúdio de Perfil e **hospedagem 100% própria**.

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![Node.js >= 20](https://img.shields.io/badge/node-%3E%3D20-339933.svg)](https://nodejs.org/)
[![Platform: Windows 11](https://img.shields.io/badge/desktop-Windows%2011%20x64-0078D6.svg)](#compilando-o-instalador-windows-nsis--c17)

---

## Visão Geral

O **Nexo Screen** foi criado para grupos de amigos, equipes e comunidades que querem transmitir telas e jogos com **nitidez real (720p/1080p/1440p · 30/60 FPS)** e **áudio do PC limpo**, sem depender de planos pagos, sem cabo de áudio virtual e sem vazar a voz do Discord de volta para quem está assistindo.

Esta é a edição **open-source e self-hosted**: você pode subir o seu próprio servidor (local, Docker, VPS, Railway, Render ou Discloud) e compilar o aplicativo Windows apontando diretamente para o seu domínio.

---

## Principais Recursos

### Transmissão & Áudio Nativo (Windows)
- **WebRTC P2P com suporte a TURN:** até **1440p 60 FPS**, seleção de codec (`Auto`, `H.264`, `VP9`, `AV1`), 4 perfis de bitrate, Modo Foco e **Modo Grade** (múltiplas telas lado a lado).
- **Captura de Áudio Nativa em C++17 (`NexoAudioCapture.exe`):** usa a API **Windows WASAPI Process Loopback** para capturar o áudio do sistema/janela excluindo processos de chamada (como Discord), entregando PCM 48 kHz ao WebAudio sem eco.
- **Boost de volume até 200%:** controle vertical flutuante por transmissão com limitador suave anti-distorção.
- **Atalho Global Inteligente (`Ctrl + Shift + F10`):** usa o detector nativo **`NexoWindowProbe.exe`** (Win32) — dentro de um jogo ou vídeo em tela cheia compartilha automaticamente apenas aquela janela; em modo janela compartilha o monitor inteiro. Dentro do app, `Ctrl Esq + Ctrl Dir` também compartilha a tela inteira.
- **Mini-Player Flutuante & Picture-in-Picture:** navegue pela Home sem desconectar da sala com miniatura arrastável, ou destaque a live em janela PiP sempre no topo no Windows.

### Experiência Desktop (Electron · Nexo Graphite)
- **Interface minimalista em 3 colunas:** sidebar retrátil com rail de salas, lista de membros agrupada em **ONLINE / OFFLINE**, painel *Ativo agora* e 6 temas integrados (`Nexo Graphite`, `Soft Dark`, `Midnight`, `Deep Ocean`, `Warm Dusk`, `OLED Black`).
- **Salas Permanentes & Salas Rápidas:** salas fixas com ícone personalizado, convites diretos por `@usuário`, notificações nativas do Windows e salas rápidas de 4 dígitos para até 10 participantes.
- **Estúdio de Perfil:** edição inline de avatar, banner, cor ou degradê de fundo com contraste automático, frase de status e Hover Card ao passar o mouse sobre qualquer membro.
- **Splash Updater & Reconexão Automática:** janela inicial compacta (`300×350`) com verificação SHA-256 de atualizações, reconexão automática caso o servidor reinicie e recarregamento limpo nos bastidores (sem precisar apertar `Ctrl + R`).
- **Segurança & Privacidade:** `contextIsolation: true`, CSP estrita sem estilos inline, sessão criptografada com `safeStorage` do Windows e diagnósticos WebRTC sem expor SDP, IPs ou tokens.

### Servidor & Painel Administrativo
- **Backend leve em Node.js puro (`http` + `ws` + `pg`):** sinalização WebRTC, autenticação `scrypt` com sal aleatório, upload de avatares/banners e migração automática do schema PostgreSQL na inicialização.
- **Landing Page integrada (`/`):** site pronto com prévia interativa da sala, visualização de isolamento WASAPI e links automáticos de download.
- **Painel Admin (`/admin`):** métricas de RAM/CPU/P95/PostgreSQL, status WebRTC (P2P vs TURN), gestão de usuários/salas, emissão de tokens temporários de recuperação de senha (`NEXO-XXXX-XXXX` em `/recuperar`), Top Streamers, Heatmap 7×24 e avisos globais com agendamento/expiração em UTC.

---

## Arquitetura do Projeto

```text
nexo-screen-oss/
├── desktop/
│   ├── config.example.json      # Modelo de configuração do servidor para o cliente
│   ├── src/
│   │   ├── config.js            # Resolução de NEXO_SERVER_URL / config.json
│   │   ├── main.js              # Processo principal Electron, Splash, bandeja e IPC
│   │   ├── preload.js           # Ponte segura (contextBridge)
│   │   ├── renderer.js          # Interface, WebRTC, WebAudio, salas e perfis
│   │   ├── index-v4.html        # Markup principal (CSP estrita, zero inline style)
│   │   ├── splash.{html,css,js} # Janela Splash Updater & reconexão automática
│   │   └── updates.js           # Auto-update com validação de host e SHA-256
│   ├── native/
│   │   ├── NexoAudioCapture.cpp # Captura WASAPI Process Loopback (C++17)
│   │   └── NexoWindowProbe.cpp  # Detector de janela/jogo em tela cheia (Win32)
│   └── build/                   # Artes e script NSIS do instalador Windows
├── installer-web/
│   └── NexoScreenSetup.cpp      # Web Bootstrapper nativo (~250 KB, WinHTTP + CNG)
├── server/
│   ├── .env.example             # Variáveis de ambiente documentadas
│   ├── Dockerfile               # Imagem pronta para produção (Node 22 Alpine)
│   ├── discloud.config.example  # Modelo opcional para Discloud
│   ├── SETUP_POSTGRES.md        # Guia de configuração do PostgreSQL
│   ├── src/                     # Signaling WS, contas, salas, admin e updates
│   └── public/                  # Landing page, /admin e /recuperar
├── .github/workflows/
│   ├── release-windows.yml      # CI/CD: testes + MSVC C++17 + instalador NSIS
│   └── build-web-installer.yml  # Compilação opcional do NexoScreenSetup.exe
└── docker-compose.yml           # PostgreSQL 16 + Nexo Screen Server em 1 comando
```

---

## Como Subir o Seu Próprio Servidor (Self-Hosting)

### Opção 1 — Tudo em 1 comando com Docker Compose (Recomendado)

```bash
git clone https://github.com/ronizada/nexo-screen-oss.git
cd nexo-screen-oss

# Sobe PostgreSQL 16 + Nexo Screen Server em http://localhost:8080
ADMIN_USER=admin ADMIN_PASSWORD=sua-senha-forte docker compose up -d --build
```

Verifique se o servidor está online:

```bash
curl http://localhost:8080/healthz
# {"ok":true,"database":true,...}
```

- **Site:** `http://localhost:8080/`
- **Painel Admin:** `http://localhost:8080/admin`
- **Recuperação de senha:** `http://localhost:8080/recuperar`

---

### Opção 2 — Desenvolvimento Local (Node.js 20+)

1. **Suba apenas o PostgreSQL** (via Docker ou Postgres local):
   ```bash
   docker compose up -d postgres
   ```
   *(Veja mais opções em [server/SETUP_POSTGRES.md](./server/SETUP_POSTGRES.md).)*

2. **Configure o servidor:**
   ```bash
   cp server/.env.example server/.env
   # Edite server/.env com sua DATABASE_URL e ADMIN_PASSWORD
   npm --prefix server ci
   npm run server:dev
   ```

3. **Configure e abra o app desktop (Windows):**
   ```bash
   cp desktop/config.example.json desktop/config.json
   # Edite serverUrl se não estiver usando http://localhost:8080
   npm --prefix desktop ci
   npm run desktop
   ```

   Você também pode sobrescrever o servidor sem editar arquivos usando variável de ambiente:
   ```powershell
   $env:NEXO_SERVER_URL = "https://nexo.seudominio.com"
   npm run desktop
   ```

---

## Variáveis de Ambiente do Servidor (`server/.env`)

| Variável | Obrigatória | Padrão | Descrição |
| --- | --- | --- | --- |
| `PORT` | Não | `8080` | Porta HTTP/WebSocket do servidor |
| `HOST` | Não | `0.0.0.0` | Interface de escuta |
| `DATABASE_URL` | Sim* | — | Connection string PostgreSQL (`postgres://...`) |
| `PGHOST` / `PGPORT` / `PGUSER` / `PGPASSWORD` / `PGDATABASE` | Sim* | — | Alternativa individual à `DATABASE_URL` |
| `ADMIN_USER` | Não | `admin` | Usuário do Painel Admin (`/admin`) |
| `ADMIN_PASSWORD` | Recomendada | — | Senha do Painel Admin (desativa `/admin` se vazia) |
| `NEXO_REQUIRE_LOGIN` | Não | `1` | `1` exige conta logada; `0` libera salas rápidas sem conta |
| `NEXO_DIAGNOSTICS` | Não | `1` | Logs estruturados de sinalização WebRTC (sem SDP/IP) |
| `ICE_SERVERS_JSON` | Opcional | STUN público | Array JSON com servidores STUN/TURN próprios |
| `GITHUB_RELEASES_REPO` | Opcional | `ronizada/nexo-screen-oss` | Repositório `dono/repo` usado pela ponte `/api/updates/*` |
| `GITHUB_TOKEN` | Opcional | — | Necessário apenas se o repositório de releases for privado |

*\* Sem PostgreSQL configurado, o servidor inicia automaticamente em modo legado apenas com salas rápidas em memória.*

---

## Compilando o Instalador Windows (NSIS + C++17)

### Via GitHub Actions (mais fácil — não precisa instalar Visual Studio)

1. Faça um **Fork** deste repositório.
2. Em **Settings → Secrets and variables → Actions → Variables**, crie a variável `NEXO_SERVER_URL` com o endereço HTTPS do seu servidor (ex.: `https://nexo.seudominio.com`).
3. Vá em **Actions → `Nexo Screen — Build & Release Windows (NSIS + C++17)` → Run workflow** (ou crie uma tag `v1.0.0`).
4. O workflow compila `NexoAudioCapture.exe`, `NexoWindowProbe.exe`, roda todos os testes e gera o instalador `Nexo.Screen.Setup.<versão>.exe`.

### Localmente no Windows (com Visual Studio Build Tools / MSVC)

```powershell
# 1. Configure o servidor que será embutido no instalador
Copy-Item desktop/config.example.json desktop/config.json
# Edite desktop/config.json com seu serverUrl e githubRepo

# 2. Compile os binários nativos C++17 (em um Developer PowerShell for VS)
New-Item -ItemType Directory -Force -Path desktop/native/bin | Out-Null
cl /nologo /std:c++17 /EHsc /O2 /DUNICODE /D_UNICODE /D_WIN32_WINNT=0x0A00 /Fe:desktop/native/bin/NexoAudioCapture.exe desktop/native/NexoAudioCapture.cpp ole32.lib uuid.lib mmdevapi.lib user32.lib
cl /nologo /utf-8 /std:c++17 /EHsc /O2 /MT /DUNICODE /D_UNICODE /D_WIN32_WINNT=0x0A00 /Fe:desktop/native/bin/NexoWindowProbe.exe desktop/native/NexoWindowProbe.cpp user32.lib

# 3. Gere o instalador NSIS
npm --prefix desktop ci
npm run installer:win
```

---

## Executando os Testes

A suíte automatizada cobre backend (salas, WebRTC signaling, contas, salas permanentes, Painel Admin, recuperação assistida e ponte de updates) e desktop (contratos de interface/CSP, modais, autenticação, configuração, qualidade de vida e instalador NSIS):

```bash
npm test
```

Ou separadamente:

```bash
npm run test:server
npm run test:desktop
```

---

## Licença

Distribuído sob a licença **MIT**. Consulte o arquivo [LICENSE](./LICENSE) para mais detalhes.
