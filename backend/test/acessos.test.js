// Testes do registro de acessos e do relatório. Rodam sem Kafka e sem MySQL:  npm test
process.env.JWT_SECRET = "segredo-de-teste";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { once } = require("node:events");
const express = require("express");
const jwt = require("jsonwebtoken");

const PASTA_MOSAICOS = fs.mkdtempSync(path.join(os.tmpdir(), "a8-relatorio-"));
process.env.MOSAICOS_DIR = PASTA_MOSAICOS;

const pool = require("../src/config/database");
const PlacaModel = require("../src/models/PlacaModel");
const AcessoModel = require("../src/models/AcessoModel");
const UsuarioModel = require("../src/models/UsuarioModel");
const { processarMensagem, RESULTADO } = require("../src/kafka/processarLeituraPlaca");
const { iniciarConsumidorPlacas, lerConfig } = require("../src/kafka/consumidorPlacas");
const { inicioDoPeriodo } = require("../src/controllers/AcessoController");
const acessoRoutes = require("../src/routes/acessoRoutes");

test.after(() => fs.rmSync(PASTA_MOSAICOS, { recursive: true, force: true }));

const TOPICO = "ods.i7.plate_read";
const CNPJ_A = "12345678000190";
const CNPJ_B = "98765432000110";
const CONFIG = { topico: TOPICO, confiancaMinima: 0.9, fusoHorario: "America/Sao_Paulo" };
const LOG_MUDO = { log() {}, warn() {}, error() {} };

function fixture(nome) {
  return JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", nome), "utf8"));
}
const carro = () => fixture("evento-i7-carro-mercosul.json"); // BRA2E19, 0,97, cam-entrada, 11:34:44Z
const moto = () => fixture("evento-i7-moto-antiga.json"); // MSA2398, 0,62
const naCamera = (ev, sourceId) => ({ ...ev, source_id: sourceId });
const bytes = (obj) => Buffer.from(JSON.stringify(obj), "utf8");

// Modelo falso que devolve o CNPJ onde achou a placa (como o PlacaModel), ou null.
function modeloComCnpj({ vinculadas = [], convidados = [] } = {}) {
  const daEmpresa = (item, cnpj) => !cnpj || item.cnpj === cnpj;
  const achar = (lista, ok) => lista.find(ok)?.cnpj ?? null;
  return {
    consultas: 0,
    async placaVinculadaAEmpresa(placa, cnpj = null) {
      this.consultas += 1;
      return achar(vinculadas, (v) => v.placa === placa && daEmpresa(v, cnpj));
    },
    async convidadoCadastrado(placa, cnpj = null) {
      this.consultas += 1;
      return achar(convidados, (c) => c.placa === placa && daEmpresa(c, cnpj));
    },
    async convidadoNoPeriodo(placa, local, cnpj = null) {
      this.consultas += 1;
      return achar(
        convidados,
        (c) => c.placa === placa && daEmpresa(c, cnpj) && c.entrada <= local && (!c.saida || c.saida >= local)
      );
    },
  };
}

function registroFalso() {
  return {
    gravados: [],
    async registrar(acesso) {
      this.gravados.push(acesso);
      return true;
    },
  };
}

const processar = (ev, modelo, { registro = null, acionador = null } = {}) =>
  processarMensagem(bytes(ev), { modelo, config: CONFIG, acionador, registro, log: LOG_MUDO });

// ------------------------------ registro da decisão ------------------------------
test("câmera com CNPJ: grava o CNPJ e o lado da câmera, com os dados da leitura", async () => {
  const reg = registroFalso();
  const modelo = modeloComCnpj({ vinculadas: [{ placa: "BRA2E19", cnpj: CNPJ_A }] });
  const r = await processar(naCamera(carro(), `${CNPJ_A}/cam-entrada`), modelo, { registro: reg });

  assert.equal(r.resultado, RESULTADO.LIBERADO);
  assert.equal(reg.gravados.length, 1);
  assert.deepEqual(reg.gravados[0], {
    messageId: "c0c107a3-9199-489e-b227-f9b7ff6bda97",
    placa: "BRA2E19",
    cnpj: CNPJ_A,
    lado: "entrada",
    sourceId: `${CNPJ_A}/cam-entrada`,
    resultado: "liberado",
    motivo: "veiculo_vinculado",
    confianca: 0.97,
    classe: "car",
    capturadoEm: "2026-11-04T11:34:44.886Z",
  });
});

