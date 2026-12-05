// Testes da limpeza de imagens e acessos antigos. Rodam sem banco:  npm test
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const { criarLimpeza, iniciarLimpeza } = require("../src/acessos/limpeza");
const { lerConfigAcessos, avisosDeVariaveisAntigas } = require("../src/config/acessos");

const AGORA = Date.parse("2026-12-02T15:00:00.000Z");
const MINUTO = 60 * 1000;
const HORA = 60 * MINUTO;
const DIA = 24 * HORA;
const MB = 1024 * 1024;

const id = (n) => `${String(n).padStart(8, "0")}-0000-4000-8000-000000000000`;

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

const arquivos = (pasta) => fs.readdirSync(pasta).sort();

// Tabelas Mosaico e Acesso em memória, com as consultas que a limpeza usa (as do MosaicoModel).
// imagens: [{ id, idadeMs, bytes?, acesso?: { cnpj } | null }]. `ordem` registra as linhas apagadas.
function mosaicosFalso(imagens = [], ordem = []) {
  const linhas = new Map(
    imagens.map((i) => [i.id, { recebidoEm: AGORA - i.idadeMs, bytes: i.bytes ?? 1000, acesso: i.acesso ?? null }])
  );
  const selecionar = (ok) => [...linhas].filter(([, l]) => ok(l)).map(([k]) => k);
  return {
    linhas,
    async apagar(messageId) {
      ordem.push(`linha ${messageId}`);
      return linhas.delete(messageId);
    },
    async recebidasAntesDe(data) {
      return selecionar((l) => l.recebidoEm < data.getTime());
    },
    async deAcessosSemEmpresa() {
      return selecionar((l) => l.acesso && l.acesso.cnpj === null);
    },
    async semAcessoRecebidasAntesDe(data) {
      return selecionar((l) => !l.acesso && l.recebidoEm < data.getTime());
    },
    async totalDeBytes() {
      return [...linhas.values()].reduce((s, l) => s + l.bytes, 0);
    },
    async maisAntigas(limite) {
      return [...linhas]
        .sort(([a, la], [b, lb]) => la.recebidoEm - lb.recebidoEm || a.localeCompare(b))
        .slice(0, limite)
        .map(([messageId, l]) => ({ messageId, bytes: l.bytes }));
    },
    async listarIds() {
      return [...linhas.keys()];
    },
  };
}

// fs real que registra os arquivos apagados em `ordem`
function fsComOrdem(ordem) {
  return {
    ...fsp,
    async unlink(caminho) {
      ordem.push(`arquivo ${path.basename(caminho)}`);
      return fsp.unlink(caminho);
    },
  };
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
  return {
    linhas: [],
    erros: [],
    avisos: [],
    log(m) {
      this.linhas.push(m);
    },
    warn(m) {
      this.avisos.push(m);
    },
    error(m) {
      this.erros.push(m);
    },
  };
}

const config = (pasta, extra = {}) => ({
  mosaicosDir: pasta,
  mosaicoRetencaoDias: 7,
  mosaicosLimiteMb: 2048,
  acessoRetencaoDias: 30,
  ...extra,
});

const COM_EMPRESA = { cnpj: "12345678000190" };

// cria imagens na tabela falsa e os arquivos correspondentes (mtime antigo, para não confundir com a regra e)
function imagensNaPasta(pasta, imagens) {
  for (const i of imagens) arquivo(pasta, `${i.id}.jpg`, Math.max(i.idadeMs, 2 * HORA));
  return imagens;
}

