// Interpreta o source_id da câmera que leu a placa: qual cancela (entrada ou saída) e de qual
// empresa/condomínio (CNPJ). Só dois nomes de câmera são aceitos, sem variações, porque a saída
// abre para qualquer placa válida: um nome mal digitado lido como "saída" abriria o portão.
//
//   <CNPJ, 14 dígitos>/cam-entrada   entrada da empresa desse CNPJ
//   <CNPJ, 14 dígitos>/cam-saida     saída da empresa desse CNPJ
//   cam-entrada | cam-saida          formato antigo, sem empresa ("genérica"; mantido por compatibilidade)
//
// Maiúsculas e espaços nas pontas são ignorados. Qualquer outro formato devolve null.

const TIPO_POR_CAMERA = {
  "cam-entrada": "entrada",
  "cam-saida": "saida",
};

const CNPJ = /^\d{14}$/;

/**
 * @returns {{ tipo: "entrada" | "saida", cnpj: string | null } | null}
 */
function interpretarSourceId(sourceId) {
  if (typeof sourceId !== "string") return null;
  const partes = sourceId.trim().toLowerCase().split("/");
  if (partes.length === 1) {
    const tipo = TIPO_POR_CAMERA[partes[0]];
    return tipo ? { tipo, cnpj: null } : null;
  }
  if (partes.length === 2 && CNPJ.test(partes[0])) {
    const tipo = TIPO_POR_CAMERA[partes[1]];
    return tipo ? { tipo, cnpj: partes[0] } : null;
  }
  return null;
}

module.exports = { interpretarSourceId, TIPO_POR_CAMERA };
