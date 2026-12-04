const pool = require("../config/database");

// Consultas de placa para o consumidor do I7. Só leitura: nada é gravado aqui.
// `cnpj` (opcional) restringe a busca à empresa/condomínio do portão, que vem no source_id da
// câmera ("<CNPJ>/cam-entrada"). Sem ele (câmera no formato antigo, "cam-entrada"), procura em
// QUALQUER empresa, como antes (compatibilidade).
// Cada consulta devolve o f_CNPJ da empresa onde achou a placa (texto, "verdadeiro" nos ifs) ou
// null. No formato antigo, é esse CNPJ que identifica a empresa no registro do acesso; se a placa
// estiver em mais de uma empresa, vale a primeira encontrada.
function filtroEmpresa(cnpj) {
  return cnpj ? { sql: " AND f_CNPJ = ?", params: [cnpj] } : { sql: "", params: [] };
}

const cnpjDaPrimeira = (rows) => (rows.length > 0 ? rows[0].f_CNPJ : null);

const PlacaModel = {
  // A placa está vinculada à empresa `cnpj` (ou, sem cnpj, a qualquer empresa)? CNPJ ou null.
  async placaVinculadaAEmpresa(placa, cnpj = null) {
    const f = filtroEmpresa(cnpj);
    const [rows] = await pool.query(`SELECT f_CNPJ FROM Veiculo_Empresa WHERE placa = ?${f.sql} LIMIT 1`, [
      placa,
      ...f.params,
    ]);
    return cnpjDaPrimeira(rows);
  },

  // A placa é de um convidado (da empresa `cnpj`, ou de qualquer uma) cujo período cobre o instante?
  // `instanteLocal` no formato 'YYYY-MM-DD HH:mm:ss', horário local (como o app grava). CNPJ ou null.
  async convidadoNoPeriodo(placa, instanteLocal, cnpj = null) {
    const f = filtroEmpresa(cnpj);
    const [rows] = await pool.query(
      `SELECT f_CNPJ FROM Veiculo_Convidado
       WHERE placa = ?
         AND data_entrada <= ?
         AND (data_saida IS NULL OR data_saida >= ?)${f.sql}
       LIMIT 1`,
      [placa, instanteLocal, instanteLocal, ...f.params]
    );
    return cnpjDaPrimeira(rows);
  },

  // A placa consta como convidado (da empresa `cnpj`, ou de qualquer uma), em qualquer período?
  // Serve para distinguir "convidado fora do período" de "placa não cadastrada". CNPJ ou null.
  async convidadoCadastrado(placa, cnpj = null) {
    const f = filtroEmpresa(cnpj);
    const [rows] = await pool.query(`SELECT f_CNPJ FROM Veiculo_Convidado WHERE placa = ?${f.sql} LIMIT 1`, [
      placa,
      ...f.params,
    ]);
    return cnpjDaPrimeira(rows);
  },
};

module.exports = PlacaModel;
