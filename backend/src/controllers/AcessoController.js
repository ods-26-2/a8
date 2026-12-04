const fs = require("node:fs/promises");

const AcessoModel = require("../models/AcessoModel");
const { lerConfigAcessos } = require("../config/acessos");
const { lerConfig: lerConfigKafka } = require("../kafka/consumidorPlacas");
const { paraHorarioLocal } = require("../kafka/processarLeituraPlaca");
const { caminhoDoMosaico } = require("./MosaicoController");
const { montarUrlAssinada } = require("../utils/assinaturaMosaico");

// Relatório de acessos da empresa (login da empresa ou adm). Filtra SEMPRE pelo CNPJ do contexto
// (req.contexto.cnpj), nunca por um CNPJ vindo da requisição.

const POR_PAGINA = 20;
const PERIODOS = ["hoje", "7d"];
const RESULTADOS = ["liberado", "negado", "baixa_confianca"];
const LADOS = ["entrada", "saida"];
const UM_DIA_MS = 24 * 60 * 60 * 1000;

const limparPlaca = (v) => String(v ?? "").replace(/[^A-Za-z0-9]/g, "").toUpperCase().slice(0, 7);

function erroInterno(res, contexto, error) {
  console.error(contexto, error);
  return res.status(500).json({ erro: "Erro interno no servidor." });
}

// Diferença, em ms, entre o relógio local do fuso e o UTC no instante dado (ex.: -3 h em São Paulo).
function deslocamentoDoFuso(instanteMs, fuso) {
  const local = paraHorarioLocal(new Date(instanteMs).toISOString(), fuso); // 'YYYY-MM-DD HH:mm:ss'
  return Date.parse(`${local.replace(" ", "T")}Z`) - Math.floor(instanteMs / 1000) * 1000;
}

// Instante (UTC) da meia-noite de hoje no fuso. Ex.: 02/12 15:00 em São Paulo -> 2026-12-02T03:00:00Z.
function inicioDoDia(agoraMs, fuso) {
  const hoje = paraHorarioLocal(new Date(agoraMs).toISOString(), fuso).slice(0, 10);
  const meiaNoiteComoUtc = Date.parse(`${hoje}T00:00:00Z`);
  const aproximado = meiaNoiteComoUtc - deslocamentoDoFuso(agoraMs, fuso);
  // segunda passada: acerta se o fuso mudou (horário de verão) entre a meia-noite e agora
  return new Date(meiaNoiteComoUtc - deslocamentoDoFuso(aproximado, fuso));
}

/**
 * "hoje": desde a meia-noite local (FUSO_HORARIO, o mesmo do consumidor do Kafka);
 * "7d": últimos 7 dias, contados de agora.
 */
function inicioDoPeriodo(periodo, agoraMs = Date.now(), fuso = lerConfigKafka().fusoHorario) {
  return periodo === "7d" ? new Date(agoraMs - 7 * UM_DIA_MS) : inicioDoDia(agoraMs, fuso);
}

// Confere os parâmetros da listagem. Devolve os filtros ou { erro }.
function lerFiltros(query) {
  const periodo = query.periodo ?? "hoje";
  if (!PERIODOS.includes(periodo)) return { erro: "Período inválido. Use hoje ou 7d." };

  const resultado = query.resultado || null;
  if (resultado && !RESULTADOS.includes(resultado)) return { erro: "Resultado inválido." };

  const lado = query.lado || null;
  if (lado && !LADOS.includes(lado)) return { erro: "Lado inválido. Use entrada ou saida." };

  const pagina = query.pagina ?? "1";
  if (!/^\d{1,6}$/.test(String(pagina)) || Number(pagina) < 1) return { erro: "Página inválida." };

  return { periodo, resultado, lado, placa: limparPlaca(query.placa) || null, pagina: Number(pagina) };
}

// imagemUrl só quando a imagem ainda está guardada (as imagens duram 1 hora; o acesso, 7 dias)
async function comImagem(acesso, pasta, agoraMs) {
  let imagemUrl = null;
  try {
    await fs.access(caminhoDoMosaico(pasta, acesso.messageId));
    imagemUrl = montarUrlAssinada(acesso.messageId, { agora: agoraMs });
  } catch {
    // sem arquivo: o app mostra "imagem expirada"
  }
  return { ...acesso, imagemUrl };
}

// GET /api/acessos?periodo=hoje|7d&resultado=&lado=&placa=&pagina=
async function listar(req, res) {
  try {
    const filtros = lerFiltros(req.query);
    if (filtros.erro) return res.status(400).json({ erro: filtros.erro });

    const agora = Date.now();
    const linhas = await AcessoModel.listar({
      cnpj: req.contexto.cnpj,
      desde: inicioDoPeriodo(filtros.periodo, agora),
      resultado: filtros.resultado,
      lado: filtros.lado,
      placa: filtros.placa,
      limite: POR_PAGINA + 1, // um a mais só para saber se há próxima página
      offset: (filtros.pagina - 1) * POR_PAGINA,
    });

    const { mosaicosDir } = lerConfigAcessos();
    const acessos = await Promise.all(linhas.slice(0, POR_PAGINA).map((a) => comImagem(a, mosaicosDir, agora)));

    return res.json({ acessos, pagina: filtros.pagina, porPagina: POR_PAGINA, temMais: linhas.length > POR_PAGINA });
  } catch (error) {
    return erroInterno(res, "Erro ao listar acessos:", error);
  }
}

// GET /api/acessos/estatisticas?periodo=hoje|7d
async function estatisticas(req, res) {
  try {
    const periodo = req.query.periodo ?? "hoje";
    if (!PERIODOS.includes(periodo)) return res.status(400).json({ erro: "Período inválido. Use hoje ou 7d." });

    const dados = await AcessoModel.estatisticas({ cnpj: req.contexto.cnpj, desde: inicioDoPeriodo(periodo) });
    return res.json(dados);
  } catch (error) {
    return erroInterno(res, "Erro ao calcular estatísticas de acessos:", error);
  }
}

module.exports = { listar, estatisticas, inicioDoPeriodo, POR_PAGINA };
