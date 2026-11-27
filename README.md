# NexusLocal

Um sistema de armazenamento em nuvem pessoal, self-hosted — uma versão simplificada e sob controle próprio de algo como o Google Drive, rodando na sua própria infraestrutura.

## Por que esse projeto existe

Este é um projeto pessoal e de aprendizado. O objetivo principal não é competir com serviços de nuvem prontos, e sim entender na prática como funciona uma API REST com autenticação, como modelar um banco de dados relacional do zero, e ter controle total sobre onde os próprios arquivos ficam guardados.

> Este repositório é público principalmente para fins de documentação e portfólio do processo de desenvolvimento. O uso deste código é destinado a uso pessoal.

## O que já funciona

- [x] Login com cookie de sessão `HttpOnly` (o JavaScript não lê o token) e senhas com hash bcrypt (nunca em texto puro)
- [x] Primeiro acesso com `ADMIN`/`ADMIN` e **troca de senha obrigatória** (vale também para usuários novos)
- [x] Pastas e subpastas: navegar, criar, renomear e excluir (botão direito na pasta)
- [x] Permissões por pasta (ler / escrever), com herança para baixo e "pasta de passagem" para cima (veja abaixo)
- [x] Upload com validação do tipo real do arquivo (pelos primeiros bytes, não só pela extensão) e renomeação automática de nomes repetidos (`foto (1).png`)
- [x] Miniaturas de imagens, download e exclusão de arquivos
- [x] Envio de vários arquivos de uma vez, com barra de progresso e botão de cancelar
- [x] Limite de espaço da nuvem, conferido a cada upload
- [x] Tela de configurações (só admin): uso por usuário (gráfico e log), usuários e permissões, especificações do disco
- [x] Registro de exclusões em `api/logs/exclusoes.jsonl` (quem apagou, a pasta e os arquivos)
- [x] Tudo em Docker Compose: MySQL, API e Nginx
- [x] Acesso por HTTPS pela sua rede Tailscale (veja "Acesso pelo Tailscale")

Ainda não implementado:

- [ ] Recuperação de senha por e-mail (a tela existe, mas é simulada)
- [ ] Favoritos
- [ ] Renomear e mover arquivos
- [ ] Arquivos muito grandes (veja "Limitações")
- [ ] Limite de tentativas de login

## Stack

**Back-end:** Python + FastAPI, MySQL 8.4, JWT (`python-jose`) e `passlib`/`bcrypt`, PyMySQL.

**Front-end:** HTML, CSS e JavaScript puros, sem framework, servidos como arquivos estáticos pelo Nginx (que também repassa `/api/` para a API).

**Infraestrutura:** Docker + Docker Compose, três serviços: `web` (Nginx), `api` e `mysql`.

## Rodando localmente

Pré-requisito: Docker com Docker Compose (Docker Desktop no Windows/macOS ou Docker Engine no Linux).

**1. Clone o repositório.**

**2. Crie o arquivo de senhas do MySQL** a partir do modelo e edite:

```bash
cp mysql.env.example mysql.env      # no Prompt de Comando do Windows: copy mysql.env.example mysql.env
```

Troque as duas senhas por valores longos e diferentes entre si. **Evite** os caracteres `$`, `"`, `'` e espaços: o Docker Compose pode interpretá-los de forma diferente do esperado.

**3. Crie o arquivo de configuração da API** e edite:

```bash
cp api/.env.example api/.env        # no Prompt de Comando do Windows: copy api\.env.example api\.env
```

- `SECRET_KEY`: uma chave aleatória longa. Gere uma com `python -c "import secrets; print(secrets.token_urlsafe(32))"`.
- `DB_PASSWORD`: **a mesma** `MYSQL_PASSWORD` do `mysql.env`.
- `COOKIE_SECURE`: `false` para HTTP (localhost ou o IP da rede) e `true` quando o site for acessado por HTTPS (veja "Acesso pelo Tailscale").

**4. Suba tudo**, a partir da raiz do projeto:

```bash
docker compose up -d --build
```

> **A primeira subida demora.** O MySQL cria o banco e roda o script `SQLinit/01_schema.sql`, e o terminal fica esperando ele ficar pronto (até 10 minutos no pior caso, em discos lentos como pastas do Windows). As subidas seguintes são rápidas.

**5. Acesse** `http://localhost:8080` (ou `http://IP-DA-MAQUINA:8080` de outro aparelho da rede).

**6. Entre com `ADMIN` / `ADMIN`.** O sistema pede para você trocar a senha na hora. Depois disso, crie as pastas e os usuários.

> **Segurança:** até a primeira troca de senha, qualquer pessoa que alcance o site entra como admin com `ADMIN`/`ADMIN`. Troque assim que subir.

