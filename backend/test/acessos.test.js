// Testes do registro de acessos, do relatório e das estatísticas. Rodam sem Kafka e sem MySQL:  npm test
process.env.JWT_SECRET = "segredo-de-teste";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { once } = require("node:events");
const express = require("express");
const jwt = require("jsonwebtoken");

const pool = require("../src/config/database");
const PlacaModel = require("../src/models/PlacaModel");
const AcessoModel = require("../src/models/AcessoModel");
const UsuarioModel = require("../src/models/UsuarioModel");
const { processarMensagem, decidir, RESULTADO } = require("../src/kafka/processarLeituraPlaca");
const { iniciarConsumidorPlacas, lerConfig } = require("../src/kafka/consumidorPlacas");
const { inicioDoPeriodo, montarSerie } = require("../src/controllers/AcessoController");
const acessoRoutes = require("../src/routes/acessoRoutes");

const TOPICO = "ods.i7.plate_read";
const CNPJ_A = "12345678000190";
const CNPJ_B = "98765432000110";
const SP = "America/Sao_Paulo";
const CONFIG = { topico: TOPICO, confiancaMinima: 0.9, fusoHorario: SP };
const LOG_MUDO = { log() {}, warn() {}, error() {} };

function fixture(nome) {
  return JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", nome), "utf8"));
}
const carro = () => fixture("evento-i7-carro-mercosul.json"); // BRA2E19, 0,97, cam-entrada, 11:34:44Z
const moto = () => fixture("evento-i7-moto-antiga.json"); // MSA2398, 0,62
const naCamera = (ev, sourceId) => ({ ...ev, source_id: sourceId });
const bytes = (obj) => Buffer.from(JSON.stringify(obj), "utf8");

