// Link assinado para as imagens (mosaicos) do relatório de acessos.
// A tag de imagem do navegador (e o <Image> do app) não envia o cabeçalho Authorization, então a
// rota GET /api/mosaicos/:id não pede login: ela confere uma assinatura HMAC-SHA256 do id e do
// instante de expiração, feita com o JWT_SECRET. Só quem recebeu o link por uma rota autenticada
// (GET /api/acessos ou GET /api/acessos/:messageId/imagem) consegue abrir a imagem, e só por
// 60 minutos. Se o link vencer com a tela aberta, o app pede um novo e tenta de novo.
const crypto = require("node:crypto");

const VALIDADE_SEGUNDOS = 3600;

function assinar(id, exp, segredo) {
  return crypto.createHmac("sha256", segredo).update(`${id}.${exp}`).digest("base64url");
}

/**
 * Caminho relativo "/api/mosaicos/<id>?exp=<unix>&sig=<base64url>", válido por `validade` segundos.
 * Sem segredo configurado, devolve null (não há como assinar).
 */
function montarUrlAssinada(id, { segredo = process.env.JWT_SECRET, agora = Date.now(), validade = VALIDADE_SEGUNDOS } = {}) {
  if (!segredo) return null;
  const exp = Math.floor(agora / 1000) + validade;
  return `/api/mosaicos/${id}?exp=${exp}&sig=${assinar(id, exp, segredo)}`;
}

/**
 * Confere o link: "ok", "invalida" (assinatura errada ou adulterada) ou "expirada".
 * A assinatura é conferida antes da expiração, então mudar o `exp` do link dá "invalida".
 */
function conferirAssinatura(id, exp, sig, { segredo = process.env.JWT_SECRET, agora = Date.now() } = {}) {
  if (!segredo || typeof exp !== "string" || !/^\d{1,12}$/.test(exp) || typeof sig !== "string") {
    return "invalida";
  }
  const esperada = Buffer.from(assinar(id, exp, segredo));
  const recebida = Buffer.from(sig);
  // o tamanho da assinatura é fixo e público; o conteúdo é comparado em tempo constante
  if (esperada.length !== recebida.length || !crypto.timingSafeEqual(esperada, recebida)) {
    return "invalida";
  }
  return Number(exp) * 1000 < agora ? "expirada" : "ok";
}

/**
 * Compara dois segredos em tempo constante (ex.: o token do I7 com o MOSAICO_TOKEN).
 * Compara os resumos SHA-256, que têm sempre o mesmo tamanho: nem o tamanho do segredo vaza.
 */
function segredosIguais(a, b) {
  const resumo = (texto) => crypto.createHash("sha256").update(String(texto)).digest();
  return crypto.timingSafeEqual(resumo(a), resumo(b));
}

module.exports = { montarUrlAssinada, conferirAssinatura, segredosIguais, VALIDADE_SEGUNDOS };
