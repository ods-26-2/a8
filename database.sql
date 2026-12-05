Create database if not exists a8;
USE a8;

create table Empresa(
	CNPJ VARCHAR(14) NOT NULL,
    Nome VARCHAR(255),
    email VARCHAR(255),
    senha VARCHAR(255),
    Tipo VARCHAR(15),
    User_cadastra boolean,
    
    constraint PkEmpresa
		primary key (CNPJ)
);

ALTER TABLE Empresa ADD CONSTRAINT uq_empresa_email UNIQUE (email);

create table Usuario(
	email VARCHAR(255),
    Nome VARCHAR(255),
    senha VARCHAR(255),
    CPF VARCHAR(11) unique,

	constraint PkUsuario
		primary key(email)
);

create table Empresa_Usuario(
	f_CNPJ VARCHAR(14) NOT NULL,
    f_email VARCHAR(255),
	
    constraint PkEmpresa_usuario
		primary key(f_email, f_CNPJ),
	constraint Fk_Empresa
		foreign key(f_CNPJ) references Empresa(CNPJ)
			on delete cascade on update cascade,
	constraint Fk_Usuario
		foreign key(f_email) references Usuario(email)
			on delete cascade on update cascade
);

create table Empresa_Adm(
	f_CNPJ VARCHAR(14) NOT NULL,
    f_email VARCHAR(255),
	
    constraint PkEmpresa_Adm
		primary key(f_email, f_CNPJ),
	constraint Fk_EmpresaAdm
		foreign key(f_CNPJ) references Empresa(CNPJ)
			on delete cascade on update cascade,
	constraint Fk_UsuarioAdm
		foreign key(f_email) references Usuario(email)
			on delete cascade on update cascade
);

create table Veiculo(
	placa VARCHAR(7),
    fkemail VARCHAR(255),
    modelo VARCHAR(60),
    cor VARCHAR(20),

    constraint Pk_Veiculo
		primary key(placa, fkemail),
	constraint fk_usuarioVeiculo
		foreign key(fkemail) references Usuario(email)
			on delete cascade on update cascade
);

CREATE TABLE IF NOT EXISTS Veiculo_Empresa (
  placa VARCHAR(7) NOT NULL,
  fkemail VARCHAR(255) NOT NULL,
  f_CNPJ VARCHAR(14) NOT NULL,

  CONSTRAINT Pk_VeiculoEmpresa
    PRIMARY KEY (placa, fkemail, f_CNPJ),
  CONSTRAINT Fk_VeiculoEmpresa_Veiculo
    FOREIGN KEY (placa, fkemail) REFERENCES Veiculo(placa, fkemail)
      ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT Fk_VeiculoEmpresa_Empresa
    FOREIGN KEY (f_CNPJ) REFERENCES Empresa(CNPJ)
      ON DELETE CASCADE ON UPDATE CASCADE
);

create table Veiculo_Convidado(
	placa VARCHAR(7),
    f_CNPJ VARCHAR(14) NOT NULL,
    fkemail VARCHAR(255),
    data_entrada datetime,
    data_saida datetime,
	
    constraint Pk_Convidado
		primary key(placa, f_CNPJ, fkemail),
	constraint fk_usuarioConvidado
		foreign key(fkemail) references Usuario(email)
			on delete cascade on update cascade,
	constraint Fk_EmpresaConvidado
		foreign key(f_CNPJ) references Empresa(CNPJ)
			on delete cascade on update cascade
);

-- Registro de cada decisão de acesso do consumidor do I7 (uma linha por message_id; o INSERT
-- IGNORE evita duplicata quando o Kafka reentrega). Retenção: 30 dias (ACESSO_RETENCAO_DIAS).
-- Sem FK para Empresa, de propósito: o CNPJ vem do source_id da câmera e pode não existir no
-- banco. A leitura precisa ser registrada mesmo assim; com FK o INSERT falharia e o Kafka
-- reentregaria a mesma mensagem sem fim. Bancos que já existem: migracoes/001_acesso.sql.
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

-- Imagens (mosaicos JPEG) que o I7 enviou e que estão guardadas em MOSAICOS_DIR como
-- <message_id>.jpg, uma linha por arquivo. O relatório lista só as leituras que têm linha aqui, e
-- a limpeza apaga a linha e o arquivo juntos (7 dias, MOSAICO_RETENCAO_DIAS; limite de espaço,
-- MOSAICOS_LIMITE_MB). Sem FK para Acesso, de propósito: a imagem chega por HTTP e pode chegar
-- ANTES da mensagem do Kafka; com FK o INSERT falharia e a imagem seria perdida. Imagem que nunca
-- ganhar um Acesso sai na limpeza depois de 24 horas. Bancos que já existem: migracoes/002_mosaico.sql.
CREATE TABLE IF NOT EXISTS Mosaico (
  message_id CHAR(36) NOT NULL,        -- mesmo id do Acesso (e do evento do I7), em minúsculas
  bytes INT UNSIGNED NOT NULL,         -- tamanho do arquivo, para o limite de espaço
  recebido_em DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, -- UTC (o backend grava o valor)

  CONSTRAINT Pk_Mosaico
    PRIMARY KEY (message_id),
  INDEX Ix_Mosaico_recebido (recebido_em)
);
