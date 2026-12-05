# Leitura de placas via Kafka (integração com o I7)

O I7 (leitura de placas) publica no Kafka um evento a cada placa lida na câmera. O backend do a8 consome esses eventos, **confere se a placa está cadastrada** (veículo de uma empresa ou convidado no período), mostra o resultado no log e grava a decisão na tabela `Acesso`, que alimenta o relatório do app. Quando o veículo é liberado, aciona a cancela (por enquanto simulada).

```
câmera → I7 → Kafka (ods.i7.plate_read) → backend a8 (consumidor) → confere no banco → resultado no log e em Acesso
```

O consumidor roda dentro do próprio backend (`backend/src/kafka/`). Ele fica **desligado** até `KAFKA_ATIVO=true`, e, se o broker estiver fora do ar, a API continua funcionando normalmente. Consulta `Veiculo_Empresa` e `Veiculo_Convidado` e grava cada decisão em `Acesso` (seção 3).

> **Entrada, saída e empresa vêm do `source_id` da câmera** (o I7 usa o valor de `SOURCE_ID` do `.env` dele). Só dois nomes de câmera são aceitos, sem variações:
>
> | `source_id` | Significa |
> |---|---|
> | `<CNPJ>/cam-entrada` (ex.: `12345678000190/cam-entrada`) | entrada da empresa desse CNPJ (14 dígitos, sem pontuação) |
> | `<CNPJ>/cam-saida` | saída da empresa desse CNPJ |
> | `cam-entrada`, `cam-saida` | formato antigo, sem empresa: a entrada procura a placa em **qualquer** empresa. Mantido por compatibilidade, para não gerar erros na semana de testes de homologação (a build `inf_a8` da Jetson publica `cam-entrada`) |
>
> Qualquer outro nome (`camera-saida`, `saida`, `cam-s`...) **nunca** é tratado como saída: a saída abre para qualquer placa válida, e um nome mal digitado abriria o portão. A câmera desconhecida é conferida como entrada sem empresa, e a cancela não é acionada.

## 1. Configurar

**1.1. Variáveis no `backend/.env`** (todas opcionais, menos `KAFKA_ATIVO`):

| Variável | Padrão | O que faz |
|---|---|---|
| `KAFKA_ATIVO` | `false` | `true` liga o consumidor |
| `KAFKA_BROKER` | `34.66.235.91:9093` | Endereço do broker. Na homologação é o **Kafka da nuvem** (`34.66.235.91:9093`): o I7 roda na Jetson e publica nele, e o A8, na nuvem, consome. É compartilhado por todas as squads. O Kafka local da Jetson só serve para testes (seção 1.4) |
| `KAFKA_TOPICO` | `ods.i7.plate_read` | Tópico a consumir (também é o `schema` esperado no evento) |
| `KAFKA_GROUP_ID` | `A8-acesso` | Identifica este componente. Cada consumidor usa o seu, para um não atrapalhar a leitura do outro |
| `KAFKA_DESDE_O_INICIO` | `false` | `false`: um `group.id` novo lê só as mensagens **novas**. `true`: relê o tópico inteiro (inclui eventos de teste do I7) |
| `PLACA_CONFIANCA_MINIMA` | `0.9` | Abaixo disso a leitura **não libera** (veja a regra abaixo) |
| `FUSO_HORARIO` | `America/Sao_Paulo` | Fuso usado para comparar a hora da leitura com o período dos convidados |
| `CANCELA_FECHAR_APOS_SEGUNDOS`, `CANCELA_JANELA_REPETICAO_SEGUNDOS`, `CANCELA_IDADE_MAXIMA_SEGUNDOS` | `10`, `30`, `30` | Abertura e fechamento da cancela quando a leitura é liberada. Detalhes em [`cancela.md`](cancela.md) |

```env
KAFKA_ATIVO=true
KAFKA_BROKER=34.66.235.91:9093
KAFKA_TOPICO=ods.i7.plate_read
```

**1.2. Instale a dependência nova** (o `package-lock.json` já vai atualizado, e o Docker usa `npm ci`):

```bash
cd backend
npm install
```

**1.3. Reconstrua o backend** (o código novo só entra na imagem com `--build`; depois de mudar só o `backend/.env`, basta `--force-recreate`). Com o Kafka da nuvem não há ponte:

```bash
docker compose up -d --build --force-recreate backend
```

No log (`docker logs a8-backend --tail 20`) deve aparecer:

```
[KAFKA] consumidor ativo: tópico ods.i7.plate_read em 34.66.235.91:9093 (group.id A8-acesso, só mensagens novas)
```

Para conferir o endereço que o container recebeu: `docker exec a8-backend printenv KAFKA_BROKER`. Se ainda mostrar o antigo, o container não foi recriado a partir desta pasta (ou o `backend/.env` não mudou).

