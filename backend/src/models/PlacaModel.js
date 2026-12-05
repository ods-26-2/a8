const pool = require("../config/database");

// Consultas de placa para o consumidor do I7. Só leitura: nada é gravado.
// `cnpj` (opcional) restringe a busca à empresa/condomínio do portão, que vem no source_id da
// câmera ("<CNPJ>/cam-entrada"). Sem ele (câmera no formato antigo, "cam-entrada"), procura em
// QUALQUER empresa, como antes (compatibilidade).
function filtroEmpresa(cnpj) {
  return cnpj ? { sql: " AND f_CNPJ = ?", params: [cnpj] } : { sql: "", params: [] };
}

const PlacaModel = {
  // A placa está vinculada à empresa `cnpj` (ou, sem cnpj, a qualquer empresa)?
  async placaVinculadaAEmpresa(placa, cnpj = null) {
    const f = filtroEmpresa(cnpj);
    const [rows] = await pool.query(`SELECT 1 FROM Veiculo_Empresa WHERE placa = ?${f.sql} LIMIT 1`, [
      placa,
      ...f.params,
    ]);
    return rows.length > 0;
  },

  // A placa é de um convidado (da empresa `cnpj`, ou de qualquer uma) cujo período cobre o instante?
  // `instanteLocal` no formato 'YYYY-MM-DD HH:mm:ss', horário local (como o app grava).
  async convidadoNoPeriodo(placa, instanteLocal, cnpj = null) {
    const f = filtroEmpresa(cnpj);
    const [rows] = await pool.query(
      `SELECT 1 FROM Veiculo_Convidado
       WHERE placa = ?
         AND data_entrada <= ?
         AND (data_saida IS NULL OR data_saida >= ?)${f.sql}
       LIMIT 1`,
      [placa, instanteLocal, instanteLocal, ...f.params]
    );
    return rows.length > 0;
  },

  // A placa consta como convidado (da empresa `cnpj`, ou de qualquer uma), em qualquer período?
  // Serve para distinguir "convidado fora do período" de "placa não cadastrada".
  async convidadoCadastrado(placa, cnpj = null) {
    const f = filtroEmpresa(cnpj);
    const [rows] = await pool.query(`SELECT 1 FROM Veiculo_Convidado WHERE placa = ?${f.sql} LIMIT 1`, [
      placa,
      ...f.params,
    ]);
    return rows.length > 0;
  },
};

module.exports = PlacaModel;
