const AcessoModel = require("../models/AcessoModel");
const { lerConfig: lerConfigKafka } = require("../kafka/consumidorPlacas");
const { paraHorarioLocal } = require("../kafka/processarLeituraPlaca");
const { UUID } = require("./MosaicoController");
const { montarUrlAssinada } = require("../utils/assinaturaMosaico");

// Relatório e estatísticas de acessos da empresa (login da empresa ou adm). Filtra SEMPRE pelo
// CNPJ do contexto (req.contexto.cnpj), nunca por um CNPJ vindo da requisição.

const POR_PAGINA = 20;
const PERIODOS_DA_LISTA = ["hoje", "7d"];
const PERIODOS_DAS_ESTATISTICAS = ["hoje", "7d", "30d"];
// quantos dias de calendário antes de hoje cada período começa (hoje conta como um dos dias)
const DIAS_ANTES = { hoje: 0, "7d": 6, "30d": 29 };
const RESULTADOS = ["liberado", "negado", "baixa_confianca"];
const LADOS = ["entrada", "saida"];
const UM_DIA_MS = 24 * 60 * 60 * 1000;

// campo de cada resultado nos pontos da série
const CAMPO_DO_RESULTADO = { liberado: "liberados", negado: "negados", baixa_confianca: "baixaConfianca" };

const limparPlaca = (v) => String(v ?? "").replace(/[^A-Za-z0-9]/g, "").toUpperCase().slice(0, 7);
const doisDigitos = (n) => String(n).padStart(2, "0");

function erroInterno(res, contexto, error) {
  console.error(contexto, error);
  return res.status(500).json({ erro: "Erro interno no servidor." });
}

// ---------- horários no fuso do condomínio ----------

// Diferença, em ms, entre o relógio local do fuso e o UTC no instante dado (ex.: -3 h em São Paulo).
function deslocamentoDoFuso(instanteMs, fuso) {
  const local = paraHorarioLocal(new Date(instanteMs).toISOString(), fuso); // 'YYYY-MM-DD HH:mm:ss'
  return Date.parse(`${local.replace(" ", "T")}Z`) - Math.floor(instanteMs / 1000) * 1000;
}

// Instante (ms, UTC) em que o relógio do fuso marca `local` ('YYYY-MM-DD HH:mm:ss').
// Ex.: '2026-12-02 00:00:00' em São Paulo -> 2026-12-02T03:00:00Z.
function deHorarioLocal(local, fuso) {
  const comoUtc = Date.parse(`${local.replace(" ", "T")}Z`);
  const aproximado = comoUtc - deslocamentoDoFuso(comoUtc, fuso);
  // segunda passada: acerta se o fuso muda (horário de verão) entre os dois instantes
  return comoUtc - deslocamentoDoFuso(aproximado, fuso);
}

// Dia 'YYYY-MM-DD' que vem `n` dias de calendário antes de `dia`.
function diasAntes(dia, n) {
  return new Date(Date.parse(`${dia}T00:00:00Z`) - n * UM_DIA_MS).toISOString().slice(0, 10);
}

/**
 * Início do período, sempre à meia-noite local (FUSO_HORARIO, o mesmo do consumidor do Kafka),
 * contando dias de calendário com hoje: "hoje" desde a meia-noite de hoje; "7d" desde a de 6 dias
 * atrás; "30d" desde a de 29 dias atrás. Ex.: 02/12 15:00 em São Paulo, "hoje" -> 2026-12-02T03:00:00Z.
 */
function inicioDoPeriodo(periodo, agoraMs = Date.now(), fuso = lerConfigKafka().fusoHorario) {
  const hoje = paraHorarioLocal(new Date(agoraMs).toISOString(), fuso).slice(0, 10);
  const primeiroDia = diasAntes(hoje, DIAS_ANTES[periodo] ?? 0);
  return new Date(deHorarioLocal(`${primeiroDia} 00:00:00`, fuso));
}

/**
 * Série do gráfico da tela Estatísticas, no horário local do fuso. Função pura.
 *   linhas: contagens por hora UTC e resultado, como o AcessoModel.estatisticas devolve em
 *           `porHora`: [{ hora: 'YYYY-MM-DD HH:00:00', resultado, total }]
 * "hoje": um ponto por hora, de 00h até a hora atual; "7d" e "30d": um ponto por dia (7 ou 30,
 * contando hoje). Pontos sem leitura vêm com zero.
 * Devolve { agrupamento: "hora" | "dia", serie: [{ inicio (ISO UTC), rotulo ("14h" ou "04/12"),
 * liberados, negados, baixaConfianca }] }.
 */
