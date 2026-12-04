// Limpeza periódica do relatório de acessos:
//   - imagens (mosaicos) em MOSAICOS_DIR com mais de MOSAICO_RETENCAO_MIN minutos (padrão 60),
//     inclusive .tmp de gravações interrompidas e imagens que nunca ganharam um Acesso;
//   - linhas de Acesso capturadas há mais de ACESSO_RETENCAO_DIAS dias (padrão 7).
// Roda ao subir o backend e a cada 5 minutos. Nunca lança erro: uma falha (ex.: banco fora do ar)
// vai para o log e a próxima rodada tenta de novo.

const fsPadrao = require("node:fs/promises");
const path = require("node:path");

const { lerConfigAcessos } = require("../config/acessos");

const INTERVALO_MS = 5 * 60 * 1000;
const EXTENSOES_APAGAVEIS = [".jpg", ".tmp"];

// Apaga da pasta os .jpg/.tmp com mtime mais velho que a retenção. Devolve quantos apagou.
async function apagarImagensAntigas({ pasta, retencaoMin, agoraMs, fs, log }) {
  let nomes;
  try {
    nomes = await fs.readdir(pasta);
  } catch (erro) {
    if (erro.code === "ENOENT") return 0; // nenhuma imagem recebida ainda
    throw erro;
  }

  const limite = agoraMs - retencaoMin * 60 * 1000;
  let apagadas = 0;
  for (const nome of nomes) {
    if (!EXTENSOES_APAGAVEIS.includes(path.extname(nome).toLowerCase())) continue;
    const caminho = path.join(pasta, nome);
    try {
      const info = await fs.stat(caminho);
      if (!info.isFile() || info.mtimeMs >= limite) continue;
      await fs.unlink(caminho);
      apagadas += 1;
    } catch (erro) {
      // ENOENT: sumiu no meio do caminho (renomeado ou apagado); não é erro
      if (erro.code !== "ENOENT") log.error(`[LIMPEZA] não foi possível apagar ${nome}: ${erro.message}`);
    }
  }
  return apagadas;
}

/**
 * Monta a limpeza. Dependências injetáveis (testes):
 *   { config, fs, modelo (apagarAnterioresA), agora: () => ms, log }
 * Devolve { executar } -> Promise<{ imagens, acessos }>.
 */
function criarLimpeza(deps = {}) {
  const config = deps.config || lerConfigAcessos();
  const fs = deps.fs || fsPadrao;
  const modelo = deps.modelo || require("../models/AcessoModel");
  const agora = deps.agora || (() => Date.now());
  const log = deps.log || console;

  async function executar() {
    const agoraMs = agora();
    let imagens = 0;
    let acessos = 0;

    try {
      imagens = await apagarImagensAntigas({
        pasta: config.mosaicosDir,
        retencaoMin: config.mosaicoRetencaoMin,
        agoraMs,
        fs,
        log,
      });
    } catch (erro) {
      log.error(`[LIMPEZA] erro ao apagar imagens em ${config.mosaicosDir}: ${erro.message}`);
    }

    try {
      const limite = new Date(agoraMs - config.acessoRetencaoDias * 24 * 60 * 60 * 1000);
      acessos = await modelo.apagarAnterioresA(limite);
    } catch (erro) {
      const dica = erro.code === "ER_NO_SUCH_TABLE" ? " (aplique migracoes/001_acesso.sql)" : "";
      log.error(`[LIMPEZA] erro ao apagar acessos antigos: ${erro.message}${dica}`);
    }

    if (imagens + acessos > 0) log.log(`[LIMPEZA] ${imagens} imagens e ${acessos} acessos apagados`);
    return { imagens, acessos };
  }

  return { executar };
}

/**
 * Roda a limpeza agora e a cada `intervaloMs` (padrão: 5 min). O timer não segura o processo
 * aberto (unref). Devolve { parar } (chamado no SIGTERM, junto com o consumidor do Kafka).
 */
function iniciarLimpeza(deps = {}) {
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

module.exports = { criarLimpeza, iniciarLimpeza, apagarImagensAntigas, INTERVALO_MS };