// Modelo falso que responde true/false, como o PlacaModel. Com `cnpj` na consulta, só vale o que
// for daquele CNPJ; sem ele (câmera no formato antigo), vale qualquer empresa.
function modeloFalso({ vinculadas = [], convidados = [] } = {}) {
  const daEmpresa = (item, cnpj) => !cnpj || item.cnpj === cnpj;
  return {
    consultas: 0,
    async placaVinculadaAEmpresa(placa, cnpj = null) {
      this.consultas += 1;
      return vinculadas.some((v) => v.placa === placa && daEmpresa(v, cnpj));
    },
    async convidadoCadastrado(placa, cnpj = null) {
      this.consultas += 1;
      return convidados.some((c) => c.placa === placa && daEmpresa(c, cnpj));
    },
    async convidadoNoPeriodo(placa, local, cnpj = null) {
      this.consultas += 1;
      return convidados.some(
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
  const modelo = modeloFalso({ vinculadas: [{ placa: "BRA2E19", cnpj: CNPJ_A }] });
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
  const modelo = modeloFalso({ vinculadas: [{ placa: "BRA2E19", cnpj: CNPJ_B }] }); // placa é de outra empresa
  const r = await processar(naCamera(carro(), `${CNPJ_A}/cam-entrada`), modelo, { registro: reg });
  assert.equal(r.resultado, RESULTADO.NEGADO);
  assert.equal(reg.gravados[0].cnpj, CNPJ_A);
  assert.equal(reg.gravados[0].motivo, "nao_cadastrado");
});

test("câmera <CNPJ>/cam-entrada: registrado com esse CNPJ (vinculado, convidado e não cadastrado)", async () => {
  const camera = `${CNPJ_B}/cam-entrada`;
  // o evento é 08:34:44 em São Paulo
  const casos = [
    [modeloFalso({ vinculadas: [{ placa: "BRA2E19", cnpj: CNPJ_B }] }), "veiculo_vinculado"],
    [
      modeloFalso({ convidados: [{ placa: "BRA2E19", cnpj: CNPJ_B, entrada: "2026-11-04 08:00:00", saida: null }] }),
      "convidado_no_periodo",
    ],
    [modeloFalso(), "nao_cadastrado"],
  ];
  for (const [modelo, motivo] of casos) {
    const reg = registroFalso();
    const r = await processar(naCamera(carro(), camera), modelo, { registro: reg });
    assert.equal(r.motivo, motivo);
    assert.equal(reg.gravados[0].cnpj, CNPJ_B, motivo);
    assert.equal(reg.gravados[0].sourceId, camera);
  }
});

test("câmera cam-entrada (sem CNPJ) e placa vinculada: liberado, registrado com cnpj null", async () => {
  const reg = registroFalso();
  const modelo = modeloFalso({ vinculadas: [{ placa: "BRA2E19", cnpj: CNPJ_B }] });
  const r = await processar(naCamera(carro(), "cam-entrada"), modelo, { registro: reg });
  assert.equal(r.resultado, RESULTADO.LIBERADO, "a decisão não muda: procura em qualquer empresa");
  assert.equal(r.motivo, "veiculo_vinculado");
  assert.equal(reg.gravados.length, 1, "a linha continua gravada (auditoria)");
  assert.equal(reg.gravados[0].cnpj, null, "sem CNPJ na câmera, a leitura não é de nenhuma empresa");
  assert.equal(reg.gravados[0].lado, "entrada");

  // convidado fora do período, também no formato antigo: negado e cnpj null
  const reg2 = registroFalso();
  const conv = modeloFalso({
    convidados: [{ placa: "BRA2E19", cnpj: CNPJ_B, entrada: "2026-11-05 08:00:00", saida: null }],
  });
  const f = await processar(naCamera(carro(), "cam-entrada"), conv, { registro: reg2 });
  assert.equal(f.motivo, "convidado_fora_do_periodo");
  assert.equal(reg2.gravados[0].cnpj, null);
});

test("formato antigo e placa não cadastrada: grava com CNPJ null", async () => {
  const reg = registroFalso();
  const r = await processar(naCamera(carro(), "cam-entrada"), modeloFalso(), { registro: reg });
  assert.equal(r.resultado, RESULTADO.NEGADO);
  assert.equal(reg.gravados[0].cnpj, null);
  assert.equal(reg.gravados[0].lado, "entrada");
});

test("saída e baixa confiança: lado e CNPJ da câmera, sem consultar placas", async () => {
  const reg = registroFalso();
  const modelo = modeloFalso();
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
  await processar(naCamera(carro(), "camera-saida"), modeloFalso(), { registro: reg });
  assert.equal(reg.gravados[0].lado, null);
  assert.equal(reg.gravados[0].cnpj, null);
});

test("sem deps.registro nada muda; decidir devolve só { resultado, motivo }", async () => {
  const modelo = () => modeloFalso({ vinculadas: [{ placa: "BRA2E19", cnpj: CNPJ_A }] });
  const reg = registroFalso();
  const com = await processar(naCamera(carro(), `${CNPJ_A}/cam-entrada`), modelo(), { registro: reg });
  const sem = await processar(naCamera(carro(), `${CNPJ_A}/cam-entrada`), modelo());
  assert.deepEqual(com, sem, "o registro não muda o retorno");

  const leitura = { placa: "BRA2E19", confianca: 0.97, sourceId: "cam-entrada", capturadoEm: "2026-11-04T11:34:44.886Z" };
  assert.deepEqual(await decidir(leitura, modelo(), CONFIG), { resultado: "liberado", motivo: "veiculo_vinculado" });
});

test("mensagem descartada não é gravada", async () => {
  const reg = registroFalso();
  const ruim = carro();
  delete ruim.occurred_at;
  const r = await processar(ruim, modeloFalso(), { registro: reg });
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
  const modelo = modeloFalso({ vinculadas: [{ placa: "BRA2E19", cnpj: CNPJ_A }] });
  await assert.rejects(
    processar(naCamera(carro(), `${CNPJ_A}/cam-entrada`), modelo, { registro, acionador }),
    /banco fora do ar/
  );
  assert.deepEqual(ordem, ["cancela", "registro"]);
});

// ------------------------------ PlacaModel (pool falso) ------------------------------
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
    return [achadas.slice(0, 1).map(() => ({ 1: 1 }))];
  };
}

