-- Migração 002: tabela Mosaico (imagens das leituras guardadas pelo backend).
-- Para bancos que já existem. Em banco novo, o database.sql já cria a tabela; rodar esta
-- migração por cima não faz mal (CREATE TABLE IF NOT EXISTS). Precisa da 001 (tabela Acesso).
--
--   Bash / CMD:  docker exec -i a8-mysql mysql -uroot -proot < migracoes/002_mosaico.sql
--   PowerShell:  Get-Content migracoes/002_mosaico.sql | docker exec -i a8-mysql mysql -uroot -proot

USE a8;

-- Uma linha por imagem (mosaico JPEG) que o I7 enviou e que está guardada em MOSAICOS_DIR como
-- <message_id>.jpg. O relatório do app lista só as leituras que têm linha aqui, e a limpeza do
-- backend (src/acessos/limpeza.js) apaga a linha e o arquivo juntos: depois de 7 dias
-- (MOSAICO_RETENCAO_DIAS), quando a pasta passa de MOSAICOS_LIMITE_MB (as mais antigas primeiro)
-- ou quando a leitura nunca vai aparecer no relatório.
--
-- Sem FK para Acesso, de propósito: a imagem chega por HTTP e a leitura pelo Kafka, cada uma no
-- seu tempo, e a imagem pode chegar ANTES da mensagem do Kafka. Com FK o INSERT falharia e a
-- imagem seria perdida. Imagem que nunca ganhar um Acesso sai na limpeza depois de 24 horas.
CREATE TABLE IF NOT EXISTS Mosaico (
  message_id CHAR(36) NOT NULL,        -- mesmo id do Acesso (e do evento do I7), em minúsculas
  bytes INT UNSIGNED NOT NULL,         -- tamanho do arquivo, para o limite de espaço
  recebido_em DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, -- UTC (o backend grava o valor)

  CONSTRAINT Pk_Mosaico
    PRIMARY KEY (message_id),
  INDEX Ix_Mosaico_recebido (recebido_em)
);
