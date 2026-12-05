// Recebe o valor de uma mensagem do tópico ods.i7.plate_read, valida e confere a placa no banco.
// Não conhece o Kafka (recebe só os bytes), então é testável sem broker.
// O resultado vai para o log e, se `registro` vier (o consumidor passa o AcessoModel), cada decisão
// é gravada na tabela Acesso, uma linha por message_id: receber o mesmo evento duas vezes não
// duplica o registro (INSERT IGNORE; guia do Kafka, seção 4.4).

const { validarLeituraPlaca } = require("./validarLeituraPlaca");
const { interpretarSourceId } = require("../cancela/camera");

// Resultados possíveis
const RESULTADO = {
  LIBERADO: "liberado",
  NEGADO: "negado",
  BAIXA_CONFIANCA: "baixa_confianca",
};

// 'YYYY-MM-DD HH:mm:ss' no fuso do condomínio/empresa. É o formato de Veiculo_Convidado,
// que guarda o horário local digitado no app (sem fuso).
function paraHorarioLocal(isoUtc, fuso) {
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: fuso,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).format(new Date(isoUtc));
}

/**
 * Regra de acesso. A câmera (source_id) diz se é entrada ou saída e de qual empresa (CNPJ):
 * "<CNPJ>/cam-entrada", "<CNPJ>/cam-saida" ou, no formato antigo, "cam-entrada"/"cam-saida" (ver
 * ../cancela/camera.js). Ordem:
 *   1. confiança abaixo do mínimo            -> baixa_confianca (não libera sozinho)
 *   2. câmera de SAÍDA                       -> liberado (saida): qualquer placa válida sai, sem consultar o banco
 *   3. placa vinculada à empresa             -> liberado
 *   4. convidado da empresa, no período      -> liberado
 *   5. convidado da empresa, fora do período -> negado (convidado_fora_do_periodo)
 *   6. caso contrário                        -> negado (nao_cadastrado)
 * "Da empresa" = do CNPJ da câmera. Sem CNPJ (formato antigo, câmera desconhecida ou sem
 * source_id), as consultas valem para QUALQUER empresa, como antes (compatibilidade).
 *
 * Além de { resultado, motivo }, devolve `cnpjDaPlaca` quando uma consulta achou a placa: o CNPJ
 * que o PlacaModel devolve (ou null, se o modelo devolver só true/false). Serve para o registro
 * do acesso saber a empresa quando a câmera não traz CNPJ; não muda a decisão.
 */
async function decidir(leitura, modelo, config) {
  if (leitura.confianca < config.confiancaMinima) {
    return { resultado: RESULTADO.BAIXA_CONFIANCA, motivo: "confianca_abaixo_do_minimo" };
  }
  const camera = interpretarSourceId(leitura.sourceId);
  if (camera && camera.tipo === "saida") {
    return { resultado: RESULTADO.LIBERADO, motivo: "saida" };
  }
  const cnpj = camera ? camera.cnpj : null;
  const vinculada = await modelo.placaVinculadaAEmpresa(leitura.placa, cnpj);
  if (vinculada) {
    return { resultado: RESULTADO.LIBERADO, motivo: "veiculo_vinculado", cnpjDaPlaca: cnpjAchado(vinculada) };
  }
  const local = paraHorarioLocal(leitura.capturadoEm, config.fusoHorario);
  const noPeriodo = await modelo.convidadoNoPeriodo(leitura.placa, local, cnpj);
  if (noPeriodo) {
    return { resultado: RESULTADO.LIBERADO, motivo: "convidado_no_periodo", cnpjDaPlaca: cnpjAchado(noPeriodo) };
  }
  const convidado = await modelo.convidadoCadastrado(leitura.placa, cnpj);
  if (convidado) {
    return { resultado: RESULTADO.NEGADO, motivo: "convidado_fora_do_periodo", cnpjDaPlaca: cnpjAchado(convidado) };
  }
  return { resultado: RESULTADO.NEGADO, motivo: "nao_cadastrado" };
}