// ------------------------------ configuração ------------------------------
test("configuração: padrões novos (7 dias, 2048 MB, acessos 30 dias) e MOSAICO_RETENCAO_MIN fora", () => {
  const c = lerConfigAcessos({});
  assert.equal(c.mosaicoRetencaoDias, 7);
  assert.equal(c.mosaicosLimiteMb, 2048);
  assert.equal(c.acessoRetencaoDias, 30);
  assert.equal("mosaicoRetencaoMin" in c, false);

  const custom = lerConfigAcessos({ MOSAICO_RETENCAO_DIAS: "3", MOSAICOS_LIMITE_MB: "500", ACESSO_RETENCAO_DIAS: "x" });
  assert.equal(custom.mosaicoRetencaoDias, 3);
  assert.equal(custom.mosaicosLimiteMb, 500);
  assert.equal(custom.acessoRetencaoDias, 30, "valor inválido volta ao padrão");

  assert.deepEqual(avisosDeVariaveisAntigas({}), []);
  const [aviso] = avisosDeVariaveisAntigas({ MOSAICO_RETENCAO_MIN: "60" });
  assert.match(aviso, /MOSAICO_RETENCAO_MIN não é mais usada.*MOSAICO_RETENCAO_DIAS/);
});

// ------------------------------ regras ------------------------------
test("regra a: imagens com mais de MOSAICO_RETENCAO_DIAS dias saem (linha e arquivo)", async (t) => {
  const pasta = pastaTemporaria(t);
  const mosaicos = mosaicosFalso(
    imagensNaPasta(pasta, [
      { id: id(1), idadeMs: 8 * DIA, acesso: COM_EMPRESA },
      { id: id(2), idadeMs: 6 * DIA, acesso: COM_EMPRESA },
    ])
  );
  const log = logFalso();
  const r = await criarLimpeza({ config: config(pasta), mosaicos, modelo: modeloFalso(), agora: () => AGORA, log }).executar();

  assert.deepEqual(r, { imagens: 1, acessos: 0 });
  assert.deepEqual([...mosaicos.linhas.keys()], [id(2)]);
  assert.deepEqual(arquivos(pasta), [`${id(2)}.jpg`]);
  assert.deepEqual(log.linhas, ["[LIMPEZA] 1 imagens e 0 acessos apagados"]);

  // a retenção vem da configuração
  const r2 = await criarLimpeza({
    config: config(pasta, { mosaicoRetencaoDias: 5 }),
    mosaicos,
    modelo: modeloFalso(),
    agora: () => AGORA,
    log: logFalso(),
  }).executar();
  assert.equal(r2.imagens, 1);
  assert.deepEqual(arquivos(pasta), []);
});

test("regra b: imagens de leituras gravadas sem CNPJ saem, mesmo recentes", async (t) => {
  const pasta = pastaTemporaria(t);
  const mosaicos = mosaicosFalso(
    imagensNaPasta(pasta, [
      { id: id(1), idadeMs: 5 * MINUTO, acesso: { cnpj: null } },
      { id: id(2), idadeMs: 5 * MINUTO, acesso: COM_EMPRESA },
    ])
  );
  const r = await criarLimpeza({ config: config(pasta), mosaicos, modelo: modeloFalso(), agora: () => AGORA, log: logFalso() }).executar();
  assert.equal(r.imagens, 1);
  assert.deepEqual([...mosaicos.linhas.keys()], [id(2)]);
  assert.deepEqual(arquivos(pasta), [`${id(2)}.jpg`]);
});

test("regra c: imagens sem Acesso saem depois de 24 horas (antes disso, a mensagem do Kafka ainda pode chegar)", async (t) => {
  const pasta = pastaTemporaria(t);
  const mosaicos = mosaicosFalso(
    imagensNaPasta(pasta, [
      { id: id(1), idadeMs: 25 * HORA, acesso: null },
      { id: id(2), idadeMs: 23 * HORA, acesso: null },
      { id: id(3), idadeMs: 25 * HORA, acesso: COM_EMPRESA },
    ])
  );
  const r = await criarLimpeza({ config: config(pasta), mosaicos, modelo: modeloFalso(), agora: () => AGORA, log: logFalso() }).executar();
  assert.equal(r.imagens, 1);
  assert.deepEqual([...mosaicos.linhas.keys()].sort(), [id(2), id(3)]);
  assert.deepEqual(arquivos(pasta), [`${id(2)}.jpg`, `${id(3)}.jpg`]);
});

