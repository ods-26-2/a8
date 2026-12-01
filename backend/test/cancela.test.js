// Testes das funções de cancela. Rodam sem equipamento nenhum:  npm test
const test = require("node:test");
const assert = require("node:assert/strict");

const {
  abrirCancela,
  fecharCancela,
  cancelaDoSourceId,
  descreverCancela,
  interpretarSourceId,
  registrarDriver,
  escolherDriver,
} = require("../src/cancela");
const { criarDriverSimulado } = require("../src/cancela/drivers/simulado");

function comDriver(valor, fn) {
  const antes = process.env.CANCELA_DRIVER;
  if (valor === undefined) delete process.env.CANCELA_DRIVER;
  else process.env.CANCELA_DRIVER = valor;
  return Promise.resolve(fn()).finally(() => {
    if (antes === undefined) delete process.env.CANCELA_DRIVER;
    else process.env.CANCELA_DRIVER = antes;
  });
}

test("o source_id da câmera decide a cancela: entrada ou saída", () => {
  assert.equal(cancelaDoSourceId("cam-entrada"), "entrada");
  assert.equal(cancelaDoSourceId("cam-saida"), "saida");
  assert.equal(cancelaDoSourceId("  CAM-ENTRADA "), "entrada", "ignora maiúsculas e espaços");
});

test("source_id com CNPJ: '<CNPJ>/cam-entrada' e '<CNPJ>/cam-saida'", () => {
  assert.deepEqual(interpretarSourceId("12345678000190/cam-entrada"), { tipo: "entrada", cnpj: "12345678000190" });
  assert.deepEqual(interpretarSourceId(" 12345678000190/CAM-SAIDA "), { tipo: "saida", cnpj: "12345678000190" });
  assert.deepEqual(interpretarSourceId("cam-entrada"), { tipo: "entrada", cnpj: null }, "formato antigo");
  assert.equal(cancelaDoSourceId("12345678000190/cam-saida"), "saida");
});

test("source_id desconhecido ou ausente gera erro claro, listando os conhecidos", () => {
  const variacoes = ["camera-saida", "saida", "cam-s", "123/cam-saida", "12345678000190/cam-garagem", "a/b/c", "12345678000190/"];
  for (const ruim of ["cam-garagem", "", undefined, null, 5, ...variacoes]) {
    assert.throws(() => cancelaDoSourceId(ruim), /sem cancela associada.*cam-entrada.*cam-saida/);
  }
});

test("o driver simulado só escreve no log e não aciona nada", async () => {
  const linhas = [];
  const d = criarDriverSimulado({ log: (m) => linhas.push(m) });
  await d.abrir("entrada");
  await d.fechar("saida");
  assert.equal(linhas.length, 2);
  assert.match(linhas[0], /\[CANCELA\] ABRIR\s+cancela=entrada/);
  assert.match(linhas[1], /\[CANCELA\] FECHAR cancela=saida/);
  assert.match(linhas[0], /simulado/);
});

test("abrirCancela e fecharCancela usam o driver simulado por padrão", async () => {
  await comDriver(undefined, async () => {
    const a = await abrirCancela("cam-entrada");
    assert.equal(a.acao, "abrir");
    assert.equal(a.cancela, "entrada");
    assert.equal(a.sourceId, "cam-entrada");
    assert.equal(a.driver, "simulado");
    assert.ok(!Number.isNaN(Date.parse(a.em)));

    const f = await fecharCancela("cam-saida");
    assert.equal(f.acao, "fechar");
    assert.equal(f.cancela, "saida");
    assert.equal(f.driver, "simulado");
  });
});

test("câmera desconhecida: nenhuma cancela é acionada", async () => {
  const chamadas = [];
  registrarDriver("espiao", () => ({
    nome: "espiao",
    async abrir(c) {
      chamadas.push(c);
    },
    async fechar(c) {
      chamadas.push(c);
    },
  }));
  await comDriver("espiao", async () => {
    await assert.rejects(abrirCancela("cam-garagem"), /sem cancela associada/);
    await assert.rejects(fecharCancela(undefined), /sem cancela associada/);
  });
  assert.deepEqual(chamadas, []);
});

