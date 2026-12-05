const pool = require("../config/database");

// Registro de cada decisão do consumidor do I7 (tabela Acesso) e consultas do relatório e das
// estatísticas do app.
// capturado_em fica em UTC. As datas vão para o banco como texto 'YYYY-MM-DD HH:mm:ss' (UTC) e
// voltam como ISO com Z (DATE_FORMAT), para não depender do fuso do Node nem do MySQL.

// Date, ISO ou milissegundos -> 'YYYY-MM-DD HH:mm:ss' em UTC
function paraDatetimeUtc(data) {
  return new Date(data).toISOString().slice(0, 19).replace("T", " ");
}

// As consultas usam o apelido `a` para Acesso (e `m` para Mosaico, na lista).
const COLUNAS_DA_LISTA = `a.message_id AS messageId, a.placa, a.lado, a.resultado, a.motivo, a.confianca,
  DATE_FORMAT(a.capturado_em, '%Y-%m-%dT%H:%i:%sZ') AS capturadoEm`;

// Nome do usuário; sem Nome, o email.
const NOME_DO_USUARIO = "COALESCE(NULLIF(TRIM(u.Nome), ''), u.email)";

// Usuários que têm a placa da leitura em `tabela` (Veiculo_Empresa ou Veiculo_Convidado), no CNPJ
// da própria leitura e pelos cadastros de agora: nomes em ordem alfabética, sem repetir, ou NULL.
// Subconsulta e não LEFT JOIN: um veículo com dois donos duplicaria a linha e quebraria a
// paginação. A chave primária das duas tabelas começa pela placa e serve de índice.
const nomesDoCadastro = (tabela) => `(SELECT GROUP_CONCAT(DISTINCT ${NOME_DO_USUARIO} ORDER BY ${NOME_DO_USUARIO} SEPARATOR ', ')
     FROM ${tabela} v
     INNER JOIN Usuario u ON u.email = v.fkemail
    WHERE v.placa = a.placa AND v.f_CNPJ = a.f_CNPJ)`;

// Sempre filtra pela empresa e pelo início do período; o resto é opcional.
function montarFiltro({ cnpj, desde, resultado, lado, placa }) {
  const condicoes = ["a.f_CNPJ = ?", "a.capturado_em >= ?"];
  const params = [cnpj, paraDatetimeUtc(desde)];
  if (resultado) {
    condicoes.push("a.resultado = ?");
    params.push(resultado);
  }
  if (lado) {
    condicoes.push("a.lado = ?");
    params.push(lado);
  }
  if (placa) {
    condicoes.push("a.placa LIKE ?");
    params.push(`%${placa}%`);
  }
  return { sql: condicoes.join(" AND "), params };
}

