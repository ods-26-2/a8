const pool = require("../config/database");

// Registro de cada decisão do consumidor do I7 (tabela Acesso) e consultas do relatório do app.
// capturado_em fica em UTC. As datas vão para o banco como texto 'YYYY-MM-DD HH:mm:ss' (UTC) e
// voltam como ISO com Z (DATE_FORMAT), para não depender do fuso do Node nem do MySQL.

// Date, ISO ou milissegundos -> 'YYYY-MM-DD HH:mm:ss' em UTC
function paraDatetimeUtc(data) {
  return new Date(data).toISOString().slice(0, 19).replace("T", " ");
}

const COLUNAS_DA_LISTA = `message_id AS messageId, placa, lado, resultado, motivo, confianca,
  DATE_FORMAT(capturado_em, '%Y-%m-%dT%H:%i:%sZ') AS capturadoEm`;

// Sempre filtra pela empresa e pelo início do período; o resto é opcional.
function montarFiltro({ cnpj, desde, resultado, lado, placa }) {
  const condicoes = ["f_CNPJ = ?", "capturado_em >= ?"];
  const params = [cnpj, paraDatetimeUtc(desde)];
  if (resultado) {
    condicoes.push("resultado = ?");
    params.push(resultado);
  }
  if (lado) {
    condicoes.push("lado = ?");
    params.push(lado);
  }
  if (placa) {
    condicoes.push("placa LIKE ?");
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

  // Acessos da empresa desde `desde`, do mais recente para o mais antigo.
  async listar({ cnpj, desde, resultado = null, lado = null, placa = null, limite = 20, offset = 0 }) {
    const f = montarFiltro({ cnpj, desde, resultado, lado, placa });
    const [rows] = await pool.query(
      `SELECT ${COLUNAS_DA_LISTA}
         FROM Acesso
        WHERE ${f.sql}
        ORDER BY capturado_em DESC, id DESC
        LIMIT ? OFFSET ?`,
      [...f.params, limite, offset]
    );
    // DECIMAL chega como texto
    return rows.map((r) => ({ ...r, confianca: r.confianca === null ? null : Number(r.confianca) }));
  },

  // Números do período para os cartões do relatório.
  async estatisticas({ cnpj, desde }) {
    const f = montarFiltro({ cnpj, desde });
    const [[totais], [motivos], [placas]] = await Promise.all([
      pool.query(
        `SELECT COUNT(*) AS total,
                SUM(resultado = 'liberado') AS liberados,
                SUM(resultado = 'negado') AS negados,
                SUM(resultado = 'baixa_confianca') AS baixaConfianca,
                SUM(lado = 'entrada') AS entradas,
                SUM(lado = 'saida') AS saidas
           FROM Acesso
          WHERE ${f.sql}`,
        f.params
      ),
      pool.query(`SELECT motivo, COUNT(*) AS total FROM Acesso WHERE ${f.sql} GROUP BY motivo`, f.params),
      pool.query(
        `SELECT placa, COUNT(*) AS total
           FROM Acesso
          WHERE ${f.sql}
          GROUP BY placa
          ORDER BY total DESC, placa
          LIMIT 5`,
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
    };
  },

  // Retenção: apaga os acessos capturados antes de `dataUtc`. Devolve quantas linhas apagou.
  async apagarAnterioresA(dataUtc) {
    const [r] = await pool.query("DELETE FROM Acesso WHERE capturado_em < ?", [paraDatetimeUtc(dataUtc)]);
    return r.affectedRows;
  },
};

module.exports = AcessoModel;
