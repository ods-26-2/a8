const pool = require("../config/database");

// Imagens (mosaicos) guardadas em MOSAICOS_DIR: uma linha da tabela Mosaico por arquivo
// <message_id>.jpg. É por esta tabela que o relatório sabe quais leituras têm imagem e que a
// limpeza escolhe o que apagar. recebido_em fica em UTC, gravado daqui (como o capturado_em do
// AcessoModel), para não depender do fuso do MySQL.

// Date, ISO ou milissegundos -> 'YYYY-MM-DD HH:mm:ss' em UTC (igual ao do AcessoModel)
function paraDatetimeUtc(data) {
  return new Date(data).toISOString().slice(0, 19).replace("T", " ");
}

const ids = (rows) => rows.map((r) => r.messageId);

const MosaicoModel = {
  // Registra a imagem gravada. O reenvio do mesmo id atualiza `bytes` e mantém o recebido_em
  // original (a retenção conta da primeira vez que a imagem chegou).
  async registrar(messageId, bytes, agora = Date.now()) {
    await pool.query(
      `INSERT INTO Mosaico (message_id, bytes, recebido_em) VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE bytes = ?`,
      [messageId, bytes, paraDatetimeUtc(agora), bytes]
    );
  },

  // Apaga a linha da imagem. Devolve true se havia linha.
  async apagar(messageId) {
    const [r] = await pool.query("DELETE FROM Mosaico WHERE message_id = ?", [messageId]);
    return r.affectedRows > 0;
  },

  // ---------- consultas da limpeza (src/acessos/limpeza.js) ----------

  // Imagens recebidas antes de `dataUtc` (retenção).
  async recebidasAntesDe(dataUtc) {
    const [rows] = await pool.query("SELECT message_id AS messageId FROM Mosaico WHERE recebido_em < ?", [
      paraDatetimeUtc(dataUtc),
    ]);
    return ids(rows);
  },

  // Imagens de leituras gravadas sem CNPJ: nunca aparecem no relatório de nenhuma empresa.
  async deAcessosSemEmpresa() {
    const [rows] = await pool.query(
      `SELECT m.message_id AS messageId
         FROM Mosaico m
         INNER JOIN Acesso a ON a.message_id = m.message_id
        WHERE a.f_CNPJ IS NULL`
    );
    return ids(rows);
  },

  // Imagens sem Acesso recebidas antes de `dataUtc`: a mensagem do Kafka nunca chegou.
  async semAcessoRecebidasAntesDe(dataUtc) {
    const [rows] = await pool.query(
      `SELECT m.message_id AS messageId
         FROM Mosaico m
         LEFT JOIN Acesso a ON a.message_id = m.message_id
        WHERE a.id IS NULL AND m.recebido_em < ?`,
      [paraDatetimeUtc(dataUtc)]
    );
    return ids(rows);
  },

  // Soma do tamanho das imagens guardadas, em bytes.
  async totalDeBytes() {
    const [[linha]] = await pool.query("SELECT COALESCE(SUM(bytes), 0) AS total FROM Mosaico");
    return Number(linha.total); // SUM chega como texto (DECIMAL)
  },

  // As `limite` imagens mais antigas, da mais velha para a mais nova (limite de espaço).
  async maisAntigas(limite) {
    const [rows] = await pool.query(
      `SELECT message_id AS messageId, bytes
         FROM Mosaico
        ORDER BY recebido_em, message_id
        LIMIT ?`,
      [limite]
    );
    return rows.map((r) => ({ messageId: r.messageId, bytes: Number(r.bytes) }));
  },

  // Todos os ids guardados (varredura da pasta).
  async listarIds() {
    const [rows] = await pool.query("SELECT message_id AS messageId FROM Mosaico");
    return ids(rows);
  },
};

module.exports = MosaicoModel;