test("câmera com CNPJ: a negada também é gravada, com o CNPJ da câmera", async () => {
  const reg = registroFalso();
  const modelo = modeloComCnpj({ vinculadas: [{ placa: "BRA2E19", cnpj: CNPJ_B }] }); // placa é de outra empresa
  const r = await processar(naCamera(carro(), `${CNPJ_A}/cam-entrada`), modelo, { registro: reg });
  assert.equal(r.resultado, RESULTADO.NEGADO);
  assert.equal(reg.gravados[0].cnpj, CNPJ_A);
  assert.equal(reg.gravados[0].motivo, "nao_cadastrado");
});

test("formato antigo (sem CNPJ): grava o CNPJ da empresa onde a placa foi achada", async () => {
  const reg = registroFalso();
  const modelo = modeloComCnpj({ vinculadas: [{ placa: "BRA2E19", cnpj: CNPJ_B }] });
  const r = await processar(naCamera(carro(), "cam-entrada"), modelo, { registro: reg });
  assert.equal(r.resultado, RESULTADO.LIBERADO);
  assert.equal(reg.gravados[0].cnpj, CNPJ_B);
  assert.equal(reg.gravados[0].lado, "entrada");

  // convidado fora do período, também no formato antigo: CNPJ do convidado
  const reg2 = registroFalso();
  const conv = modeloComCnpj({
    convidados: [{ placa: "BRA2E19", cnpj: CNPJ_B, entrada: "2026-11-05 08:00:00", saida: null }],
  });
  const f = await processar(naCamera(carro(), "cam-entrada"), conv, { registro: reg2 });
  assert.equal(f.motivo, "convidado_fora_do_periodo");
  assert.equal(reg2.gravados[0].cnpj, CNPJ_B);
});

test("formato antigo e placa não cadastrada: grava com CNPJ null", async () => {
  const reg = registroFalso();
  const r = await processar(naCamera(carro(), "cam-entrada"), modeloComCnpj(), { registro: reg });
  assert.equal(r.resultado, RESULTADO.NEGADO);
  assert.equal(reg.gravados[0].cnpj, null);
  assert.equal(reg.gravados[0].lado, "entrada");
});

test("saída e baixa confiança: lado e CNPJ da câmera, sem consultar placas", async () => {
  const reg = registroFalso();
  const modelo = modeloComCnpj();
  await processar(naCamera(carro(), `${CNPJ_A}/cam-saida`), modelo, { registro: reg });
  await processar(naCamera(moto(), `${CNPJ_A}/cam-entrada`), modelo, { registro: reg }); // confiança 0,62
  assert.equal(modelo.consultas, 0);
  assert.deepEqual(
    reg.gravados.map((a) => [a.lado, a.cnpj, a.resultado, a.motivo]),
    [
      ["saida", CNPJ_A, "liberado", "saida"],
      ["entrada", CNPJ_A, "baixa_confianca", "confianca_abaixo_do_minimo"],
    ]
  );
});

test("câmera desconhecida: grava com lado null", async () => {
  const reg = registroFalso();
  await processar(naCamera(carro(), "camera-saida"), modeloComCnpj(), { registro: reg });
  assert.equal(reg.gravados[0].lado, null);
  assert.equal(reg.gravados[0].cnpj, null);
});

test("sem deps.registro nada muda: mesmo resultado e nada gravado", async () => {
  const modelo = () => modeloComCnpj({ vinculadas: [{ placa: "BRA2E19", cnpj: CNPJ_A }] });
  const reg = registroFalso();
  const com = await processar(naCamera(carro(), `${CNPJ_A}/cam-entrada`), modelo(), { registro: reg });
  const sem = await processar(naCamera(carro(), `${CNPJ_A}/cam-entrada`), modelo());
  assert.deepEqual(com, sem, "o registro não muda o retorno");
  assert.equal("cnpjDaPlaca" in sem, false, "o CNPJ achado não vaza no retorno");
});

test("mensagem descartada não é gravada", async () => {
  const reg = registroFalso();
  const ruim = carro();
  delete ruim.occurred_at;
  const r = await processar(ruim, modeloComCnpj(), { registro: reg });
  assert.equal(r.estado, "descartada");
  assert.equal(reg.gravados.length, 0);
});

test("falha ao gravar PROPAGA o erro, depois de a cancela já ter sido acionada", async () => {
  const ordem = [];
  const acionador = {
    async acionar() {
      ordem.push("cancela");
      return { estado: "aberta" };
    },
  };
  const registro = {
    async registrar() {
      ordem.push("registro");
      throw new Error("banco fora do ar");
    },
  };
  const modelo = modeloComCnpj({ vinculadas: [{ placa: "BRA2E19", cnpj: CNPJ_A }] });
  await assert.rejects(
    processar(naCamera(carro(), `${CNPJ_A}/cam-entrada`), modelo, { registro, acionador }),
    /banco fora do ar/
  );
  assert.deepEqual(ordem, ["cancela", "registro"]);
});