### Comandos úteis

| Para... | Comando |
|---|---|
| Ver o log da API | `docker compose logs -f api` |
| Ver o log do banco | `docker compose logs -f mysql` |
| Ver o log da aplicação (erros com detalhe) | `api/logs/app.log` |
| Ver o estado dos serviços | `docker compose ps` |
| Parar tudo | `docker compose down` |
| Aplicar mudanças de código | `docker compose up -d --build` |

### Se algo der errado

- **"env file ... not found":** faltou criar o `mysql.env` ou o `api/.env` (passos 2 e 3).
- **O `mysql` fica `unhealthy` na primeira subida:** espere mais um pouco e olhe `docker compose logs mysql`. Se a pasta `DB/` tinha arquivos de uma tentativa anterior, pare tudo (`docker compose down`), apague o **conteúdo** de `DB/` e suba de novo. Atenção: isso apaga o banco.
- **Mudei a senha no `mysql.env` e nada mudou:** o MySQL só lê as senhas na primeira inicialização, com a pasta `DB/` vazia. Mudar o arquivo depois não altera um banco que já existe.
- **Erro de acesso ao banco na API:** confira se o `DB_PASSWORD` do `api/.env` é igual à `MYSQL_PASSWORD` do `mysql.env`.
- **A API não sobe:** veja `docker compose logs api` e o `api/logs/app.log`.
- **Erro 413 ao enviar um arquivo:** o Nginx recusa uploads acima de 10 GB (limite `client_max_body_size` em `site/nginx.conf`).
- **Entro com a senha certa e volto para o login:** o navegador recusou o cookie. Quase sempre é `COOKIE_SECURE=true` com o site aberto por HTTP (que não seja `localhost`). Use `false` em HTTP, ou abra pelo endereço HTTPS.

## Acesso pelo Tailscale (HTTPS)

Para abrir o site de outros aparelhos da sua rede Tailscale, com HTTPS:

1. No painel de administração do Tailscale, na aba **DNS**, deixe o **MagicDNS** ligado e habilite **HTTPS Certificates**.
2. No `api/.env`, use `COOKIE_SECURE=true`.
3. Recrie a API: `docker compose up -d --build --force-recreate api`.
4. No computador que roda o projeto: `tailscale serve --bg http://localhost:8080`. O comando mostra o endereço `https://<nome-da-maquina>.<seu-tailnet>.ts.net`.
5. Abra esse endereço de qualquer aparelho do seu tailnet. Para desligar: `tailscale serve --https=443 off`.

Com `COOKIE_SECURE=true`, o login só funciona por HTTPS (e em `http://localhost:8080`, que o navegador trata como seguro). Para voltar a usar o IP da rede por HTTP, ponha `false` de novo.

### Como a sessão é protegida

- O token fica num cookie `HttpOnly`, `SameSite=Strict`, que só vai para `/api`. Scripts da página não conseguem lê-lo.
- Requisições que alteram dados, feitas com o cookie, precisam do cabeçalho `X-Requested-With: nexuslocal`, que o site envia e uma página de fora não consegue enviar (proteção contra CSRF).
- Arquivos enviados nunca são executados dentro do site: só imagens comuns são mostradas na página (SVG não), e todo o resto é entregue como download.

## Onde ficam os dados

| O quê | Onde |
|---|---|
| Banco de dados (usuários, pastas, permissões, registros) | `DB/` |
| Arquivos enviados | `api/app/storage/<id_da_pasta>/` |
| Logs da aplicação | `api/logs/app.log` |
| Registro de exclusões | `api/logs/exclusoes.jsonl` |

Nada disso vai para o Git. Para um backup simples, **pare os containers** (`docker compose down`) e copie essas pastas. Copiar a `DB/` com o MySQL rodando pode gerar uma cópia inconsistente.

## Estrutura do projeto

```
site do clowd/
├── docker-compose.yaml      # os três serviços: web (nginx), api e mysql
├── mysql.env.example        # modelo das senhas do MySQL (copie para mysql.env)
├── SQLinit/
│   └── 01_schema.sql        # cria as tabelas na primeira subida do MySQL
├── api/
│   ├── app/main.py          # toda a lógica da API (FastAPI)
│   ├── Dockerfile
│   ├── requirements.txt
│   └── .env.example         # modelo da configuração da API (copie para .env)
└── site/
    ├── index.html           # tela de login
    ├── areaArquivos.html    # navegador de arquivos
    ├── configuracoes.html   # configurações (só admin)
    ├── theme.css            # variáveis de cor/fonte compartilhadas
    ├── cssLoguin.css, cssArq.css, cssConfiguracoes.css
    ├── Js/                  # loguin.js, fileManager.js, configuracoes.js
    └── nginx.conf
```

