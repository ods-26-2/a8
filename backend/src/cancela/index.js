// Abertura e fechamento de cancela/catraca, independentes do equipamento.
// O restante do a8 só chama abrirCancela(sourceId) e fecharCancela(sourceId), passando o
// source_id da câmera que leu a placa (o mesmo que vem no evento do I7). Quem decide QUAL
// cancela acionar (entrada ou saída) e de qual empresa é o ./camera.js (formatos aceitos lá),
// e quem fala com o equipamento é o "driver" escolhido em CANCELA_DRIVER (padrão: "simulado",
// que só escreve no log).
//
// Para suportar um protocolo real (Modbus, relé, API HTTP, MQTT...), crie um driver novo em
// ./drivers/ com { nome, abrir(cancela, descricao), fechar(cancela, descricao) }, registre-o
// abaixo em DRIVERS e escolha-o no .env (CANCELA_DRIVER=nome). Nenhum outro código precisa mudar.

const { criarDriverSimulado } = require("./drivers/simulado");
const { interpretarSourceId, TIPO_POR_CAMERA } = require("./camera");

// nome da câmera (depois do CNPJ, se houver) -> cancela que ela comanda
const CANCELA_POR_SOURCE_ID = TIPO_POR_CAMERA;

// Drivers disponíveis, por nome. Cada valor é uma função que devolve o driver.
const DRIVERS = {
  simulado: () => criarDriverSimulado(),
};

/** Registra um driver (usado nos testes e por quem quiser acrescentar um em tempo de execução). */
function registrarDriver(nome, criar) {
  if (typeof criar !== "function") {
    throw new Error("registrarDriver: o segundo argumento deve ser uma função que devolve o driver");
  }
  DRIVERS[nome] = criar;
}

function escolherDriver(env = process.env) {
  const nome = (env.CANCELA_DRIVER || "simulado").trim().toLowerCase();
  const criar = DRIVERS[nome];
  if (!criar) {
    throw new Error(
      `CANCELA_DRIVER inválido: '${nome}'. Disponíveis: ${Object.keys(DRIVERS).join(", ")}`
    );
  }
  return criar();
}

/** Qual cancela ("entrada" ou "saida") é comandada pela câmera `sourceId`. Lança erro se for desconhecida. */
function cancelaDoSourceId(sourceId) {
  const camera = interpretarSourceId(sourceId);
  if (!camera) {
    throw new Error(
      `source_id sem cancela associada: '${sourceId}'. Aceitos: <CNPJ>/cam-entrada, <CNPJ>/cam-saida, ` +
        `${Object.keys(CANCELA_POR_SOURCE_ID).join(", ")}`
    );
  }
  return camera.tipo;
}

/**
 * Texto da cancela para o log: "cancela de entrada da empresa <nome>" ou, sem CNPJ no source_id,
 * "cancela de entrada genérica". `nomeDaEmpresa(cnpj)` (opcional) busca o nome; se ela falhar ou
 * não achar, o texto usa o CNPJ. Nunca lança erro: o log não pode impedir a cancela de abrir.
 */
async function descreverCancela(sourceId, nomeDaEmpresa) {
  const camera = interpretarSourceId(sourceId);
  if (!camera) return `cancela da câmera ${sourceId}`;
  const lado = camera.tipo === "saida" ? "saída" : "entrada";
  if (!camera.cnpj) return `cancela de ${lado} genérica`;
  if (typeof nomeDaEmpresa === "function") {
    try {
      const nome = await nomeDaEmpresa(camera.cnpj);
      if (nome) return `cancela de ${lado} da empresa ${nome}`;
      return `cancela de ${lado} da empresa de CNPJ ${camera.cnpj} (não encontrada no banco)`;
    } catch {
      // banco fora do ar: segue com o CNPJ no texto
    }
  }
  return `cancela de ${lado} da empresa de CNPJ ${camera.cnpj}`;
}

async function acionar(acao, sourceId, { nomeDaEmpresa } = {}) {
  const cancela = cancelaDoSourceId(sourceId);
  const driver = escolherDriver();
  const descricao = await descreverCancela(sourceId, nomeDaEmpresa);
  await driver[acao](cancela, descricao);
  const { cnpj } = interpretarSourceId(sourceId);
  return { acao, cancela, cnpj, descricao, sourceId, driver: driver.nome, em: new Date().toISOString() };
}

/**
 * Aciona a abertura da cancela da câmera `sourceId` (ex.: "cam-entrada" abre a cancela de entrada;
 * "12345678000190/cam-saida", a de saída da empresa desse CNPJ).
 * `opcoes.nomeDaEmpresa(cnpj)` (opcional): busca o nome da empresa para o log.
 * @returns {Promise<{ acao: "abrir", cancela: string, cnpj: string|null, descricao: string, sourceId: string, driver: string, em: string }>}
 */
async function abrirCancela(sourceId, opcoes) {
  return acionar("abrir", sourceId, opcoes);
}

/** Aciona o fechamento da cancela da câmera `sourceId` (mesmas regras e retorno de abrirCancela). */
async function fecharCancela(sourceId, opcoes) {
  return acionar("fechar", sourceId, opcoes);
}

module.exports = {
  abrirCancela,
  fecharCancela,
  cancelaDoSourceId,
  descreverCancela,
  interpretarSourceId,
  registrarDriver,
  escolherDriver,
  CANCELA_POR_SOURCE_ID,
  DRIVERS,
};
