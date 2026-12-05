-- Migração 001: tabela Acesso (registro de cada decisão de acesso do consumidor do I7).
-- Para bancos que já existem. Em banco novo, o database.sql já cria a tabela; rodar esta
-- migração por cima não faz mal (CREATE TABLE IF NOT EXISTS).
--
--   Bash / CMD:  docker exec -i a8-mysql mysql -uroot -proot < migracoes/001_acesso.sql
--   PowerShell:  Get-Content migracoes/001_acesso.sql | docker exec -i a8-mysql mysql -uroot -proot

USE a8;

-- Uma linha por leitura de placa decidida (liberado, negado ou baixa confiança), identificada
-- pelo message_id do evento do I7: o Kafka pode entregar o mesmo evento mais de uma vez, e o
-- INSERT IGNORE pelo message_id evita a linha duplicada. Retenção: 7 dias (ACESSO_RETENCAO_DIAS),
-- apagados pela limpeza do backend (src/acessos/limpeza.js).
--
-- Sem FK para Empresa, de propósito: o CNPJ vem do source_id da câmera ("<CNPJ>/cam-entrada"),
-- configurado na Jetson, e pode não existir no banco (câmera mal configurada, empresa ainda não
-- cadastrada ou apagada). A leitura precisa ser registrada mesmo assim; com FK o INSERT falharia,
-- o consumidor lançaria o erro e o Kafka reentregaria a mesma mensagem sem fim.
CREATE TABLE IF NOT EXISTS Acesso (
  id BIGINT NOT NULL AUTO_INCREMENT,
  message_id CHAR(36) NOT NULL,
  placa VARCHAR(7) NOT NULL,
  f_CNPJ VARCHAR(14) NULL,
  lado VARCHAR(7) NULL,                -- 'entrada' | 'saida' (NULL: câmera desconhecida)
  source_id VARCHAR(100) NULL,
  resultado VARCHAR(20) NOT NULL,      -- 'liberado' | 'negado' | 'baixa_confianca'
  motivo VARCHAR(40) NOT NULL,
  confianca DECIMAL(5,4) NULL,
  classe VARCHAR(20) NULL,             -- 'car' | 'motorcycle'
  capturado_em DATETIME NOT NULL,      -- UTC (occurred_at do evento)
  registrado_em DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT Pk_Acesso
    PRIMARY KEY (id),
  CONSTRAINT Uq_Acesso_message_id
    UNIQUE (message_id),
  INDEX Ix_Acesso_empresa_data (f_CNPJ, capturado_em),
  INDEX Ix_Acesso_data (capturado_em)
);