test("regra d: acima de MOSAICOS_LIMITE_MB, apaga as mais antigas até ficar abaixo de 90% do limite", async (t) => {
  const pasta = pastaTemporaria(t);
  // 5 imagens de 0,3 MB = 1,5 MB, limite 1 MB: precisa ficar abaixo de 0,9 MB -> saem as 2 mais antigas
  const imagens = [1, 2, 3, 4, 5].map((n) => ({ id: id(n), idadeMs: (10 - n) * HORA, bytes: 0.3 * MB, acesso: COM_EMPRESA }));
  const mosaicos = mosaicosFalso(imagensNaPasta(pasta, imagens));
  const log = logFalso();
  const r = await criarLimpeza({
    config: config(pasta, { mosaicosLimiteMb: 1 }),
    mosaicos,
    modelo: modeloFalso(),
    agora: () => AGORA,
    log,
  }).executar();

  assert.equal(r.imagens, 2);
  assert.deepEqual([...mosaicos.linhas.keys()].sort(), [id(3), id(4), id(5)], "saíram as mais antigas (1 e 2)");
  assert.deepEqual(arquivos(pasta), [id(3), id(4), id(5)].map((i) => `${i}.jpg`));
  assert.ok((await mosaicos.totalDeBytes()) < 0.9 * MB);
  assert.deepEqual(log.linhas, [
    "[LIMPEZA] limite de MOSAICOS_LIMITE_MB (1 MB) atingido: 2 imagens mais antigas apagadas",
    "[LIMPEZA] 2 imagens e 0 acessos apagados",
  ]);

  // abaixo do limite (0,9 MB < 1 MB): nada sai e não há aviso de limite
  const log2 = logFalso();
  const r2 = await criarLimpeza({
    config: config(pasta, { mosaicosLimiteMb: 1 }),
    mosaicos,
    modelo: modeloFalso(),
    agora: () => AGORA,
    log: log2,
  }).executar();
  assert.equal(r2.imagens, 0);
  assert.deepEqual(log2.linhas, []);
});

test("regra e: varre a pasta (arquivos fora da tabela com mais de 1 hora), ao subir e no máximo uma vez por hora", async (t) => {
  const pasta = pastaTemporaria(t);
  arquivo(pasta, `${id(1)}.jpg`, 2 * HORA); // na tabela: fica
  arquivo(pasta, `${id(2)}.jpg`, 2 * HORA); // fora da tabela, velho: sai (ex.: de antes da tabela Mosaico)
  arquivo(pasta, `${id(3)}.jpg.a1b2c3d4.tmp`, 2 * HORA); // .tmp de gravação interrompida: sai
  arquivo(pasta, `${id(4)}.jpg`, 30 * MINUTO); // fora da tabela, mas recente (o INSERT pode estar chegando): fica
  arquivo(pasta, "anotacao.txt", 5 * DIA); // outro tipo de arquivo: fica
  const mosaicos = mosaicosFalso([{ id: id(1), idadeMs: 2 * HORA, acesso: COM_EMPRESA }]);

  let agora = AGORA;
  const limpeza = criarLimpeza({ config: config(pasta), mosaicos, modelo: modeloFalso(), agora: () => agora, log: logFalso() });
  const r = await limpeza.executar();
  assert.equal(r.imagens, 2);
  assert.deepEqual(arquivos(pasta), [`${id(1)}.jpg`, `${id(4)}.jpg`, "anotacao.txt"]);

  // 40 minutos depois: o órfão já tem mais de 1 hora, mas a varredura ainda não volta
  agora = AGORA + 40 * MINUTO;
  assert.equal((await limpeza.executar()).imagens, 0);
  assert.ok(arquivos(pasta).includes(`${id(4)}.jpg`));

  // passada 1 hora da última varredura, ela roda de novo
  agora = AGORA + 61 * MINUTO;
  assert.equal((await limpeza.executar()).imagens, 1);
  assert.deepEqual(arquivos(pasta), [`${id(1)}.jpg`, "anotacao.txt"]);
});