**Voltando do broker da Jetson para o da nuvem:** troque o `KAFKA_BROKER` no `backend/.env`, remova a ponte (`docker rm -f a8-kafka-ponte-1`, ou o nome que o `docker ps` mostrar) e recrie o backend só com o compose principal, como acima. Daí em diante, use os comandos sem o `-f docker-compose.ponte.yml`.

**Tópico inexistente:** se o log mostrar `This server does not host this topic-partition`, o tópico `ods.i7.plate_read` ainda não existe no broker. O I7 o cria (`scripts/publicador_eventos.py --criar-topico`, no repositório do I7); depois, recrie o backend.

Para acompanhar as leituras em tempo real: `docker logs -f --tail 20 a8-backend` (Ctrl+C só fecha a visualização; o consumidor continua).

Bancos criados antes do registro de acessos precisam das migrações `migracoes/001_acesso.sql` e `migracoes/002_mosaico.sql` (seção 3) **antes** de subir o backend novo.

**1.4. Só para testes no Kafka local da Jetson: a ponte (`docker-compose.ponte.yml`).** Na homologação o A8 usa o Kafka da nuvem e nada desta seção é necessário. O broker da Jetson anuncia o endereço `localhost:9092` (configuração `advertised.listeners`). O cliente conecta no `KAFKA_BROKER`, recebe esse endereço e passa a usá-lo; dentro do container, `localhost` é o próprio backend, e o log mostra `Connection error ... broker: "localhost:9092" ... ECONNREFUSED`. Enquanto o broker não for corrigido, a ponte resolve: um container `socat` que divide a rede do backend, responde em `localhost:9092` e repassa para a Jetson.

- Suba com os dois `-f`: `docker compose -f docker-compose.yml -f docker-compose.ponte.yml up -d --build --force-recreate backend kafka-ponte`. Sem o segundo, a ponte não sobe e o erro volta.
- Não use `docker compose restart backend`: a ponte fica presa à rede antiga do container. Recrie os dois juntos (`--force-recreate backend kafka-ponte`).
- O alvo da ponte é o endereço público da Jetson (`200.17.66.56:9092`), para quem está fora do Dcomp. Dentro do Dcomp, use o privado nos dois lugares: `KAFKA_BROKER=172.18.4.56:9092` no `backend/.env` e `KAFKA_ALVO=172.18.4.56:9092` antes do comando (`KAFKA_ALVO=172.18.4.56:9092 docker compose -f ... up -d ...`).
- Usando o endereço privado, a rede do Compose não pode estar na faixa `172.18.0.0/16`, senão o container não alcança a Jetson. Acrescente `-f docker-compose.rede.yml` (veja [`docker.md`](docker.md), seção 1).
- Antes de subir, confira se a máquina alcança o broker: `nc -zv -w 5 200.17.66.56 9092` (ou o privado, dentro do Dcomp).

Quando o `advertised.listeners` da Jetson for corrigido, a ponte e o arquivo de rede deixam de ser necessários; basta o `KAFKA_BROKER`.

## 2. Regra de acesso

Para cada leitura, nesta ordem (a primeira que se aplica vale):

| # | Condição | Resultado | Motivo |
|---|---|---|---|
| 1 | `confidence` menor que `PLACA_CONFIANCA_MINIMA` | `baixa_confianca` | `confianca_abaixo_do_minimo` |
| 2 | Câmera de **saída** (`<CNPJ>/cam-saida` ou `cam-saida`): qualquer placa válida sai, sem consultar o banco | `liberado` | `saida` |
| 3 | A placa está em `Veiculo_Empresa` **da empresa da câmera** | `liberado` | `veiculo_vinculado` |
| 4 | A placa está em `Veiculo_Convidado` da empresa da câmera e a hora da leitura está entre `data_entrada` e `data_saida` (saída vazia = sem fim) | `liberado` | `convidado_no_periodo` |
| 5 | A placa consta como convidado da empresa, mas a hora da leitura está **fora** do período | `negado` | `convidado_fora_do_periodo` |
| 6 | Nenhuma das anteriores | `negado` | `nao_cadastrado` |

"Da empresa da câmera" = do CNPJ do `source_id` (filtro `f_CNPJ` em `PlacaModel.js`). Câmera sem CNPJ (formato antigo) procura em qualquer empresa.

Quando o resultado é `liberado`, o consumidor também **aciona a cancela** da câmera (hoje simulada: só aparece no log; veja [`cancela.md`](cancela.md)). O resultado aparece no log, uma linha por leitura:

