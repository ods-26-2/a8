// Testes do recebimento (I7 -> A8) e da leitura (app) das imagens dos acessos. Sem banco:  npm test
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { once } = require("node:events");

// configuração lida pelas rotas (o limite de tamanho é lido ao carregar o módulo)
const PASTA = fs.mkdtempSync(path.join(os.tmpdir(), "a8-mosaicos-"));
process.env.MOSAICOS_DIR = PASTA;
process.env.MOSAICO_TAMANHO_MAX_KB = "1";
process.env.JWT_SECRET = "segredo-de-teste";

const express = require("express");
const mosaicoRoutes = require("../src/routes/mosaicoRoutes");
const MosaicoModel = require("../src/models/MosaicoModel");
const { montarUrlAssinada, conferirAssinatura, segredosIguais } = require("../src/utils/assinaturaMosaico");

const ID = "c0c107a3-9199-489e-b227-f9b7ff6bda97";
const TOKEN = "token-do-i7-para-teste";
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 7), Buffer.from([0xff, 0xd9])]);

// Tabela Mosaico em memória (sem banco): message_id -> { bytes, vezes }. `falhar` simula o INSERT com erro.
const tabela = { linhas: new Map(), falhar: null };
const registrarOriginal = MosaicoModel.registrar;
MosaicoModel.registrar = async (messageId, bytes) => {
  if (tabela.falhar) throw tabela.falhar;
  const atual = tabela.linhas.get(messageId);
  tabela.linhas.set(messageId, { bytes, vezes: (atual?.vezes ?? 0) + 1 });
};

let api;
test.before(async () => {
  const app = express();
  app.use(express.json()); // como no server.js: não pode atrapalhar o corpo image/jpeg
  app.use("/api/mosaicos", mosaicoRoutes);
  const servidor = app.listen(0, "127.0.0.1");
  await once(servidor, "listening");
  api = {
    url: `http://127.0.0.1:${servidor.address().port}`,
    fechar: () =>
      new Promise((resolve) => {
        servidor.closeAllConnections();
        servidor.close(resolve);
      }),
  };
});
test.after(async () => {
  MosaicoModel.registrar = registrarOriginal;
  await api.fechar();
  fs.rmSync(PASTA, { recursive: true, force: true });
});

function enviar(id, { token = TOKEN, tipo = "image/jpeg", corpo = JPEG } = {}) {
  const headers = { "Content-Type": tipo };
  if (token !== null) headers.Authorization = `Bearer ${token}`;
  return fetch(`${api.url}/api/mosaicos/${id}`, { method: "POST", headers, body: corpo });
}

const arquivos = () => fs.readdirSync(PASTA).sort();

// ------------------------------ recebimento ------------------------------
test("sem MOSAICO_TOKEN configurado, o recebimento fica desligado (503)", async () => {
  process.env.MOSAICO_TOKEN = "";
  const r = await enviar(ID);
  assert.equal(r.status, 503);
  assert.match((await r.json()).erro, /desligado/);
});

test("token errado ou ausente: 401", async () => {
  process.env.MOSAICO_TOKEN = TOKEN;
  assert.equal((await enviar(ID, { token: "outro-token" })).status, 401);
  assert.equal((await enviar(ID, { token: `${TOKEN}x` })).status, 401);
  assert.equal((await enviar(ID, { token: null })).status, 401);
});

test("Content-Type diferente de image/jpeg: 415", async () => {
  process.env.MOSAICO_TOKEN = TOKEN;
  assert.equal((await enviar(ID, { tipo: "image/png" })).status, 415);
  assert.equal((await enviar(ID, { tipo: "application/octet-stream" })).status, 415);
  // tipo certo, mas o conteúdo não é JPEG
  assert.equal((await enviar(ID, { corpo: Buffer.from("isto não é uma imagem") })).status, 415);
});

test("messageId que não é UUID: 400", async () => {
  process.env.MOSAICO_TOKEN = TOKEN;
  for (const id of ["123", "..%2F..%2Fetc%2Fpasswd", `${ID}x`]) {
    assert.equal((await enviar(id)).status, 400, id);
  }
});

test("corpo vazio: 400; acima de MOSAICO_TAMANHO_MAX_KB: 413", async () => {
  process.env.MOSAICO_TOKEN = TOKEN;
  assert.equal((await enviar(ID, { corpo: Buffer.alloc(0) })).status, 400);
  const grande = Buffer.concat([JPEG, Buffer.alloc(2048)]);
  const r = await enviar(ID, { corpo: grande });
  assert.equal(r.status, 413);
  assert.ok((await r.json()).erro, "erro em JSON, não a página do Express");
  assert.deepEqual(arquivos(), [], "nada gravado nas recusas");
  assert.equal(tabela.linhas.size, 0, "nenhuma linha em Mosaico nas recusas");
});

test("envio certo: 201, o arquivo <message_id>.jpg gravado e a linha em Mosaico, sem .tmp sobrando", async () => {
  process.env.MOSAICO_TOKEN = TOKEN;
  const r = await enviar(ID.toUpperCase()); // o Acesso guarda o message_id em minúsculas
  assert.equal(r.status, 201);
  assert.equal((await r.json()).messageId, ID);
  assert.deepEqual(arquivos(), [`${ID}.jpg`]);
  assert.deepEqual(fs.readFileSync(path.join(PASTA, `${ID}.jpg`)), JPEG);
  assert.deepEqual(tabela.linhas.get(ID), { bytes: JPEG.length, vezes: 1 }, "linha com o id em minúsculas e o tamanho");

  // reenvio do mesmo id substitui o arquivo e atualiza o tamanho da linha
  const novo = Buffer.concat([JPEG, Buffer.from([1, 2, 3])]);
  assert.equal((await enviar(ID, { corpo: novo })).status, 201);
  assert.deepEqual(fs.readFileSync(path.join(PASTA, `${ID}.jpg`)), novo);
  assert.deepEqual(arquivos(), [`${ID}.jpg`]);
  assert.deepEqual(tabela.linhas.get(ID), { bytes: novo.length, vezes: 2 });
});

