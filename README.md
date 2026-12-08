# Monitor de Preços — primeira versão

PWA instalável com cadastro de links, leitura de metadados/Schema.org, histórico em SQLite, meta de preço e alertas pelo Telegram.

## O que é necessário
- Hospedagem Node/Docker com processo ativo e disco persistente (ex.: Render com Persistent Disk).
- Um bot Telegram criado no @BotFather.
- Variáveis `APP_PASSWORD`, `JWT_SECRET` e `TELEGRAM_BOT_TOKEN`.

## Publicar no Render
1. Crie um repositório Git e envie todos os arquivos deste projeto.
2. No Render, escolha **New > Blueprint** e conecte o repositório. O `render.yaml` configura o serviço e o disco persistente.
3. Nas variáveis do serviço, informe `TELEGRAM_BOT_TOKEN`. Defina também uma senha forte em `APP_PASSWORD` e uma chave longa em `JWT_SECRET` (ou mantenha os valores gerados pelo Render).
4. Aguarde o deploy e abra a URL HTTPS do serviço.

## Criar e conectar o bot
1. No Telegram, abra `@BotFather`, envie `/newbot` e siga as instruções.
2. Copie o token fornecido e coloque em `TELEGRAM_BOT_TOKEN` no Render; faça novo deploy.
3. Abra o bot que você criou, toque em **Start** ou envie `/start`.
4. Entre no Monitor de Preços e toque em **Conectar** na seção Telegram.

## Instalar no Android
Abra a URL HTTPS no Chrome. Menu ⋮ > **Instalar app** ou **Adicionar à tela inicial**.

## Limitações importantes
- A leitura de preço é feita por HTML, metadados Open Graph e dados estruturados Schema.org. Sites que renderizam preço só via JavaScript, exigem login, bloqueiam robôs ou variam preço por CEP podem não ser lidos corretamente.
- A verificação automática ocorre por padrão a cada 30 minutos (mínimo configurável de 10). O serviço precisa permanecer ligado.
- Não é possível garantir que todos os sites permitam coleta automatizada. Respeite termos de uso e limites dos sites.
- Esta versão guarda dados localmente no SQLite do servidor. Proteja o acesso e não compartilhe a URL/senha.
- Para produção com múltiplos usuários, será necessário autenticação individual, isolamento dos dados e gestão segura de credenciais.

## Rodar localmente
Requer Node.js 20+.
```bash
npm install
cp .env.example .env
# configure as variáveis no ambiente
mkdir -p data
npm start
```
