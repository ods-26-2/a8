// Limpeza periódica do relatório de acessos. Roda ao subir o backend e a cada 5 minutos. Nunca
// lança erro: uma falha (ex.: banco fora do ar) vai para o log e a próxima rodada tenta de novo.
//
// Imagens (mosaicos): cada uma é uma linha da tabela Mosaico mais o arquivo <message_id>.jpg em
// MOSAICOS_DIR. Para cada imagem apagada sai PRIMEIRO a linha (a leitura some do relatório na
// hora) e DEPOIS o arquivo; se o arquivo não sair, a varredura (regra e) o pega depois. Regras,
// nesta ordem:
//   a. recebidas há mais de MOSAICO_RETENCAO_DIAS dias (padrão 7);
//   b. de leituras gravadas sem CNPJ (Acesso.f_CNPJ NULL): nunca aparecem no relatório;
//   c. sem Acesso e recebidas há mais de 24 horas: a mensagem do Kafka nunca chegou;
//   d. limite de espaço: se a soma passar de MOSAICOS_LIMITE_MB (padrão 2048), as mais antigas,
//      até ficar abaixo de 90% do limite;
//   e. varredura da pasta: arquivos .jpg/.tmp que não estão na tabela, com mais de 1 hora (sobras
//      de .tmp, gravações interrompidas, imagens de antes da tabela Mosaico). Roda ao subir e
//      depois no máximo uma vez por hora.
// Acessos:
//   f. linhas de Acesso capturadas há mais de ACESSO_RETENCAO_DIAS dias (padrão 30).

const fsPadrao = require("node:fs/promises");
const path = require("node:path");

const { lerConfigAcessos, avisosDeVariaveisAntigas } = require("../config/acessos");
const { caminhoDoMosaico } = require("../controllers/MosaicoController");

const INTERVALO_MS = 5 * 60 * 1000;
const UMA_HORA_MS = 60 * 60 * 1000;
const UM_DIA_MS = 24 * UMA_HORA_MS;
const SEM_ACESSO_MS = UM_DIA_MS; // regra c
const IDADE_MINIMA_NA_VARREDURA_MS = UMA_HORA_MS; // regra e: mtime mínimo para apagar
const INTERVALO_DA_VARREDURA_MS = UMA_HORA_MS; // regra e: no máximo uma vez por hora
const ALVO_DO_LIMITE = 0.9; // regra d: apaga até ficar abaixo de 90% do limite
const LOTE_DO_LIMITE = 200;
const EXTENSOES_APAGAVEIS = [".jpg", ".tmp"];

// "Tabela não existe": a dica aponta a migração que cria a tabela (Mosaico na 002, Acesso na 001).
function dicaDeMigracao(erro) {
  if (erro.code !== "ER_NO_SUCH_TABLE") return "";
  return /mosaico/i.test(erro.message) ? " (aplique migracoes/002_mosaico.sql)" : " (aplique migracoes/001_acesso.sql)";
}

/**
 * Monta a limpeza. Dependências injetáveis (testes):
 *   { config, fs, modelo (AcessoModel: apagarAnterioresA), mosaicos (MosaicoModel), agora: () => ms, log }
 * Devolve { executar } -> Promise<{ imagens, acessos }>.
 */