test("um driver novo entra sem mudar o restante do código e recebe 'entrada' ou 'saida'", async () => {
  const chamadas = [];
  registrarDriver("falso", () => ({
    nome: "falso",
    async abrir(cancela) {
      chamadas.push(["abrir", cancela]);
    },
    async fechar(cancela) {
      chamadas.push(["fechar", cancela]);
    },
  }));
  await comDriver("falso", async () => {
    const a = await abrirCancela("cam-entrada");
    await fecharCancela("cam-saida");
    assert.equal(a.driver, "falso");
  });
  assert.deepEqual(chamadas, [
    ["abrir", "entrada"],
    ["fechar", "saida"],
  ]);
});

test("CANCELA_DRIVER desconhecido gera erro claro, listando os disponíveis", async () => {
  await comDriver("modbus", async () => {
    await assert.rejects(abrirCancela("cam-entrada"), /CANCELA_DRIVER inválido: 'modbus'.*simulado/);
    assert.throws(() => escolherDriver({ CANCELA_DRIVER: "x" }), /inválido/);
  });
});

test("falha do driver propaga o erro (quem chamou decide o que fazer)", async () => {
  registrarDriver("quebrado", () => ({
    nome: "quebrado",
    async abrir() {
      throw new Error("sem resposta da cancela");
    },
    async fechar() {},
  }));
  await comDriver("quebrado", async () => {
    await assert.rejects(abrirCancela("cam-entrada"), /sem resposta da cancela/);
  });
});

test("log da cancela: nome da empresa pelo CNPJ ou 'genérica' sem CNPJ", async () => {
  const nomes = { "12345678000190": "Condomínio Sol" };
  const nomeDaEmpresa = async (cnpj) => nomes[cnpj] || null;
  assert.equal(
    await descreverCancela("12345678000190/cam-entrada", nomeDaEmpresa),
    "cancela de entrada da empresa Condomínio Sol"
  );
  assert.equal(await descreverCancela("cam-saida", nomeDaEmpresa), "cancela de saída genérica");
  assert.equal(
    await descreverCancela("98765432000110/cam-saida", nomeDaEmpresa),
    "cancela de saída da empresa de CNPJ 98765432000110 (não encontrada no banco)"
  );
  const bancoFora = async () => {
    throw new Error("banco fora do ar");
  };
  assert.equal(
    await descreverCancela("12345678000190/cam-entrada", bancoFora),
    "cancela de entrada da empresa de CNPJ 12345678000190",
    "falha do banco não impede o log"
  );
});

test("o driver recebe 'entrada'/'saida' e o texto; o simulado escreve 'foi aberta'/'foi fechada'", async () => {
  const chamadas = [];
  registrarDriver("espiao-texto", () => ({
    nome: "espiao-texto",
    async abrir(cancela, descricao) {
      chamadas.push(["abrir", cancela, descricao]);
    },
    async fechar(cancela, descricao) {
      chamadas.push(["fechar", cancela, descricao]);
    },
  }));
  const nomeDaEmpresa = async () => "Condomínio Sol";
  await comDriver("espiao-texto", async () => {
    const a = await abrirCancela("12345678000190/cam-entrada", { nomeDaEmpresa });
    assert.equal(a.cancela, "entrada");
    assert.equal(a.cnpj, "12345678000190");
    assert.equal(a.descricao, "cancela de entrada da empresa Condomínio Sol");
    await fecharCancela("cam-saida", { nomeDaEmpresa });
  });
  assert.deepEqual(chamadas, [
    ["abrir", "entrada", "cancela de entrada da empresa Condomínio Sol"],
    ["fechar", "saida", "cancela de saída genérica"],
  ]);

  const linhas = [];
  const d = criarDriverSimulado({ log: (m) => linhas.push(m) });
  await d.abrir("entrada", "cancela de entrada da empresa Condomínio Sol");
  await d.fechar("saida", "cancela de saída genérica");
  assert.match(linhas[0], /^\[CANCELA\] cancela de entrada da empresa Condomínio Sol foi aberta \(simulado/);
  assert.match(linhas[1], /^\[CANCELA\] cancela de saída genérica foi fechada \(simulado/);
});
