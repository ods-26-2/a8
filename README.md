# a8 · ParkFlow

Controle de acesso de veículos para **empresas e condomínios**. Empresas cadastram seus usuários, veículos e veículos convidados (com o período em que a entrada é permitida); usuários consultam e gerenciam os próprios veículos nas empresas em que estão vinculados.

O componente é composto por um **app (web/mobile)**, uma **API** e um **banco de dados**, cada um em um container Docker. 

## Tecnologias

| Parte | Tecnologia |
|---|---|
| Frontend | Expo / React Native (Expo Router, TypeScript) |
| Backend | Node.js 22, Express 5, JWT |
| Banco de dados | MySQL 8.4 |
| Execução | Docker e Docker Compose |

## Estrutura do repositório

```
a8/
├── backend/              API (Node.js)
│   ├── server.js
│   └── src/              routes, controllers, models, middlewares, config
├── frontend/             App (Expo)
│   └── src/              app (rotas), view, controllers, models, services, components, contexts
├── docs/                 documentação aprofundada (ver docs/docker.md)
├── database.sql          criação das tabelas
├── docker-compose.yml
├── docker-compose.ponte.yml   opcional: ponte para testes no Kafka local da Jetson (ver docs/kafka.md)
└── docker-compose.rede.yml    opcional: troca a faixa da rede do Compose (ver docs/docker.md)
```

O frontend segue o padrão **model → service → controller (hook) → view**, e cada rota em `src/app/` apenas reexporta uma view.

## Execução rápida

**Pré-requisito:** Docker Engine ou Docker Desktop instalado e rodando.

**1. Crie o arquivo `backend/.env`** (ele não vai para o repositório, cada pessoa cria o seu). Copie o modelo com `cp backend/.env.example backend/.env` ou use o mínimo abaixo:

```env
PORT=3000

DB_HOST=mysql
DB_PORT=3306
DB_USER=root
DB_PASSWORD=root
DB_NAME=a8

JWT_SECRET=troque-este-segredo
JWT_EXPIRES_IN=7d
```

**2. Suba os containers** (na raiz do projeto):

```bash
docker compose up --build -d
```

**3. Na primeira vez, carregue as tabelas no banco.**

PowerShell (Windows):
```powershell
Get-Content database.sql | docker exec -i a8-mysql mysql -uroot -proot
```

Bash / CMD:
```bash
docker exec -i a8-mysql mysql -uroot -proot < database.sql
```

**4. Confira:**

| O quê | Endereço | Esperado |
|---|---|---|
| API | http://localhost:3000/api/health | `{"api":"ok","database":"ok"}` |
| App (web) | http://localhost:8081 | tela de acesso |

Para parar: `docker compose down` (mantém os dados). Mais comandos e solução de problemas em [`docs/docker.md`](docs/docker.md).

## Uso por outras equipes

Este componente roda inteiro em containers; não é preciso instalar Node nem MySQL.

| Serviço | Container | Porta | Para que serve |
|---|---|---|---|
| `backend` | `a8-backend` | 3000 | API HTTP (JSON) |
| `frontend` | `a8-frontend` | 8081 | App web |
| `mysql` | `a8-mysql` | interna (3306) | Banco de dados |

Para quem só precisa consumir a API: siga a **Execução rápida** acima e use `http://localhost:3000`. A autenticação é por JWT, enviado no cabeçalho `Authorization: Bearer <token>`.

Principais rotas:

| Método | Rota | Descrição |
|---|---|---|
| GET | `/api/health` | estado da API e do banco |
| POST | `/api/login` | login de empresa ou usuário (devolve o token) |
| POST | `/api/empresas` | cadastro de empresa/condomínio |
| GET | `/api/usuarios/empresas` | empresas e condomínios do usuário logado |
| POST | `/api/usuarios/entrar-empresa` | escolhe uma empresa (token com empresa e função) |
| POST | `/api/usuarios` | cadastro de usuário (empresa ou adm) |
| GET, POST, DELETE | `/api/veiculos/...` | veículos do usuário e veículos vinculados a uma empresa |
| POST | `/api/veiculos-convidados` | cadastro de veículo convidado |

## Perfis de acesso

| Perfil | Como entra | O que acessa |
|---|---|---|
| **Empresa / condomínio** | login da empresa | tudo da própria empresa |
| **Usuário adm** | login de usuário + escolhe a empresa | cadastra usuários, veículos e convidados da empresa |
| **Usuário comum** | login de usuário + escolhe a empresa | cadastra convidados e, se a empresa permitir, os próprios veículos |

## Leitura de placas (I7 via Kafka)

O backend pode consumir as placas lidas pelo I7 (tópico `ods.i7.plate_read`) e conferir se o veículo está cadastrado (vinculado a uma empresa ou convidado no período), mostrando o resultado no log e gravando cada decisão na tabela `Acesso` (por 30 dias). Fica desligado até `KAFKA_ATIVO=true` no `backend/.env`. A câmera (`source_id` do I7) diz a empresa e o lado: `<CNPJ>/cam-entrada` confere a placa só naquela empresa; `<CNPJ>/cam-saida` libera qualquer placa válida (o formato antigo `cam-entrada`, sem CNPJ, continua aceito por compatibilidade, para não gerar erros na semana de testes de homologação). Na homologação, o broker é o **Kafka da nuvem** (`34.66.235.91:9093`): o I7 roda na Jetson e publica nele, e o A8 consome da nuvem, sem ponte. O Kafka local da Jetson só serve para testes. Passo a passo e variáveis em [`docs/kafka.md`](docs/kafka.md). Testes: `cd backend && npm test`. O que a VER-5 mudou em relação à arquitetura 6c (escopo, componentes não usados, cancela simulada) está no [`MUDANCAS_VER5.md`](https://github.com/ods-26-2/i7/blob/main/MUDANCAS_VER5.md) do repositório do I7.

**Relatório e estatísticas de acessos:** no app, a empresa e os adms (o usuário comum não) têm duas telas. O **Relatório** lista as leituras de hoje ou dos últimos 7 dias que têm a imagem enviada pelo I7, com busca por placa; as imagens ficam guardadas 7 dias, com limite de 2 GB (passando disso, as mais antigas saem primeiro), e a leitura sai da lista junto com a imagem. Junto da placa, a lista mostra o dono do veículo no condomínio, ou quem cadastrou o convidado, conforme os cadastros atuais (e não os do momento da leitura). As **Estatísticas** mostram os totais (liberados, negados, entradas, saídas) e um gráfico por hora ou por dia, de hoje, 7 ou 30 dias, contando todas as leituras, com ou sem imagem. Leitura de câmera sem CNPJ no `source_id` (formato antigo) é gravada, mas não aparece no relatório nem nas estatísticas de nenhuma empresa. Em bancos que já existem, aplique `migracoes/002_mosaico.sql` (e a `001_acesso.sql`, se ainda não aplicou). Como funciona e o envio das imagens em [`docs/kafka.md`](docs/kafka.md), seção 3.

## Convenções do repositório

- `main` é a branch estável; o desenvolvimento acontece em outras branches e entra na `main` por Pull Request.
- Credenciais e dependências não vão para o repositório (`.gitignore`): `backend/.env` e `node_modules/` ficam de fora.
- Detalhes de arquitetura e de execução ficam em `docs/`.

## Documentação

- [`docs/docker.md`](docs/docker.md): containers, comandos do dia a dia, banco de dados e solução de problemas.
- [`docs/kafka.md`](docs/kafka.md): consumidor das leituras de placa do I7 (configuração, regra de conferência e testes).