// ------------------------------ PlacaModel devolvendo o CNPJ ------------------------------
// pool.query falso: emula Veiculo_Empresa e Veiculo_Convidado em memória, só para o PlacaModel.
function bancoFalso({ empresa = [], convidados = [] }) {
  return async (sql, params) => {
    const comEmpresa = / AND f_CNPJ = \?/.test(sql);
    const cnpj = comEmpresa ? params[params.length - 1] : null;
    const daEmpresa = (l) => !cnpj || l.f_CNPJ === cnpj;
    let achadas;
    if (sql.includes("FROM Veiculo_Empresa")) {
      achadas = empresa.filter((l) => l.placa === params[0] && daEmpresa(l));
    } else if (sql.includes("data_entrada")) {
      const local = params[1];
      achadas = convidados.filter(
        (l) => l.placa === params[0] && daEmpresa(l) && l.entrada <= local && (!l.saida || l.saida >= local)
      );
    } else {
      achadas = convidados.filter((l) => l.placa === params[0] && daEmpresa(l));
    }
    return [achadas.slice(0, 1).map((l) => ({ f_CNPJ: l.f_CNPJ }))];
  };
}

test("PlacaModel devolve o CNPJ (ou null) e as decisões continuam as mesmas", async (t) => {
  const original = pool.query;
  t.after(() => (pool.query = original));
  pool.query = bancoFalso({
    empresa: [{ placa: "BRA2E19", f_CNPJ: CNPJ_A }],
    convidados: [{ placa: "MSA2398", f_CNPJ: CNPJ_B, entrada: "2026-11-04 08:00:00", saida: null }],
  });

  assert.equal(await PlacaModel.placaVinculadaAEmpresa("BRA2E19", CNPJ_A), CNPJ_A);
  assert.equal(await PlacaModel.placaVinculadaAEmpresa("BRA2E19"), CNPJ_A);
  assert.equal(await PlacaModel.placaVinculadaAEmpresa("BRA2E19", CNPJ_B), null);
  assert.equal(await PlacaModel.convidadoNoPeriodo("MSA2398", "2026-11-04 09:00:00"), CNPJ_B);
  assert.equal(await PlacaModel.convidadoNoPeriodo("MSA2398", "2026-11-04 07:00:00"), null);
  assert.equal(await PlacaModel.convidadoCadastrado("MSA2398", CNPJ_B), CNPJ_B);
  assert.equal(await PlacaModel.convidadoCadastrado("ZZZ9Z99"), null);

  const decidirCom = async (ev) => (await processar(ev, PlacaModel)).motivo;
  assert.equal(await decidirCom(naCamera(carro(), `${CNPJ_A}/cam-entrada`)), "veiculo_vinculado");
  assert.equal(await decidirCom(naCamera(carro(), `${CNPJ_B}/cam-entrada`)), "nao_cadastrado");
  assert.equal(await decidirCom(naCamera(carro(), "cam-entrada")), "veiculo_vinculado");

  const motoConfiavel = moto();
  motoConfiavel.payload.confidence = 0.95; // o evento é 08:34:44 em São Paulo
  assert.equal(await decidirCom(naCamera(motoConfiavel, `${CNPJ_B}/cam-entrada`)), "convidado_no_periodo");
  assert.equal(await decidirCom(naCamera(motoConfiavel, `${CNPJ_A}/cam-entrada`)), "nao_cadastrado");

  // e no formato antigo o registro recebe o CNPJ que o PlacaModel achou
  const reg = registroFalso();
  await processar(naCamera(motoConfiavel, "cam-entrada"), PlacaModel, { registro: reg });
  assert.equal(reg.gravados[0].cnpj, CNPJ_B);
});