test("PlacaModel responde true/false; no formato antigo o registro fica com CNPJ null", async (t) => {
  const original = pool.query;
  t.after(() => (pool.query = original));
  pool.query = bancoFalso({
    empresa: [{ placa: "BRA2E19", f_CNPJ: CNPJ_A }],
    convidados: [{ placa: "MSA2398", f_CNPJ: CNPJ_B, entrada: "2026-11-04 08:00:00", saida: null }],
  });

  assert.equal(await PlacaModel.placaVinculadaAEmpresa("BRA2E19", CNPJ_A), true);
  assert.equal(await PlacaModel.placaVinculadaAEmpresa("BRA2E19"), true);
  assert.equal(await PlacaModel.placaVinculadaAEmpresa("BRA2E19", CNPJ_B), false);
  assert.equal(await PlacaModel.convidadoNoPeriodo("MSA2398", "2026-11-04 09:00:00"), true);
  assert.equal(await PlacaModel.convidadoNoPeriodo("MSA2398", "2026-11-04 07:00:00"), false);
  assert.equal(await PlacaModel.convidadoCadastrado("MSA2398", CNPJ_B), true);
  assert.equal(await PlacaModel.convidadoCadastrado("ZZZ9Z99"), false);

  const decidirCom = async (ev) => (await processar(ev, PlacaModel)).motivo;
  assert.equal(await decidirCom(naCamera(carro(), `${CNPJ_A}/cam-entrada`)), "veiculo_vinculado");
  assert.equal(await decidirCom(naCamera(carro(), `${CNPJ_B}/cam-entrada`)), "nao_cadastrado");
  assert.equal(await decidirCom(naCamera(carro(), "cam-entrada")), "veiculo_vinculado");

  const motoConfiavel = moto();
  motoConfiavel.payload.confidence = 0.95; // o evento é 08:34:44 em São Paulo
  assert.equal(await decidirCom(naCamera(motoConfiavel, `${CNPJ_B}/cam-entrada`)), "convidado_no_periodo");
  assert.equal(await decidirCom(naCamera(motoConfiavel, `${CNPJ_A}/cam-entrada`)), "nao_cadastrado");

  // formato antigo: liberado, mas a leitura não é de nenhuma empresa
  const reg = registroFalso();
  const r = await processar(naCamera(motoConfiavel, "cam-entrada"), PlacaModel, { registro: reg });
  assert.equal(r.motivo, "convidado_no_periodo");
  assert.equal(reg.gravados[0].cnpj, null);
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

test("AcessoModel: a lista e o link novo só trazem leituras com imagem (INNER JOIN Mosaico)", async (t) => {
  const original = pool.query;
  t.after(() => (pool.query = original));
  const chamadas = [];
  pool.query = async (sql, params) => {
    chamadas.push({ sql, params });
    return [sql.includes("SELECT 1") ? [] : [{ messageId: "x", confianca: "0.9700" }]];
  };

  const lista = await AcessoModel.listar({ cnpj: CNPJ_A, desde: new Date("2026-12-01T03:00:00Z"), limite: 21, offset: 20 });
  assert.match(chamadas[0].sql, /FROM Acesso a\s+INNER JOIN Mosaico m ON m\.message_id = a\.message_id/);
  assert.match(chamadas[0].sql, /ORDER BY a\.capturado_em DESC, a\.id DESC/);
  assert.deepEqual(chamadas[0].params, [CNPJ_A, "2026-12-01 03:00:00", 21, 20]);
  assert.equal(lista[0].confianca, 0.97);

  assert.equal(await AcessoModel.temImagem({ cnpj: CNPJ_A, messageId: "x" }), false);
  assert.match(chamadas[1].sql, /INNER JOIN Mosaico/);
  assert.deepEqual(chamadas[1].params, ["x", CNPJ_A]);
});

test("AcessoModel.listar: dono e convidadoDe por subconsulta no CNPJ da leitura, sem LEFT JOIN", async (t) => {
  const original = pool.query;
  t.after(() => (pool.query = original));
  let sql = "";
  pool.query = async (s) => {
    sql = s;
    return [[{ messageId: "x", confianca: null, dono: "Ana, Bruno", convidadoDe: null }]];
  };

  const [linha] = await AcessoModel.listar({ cnpj: CNPJ_A, desde: new Date("2026-12-01T03:00:00Z") });
  for (const [tabela, campo] of [
    ["Veiculo_Empresa", "dono"],
    ["Veiculo_Convidado", "convidadoDe"],
  ]) {
    const subconsulta = new RegExp(
      `\\(SELECT GROUP_CONCAT\\(DISTINCT (.+) ORDER BY \\1 SEPARATOR ', '\\)\\s+FROM ${tabela} v\\s+` +
        `INNER JOIN Usuario u ON u\\.email = v\\.fkemail\\s+` +
        `WHERE v\\.placa = a\\.placa AND v\\.f_CNPJ = a\\.f_CNPJ\\) AS ${campo}`
    );
    assert.match(sql, subconsulta, campo);
  }
  assert.ok(sql.includes("COALESCE(NULLIF(TRIM(u.Nome), ''), u.email)"), "sem Nome, o email");
  assert.doesNotMatch(sql, /LEFT JOIN/, "um veículo com dois donos não duplica a linha da lista");
  assert.doesNotMatch(sql, /data_entrada|data_saida/, "convite em qualquer período");
  assert.deepEqual(linha, { messageId: "x", confianca: null, dono: "Ana, Bruno", convidadoDe: null });
});

test("AcessoModel.estatisticas: sem JOIN com Mosaico e com a contagem por hora UTC", async (t) => {
  const original = pool.query;
  t.after(() => (pool.query = original));
  const sqls = [];
  pool.query = async (sql) => {
    sqls.push(sql);
    if (sql.includes("COUNT(*) AS total,")) return [[{ total: 3, liberados: "2", negados: "1", baixaConfianca: null }]];
    if (sql.includes("DATE_FORMAT")) return [[{ hora: "2026-12-04 12:00:00", resultado: "liberado", total: 2 }]];
    return [[]];
  };
  const e = await AcessoModel.estatisticas({ cnpj: CNPJ_A, desde: new Date("2026-12-04T03:00:00Z") });
  assert.equal(e.total, 3);
  assert.equal(e.baixaConfianca, 0);
  assert.deepEqual(e.porHora, [{ hora: "2026-12-04 12:00:00", resultado: "liberado", total: 2 }]);
  assert.ok(sqls.every((s) => !s.includes("Mosaico")), "conta leituras com e sem imagem");
  assert.ok(sqls.some((s) => s.includes("DATE_FORMAT(a.capturado_em, '%Y-%m-%d %H:00:00')")));
  assert.ok(sqls.every((s) => !s.includes("CONVERT_TZ")));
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
    modelo: modeloFalso({ vinculadas: [{ placa: "BRA2E19", cnpj: CNPJ_A }] }),
    registro: reg,
    acionador,
    log: LOG_MUDO,
  });
  await run.eachMessage({ message: { value: bytes(naCamera(carro(), `${CNPJ_A}/cam-entrada`)) } });
  assert.equal(reg.gravados.length, 1);
  assert.equal(reg.gravados[0].cnpj, CNPJ_A);
  await c.parar();
});

