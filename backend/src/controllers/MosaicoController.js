const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");

const MosaicoModel = require("../models/MosaicoModel");
const { lerConfigAcessos } = require("../config/acessos");
const { conferirAssinatura, segredosIguais } = require("../utils/assinaturaMosaico");

// Imagens (mosaicos JPEG) das leituras publicadas pelo I7, guardadas em MOSAICOS_DIR como
// <message_id>.jpg e registradas na tabela Mosaico. Ficam MOSAICO_RETENCAO_DIAS dias, e as mais
// antigas saem antes se a soma passar de MOSAICOS_LIMITE_MB (src/acessos/limpeza.js).

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INICIO_DO_JPEG = Buffer.from([0xff, 0xd8, 0xff]);

function caminhoDoMosaico(pasta, id) {
  return path.join(pasta, `${id}.jpg`);
}

function erroInterno(res, contexto, error) {
  console.error(contexto, error);
  return res.status(500).json({ erro: "Erro interno no servidor." });
}

// ---------- Recebimento (I7 -> A8): POST /api/mosaicos/:messageId ----------

// Authorization: Bearer <MOSAICO_TOKEN>. Sem MOSAICO_TOKEN configurado, o recebimento fica desligado.
function exigirToken(req, res, next) {
  const { mosaicoToken } = lerConfigAcessos();
  if (!mosaicoToken) {
    return res.status(503).json({ erro: "Recebimento de mosaicos desligado." });
  }
  const authorization = String(req.headers.authorization ?? "");
  const recebido = authorization.startsWith("Bearer ") ? authorization.slice(7).trim() : "";
  if (!recebido || !segredosIguais(recebido, mosaicoToken)) {
    return res.status(401).json({ erro: "Token de envio de mosaicos inválido." });
  }
  next();
}

// Conferido antes de ler o corpo: um envio fora do formato nem chega a ser lido.
function exigirJpeg(req, res, next) {
  const tipo = String(req.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
  if (tipo !== "image/jpeg") {
    return res.status(415).json({ erro: "Envie a imagem com Content-Type: image/jpeg." });
  }
  next();
}

function validarMessageId(req, res, next) {
  if (!UUID.test(String(req.params.messageId))) {
    return res.status(400).json({ erro: "messageId não é um UUID." });
  }
  next();
}

// Erros do express.raw (corpo acima de MOSAICO_TAMANHO_MAX_KB, envio interrompido) viram JSON.
function erroAoLerCorpo(erro, req, res, next) {
  if (erro.type === "entity.too.large") {
    return res.status(413).json({ erro: "Imagem acima do tamanho máximo (MOSAICO_TAMANHO_MAX_KB)." });
  }
  if (erro.status >= 400 && erro.status < 500) {
    return res.status(400).json({ erro: "Não foi possível ler a imagem enviada." });
  }
  return next(erro);
}

// Grava de forma atômica: escreve um .tmp e renomeia. Quem lê nunca vê um JPEG pela metade.
// Depois registra a imagem na tabela Mosaico: é a linha que faz a leitura aparecer no relatório.
// Não exige que o Acesso já exista: a imagem pode chegar antes da mensagem do Kafka, e as que
// nunca ganharem um Acesso somem na limpeza.
async function receber(req, res) {
  const corpo = req.body;
  if (!Buffer.isBuffer(corpo) || corpo.length === 0) {
    return res.status(400).json({ erro: "Imagem vazia." });
  }
  if (!corpo.subarray(0, INICIO_DO_JPEG.length).equals(INICIO_DO_JPEG)) {
    return res.status(415).json({ erro: "O conteúdo enviado não é um JPEG." });
  }

  const id = req.params.messageId.toLowerCase(); // o Acesso guarda o message_id em minúsculas
  const { mosaicosDir } = lerConfigAcessos();
  const destino = caminhoDoMosaico(mosaicosDir, id);
  // sufixo aleatório: dois envios do mesmo id ao mesmo tempo não escrevem no mesmo .tmp
  const temporario = `${destino}.${crypto.randomBytes(4).toString("hex")}.tmp`;

  try {
    await fs.mkdir(mosaicosDir, { recursive: true });
    await fs.writeFile(temporario, corpo);
    await fs.rename(temporario, destino);
  } catch (error) {
    await fs.rm(temporario, { force: true }).catch(() => {});
    return erroInterno(res, "Erro ao gravar mosaico:", error);
  }

  try {
    // reenvio do mesmo id: atualiza o tamanho e mantém o recebido_em original
    await MosaicoModel.registrar(id, corpo.length);
  } catch (error) {
    // sem a linha a imagem nunca apareceria no relatório: apaga o arquivo e o I7 pode reenviar
    await fs.rm(destino, { force: true }).catch(() => {});
    const dica = error.code === "ER_NO_SUCH_TABLE" ? " (aplique migracoes/002_mosaico.sql)" : "";
    return erroInterno(res, `Erro ao registrar mosaico${dica}:`, error);
  }

  return res.status(201).json({ mensagem: "Mosaico recebido.", messageId: id });
}

// ---------- Leitura pelo app: GET /api/mosaicos/:messageId?exp=&sig= ----------

// Sem login (a tag de imagem não envia o token): vale o link assinado que GET /api/acessos (ou
// GET /api/acessos/:messageId/imagem, para um link novo) devolve.
async function enviar(req, res) {
  const id = String(req.params.messageId).toLowerCase();
  if (!UUID.test(id)) {
    return res.status(400).json({ erro: "messageId não é um UUID." });
  }

  const situacao = conferirAssinatura(id, req.query.exp, req.query.sig);
  if (situacao === "invalida") {
    return res.status(403).json({ erro: "Link da imagem inválido." });
  }
  if (situacao === "expirada") {
    return res.status(410).json({ erro: "Link da imagem expirado. Recarregue o relatório." });
  }

  const { mosaicosDir, mosaicoRetencaoDias } = lerConfigAcessos();
  try {
    const imagem = await fs.readFile(caminhoDoMosaico(mosaicosDir, id));
    res.set({ "Cache-Control": "private, max-age=300", "X-Content-Type-Options": "nosniff" });
    return res.type("image/jpeg").send(imagem);
  } catch (error) {
    if (error.code === "ENOENT") {
      return res.status(404).json({
        erro:
          `Imagem não encontrada (as imagens ficam ${mosaicoRetencaoDias} dias, e as mais antigas ` +
          "saem antes se o espaço reservado a elas acabar).",
      });
    }
    return erroInterno(res, "Erro ao ler mosaico:", error);
  }
}

module.exports = {
  exigirToken,
  exigirJpeg,
  validarMessageId,
  erroAoLerCorpo,
  receber,
  enviar,
  caminhoDoMosaico,
  UUID,
};