test("regra f: apaga os acessos capturados antes de agora - ACESSO_RETENCAO_DIAS (padrão 30)", async (t) => {
  const pasta = pastaTemporaria(t);
  const modelo = modeloFalso(3);
  const log = logFalso();
  const r = await criarLimpeza({ config: config(pasta), mosaicos: mosaicosFalso(), modelo, agora: () => AGORA, log }).executar();
  assert.deepEqual(r, { imagens: 0, acessos: 3 });
  assert.equal(modelo.limites.length, 1);
  assert.equal(modelo.limites[0].toISOString(), "2026-11-02T15:00:00.000Z");
  assert.deepEqual(log.linhas, ["[LIMPEZA] 0 imagens e 3 acessos apagados"]);

  const outro = modeloFalso();
  await criarLimpeza({
    config: config(pasta, { acessoRetencaoDias: 7 }),
    mosaicos: mosaicosFalso(),
    modelo: outro,
    agora: () => AGORA,
    log: logFalso(),
  }).executar();
  assert.equal(outro.limites[0].toISOString(), "2026-11-25T15:00:00.000Z");
});

// ------------------------------ ordem, erros e log ------------------------------
test("cada imagem: primeiro a linha, depois o arquivo; arquivo que não sai fica para a varredura; ENOENT não é erro", async (t) => {
  const pasta = pastaTemporaria(t);
  const ordem = [];
  const mosaicos = mosaicosFalso(
    [
      { id: id(1), idadeMs: 8 * DIA, acesso: COM_EMPRESA },
      { id: id(2), idadeMs: 8 * DIA, acesso: COM_EMPRESA }, // linha sem arquivo: ENOENT
      { id: id(3), idadeMs: 8 * DIA, acesso: COM_EMPRESA }, // o arquivo não sai na primeira vez
    ],
    ordem
  );
  arquivo(pasta, `${id(1)}.jpg`, 8 * DIA);
  arquivo(pasta, `${id(3)}.jpg`, 8 * DIA);

  let falhar = true;
  const fs = {
    ...fsComOrdem(ordem),
    async unlink(caminho) {
      ordem.push(`arquivo ${path.basename(caminho)}`);
      if (falhar && caminho.includes(id(3))) {
        falhar = false;
        throw Object.assign(new Error("EBUSY: resource busy"), { code: "EBUSY" });
      }
      return fsp.unlink(caminho);
    },
  };
  // primeira rodada (ao subir): regras a-d e, em seguida, a varredura, que pega o arquivo que ficou
  const log = logFalso();
  const r = await criarLimpeza({ config: config(pasta), mosaicos, modelo: modeloFalso(), fs, agora: () => AGORA, log }).executar();

  assert.deepEqual(ordem.slice(0, 6), [
    `linha ${id(1)}`,
    `arquivo ${id(1)}.jpg`,
    `linha ${id(2)}`,
    `arquivo ${id(2)}.jpg`,
    `linha ${id(3)}`,
    `arquivo ${id(3)}.jpg`,
  ]);
  assert.equal(r.imagens, 4, "3 linhas e, na varredura da mesma rodada, o arquivo que tinha ficado");
  assert.equal(mosaicos.linhas.size, 0);
  assert.equal(log.erros.length, 1, "só o EBUSY vai para o log (ENOENT não)");
  assert.match(log.erros[0], new RegExp(`não foi possível apagar ${id(3)}\\.jpg: EBUSY`));
  assert.deepEqual(arquivos(pasta), [], "a varredura (regra e) apagou o arquivo que ficou");
});

