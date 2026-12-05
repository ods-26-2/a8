// Configuração do relatório de acessos e das imagens (mosaicos) que o I7 envia por HTTP.
// Lida a cada uso, como o JWT_SECRET no middleware de autenticação.
const path = require("node:path");

// Pasta padrão das imagens: <backend>/mosaicos. No Docker é /app/mosaicos, onde o volume é montado.
const PASTA_PADRAO = path.resolve(__dirname, "..", "..", "mosaicos");

// Variáveis que saíram de uso -> o que usar no lugar. Se ainda estiverem no ambiente, a limpeza
// avisa uma vez no log, ao subir.
const VARIAVEIS_ANTIGAS = {
  MOSAICO_RETENCAO_MIN: "MOSAICO_RETENCAO_DIAS (em dias, padrão 7)",
};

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
    mosaicoRetencaoDias: inteiroPositivo(env.MOSAICO_RETENCAO_DIAS, 7),
    // soma máxima das imagens guardadas; acima disso a limpeza apaga as mais antigas
    mosaicosLimiteMb: inteiroPositivo(env.MOSAICOS_LIMITE_MB, 2048),
    mosaicoTamanhoMaxKb: inteiroPositivo(env.MOSAICO_TAMANHO_MAX_KB, 2048),
    // 30 dias: o período mais longo da tela Estatísticas
    acessoRetencaoDias: inteiroPositivo(env.ACESSO_RETENCAO_DIAS, 30),
  };
}

// Avisos para as variáveis antigas ainda definidas no ambiente (uma linha por variável).
function avisosDeVariaveisAntigas(env = process.env) {
  return Object.entries(VARIAVEIS_ANTIGAS)
    .filter(([nome]) => env[nome] !== undefined)
    .map(([nome, nova]) => `${nome} não é mais usada e será ignorada; use ${nova}.`);
}

module.exports = { lerConfigAcessos, avisosDeVariaveisAntigas, PASTA_PADRAO };