const AcessoModel = {
  // Grava a decisão. INSERT IGNORE pelo message_id: a reentrega do mesmo evento pelo Kafka não
  // duplica a linha. Devolve true se gravou, false se o message_id já existia.
  async registrar(acesso) {
    const [r] = await pool.query(
      `INSERT IGNORE INTO Acesso
         (message_id, placa, f_CNPJ, lado, source_id, resultado, motivo, confianca, classe, capturado_em)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        acesso.messageId,
        acesso.placa,
        acesso.cnpj ?? null,
        acesso.lado ?? null,
        acesso.sourceId ? String(acesso.sourceId).slice(0, 100) : null, // cabe na coluna
        acesso.resultado,
        acesso.motivo,
        acesso.confianca ?? null,
        acesso.classe ?? null,
        paraDatetimeUtc(acesso.capturadoEm),
      ]
    );
    return r.affectedRows > 0;
  },

  // Acessos da empresa desde `desde`, do mais recente para o mais antigo. Só as leituras que têm
  // imagem guardada (linha em Mosaico): a imagem e a leitura saem da lista juntas.
  // `dono`: quem tem o veículo vinculado ao condomínio; `convidadoDe`: quem o cadastrou como
  // convidado nele, em qualquer período. Sem cadastro, null.
  async listar({ cnpj, desde, resultado = null, lado = null, placa = null, limite = 20, offset = 0 }) {
    const f = montarFiltro({ cnpj, desde, resultado, lado, placa });
    const [rows] = await pool.query(
      `SELECT ${COLUNAS_DA_LISTA},
              ${nomesDoCadastro("Veiculo_Empresa")} AS dono,
              ${nomesDoCadastro("Veiculo_Convidado")} AS convidadoDe
         FROM Acesso a
         INNER JOIN Mosaico m ON m.message_id = a.message_id
        WHERE ${f.sql}
        ORDER BY a.capturado_em DESC, a.id DESC
        LIMIT ? OFFSET ?`,
      [...f.params, limite, offset]
    );
    // DECIMAL chega como texto
    return rows.map((r) => ({ ...r, confianca: r.confianca === null ? null : Number(r.confianca) }));
  },

  // A leitura `messageId` é da empresa `cnpj` e tem imagem guardada? (link novo da imagem)
  async temImagem({ cnpj, messageId }) {
    const [rows] = await pool.query(
      `SELECT 1
         FROM Acesso a
         INNER JOIN Mosaico m ON m.message_id = a.message_id
        WHERE a.message_id = ? AND a.f_CNPJ = ?
        LIMIT 1`,
      [messageId, cnpj]
    );
    return rows.length > 0;
  },

  // Números do período para a tela Estatísticas. Contam todas as leituras da empresa, com ou sem
  // imagem. `porHora` vem por hora UTC e resultado ({ hora: 'YYYY-MM-DD HH:00:00', resultado,
  // total }): o controller monta a série no fuso do condomínio (o MySQL da imagem não tem as
  // tabelas de fuso, então nada de CONVERT_TZ aqui).
  async estatisticas({ cnpj, desde }) {
    const f = montarFiltro({ cnpj, desde });
    const [[totais], [motivos], [placas], [horas]] = await Promise.all([
      pool.query(
        `SELECT COUNT(*) AS total,
                SUM(a.resultado = 'liberado') AS liberados,
                SUM(a.resultado = 'negado') AS negados,
                SUM(a.resultado = 'baixa_confianca') AS baixaConfianca,
                SUM(a.lado = 'entrada') AS entradas,
                SUM(a.lado = 'saida') AS saidas
           FROM Acesso a
          WHERE ${f.sql}`,
        f.params
      ),
      pool.query(`SELECT a.motivo, COUNT(*) AS total FROM Acesso a WHERE ${f.sql} GROUP BY a.motivo`, f.params),
      pool.query(
        `SELECT a.placa, COUNT(*) AS total
           FROM Acesso a
          WHERE ${f.sql}
          GROUP BY a.placa
          ORDER BY total DESC, a.placa
          LIMIT 5`,
        f.params
      ),
      pool.query(
        `SELECT DATE_FORMAT(a.capturado_em, '%Y-%m-%d %H:00:00') AS hora, a.resultado, COUNT(*) AS total
           FROM Acesso a
          WHERE ${f.sql}
          GROUP BY hora, a.resultado`,
        f.params
      ),
    ]);

    // SUM chega como texto (DECIMAL) e é NULL quando não há linhas
    const n = (valor) => Number(valor ?? 0);
    const t = totais[0] ?? {};
    return {
      total: n(t.total),
      liberados: n(t.liberados),
      negados: n(t.negados),
      baixaConfianca: n(t.baixaConfianca),
      entradas: n(t.entradas),
      saidas: n(t.saidas),
      porMotivo: Object.fromEntries(motivos.map((m) => [m.motivo, n(m.total)])),
      placasMaisFrequentes: placas.map((p) => ({ placa: p.placa, total: n(p.total) })),
      porHora: horas.map((h) => ({ hora: h.hora, resultado: h.resultado, total: n(h.total) })),
    };
  },

  // Retenção: apaga os acessos capturados antes de `dataUtc`. Devolve quantas linhas apagou.
  async apagarAnterioresA(dataUtc) {
    const [r] = await pool.query("DELETE FROM Acesso WHERE capturado_em < ?", [paraDatetimeUtc(dataUtc)]);
    return r.affectedRows;
  },
};

module.exports = AcessoModel;