```
[KAFKA] BRA2E19 (car, confiança 0.97) câmera 12345678000190/cam-entrada -> liberado (veiculo_vinculado)
[KAFKA] BRA2E19 (car, confiança 0.97) câmera 98765432000110/cam-entrada -> negado (nao_cadastrado)
[KAFKA] BRA2E19 (car, confiança 0.97) câmera 98765432000110/cam-saida -> liberado (saida)
```

**Sobre `confidence`.** O I7 envia a **menor** confiança entre os 7 caracteres da placa (0 a 1), que foi a medida que melhor separou leituras certas de erradas. Nos testes do I7 (800 imagens), com 0,9 de mínimo, cerca de 74% das leituras passam e ~1,5% das que passam estão erradas. Leituras abaixo disso ficam como `baixa_confianca` e não liberam (não há conferência manual, por decisão de escopo). No vídeo e no P4, o I7 só publica leituras com confiança de pelo menos 0,9, então elas quase não chegam. Se a confiança estiver baixa, o banco nem é consultado.

**Horários.** A hora da leitura chega em UTC (`occurred_at`). Os períodos de convidados são guardados como o app os digita (horário local, sem fuso), então a comparação converte a hora da leitura para `FUSO_HORARIO`.

## 3. Registro de acessos

Cada leitura decidida (liberada, negada ou de baixa confiança) vira uma linha na tabela `Acesso`, que alimenta as telas **Relatório** e **Estatísticas** do app (só o login da empresa e os adms as veem). Mensagens descartadas na validação não são gravadas.

| Coluna | O que guarda |
|---|---|
| `message_id` | id do evento do I7. É único: a reentrega do Kafka não duplica a linha (`INSERT IGNORE`) |
| `placa`, `classe`, `confianca` | dados da leitura |
| `f_CNPJ`, `lado`, `source_id` | empresa e lado da câmera (`lado` vazio se a câmera for desconhecida) |
| `resultado`, `motivo` | a decisão (tabela da seção 2) |
| `capturado_em` | hora da leitura (`occurred_at`), em UTC |

- **Empresa = CNPJ da câmera:** o `f_CNPJ` é sempre o do `source_id` (`<CNPJ>/cam-entrada`). Com câmera sem CNPJ (formato antigo `cam-entrada`/`cam-saida`, ou nome desconhecido), o `f_CNPJ` fica vazio: a leitura é decidida como antes e gravada (dá para auditar pelo banco), mas não aparece no relatório nem nas estatísticas de nenhuma empresa.
- **Sem FK para `Empresa`:** o CNPJ vem da câmera e pode não existir no banco; a leitura é gravada mesmo assim.
- **Falha do banco:** a gravação acontece logo depois da cancela. Se falhar, o erro é lançado e o Kafka reentrega a mensagem, como nas consultas.
- **Retenção:** 30 dias (`ACESSO_RETENCAO_DIAS`), o período mais longo da tela Estatísticas. O backend apaga as linhas mais velhas ao subir e a cada 5 minutos (`[LIMPEZA] N imagens e M acessos apagados` no log).
- **Imagens:** o I7 envia o mosaico JPEG de cada leitura publicada para `POST /api/mosaicos/<message_id>`, com `Authorization: Bearer <MOSAICO_TOKEN>` e `Content-Type: image/jpeg`. Respostas: `201` gravada; `400` id que não é UUID ou corpo vazio; `401` token errado; `413` acima de `MOSAICO_TAMANHO_MAX_KB`; `415` não é JPEG; `500` não conseguiu registrar (o arquivo não fica; o I7 pode reenviar); `503` recebimento desligado (`MOSAICO_TOKEN` vazio). Cada imagem vira o arquivo `<message_id>.jpg` mais uma linha na tabela `Mosaico`, e pode chegar antes ou depois da mensagem do Kafka.
- **O Relatório lista só leituras com imagem:** a imagem e a leitura saem da lista juntas, então o app nunca mostra uma leitura sem foto. Os totais ficam na tela **Estatísticas** (`GET /api/acessos/estatisticas?periodo=hoje|7d|30d`), que conta todas as leituras da empresa, com ou sem imagem, e traz a série do gráfico por hora (hoje) ou por dia (7 e 30 dias) no fuso `FUSO_HORARIO`.
- **Dono do veículo:** junto da placa, o Relatório mostra o dono do veículo no condomínio (`Veiculo_Empresa`), ou quem cadastrou o convidado (`Veiculo_Convidado`), conforme os cadastros atuais e não os do momento da leitura; sem cadastro, "Sem cadastro".
- **Quanto tempo as imagens ficam:** 7 dias (`MOSAICO_RETENCAO_DIAS`), com limite de 2 GB para todas juntas (`MOSAICOS_LIMITE_MB`): passando disso, a limpeza apaga as mais antigas até ficar abaixo de 90% do limite (`[LIMPEZA] limite de MOSAICOS_LIMITE_MB (...) atingido: K imagens mais antigas apagadas` no log). Também saem as imagens de leituras sem CNPJ, as que ficaram 24 horas sem a mensagem do Kafka e, uma vez por hora, os arquivos da pasta que não estão na tabela (sobras de gravações interrompidas).
- **Link da imagem:** o app abre a imagem por um link assinado que vale 60 minutos. Se a imagem não carregar (link vencido com a tela aberta), o app pede um link novo uma vez (`GET /api/acessos/<message_id>/imagem`); se ainda assim não carregar, mostra "imagem indisponível". Variáveis e volume em [`docker.md`](docker.md).
- **Bancos que já existem:** aplique `migracoes/001_acesso.sql` e `migracoes/002_mosaico.sql`, nessa ordem, antes de subir o backend novo. Sem a tabela `Acesso`, a gravação falha e o consumidor fica tentando a mesma mensagem; sem a `Mosaico`, o recebimento de imagens responde `500` e o relatório fica vazio.