// ------------------------------ AcessoModel (pool falso) ------------------------------
test("AcessoModel: INSERT IGNORE pelo message_id, datas em UTC e retenção", async (t) => {
  const original = pool.query;
  t.after(() => (pool.query = original));
  const chamadas = [];
  pool.query = async (sql, params) => {
    chamadas.push({ sql, params });
    return [{ affectedRows: 4 }];
  };

  await AcessoModel.registrar({
    messageId: "c0c107a3-9199-489e-b227-f9b7ff6bda97",
    placa: "BRA2E19",
    cnpj: null,
    lado: "entrada",
    sourceId: "x".repeat(150),
    resultado: "negado",
    motivo: "nao_cadastrado",
    confianca: 0.97,
    classe: "car",
    capturadoEm: "2026-11-04T11:34:44.886Z",
  });
  assert.match(chamadas[0].sql, /INSERT IGNORE INTO Acesso/);
  assert.equal(chamadas[0].params[2], null, "f_CNPJ");
  assert.equal(chamadas[0].params[4].length, 100, "source_id cortado no tamanho da coluna");
  assert.equal(chamadas[0].params[9], "2026-11-04 11:34:44", "capturado_em em UTC");

  const apagadas = await AcessoModel.apagarAnterioresA(new Date("2026-11-28T03:00:00.000Z"));
  assert.equal(apagadas, 4);
  assert.match(chamadas[1].sql, /DELETE FROM Acesso WHERE capturado_em < \?/);
  assert.deepEqual(chamadas[1].params, ["2026-11-28 03:00:00"]);
});

// ------------------------------ consumidor ------------------------------
test("o consumidor entrega o registro ao processador", async () => {
  let run = null;
  class KafkaFalso {
    consumer() {
      return {
        async connect() {},
        async subscribe() {},
        async run(args) {
          run = args;
        },
        async disconnect() {},
      };
    }
  }
  const reg = registroFalso();
  const acionador = { async acionar() { return { estado: "aberta" }; }, async encerrar() {} };
  const c = await iniciarConsumidorPlacas(lerConfig({ KAFKA_ATIVO: "true" }), {
    KafkaClasse: KafkaFalso,
    modelo: modeloComCnpj({ vinculadas: [{ placa: "BRA2E19", cnpj: CNPJ_A }] }),
    registro: reg,
    acionador,
    log: LOG_MUDO,
  });
  await run.eachMessage({ message: { value: bytes(naCamera(carro(), `${CNPJ_A}/cam-entrada`)) } });
  assert.equal(reg.gravados.length, 1);
  assert.equal(reg.gravados[0].cnpj, CNPJ_A);
  await c.parar();
});

// ------------------------------ período do relatório ------------------------------
test("período: 'hoje' começa à meia-noite de São Paulo; '7d' são 7 dias para trás", () => {
  const agora = Date.parse("2026-12-02T18:00:00.123Z"); // 15:00 em São Paulo
  assert.equal(inicioDoPeriodo("hoje", agora, "America/Sao_Paulo").toISOString(), "2026-12-02T03:00:00.000Z");
  // 23:30 do dia 1 em São Paulo ainda é o dia 1, embora em UTC já seja dia 2
  const tarde = Date.parse("2026-12-02T02:30:00.000Z");
  assert.equal(inicioDoPeriodo("hoje", tarde, "America/Sao_Paulo").toISOString(), "2026-12-01T03:00:00.000Z");
  assert.equal(inicioDoPeriodo("7d", agora).toISOString(), "2026-11-25T18:00:00.123Z");
});

// ------------------------------ rotas de leitura (Express real, modelos falsos) ------------------------------
async function subir(app) {
  const servidor = app.listen(0, "127.0.0.1");
  await once(servidor, "listening");
  return {
    url: `http://127.0.0.1:${servidor.address().port}`,
    fechar: () =>
      new Promise((resolve) => {
        servidor.closeAllConnections();
        servidor.close(resolve);
      }),
  };
}

const tokenDe = (payload) => jwt.sign(payload, process.env.JWT_SECRET);
const TOKENS = {
  empresa: tokenDe({ papel: "empresa", cnpj: CNPJ_A }),
  adm: tokenDe({ papel: "usuario", email: "adm@x.com", cnpj: CNPJ_A }),
  comum: tokenDe({ papel: "usuario", email: "comum@x.com", cnpj: CNPJ_A }),
  semEmpresa: tokenDe({ papel: "usuario", email: "adm@x.com" }), // ainda não escolheu empresa
};

function linhaDeAcesso(messageId, extra = {}) {
  return {
    messageId,
    placa: "BRA2E19",
    lado: "entrada",
    resultado: "liberado",
    motivo: "veiculo_vinculado",
    confianca: 0.97,
    capturadoEm: "2026-12-02T12:00:00Z",
    ...extra,
  };
}