// ------------------------------ períodos ------------------------------
test("período: 'hoje' começa à meia-noite de São Paulo", () => {
  const agora = Date.parse("2026-12-02T18:00:00.123Z"); // 15:00 em São Paulo
  assert.equal(inicioDoPeriodo("hoje", agora, SP).toISOString(), "2026-12-02T03:00:00.000Z");
  // 23:30 do dia 1 em São Paulo ainda é o dia 1, embora em UTC já seja dia 2
  const tarde = Date.parse("2026-12-02T02:30:00.000Z");
  assert.equal(inicioDoPeriodo("hoje", tarde, SP).toISOString(), "2026-12-01T03:00:00.000Z");
});

test("período: '7d' e '30d' começam à meia-noite local de 6 e de 29 dias atrás", () => {
  const agora = Date.parse("2026-12-02T18:00:00.123Z"); // 02/12 15:00 em São Paulo
  assert.equal(inicioDoPeriodo("7d", agora, SP).toISOString(), "2026-11-26T03:00:00.000Z");
  assert.equal(inicioDoPeriodo("30d", agora, SP).toISOString(), "2026-11-03T03:00:00.000Z");
  // 01/12 23:30 em São Paulo (02/12 em UTC): os 7 dias contam a partir do dia 1
  const tarde = Date.parse("2026-12-02T02:30:00.000Z");
  assert.equal(inicioDoPeriodo("7d", tarde, SP).toISOString(), "2026-11-25T03:00:00.000Z");
  assert.equal(inicioDoPeriodo("30d", tarde, SP).toISOString(), "2026-11-02T03:00:00.000Z");
  // outro fuso
  assert.equal(inicioDoPeriodo("7d", agora, "UTC").toISOString(), "2026-11-26T00:00:00.000Z");
});

// ------------------------------ série do gráfico (montarSerie) ------------------------------
const somaDa = (serie) => serie.reduce((s, p) => s + p.liberados + p.negados + p.baixaConfianca, 0);