## 4. Como o consumidor se comporta

- **Valida antes de usar** (guia do Kafka, seção 4.3): campos obrigatórios do envelope, `schema` e versão (`1.x`), estrutura do payload e formato da placa (Mercosul `AAA9A99` ou antiga `AAA9999`). Mensagem inválida é **descartada** e o motivo vai para o log (`[KAFKA] mensagem descartada: ...`).
- **Duplicatas não fazem mal:** receber o mesmo evento duas vezes repete a linha do log, mas não duplica o registro em `Acesso` (`INSERT IGNORE` pelo `message_id`; guia, seção 4.4).
- **Não perde leitura:** se o banco falhar, o erro não é engolido; o Kafka não confirma a mensagem e ela é lida de novo depois.
- **Cuidado com o broker compartilhado** (guia, seção 4.5): se a conexão cair, as novas tentativas esperam cada vez mais (de 0,5 s até 60 s), e não há polling em laço apertado. Se o broker estiver fora do ar quando o backend sobe, ele tenta de novo a cada 60 s até conectar. Ao receber `SIGTERM` (`docker stop`), o consumidor sai do grupo e encerra.
- **Ordem:** uma mensagem por vez, na ordem em que chegaram.

## 5. Testar

**Sem Kafka e sem banco** (testes automáticos, com eventos reais gerados pelo publicador do I7):

```bash
cd backend
npm test
```

**Com o I7 de verdade:** com o consumidor ligado, cadastre um veículo na empresa com a placa que será lida e peça à equipe do I7 para publicar uma leitura (`PUBLICACAO_MODO=kafka`, poucas imagens), com `SOURCE_ID=<CNPJ da empresa>/cam-entrada` (ou `/cam-saida`) no `.env` do I7. Confira a linha `[KAFKA] ... -> liberado` em `docker logs a8-backend --tail 20`.

Evite deixar um consumidor de teste rodando em segundo plano: o broker é compartilhado por todas as squads. Também não deixe dois backends (por exemplo, nuvem e laboratório) ligados com o mesmo `KAFKA_GROUP_ID`: eles dividem as mensagens entre si. Para testar no seu computador com o da nuvem ligado, use outro grupo no `backend/.env` local (ex.: `KAFKA_GROUP_ID=A8-acesso-local`).

## 6. Limitações e próximos passos

- **Câmeras no formato antigo** (`cam-entrada` sem CNPJ) continuam procurando em qualquer empresa (mas as leituras delas ficam fora do relatório e das estatísticas, seção 3), por compatibilidade, para não gerar erros na semana de testes de homologação (a build `inf_a8` da Jetson publica `cam-entrada`). Quando todas as câmeras usarem `<CNPJ>/cam-...`, o formato antigo pode ser retirado (`backend/src/cancela/camera.js`).
- **Ponte para o broker da Jetson** (seção 1.4): só para testes no Kafka local da Jetson, enquanto ela anunciar `localhost:9092`. Com o Kafka da nuvem não é usada.
- **A cancela é simulada** (só escreve no log), por decisão de escopo da equipe (ver [`cancela.md`](cancela.md) e o `MUDANCAS_VER5.md` do repositório do I7). O histórico de leituras é curto de propósito: 30 dias de acessos e 7 dias de imagens, com limite de 2 GB (seção 3).
- O tópico `ods.i7.plate_read` segue o padrão das outras squads (`ods.<componente>.<evento>`); o guia do Kafka sugere `ods.veiculo.placa_lida` para o I7. Se a TRA-1 decidir mudar, basta trocar `KAFKA_TOPICO`.