test("INSERT em Mosaico falhou: 500 e o arquivo é apagado", async (t) => {
  process.env.MOSAICO_TOKEN = TOKEN;
  const outro = "44444444-4444-4444-8444-444444444444";
  const erroOriginal = console.error;
  const erros = [];
  console.error = (...args) => erros.push(args.join(" "));
  t.after(() => {
    console.error = erroOriginal;
    tabela.falhar = null;
  });

  const semTabela = new Error("Table 'a8.Mosaico' doesn't exist");
  semTabela.code = "ER_NO_SUCH_TABLE";
  tabela.falhar = semTabela;
  const r = await enviar(outro);
  assert.equal(r.status, 500);
  assert.deepEqual(await r.json(), { erro: "Erro interno no servidor." });
  assert.equal(fs.existsSync(path.join(PASTA, `${outro}.jpg`)), false, "sem a linha, o arquivo não fica");
  assert.equal(arquivos().some((n) => n.startsWith(outro)), false, "nem .tmp");
  assert.equal(tabela.linhas.has(outro), false);
  assert.ok(erros.some((m) => m.includes("migracoes/002_mosaico.sql")), "o log aponta a migração");
});

test("SQL do MosaicoModel: reenvio mantém o recebido_em original; datas em UTC", async (t) => {
  const pool = require("../src/config/database");
  const original = pool.query;
  t.after(() => (pool.query = original));
  const chamadas = [];
  pool.query = async (sql, params) => {
    chamadas.push({ sql, params });
    return [{ affectedRows: 1 }];
  };
  await registrarOriginal(ID, 1234, Date.parse("2026-12-04T15:00:00.500Z"));
  assert.match(chamadas[0].sql, /INSERT INTO Mosaico \(message_id, bytes, recebido_em\)/);
  assert.match(chamadas[0].sql, /ON DUPLICATE KEY UPDATE bytes = \?$/, "só os bytes mudam no reenvio");
  assert.deepEqual(chamadas[0].params, [ID, 1234, "2026-12-04 15:00:00", 1234]);
});

test("comparação do token: iguais e diferentes, de qualquer tamanho", () => {
  assert.equal(segredosIguais("abc", "abc"), true);
  assert.equal(segredosIguais("abc", "abd"), false);
  assert.equal(segredosIguais("abc", "abcd"), false);
});

// ------------------------------ link assinado ------------------------------
test("assinatura: válida, adulterada e expirada", () => {
  const agora = Date.parse("2026-12-02T12:00:00Z");
  const url = new URL(montarUrlAssinada(ID, { agora }), "http://x");
  const exp = url.searchParams.get("exp");
  const sig = url.searchParams.get("sig");
  assert.equal(Number(exp), agora / 1000 + 3600, "vale 60 minutos");

  assert.equal(conferirAssinatura(ID, exp, sig, { agora }), "ok");
  assert.equal(conferirAssinatura(ID, exp, `${sig.slice(0, -1)}${sig.endsWith("A") ? "B" : "A"}`, { agora }), "invalida");
  assert.equal(conferirAssinatura(ID, String(Number(exp) + 3600), sig, { agora }), "invalida", "esticar o exp invalida");
  assert.equal(conferirAssinatura("22222222-2222-4222-8222-222222222222", exp, sig, { agora }), "invalida");
  assert.equal(conferirAssinatura(ID, exp, sig, { agora, segredo: "outro" }), "invalida");
  assert.equal(conferirAssinatura(ID, exp, sig, { agora: agora + 59 * 60 * 1000 }), "ok", "ainda vale aos 59 minutos");
  assert.equal(conferirAssinatura(ID, exp, sig, { agora: agora + 3601 * 1000 }), "expirada");
  assert.equal(conferirAssinatura(ID, undefined, sig, { agora }), "invalida");
  assert.equal(montarUrlAssinada(ID, { segredo: "" }), null, "sem segredo não há link");
});

test("GET da imagem: 200 com link válido; 403 adulterado; 410 expirado; 404 sem arquivo", async () => {
  process.env.MOSAICO_TOKEN = TOKEN;
  assert.equal((await enviar(ID)).status, 201);

  const ok = await fetch(`${api.url}${montarUrlAssinada(ID)}`);
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("content-type"), "image/jpeg");
  assert.equal(ok.headers.get("cache-control"), "private, max-age=300");
  assert.deepEqual(Buffer.from(await ok.arrayBuffer()), JPEG);

  const adulterada = montarUrlAssinada(ID).replace(/sig=./, (m) => (m.endsWith("A") ? "sig=B" : "sig=A"));
  assert.equal((await fetch(`${api.url}${adulterada}`)).status, 403);
  assert.equal((await fetch(`${api.url}/api/mosaicos/${ID}`)).status, 403, "sem assinatura");

  const expirada = montarUrlAssinada(ID, { agora: Date.now() - 2 * 3600 * 1000 });
  assert.equal((await fetch(`${api.url}${expirada}`)).status, 410);

  const outro = "33333333-3333-4333-8333-333333333333";
  const naoAchou = await fetch(`${api.url}${montarUrlAssinada(outro)}`);
  assert.equal(naoAchou.status, 404);
  const { erro } = await naoAchou.json();
  assert.match(erro, /7 dias/);
  assert.doesNotMatch(erro, /1 hora/);

  assert.equal((await fetch(`${api.url}/api/mosaicos/nao-e-uuid?exp=1&sig=x`)).status, 400);
});
