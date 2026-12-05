// Configuração do relatório de acessos e das imagens (mosaicos) que o I7 envia por HTTP.
// Lida a cada uso, como o JWT_SECRET no middleware de autenticação.
const path = require("node:path");

// Pasta padrão das imagens: <backend>/mosaicos. No Docker é /app/mosaicos, onde o volume é montado.
const PASTA_PADRAO = path.resolve(__dirname, "..", "..", "mosaicos");

// inteiro > 0 vindo do ambiente; valor ausente ou inválido volta ao padrão
function inteiroPositivo(valor, padrao) {
  if (valor === undefined || valor === null || String(valor).trim() === "") return padrao;
  const n = Number(valor);
  return Number.isInteger(n) && n > 0 ? n : padrao;
}

function lerConfigAcessos(env = process.env) {
  return {
    // vazio: o recebimento de imagens fica desligado (POST /api/mosaicos responde 503)
    mosaicoToken: String(env.MOSAICO_TOKEN ?? "").trim(),
    mosaicosDir: String(env.MOSAICOS_DIR ?? "").trim() || PASTA_PADRAO,
    mosaicoRetencaoMin: inteiroPositivo(env.MOSAICO_RETENCAO_MIN, 60),
    mosaicoTamanhoMaxKb: inteiroPositivo(env.MOSAICO_TAMANHO_MAX_KB, 2048),
    acessoRetencaoDias: inteiroPositivo(env.ACESSO_RETENCAO_DIAS, 7),
  };
}

module.exports = { lerConfigAcessos, PASTA_PADRAO };
