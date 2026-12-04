// Testes da limpeza de imagens e acessos antigos. Rodam sem banco:  npm test
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { criarLimpeza, iniciarLimpeza } = require("../src/acessos/limpeza");

const AGORA = Date.parse("2026-12-02T15:00:00.000Z");
const MINUTO = 60 * 1000;
const DIA = 24 * 60 * MINUTO;

function pastaTemporaria(t) {
  const pasta = fs.mkdtempSync(path.join(os.tmpdir(), "a8-limpeza-"));
  t.after(() => fs.rmSync(pasta, { recursive: true, force: true }));
  return pasta;
}

// cria o arquivo com mtime = AGORA - idadeMs
function arquivo(pasta, nome, idadeMs) {
  const caminho = path.join(pasta, nome);
  fs.writeFileSync(caminho, "x");
  const quando = new Date(AGORA - idadeMs);
  fs.utimesSync(caminho, quando, quando);
}

function modeloFalso(apagadas = 0) {
  return {
    limites: [],
    async apagarAnterioresA(limite) {
      this.limites.push(limite);
      return apagadas;
    },
  };
}

function logFalso() {
  return { linhas: [], erros: [], log(m) { this.linhas.push(m); }, error(m) { this.erros.push(m); } };
}

const config = (pasta) => ({ mosaicosDir: pasta, mosaicoRetencaoMin: 60, acessoRetencaoDias: 7 });

test("apaga imagens e .tmp mais velhos que a retenção; os recentes e outros arquivos ficam", async (t) => {
  const pasta = pastaTemporaria(t);
  arquivo(pasta, "velha.jpg", 2 * 60 * MINUTO);
  arquivo(pasta, "velha.jpg.a1b2c3d4.tmp", 2 * 60 * MINUTO);
  arquivo(pasta, "quase.jpg", 59 * MINUTO);
  arquivo(pasta, "nova.jpg", 0);
  arquivo(pasta, "anotacao.txt", 5 * DIA);

  const modelo = modeloFalso(3);
  const log = logFalso();
  const r = await criarLimpeza({ config: config(pasta), modelo, agora: () => AGORA, log }).executar();

  assert.deepEqual(r, { imagens: 2, acessos: 3 });
  assert.deepEqual(fs.readdirSync(pasta).sort(), ["anotacao.txt", "nova.jpg", "quase.jpg"]);
  assert.deepEqual(log.linhas, ["[LIMPEZA] 2 imagens e 3 acessos apagados"]);
});

test("acessos: apaga as linhas capturadas antes de agora - ACESSO_RETENCAO_DIAS", async (t) => {
  const pasta = pastaTemporaria(t);
  const modelo = modeloFalso(0);
  await criarLimpeza({
    config: { ...config(pasta), acessoRetencaoDias: 7 },
    modelo,
    agora: () => AGORA,
    log: logFalso(),
  }).executar();
  assert.equal(modelo.limites.length, 1);
  assert.equal(modelo.limites[0].toISOString(), "2026-11-25T15:00:00.000Z");
});

test("a retenção das imagens vem da configuração (MOSAICO_RETENCAO_MIN)", async (t) => {
  const pasta = pastaTemporaria(t);
  arquivo(pasta, "dois-minutos.jpg", 2 * MINUTO);
  const r = await criarLimpeza({
    config: { ...config(pasta), mosaicoRetencaoMin: 1 },
    modelo: modeloFalso(),
    agora: () => AGORA,
    log: logFalso(),
  }).executar();
  assert.equal(r.imagens, 1);
  assert.deepEqual(fs.readdirSync(pasta), []);
});

test("sem nada para apagar, não escreve no log; pasta inexistente não é erro", async (t) => {
  const pasta = pastaTemporaria(t);
  const log = logFalso();
  const naoExiste = path.join(pasta, "nao-existe");
  const r = await criarLimpeza({ config: config(naoExiste), modelo: modeloFalso(0), agora: () => AGORA, log }).executar();
  assert.deepEqual(r, { imagens: 0, acessos: 0 });
  assert.deepEqual(log.linhas, []);
  assert.deepEqual(log.erros, []);
});

test("banco fora do ar: as imagens são apagadas mesmo assim e o erro vai para o log, sem lançar", async (t) => {
  const pasta = pastaTemporaria(t);
  arquivo(pasta, "velha.jpg", 3 * 60 * MINUTO);
  const log = logFalso();
  const modelo = {
    async apagarAnterioresA() {
      const erro = new Error("Table 'a8.Acesso' doesn't exist");
      erro.code = "ER_NO_SUCH_TABLE";
      throw erro;
    },
  };
  const r = await criarLimpeza({ config: config(pasta), modelo, agora: () => AGORA, log }).executar();
  assert.deepEqual(r, { imagens: 1, acessos: 0 });
  assert.equal(log.erros.length, 1);
  assert.match(log.erros[0], /migracoes\/001_acesso\.sql/);
  assert.deepEqual(log.linhas, ["[LIMPEZA] 1 imagens e 0 acessos apagados"]);
});

test("iniciarLimpeza roda ao subir, repete no intervalo e para com parar()", async (t) => {
  const pasta = pastaTemporaria(t);
  const modelo = modeloFalso(0);
  const l = iniciarLimpeza({ config: config(pasta), modelo, log: logFalso(), intervaloMs: 10 });
  await new Promise((r) => setTimeout(r, 60));
  await l.parar();
  const rodadas = modelo.limites.length;
  assert.ok(rodadas >= 2, `rodou ${rodadas} vezes`);
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(modelo.limites.length, rodadas, "não roda depois de parar");
});