// O PlacaModel devolve o CNPJ onde achou a placa; modelos que devolvem true/false não dizem qual.
function cnpjAchado(achado) {
  return typeof achado === "string" ? achado : null;
}

// Linha da tabela Acesso para a leitura decidida.
function dadosDoAcesso(leitura, decisao, cnpjDaPlaca) {
  const camera = interpretarSourceId(leitura.sourceId);
  return {
    messageId: leitura.messageId,
    placa: leitura.placa,
    // empresa do acesso: a da câmera; sem CNPJ na câmera (formato antigo), a empresa onde a placa
    // foi achada; se nenhuma, null (a linha fica gravada, mas nenhuma empresa a vê no relatório)
    cnpj: (camera && camera.cnpj) || cnpjDaPlaca || null,
    lado: camera ? camera.tipo : null, // null: câmera desconhecida
    sourceId: leitura.sourceId,
    resultado: decisao.resultado,
    motivo: decisao.motivo,
    confianca: leitura.confianca,
    classe: leitura.classeVeiculo,
    capturadoEm: leitura.capturadoEm, // ISO em UTC
  };
}

/**
 * @param valor   bytes (Buffer) ou texto da mensagem
 * @param deps    { modelo, config: { topico, confiancaMinima, fusoHorario }, acionador?, registro?, log }
 *                `acionador` (opcional): se vier, a leitura LIBERADA aciona a cancela.
 *                `registro` (opcional): se vier, cada leitura decidida é gravada com registro.registrar().
 * @returns { estado: "processada" | "descartada", ... }
 * Mensagem inválida NÃO lança erro (é descartada e registrada no log).
 * Falha de banco LANÇA o erro: o Kafka não confirma a mensagem e ela é lida de novo.
 */
async function processarMensagem(valor, { modelo, config, acionador = null, registro = null, log = console }) {
  if (valor === null || valor === undefined) {
    log.warn("[KAFKA] mensagem descartada: sem conteúdo");
    return { estado: "descartada", motivo: "sem conteúdo" };
  }

  let evento;
  try {
    evento = JSON.parse(Buffer.isBuffer(valor) ? valor.toString("utf8") : String(valor));
  } catch {
    log.warn("[KAFKA] mensagem descartada: JSON inválido");
    return { estado: "descartada", motivo: "JSON inválido" };
  }

  const validacao = validarLeituraPlaca(evento, config.topico);
  if (!validacao.valido) {
    log.warn(`[KAFKA] mensagem descartada: ${validacao.motivo}`);
    return { estado: "descartada", motivo: validacao.motivo };
  }

  const leitura = validacao.leitura;
  const { cnpjDaPlaca = null, ...decisao } = await decidir(leitura, modelo, config);

  log.log(
    `[KAFKA] ${leitura.placa} (${leitura.classeVeiculo}, confiança ${leitura.confianca}) ` +
      `${leitura.sourceId ? `câmera ${leitura.sourceId} ` : ""}-> ${decisao.resultado} (${decisao.motivo})`
  );

  // Só leitura liberada aciona a cancela. O acionador nunca lança erro.
  const cancela = decisao.resultado === RESULTADO.LIBERADO && acionador ? await acionador.acionar(leitura) : null;

  // Grava a decisão para o relatório do app. Vem depois da cancela para não atrasá-la e para a
  // saída (que não consulta o banco) continuar abrindo com o banco fora do ar. Falha do banco
  // LANÇA o erro: o Kafka reentrega a mensagem e o INSERT IGNORE pelo message_id evita duplicata.
  if (registro) {
    await registro.registrar(dadosDoAcesso(leitura, decisao, cnpjDaPlaca));
  }

  return { estado: "processada", leitura, ...decisao, cancela };
}

module.exports = { processarMensagem, decidir, paraHorarioLocal, RESULTADO };