test("montarSerie 'hoje': um ponto por hora local, de 00h até a hora atual", () => {
  const agoraMs = Date.parse("2026-12-04T17:20:00Z"); // 14:20 em São Paulo
  const linhas = [
    { hora: "2026-12-04 12:00:00", resultado: "liberado", total: 3 }, // 09h local
    { hora: "2026-12-04 12:00:00", resultado: "negado", total: 1 },
    { hora: "2026-12-04 03:00:00", resultado: "baixa_confianca", total: 2 }, // 00h local
  ];
  const { agrupamento, serie } = montarSerie({ periodo: "hoje", linhas, agoraMs, fuso: SP });

  assert.equal(agrupamento, "hora");
  assert.equal(serie.length, 15);
  assert.deepEqual(serie[0], { inicio: "2026-12-04T03:00:00Z", rotulo: "00h", liberados: 0, negados: 0, baixaConfianca: 2 });
  assert.deepEqual(serie[9], { inicio: "2026-12-04T12:00:00Z", rotulo: "09h", liberados: 3, negados: 1, baixaConfianca: 0 });
  assert.equal(serie[14].rotulo, "14h");
  assert.equal(serie[14].inicio, "2026-12-04T17:00:00Z");
  assert.equal(somaDa(serie), 6);
});

test("montarSerie '7d' tem 7 pontos por dia (contando hoje); '30d' tem 30", () => {
  const agoraMs = Date.parse("2026-12-04T17:20:00Z");
  const sete = montarSerie({ periodo: "7d", linhas: [], agoraMs, fuso: SP });
  assert.equal(sete.agrupamento, "dia");
  assert.deepEqual(
    sete.serie.map((p) => p.rotulo),
    ["28/11", "29/11", "30/11", "01/12", "02/12", "03/12", "04/12"]
  );
  assert.equal(sete.serie[0].inicio, "2026-11-28T03:00:00Z");
  assert.equal(sete.serie[0].inicio, inicioDoPeriodo("7d", agoraMs, SP).toISOString().replace(".000Z", "Z"));

  const trinta = montarSerie({ periodo: "30d", linhas: [], agoraMs, fuso: SP });
  assert.equal(trinta.serie.length, 30);
  assert.equal(trinta.serie[0].rotulo, "05/11");
  assert.equal(trinta.serie[29].rotulo, "04/12");
});

test("montarSerie: leitura às 02:30 UTC de 05/12 cai no ponto das 23h de 04/12 em São Paulo", () => {
  // o SQL agrupa por hora UTC: 02:30 vira '2026-12-05 02:00:00'
  const linhas = [{ hora: "2026-12-05 02:00:00", resultado: "liberado", total: 1 }];

  const hoje = montarSerie({ periodo: "hoje", linhas, agoraMs: Date.parse("2026-12-05T02:45:00Z"), fuso: SP });
  assert.equal(hoje.serie.length, 24, "04/12 23:45 em São Paulo: 00h a 23h");
  assert.deepEqual(hoje.serie[23], { inicio: "2026-12-05T02:00:00Z", rotulo: "23h", liberados: 1, negados: 0, baixaConfianca: 0 });

  const semana = montarSerie({ periodo: "7d", linhas, agoraMs: Date.parse("2026-12-05T15:00:00Z"), fuso: SP });
  const dia4 = semana.serie.find((p) => p.rotulo === "04/12");
  assert.equal(dia4.liberados, 1);
  assert.equal(semana.serie.find((p) => p.rotulo === "05/12").liberados, 0);
});

test("montarSerie: pontos sem leitura vêm com zero (e sem linhas, tudo zero)", () => {
  const agoraMs = Date.parse("2026-12-04T17:20:00Z");
  const vazio = montarSerie({ periodo: "30d", agoraMs, fuso: SP });
  assert.ok(vazio.serie.every((p) => p.liberados === 0 && p.negados === 0 && p.baixaConfianca === 0));

  const { serie } = montarSerie({
    periodo: "7d",
    linhas: [{ hora: "2026-12-02 15:00:00", resultado: "negado", total: 4 }],
    agoraMs,
    fuso: SP,
  });
  assert.deepEqual(
    serie.map((p) => p.negados),
    [0, 0, 0, 0, 4, 0, 0]
  );
  assert.equal(somaDa(serie), 4);
});

// ------------------------------ rotas (Express real, modelos falsos) ------------------------------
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
  empresaB: tokenDe({ papel: "empresa", cnpj: CNPJ_B }),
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