function montarSerie({ periodo, linhas = [], agoraMs = Date.now(), fuso = lerConfigKafka().fusoHorario }) {
  const porHora = periodo === "hoje";
  const agoraLocal = paraHorarioLocal(new Date(agoraMs).toISOString(), fuso); // 'YYYY-MM-DD HH:mm:ss'
  const hoje = agoraLocal.slice(0, 10);
  const ponto = (inicioMs, rotulo) => ({
    inicio: new Date(inicioMs).toISOString().replace(".000Z", "Z"),
    rotulo,
    liberados: 0,
    negados: 0,
    baixaConfianca: 0,
  });

  // chave de cada ponto no horário local: 'YYYY-MM-DD HH' (por hora) ou 'YYYY-MM-DD' (por dia)
  const pontos = new Map();
  if (porHora) {
    for (let h = 0; h <= Number(agoraLocal.slice(11, 13)); h++) {
      const hh = doisDigitos(h);
      pontos.set(`${hoje} ${hh}`, ponto(deHorarioLocal(`${hoje} ${hh}:00:00`, fuso), `${hh}h`));
    }
  } else {
    for (let n = DIAS_ANTES[periodo] ?? 0; n >= 0; n--) {
      const dia = diasAntes(hoje, n);
      pontos.set(dia, ponto(deHorarioLocal(`${dia} 00:00:00`, fuso), `${dia.slice(8, 10)}/${dia.slice(5, 7)}`));
    }
  }

  const inicioMs = inicioDoPeriodo(periodo, agoraMs, fuso).getTime();
  for (const { hora, resultado, total } of linhas) {
    const campo = CAMPO_DO_RESULTADO[resultado];
    if (!campo) continue;
    // hora UTC -> horário local. Fora da série (câmera com o relógio adiantado, ou fuso de meia
    // hora, em que a hora UTC começa antes da meia-noite local) vai para o ponto da ponta.
    const instante = Math.min(Math.max(Date.parse(`${hora.replace(" ", "T")}Z`), inicioMs), agoraMs);
    const local = paraHorarioLocal(new Date(instante).toISOString(), fuso);
    const alvo = pontos.get(porHora ? local.slice(0, 13) : local.slice(0, 10));
    if (alvo) alvo[campo] += Number(total) || 0;
  }

  return { agrupamento: porHora ? "hora" : "dia", serie: [...pontos.values()] };
}

// ---------- rotas ----------

// Confere os parâmetros da listagem. Devolve os filtros ou { erro }.
function lerFiltros(query) {
  const periodo = query.periodo ?? "hoje";
  if (!PERIODOS_DA_LISTA.includes(periodo)) return { erro: "Período inválido. Use hoje ou 7d." };

  const resultado = query.resultado || null;
  if (resultado && !RESULTADOS.includes(resultado)) return { erro: "Resultado inválido." };

  const lado = query.lado || null;
  if (lado && !LADOS.includes(lado)) return { erro: "Lado inválido. Use entrada ou saida." };

  const pagina = query.pagina ?? "1";
  if (!/^\d{1,6}$/.test(String(pagina)) || Number(pagina) < 1) return { erro: "Página inválida." };

  return { periodo, resultado, lado, placa: limparPlaca(query.placa) || null, pagina: Number(pagina) };
}

// GET /api/acessos?periodo=hoje|7d&resultado=&lado=&placa=&pagina=
// Só as leituras com imagem guardada (o model junta com a tabela Mosaico): imagemUrl vem sempre.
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

    const acessos = linhas
      .slice(0, POR_PAGINA)
      .map((a) => ({ ...a, imagemUrl: montarUrlAssinada(a.messageId, { agora }) }));

    return res.json({ acessos, pagina: filtros.pagina, porPagina: POR_PAGINA, temMais: linhas.length > POR_PAGINA });
  } catch (error) {
    return erroInterno(res, "Erro ao listar acessos:", error);
  }
}

// GET /api/acessos/:messageId/imagem -> { imagemUrl }: link novo, quando o da lista venceu na tela.
async function linkDaImagem(req, res) {
  try {
    const messageId = String(req.params.messageId);
    if (!UUID.test(messageId)) return res.status(400).json({ erro: "messageId não é um UUID." });

    const id = messageId.toLowerCase(); // o Acesso guarda o message_id em minúsculas
    // leitura de outra empresa, inexistente ou sem imagem: a mesma resposta, para não revelar qual
    if (!(await AcessoModel.temImagem({ cnpj: req.contexto.cnpj, messageId: id }))) {
      return res.status(404).json({ erro: "Imagem não encontrada." });
    }
    return res.json({ imagemUrl: montarUrlAssinada(id) });
  } catch (error) {
    return erroInterno(res, "Erro ao gerar o link da imagem:", error);
  }
}

// GET /api/acessos/estatisticas?periodo=hoje|7d|30d
// Contam todas as leituras da empresa no período, com ou sem imagem.
async function estatisticas(req, res) {
  try {
    const periodo = req.query.periodo ?? "hoje";
    if (!PERIODOS_DAS_ESTATISTICAS.includes(periodo)) {
      return res.status(400).json({ erro: "Período inválido. Use hoje, 7d ou 30d." });
    }

    const agora = Date.now();
    const { fusoHorario } = lerConfigKafka();
    const { porHora, ...numeros } = await AcessoModel.estatisticas({
      cnpj: req.contexto.cnpj,
      desde: inicioDoPeriodo(periodo, agora, fusoHorario),
    });
    return res.json({ ...numeros, ...montarSerie({ periodo, linhas: porHora, agoraMs: agora, fuso: fusoHorario }) });
  } catch (error) {
    return erroInterno(res, "Erro ao calcular estatísticas de acessos:", error);
  }
}

module.exports = { listar, linkDaImagem, estatisticas, inicioDoPeriodo, montarSerie, POR_PAGINA };