test("relatório: empresa e adm veem; comum e usuário sem empresa recebem 403; sem login, 401", async (t) => {
  const originais = {
    buscarVinculo: UsuarioModel.buscarVinculo,
    listar: AcessoModel.listar,
    estatisticas: AcessoModel.estatisticas,
  };
  const chamadas = [];
  UsuarioModel.buscarVinculo = async (email) =>
    ({ "adm@x.com": { funcao: "adm", usuariosCadastram: true }, "comum@x.com": { funcao: "comum", usuariosCadastram: true } })[
      email
    ] ?? null;
  AcessoModel.listar = async (filtros) => {
    chamadas.push(filtros);
    return [];
  };
  AcessoModel.estatisticas = async ({ cnpj }) => ({ total: 0, cnpj });

  const app = express();
  app.use("/api/acessos", acessoRoutes);
  const api = await subir(app);
  t.after(async () => {
    Object.assign(UsuarioModel, { buscarVinculo: originais.buscarVinculo });
    Object.assign(AcessoModel, { listar: originais.listar, estatisticas: originais.estatisticas });
    await api.fechar();
  });

  const get = (rota, token) =>
    fetch(`${api.url}${rota}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });

  for (const rota of ["/api/acessos", "/api/acessos/estatisticas"]) {
    assert.equal((await get(rota, TOKENS.empresa)).status, 200, `empresa em ${rota}`);
    assert.equal((await get(rota, TOKENS.adm)).status, 200, `adm em ${rota}`);
    assert.equal((await get(rota, TOKENS.comum)).status, 403, `comum em ${rota}`);
    assert.equal((await get(rota, TOKENS.semEmpresa)).status, 403, `sem empresa em ${rota}`);
    assert.equal((await get(rota)).status, 401, `sem login em ${rota}`);
  }

  // o filtro é sempre o CNPJ do contexto, nunca um CNPJ vindo da URL
  await get(`/api/acessos?cnpj=${CNPJ_B}`, TOKENS.empresa);
  assert.ok(chamadas.length > 0 && chamadas.every((c) => c.cnpj === CNPJ_A));
  const est = await (await get(`/api/acessos/estatisticas?cnpj=${CNPJ_B}`, TOKENS.adm)).json();
  assert.equal(est.cnpj, CNPJ_A);
});

test("relatório: filtros, paginação e imagemUrl só quando a imagem existe", async (t) => {
  const original = AcessoModel.listar;
  const comImagem = "11111111-1111-4111-8111-111111111111";
  const semImagem = "22222222-2222-4222-8222-222222222222";
  fs.writeFileSync(path.join(PASTA_MOSAICOS, `${comImagem}.jpg`), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));

  let recebido = null;
  AcessoModel.listar = async (filtros) => {
    recebido = filtros;
    // 21 linhas: a 21ª só indica que há próxima página
    return [linhaDeAcesso(comImagem), ...Array.from({ length: 20 }, () => linhaDeAcesso(semImagem))];
  };

  const app = express();
  app.use("/api/acessos", acessoRoutes);
  const api = await subir(app);
  t.after(async () => {
    AcessoModel.listar = original;
    await api.fechar();
  });
  const get = (rota) => fetch(`${api.url}${rota}`, { headers: { Authorization: `Bearer ${TOKENS.empresa}` } });

  const antes = Date.now();
  const r = await get("/api/acessos?periodo=7d&resultado=negado&lado=saida&placa=bra-2e&pagina=3");
  assert.equal(r.status, 200);
  const corpo = await r.json();

  assert.equal(recebido.cnpj, CNPJ_A);
  assert.equal(recebido.resultado, "negado");
  assert.equal(recebido.lado, "saida");
  assert.equal(recebido.placa, "BRA2E");
  assert.equal(recebido.limite, 21);
  assert.equal(recebido.offset, 40);
  const seteDias = 7 * 24 * 60 * 60 * 1000;
  assert.ok(Math.abs(recebido.desde.getTime() - (antes - seteDias)) < 5000, "7d = últimos 7 dias");

  assert.equal(corpo.acessos.length, 20);
  assert.equal(corpo.temMais, true);
  assert.equal(corpo.pagina, 3);
  assert.match(corpo.acessos[0].imagemUrl, new RegExp(`^/api/mosaicos/${comImagem}\\?exp=\\d+&sig=[A-Za-z0-9_-]+$`));
  assert.equal(corpo.acessos[1].imagemUrl, null);
  assert.equal(corpo.acessos[0].capturadoEm, "2026-12-02T12:00:00Z");

  for (const ruim of ["periodo=30d", "resultado=talvez", "lado=meio", "pagina=0", "pagina=x"]) {
    assert.equal((await get(`/api/acessos?${ruim}`)).status, 400, ruim);
  }
});