// troca métodos dos modelos durante o teste e devolve como estavam no fim
function trocar(t, alvo, metodos) {
  const originais = Object.fromEntries(Object.keys(metodos).map((k) => [k, alvo[k]]));
  Object.assign(alvo, metodos);
  t.after(() => Object.assign(alvo, originais));
}

const VINCULOS = { "adm@x.com": { funcao: "adm", usuariosCadastram: true }, "comum@x.com": { funcao: "comum", usuariosCadastram: true } };

const ID_A = "11111111-1111-4111-8111-111111111111"; // leitura da empresa A, com imagem
const ID_B = "22222222-2222-4222-8222-222222222222"; // leitura da empresa B, com imagem

test("relatório e estatísticas: empresa e adm veem; comum e usuário sem empresa recebem 403; sem login, 401", async (t) => {
  const chamadas = [];
  trocar(t, UsuarioModel, { buscarVinculo: async (email) => VINCULOS[email] ?? null });
  trocar(t, AcessoModel, {
    listar: async (filtros) => {
      chamadas.push(filtros);
      return [];
    },
    estatisticas: async ({ cnpj }) => ({ total: 0, cnpj, porHora: [] }),
    temImagem: async () => true,
  });

  const app = express();
  app.use("/api/acessos", acessoRoutes);
  const api = await subir(app);
  t.after(() => api.fechar());

  const get = (rota, token) =>
    fetch(`${api.url}${rota}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });

  for (const rota of ["/api/acessos", "/api/acessos/estatisticas", `/api/acessos/${ID_A}/imagem`]) {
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

test("relatório: filtros, paginação e imagemUrl sempre preenchida (a lista só traz leituras com imagem)", async (t) => {
  let recebido = null;
  trocar(t, AcessoModel, {
    listar: async (filtros) => {
      recebido = filtros;
      // 21 linhas: a 21ª só indica que há próxima página
      return Array.from({ length: 21 }, (_, i) => linhaDeAcesso(`${String(i).padStart(8, "0")}-1111-4111-8111-111111111111`));
    },
  });

  const app = express();
  app.use("/api/acessos", acessoRoutes);
  const api = await subir(app);
  t.after(() => api.fechar());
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
  assert.equal(recebido.desde.getTime(), inicioDoPeriodo("7d", antes).getTime(), "7d = meia-noite local de 6 dias atrás");

  assert.equal(corpo.acessos.length, 20);
  assert.equal(corpo.temMais, true);
  assert.equal(corpo.pagina, 3);
  for (const a of corpo.acessos) {
    assert.match(a.imagemUrl, new RegExp(`^/api/mosaicos/${a.messageId}\\?exp=\\d+&sig=[A-Za-z0-9_-]+$`));
  }
  const exp = Number(new URL(corpo.acessos[0].imagemUrl, "http://x").searchParams.get("exp"));
  assert.ok(Math.abs(exp - (antes / 1000 + 3600)) < 5, "o link vale 60 minutos");
  assert.equal(corpo.acessos[0].capturadoEm, "2026-12-02T12:00:00Z");

  for (const ruim of ["periodo=30d", "resultado=talvez", "lado=meio", "pagina=0", "pagina=x"]) {
    assert.equal((await get(`/api/acessos?${ruim}`)).status, 400, ruim);
  }
});

test("relatório: dono e convidadoDe vão para o app como o model devolve (null sem cadastro)", async (t) => {
  const id = (n) => `${String(n).padStart(8, "0")}-3333-4333-8333-333333333333`;
  trocar(t, AcessoModel, {
    listar: async () => [
      linhaDeAcesso(id(1), { dono: "Ana, Bruno", convidadoDe: null }),
      linhaDeAcesso(id(2), { dono: null, convidadoDe: "Gabriel" }),
      linhaDeAcesso(id(3), { dono: null, convidadoDe: null }),
    ],
  });

  const app = express();
  app.use("/api/acessos", acessoRoutes);
  const api = await subir(app);
  t.after(() => api.fechar());
  const r = await fetch(`${api.url}/api/acessos`, { headers: { Authorization: `Bearer ${TOKENS.empresa}` } });
  assert.equal(r.status, 200);

  const { acessos } = await r.json();
  assert.deepEqual(
    acessos.map(({ dono, convidadoDe }) => ({ dono, convidadoDe })),
    [
      { dono: "Ana, Bruno", convidadoDe: null },
      { dono: null, convidadoDe: "Gabriel" },
      { dono: null, convidadoDe: null },
    ]
  );
});

test("link novo da imagem: 200 para a leitura da empresa; 404 para a de outra empresa; 400 sem UUID", async (t) => {
  const leituras = { [ID_A]: CNPJ_A, [ID_B]: CNPJ_B }; // message_id -> empresa (todas com imagem)
  const consultas = [];
  trocar(t, AcessoModel, {
    temImagem: async ({ cnpj, messageId }) => {
      consultas.push({ cnpj, messageId });
      return leituras[messageId] === cnpj;
    },
  });

  const app = express();
  app.use("/api/acessos", acessoRoutes);
  const api = await subir(app);
  t.after(() => api.fechar());
  const get = (rota, token = TOKENS.empresa) => fetch(`${api.url}${rota}`, { headers: { Authorization: `Bearer ${token}` } });

  const ok = await get(`/api/acessos/${ID_A.toUpperCase()}/imagem`);
  assert.equal(ok.status, 200);
  const { imagemUrl } = await ok.json();
  assert.match(imagemUrl, new RegExp(`^/api/mosaicos/${ID_A}\\?exp=\\d+&sig=[A-Za-z0-9_-]+$`));
  assert.deepEqual(consultas[0], { cnpj: CNPJ_A, messageId: ID_A }, "id em minúsculas e CNPJ do contexto");

  const deOutra = await get(`/api/acessos/${ID_B}/imagem`);
  assert.equal(deOutra.status, 404, "leitura de outra empresa");
  assert.equal("imagemUrl" in (await deOutra.json()), false);
  assert.equal((await get(`/api/acessos/${ID_B}/imagem`, TOKENS.empresaB)).status, 200, "a dona vê");
  assert.equal((await get("/api/acessos/33333333-3333-4333-8333-333333333333/imagem")).status, 404, "sem imagem");

  assert.equal((await get("/api/acessos/nao-e-uuid/imagem")).status, 400);
  assert.equal(consultas.length, 4, "id inválido nem chega ao banco");
});

test("estatísticas: hoje, 7d e 30d com agrupamento e série; período inválido dá 400", async (t) => {
  const recebidos = [];
  trocar(t, AcessoModel, {
    estatisticas: async (filtros) => {
      recebidos.push(filtros);
      return {
        total: 1,
        liberados: 1,
        negados: 0,
        baixaConfianca: 0,
        entradas: 1,
        saidas: 0,
        porMotivo: { veiculo_vinculado: 1 },
        placasMaisFrequentes: [{ placa: "BRA2E19", total: 1 }],
        porHora: [{ hora: new Date().toISOString().slice(0, 13).replace("T", " ") + ":00:00", resultado: "liberado", total: 1 }],
      };
    },
  });

  const app = express();
  app.use("/api/acessos", acessoRoutes);
  const api = await subir(app);
  t.after(() => api.fechar());
  const get = (rota) => fetch(`${api.url}${rota}`, { headers: { Authorization: `Bearer ${TOKENS.adm}` } });
  trocar(t, UsuarioModel, { buscarVinculo: async (email) => VINCULOS[email] ?? null });

  for (const [periodo, agrupamento, pontos] of [["hoje", "hora", null], ["7d", "dia", 7], ["30d", "dia", 30]]) {
    const antes = Date.now();
    const r = await get(`/api/acessos/estatisticas?periodo=${periodo}`);
    assert.equal(r.status, 200, periodo);
    const corpo = await r.json();
    for (const campo of ["total", "liberados", "negados", "baixaConfianca", "entradas", "saidas", "porMotivo", "placasMaisFrequentes"]) {
      assert.ok(campo in corpo, `${periodo}: ${campo}`);
    }
    assert.equal("porHora" in corpo, false, "a contagem crua não vai para o app");
    assert.equal(corpo.agrupamento, agrupamento);
    if (pontos) assert.equal(corpo.serie.length, pontos);
    assert.equal(somaDa(corpo.serie), 1, `${periodo}: a leitura entra na série`);
    assert.equal(recebidos.at(-1).desde.getTime(), inicioDoPeriodo(periodo, antes).getTime());
  }

  for (const ruim of ["1d", "90d", "x"]) {
    assert.equal((await get(`/api/acessos/estatisticas?periodo=${ruim}`)).status, 400, ruim);
  }
});