function criarLimpeza(deps = {}) {
  const config = deps.config || lerConfigAcessos();
  const fs = deps.fs || fsPadrao;
  const modelo = deps.modelo || require("../models/AcessoModel");
  const mosaicos = deps.mosaicos || require("../models/MosaicoModel");
  const agora = deps.agora || (() => Date.now());
  const log = deps.log || console;

  let ultimaVarredura = null; // ms da última varredura da pasta (regra e)

  // Apaga uma imagem: a linha primeiro, depois o arquivo. Devolve true se havia linha.
  async function apagarImagem(id) {
    const tinhaLinha = await mosaicos.apagar(id);
    try {
      await fs.unlink(caminhoDoMosaico(config.mosaicosDir, id));
    } catch (erro) {
      // ENOENT: o arquivo já não existia. Outro erro: a varredura (regra e) tenta de novo depois.
      if (erro.code !== "ENOENT") log.error(`[LIMPEZA] não foi possível apagar ${id}.jpg: ${erro.message}`);
    }
    return tinhaLinha;
  }

  async function apagarTodas(ids, contagem) {
    for (const id of ids) {
      if (await apagarImagem(id)) contagem.imagens += 1;
    }
  }

  // d. Limite de espaço: das mais antigas para as mais novas, até a soma ficar abaixo do alvo.
  async function aplicarLimite(contagem) {
    const limiteBytes = config.mosaicosLimiteMb * 1024 * 1024;
    let soma = await mosaicos.totalDeBytes();
    if (soma <= limiteBytes) return;

    const alvo = limiteBytes * ALVO_DO_LIMITE;
    while (soma >= alvo) {
      const lote = await mosaicos.maisAntigas(LOTE_DO_LIMITE);
      if (lote.length === 0) break;
      for (const { messageId, bytes } of lote) {
        if (await apagarImagem(messageId)) {
          contagem.imagens += 1;
          contagem.peloLimite += 1;
        }
        soma -= bytes; // sempre diminui: o laço termina mesmo se a linha já tiver saído
        if (soma < alvo) break;
      }
    }
  }

  // Regras a, b, c e d (guiadas pela tabela Mosaico).
  async function apagarImagensDoBanco(agoraMs, contagem) {
    await apagarTodas(await mosaicos.recebidasAntesDe(new Date(agoraMs - config.mosaicoRetencaoDias * UM_DIA_MS)), contagem);
    await apagarTodas(await mosaicos.deAcessosSemEmpresa(), contagem);
    await apagarTodas(await mosaicos.semAcessoRecebidasAntesDe(new Date(agoraMs - SEM_ACESSO_MS)), contagem);
    await aplicarLimite(contagem);
  }

  // e. Varredura da pasta: .jpg/.tmp que não estão na tabela, com mtime de mais de 1 hora.
  async function varrerPasta(agoraMs, contagem) {
    let nomes;
    try {
      nomes = await fs.readdir(config.mosaicosDir);
    } catch (erro) {
      if (erro.code === "ENOENT") return; // nenhuma imagem recebida ainda
      throw erro;
    }

    const candidatos = nomes.filter((nome) => EXTENSOES_APAGAVEIS.includes(path.extname(nome).toLowerCase()));
    if (candidatos.length === 0) return;

    // lida DEPOIS da pasta: um arquivo novo cuja linha entre agora ainda é recente (mtime) e fica
    const guardadas = new Set(await mosaicos.listarIds());
    const limite = agoraMs - IDADE_MINIMA_NA_VARREDURA_MS;
    for (const nome of candidatos) {
      const extensao = path.extname(nome).toLowerCase();
      if (extensao === ".jpg" && guardadas.has(nome.slice(0, -extensao.length))) continue;
      const caminho = path.join(config.mosaicosDir, nome);
      try {
        const info = await fs.stat(caminho);
        if (!info.isFile() || info.mtimeMs >= limite) continue;
        await fs.unlink(caminho);
        contagem.imagens += 1;
      } catch (erro) {
        // ENOENT: sumiu no meio do caminho (renomeado ou apagado); não é erro
        if (erro.code !== "ENOENT") log.error(`[LIMPEZA] não foi possível apagar ${nome}: ${erro.message}`);
      }
    }
  }

  async function executar() {
    const agoraMs = agora();
    const contagem = { imagens: 0, peloLimite: 0 };
    let acessos = 0;

    try {
      await apagarImagensDoBanco(agoraMs, contagem);
    } catch (erro) {
      log.error(`[LIMPEZA] erro ao apagar imagens: ${erro.message}${dicaDeMigracao(erro)}`);
    }

    if (ultimaVarredura === null || agoraMs - ultimaVarredura >= INTERVALO_DA_VARREDURA_MS) {
      ultimaVarredura = agoraMs;
      try {
        await varrerPasta(agoraMs, contagem);
      } catch (erro) {
        log.error(`[LIMPEZA] erro ao varrer ${config.mosaicosDir}: ${erro.message}${dicaDeMigracao(erro)}`);
      }
    }

    try {
      const limite = new Date(agoraMs - config.acessoRetencaoDias * UM_DIA_MS);
      acessos = await modelo.apagarAnterioresA(limite);
    } catch (erro) {
      log.error(`[LIMPEZA] erro ao apagar acessos antigos: ${erro.message}${dicaDeMigracao(erro)}`);
    }

    if (contagem.peloLimite > 0) {
      log.log(
        `[LIMPEZA] limite de MOSAICOS_LIMITE_MB (${config.mosaicosLimiteMb} MB) atingido: ` +
          `${contagem.peloLimite} imagens mais antigas apagadas`
      );
    }
    if (contagem.imagens + acessos > 0) log.log(`[LIMPEZA] ${contagem.imagens} imagens e ${acessos} acessos apagados`);
    return { imagens: contagem.imagens, acessos };
  }

  return { executar };
}

/**
 * Roda a limpeza agora e a cada `intervaloMs` (padrão: 5 min). O timer não segura o processo
 * aberto (unref). Devolve { parar } (chamado no SIGTERM, junto com o consumidor do Kafka).
 * Ao subir, avisa no log (uma vez) das variáveis de ambiente que não são mais usadas.
 */
function iniciarLimpeza(deps = {}) {
  const log = deps.log || console;
  for (const aviso of avisosDeVariaveisAntigas(deps.env || process.env)) log.warn(`[LIMPEZA] ${aviso}`);

  const { executar } = criarLimpeza(deps);
  const intervaloMs = deps.intervaloMs ?? INTERVALO_MS;
  let emAndamento = null;

  // uma rodada por vez: se a anterior ainda não acabou, esta é pulada
  const rodada = () => {
    if (!emAndamento) emAndamento = executar().finally(() => (emAndamento = null));
    return emAndamento;
  };

  rodada();
  const timer = setInterval(rodada, intervaloMs);
  timer.unref();

  return {
    async parar() {
      clearInterval(timer);
      if (emAndamento) await emAndamento;
    },
  };
}

module.exports = { criarLimpeza, iniciarLimpeza, INTERVALO_MS };