test("tabela inexistente: dica com a migração certa (002 para Mosaico, 001 para Acesso), sem lançar", async (t) => {
  const pasta = pastaTemporaria(t);
  const semTabela = (nome) => Object.assign(new Error(`Table 'a8.${nome}' doesn't exist`), { code: "ER_NO_SUCH_TABLE" });
  const mosaicos = new Proxy(
    {},
    {
      get: () => async () => {
        throw semTabela("Mosaico");
      },
    }
  );
  const modelo = {
    async apagarAnterioresA() {
      throw semTabela("Acesso");
    },
  };
  arquivo(pasta, "sobra.jpg.a1b2c3d4.tmp", 2 * HORA);
  const log = logFalso();
  const r = await criarLimpeza({ config: config(pasta), mosaicos, modelo, agora: () => AGORA, log }).executar();

  assert.deepEqual(r, { imagens: 0, acessos: 0 });
  assert.equal(log.erros.length, 3);
  assert.match(log.erros[0], /erro ao apagar imagens: .*Mosaico.*\(aplique migracoes\/002_mosaico\.sql\)/);
  assert.match(log.erros[1], /erro ao varrer .*\(aplique migracoes\/002_mosaico\.sql\)/);
  assert.match(log.erros[2], /erro ao apagar acessos antigos: .*Acesso.*\(aplique migracoes\/001_acesso\.sql\)/);
  assert.deepEqual(log.linhas, []);
  assert.deepEqual(arquivos(pasta), ["sobra.jpg.a1b2c3d4.tmp"], "sem a tabela, a varredura não arrisca apagar");
});

test("banco fora do ar: os acessos e as imagens falham sem lançar; nada apagado, nada no log de sucesso", async (t) => {
  const pasta = pastaTemporaria(t);
  const foraDoAr = async () => {
    throw Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
  };
  const mosaicos = new Proxy({}, { get: () => foraDoAr });
  const log = logFalso();
  const r = await criarLimpeza({ config: config(pasta), mosaicos, modelo: { apagarAnterioresA: foraDoAr }, agora: () => AGORA, log }).executar();
  assert.deepEqual(r, { imagens: 0, acessos: 0 });
  assert.ok(log.erros.length >= 2);
  assert.ok(log.erros.every((m) => m.includes("ECONNREFUSED") && !m.includes("migracoes")));
});

test("sem nada para apagar, não escreve no log; pasta inexistente não é erro", async (t) => {
  const pasta = pastaTemporaria(t);
  const log = logFalso();
  const naoExiste = path.join(pasta, "nao-existe");
  const r = await criarLimpeza({
    config: config(naoExiste),
    mosaicos: mosaicosFalso(),
    modelo: modeloFalso(0),
    agora: () => AGORA,
    log,
  }).executar();
  assert.deepEqual(r, { imagens: 0, acessos: 0 });
  assert.deepEqual(log.linhas, []);
  assert.deepEqual(log.erros, []);
});

test("iniciarLimpeza roda ao subir, repete no intervalo e para com parar(); avisa MOSAICO_RETENCAO_MIN uma vez", async (t) => {
  const pasta = pastaTemporaria(t);
  const modelo = modeloFalso(0);
  const log = logFalso();
  const l = iniciarLimpeza({
    config: config(pasta),
    mosaicos: mosaicosFalso(),
    modelo,
    log,
    intervaloMs: 10,
    env: { MOSAICO_RETENCAO_MIN: "60" },
  });
  // espera a segunda rodada (com folga: os arquivos de teste rodam em paralelo)
  for (let i = 0; i < 200 && modelo.limites.length < 2; i++) await new Promise((r) => setTimeout(r, 10));
  await l.parar();
  const rodadas = modelo.limites.length;
  assert.ok(rodadas >= 2, `rodou ${rodadas} vezes`);
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(modelo.limites.length, rodadas, "não roda depois de parar");
  assert.equal(log.avisos.length, 1, "o aviso sai uma vez, ao subir");
  assert.match(log.avisos[0], /^\[LIMPEZA\] MOSAICO_RETENCAO_MIN não é mais usada/);

  const semAviso = logFalso();
  const l2 = iniciarLimpeza({ config: config(pasta), mosaicos: mosaicosFalso(), modelo: modeloFalso(), log: semAviso, env: {} });
  await l2.parar();
  assert.deepEqual(semAviso.avisos, []);
});
