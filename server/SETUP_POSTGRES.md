# Configurando o PostgreSQL no Nexo Screen

O servidor do **Nexo Screen** usa PostgreSQL para persistir contas, sessões criptografadas, perfis (avatar, banner e temas), salas permanentes, convites, notificações e tokens de recuperação do Painel Admin.

> As tabelas são criadas e migradas automaticamente na primeira inicialização (`server/src/database.js`), sem precisar rodar scripts SQL manualmente.

## Opção 1 — Docker Compose (mais rápido para rodar local)

Na raiz do projeto:

```bash
docker compose up -d postgres
```

Isso sobe um PostgreSQL 16 pronto em `localhost:5432` compatível com o valor padrão do `server/.env.example`:

```env
DATABASE_URL=postgres://nexo:nexo_dev_password@localhost:5432/nexo_screen
```

## Opção 2 — PostgreSQL gerenciado (Neon, Supabase, Railway, Render, Discloud)

1. Crie um banco PostgreSQL no provedor da sua preferência.
2. Copie a connection string (`postgres://usuario:senha@host:porta/banco?sslmode=require`).
3. Defina `DATABASE_URL` nas variáveis de ambiente do servidor (ou em `server/.env`).

## Opção 3 — Variáveis individuais (`PG*`)

Se preferir, em vez de `DATABASE_URL`, você pode configurar:

```env
PGHOST=localhost
PGPORT=5432
PGUSER=nexo
PGPASSWORD=sua_senha
PGDATABASE=nexo_screen
PGSSLMODE=disable
```

## Verificando se conectou

Inicie o servidor (`npm run server`) e acesse:

```bash
curl http://localhost:8080/healthz
```

A resposta esperada inclui `"ok": true` e `"database": true`.