## Como as permissões funcionam

O sistema é um **único espaço compartilhado**: as pastas existem de forma independente dos usuários, e cada usuário recebe, por pasta, a permissão de **ler** (ver e baixar) e/ou **escrever** (enviar e excluir arquivos).

- **Herança para baixo:** permissão em `Videos/` vale para tudo dentro dela, inclusive `Videos/Prontos/`.
- **Só passagem para cima:** permissão apenas em `Videos/Prontos/` mostra o caminho até ela, mas não o conteúdo de `Videos/`.
- **Admin** acessa todas as pastas.
- **Criar pastas:** admin em qualquer lugar; usuário com escrita em uma pasta cria subpastas dentro dela. Na home (primeiro nível), só admin.
- **Renomear e excluir uma pasta:** admin, ou usuário com escrita na pasta de cima. Pastas da home, só admin. Excluir apaga subpastas e arquivos dentro.

## Banco de dados

Seis tabelas, criadas por `SQLinit/01_schema.sql`:

| Tabela         | Papel                                                                     |
|----------------|-----------------------------------------------------------------------------|
| `Usuario`      | Usuários do sistema (login, senha em hash, se é admin, se precisa trocar a senha) |
| `Pasta`        | Pastas, com `Pasta_pai_id` para as subpastas                                |
| `UsuarioPasta` | Junção N:N — define quem pode ler/escrever em cada pasta                    |
| `Arquivo`      | Metadados dos arquivos (nome, tamanho em KB, pasta, data de modificação)    |
| `LogAcesso`    | Um registro por ação (leitura/escrita), usado nos gráficos de uso           |
| `MetaDados`    | Configuração global da nuvem (espaço máximo permitido)                      |

Na primeira subida, a API cria o usuário `ADMIN` e define o espaço máximo inicial como metade do espaço livre do disco.

## API

Toda rota, exceto `/login`, `/logout` e `/`, exige o token da sessão: pelo **cookie** (o site) ou pelo cabeçalho `Authorization: Bearer <token>` (aplicativos, que recebem o token no corpo do `/login`). Com cookie, as requisições que alteram dados precisam do cabeçalho `X-Requested-With: nexuslocal`. Enquanto a troca de senha obrigatória não for feita, só `PATCH /admin/senha` funciona.

| Método | Rota | Descrição |
|--------|------|-----------|
| POST | `/login` | Recebe usuário/senha, grava o cookie de sessão e devolve o token (para aplicativos) e se a troca de senha é obrigatória |
| POST | `/logout` | Apaga o cookie de sessão |
| GET | `/me` | Usuário logado: nome, se é admin e se precisa trocar a senha |
| GET | `/` | Teste de status |
| PATCH | `/admin/senha` | Troca a própria senha |
| GET | `/pastas` | Pastas de primeiro nível visíveis ao usuário |
| POST | `/pastas` | Cria uma pasta (`pasta_pai_id` opcional) |
| GET | `/pastas/{id}/subpastas` | Subpastas visíveis |
| PATCH | `/pastas/{id}` | Renomeia a pasta |
| DELETE | `/pastas/{id}` | Exclui a pasta e tudo dentro dela |
| GET | `/pastas/{id}/arquivos` | Lista os arquivos da pasta |
| POST | `/pastas/{id}/arquivos` | Envia um arquivo |
| GET | `/arquivos/{id}` | Prévia/miniatura (só imagens comuns; o resto é entregue como download) |
| GET | `/arquivos/{id}/download` | Baixa o arquivo direto pelo navegador, em pedaços (registra a leitura) |
| DELETE | `/arquivos/{id}` | Exclui o arquivo |

Rotas só de admin, sob `/admin`: `usuarios` (listar, criar, alterar, remover), `usuarios/{id}/permissoes` (ler e gravar), `pastas` (lista completa), `especificacoes`, `log-acesso`, `log-acesso/resumo` e `metadados`.

## Limitações conhecidas

- **Arquivos grandes:** o upload de cada arquivo vai de uma vez só, sem retomada: se a conexão cair no meio, esse arquivo recomeça do zero. O limite por arquivo é de 10 GB (Nginx). O download já é direto pelo navegador, sem passar pela memória.
- **Tamanhos em `INT`:** o espaço máximo vai até cerca de 2 TB (limite da coluna).
- **Recuperação de senha:** a tela "Esqueci minha senha" é simulada. O banco não guarda e-mail.
- **HTTPS:** o Nginx serve HTTP puro. O HTTPS vem do `tailscale serve` (veja "Acesso pelo Tailscale"); fora do Tailscale, coloque o projeto atrás de um proxy com HTTPS.

## Licença

Projeto pessoal, sem licença de uso comercial. O código está público como documentação do processo de desenvolvimento.
