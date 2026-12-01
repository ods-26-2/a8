// Driver SIMULADO: não fala com nenhuma cancela, só escreve no log que ela foi aberta/fechada.
// É o driver padrão enquanto não houver protocolo nem equipamento real.
//
// Todo driver segue o mesmo contrato:
//   { nome: "texto", async abrir(cancela, descricao), async fechar(cancela, descricao) }
// onde `cancela` é "entrada" ou "saida" e `descricao` (opcional) é o texto para o log, ex.:
// "cancela de entrada da empresa Condomínio Sol" ou "cancela de saída genérica".
// Se algo der errado, o driver LANÇA um erro (quem chamou decide o que fazer).

function criarDriverSimulado(log = console) {
  // `log` pode ser o console ou { log: função } (usado nos testes)
  return {
    nome: "simulado",

    async abrir(cancela, descricao) {
      log.log(
        descricao
          ? `[CANCELA] ${descricao} foi aberta (simulado: nenhuma cancela foi acionada)`
          : `[CANCELA] ABRIR  cancela=${cancela} (simulado: nenhuma cancela foi acionada)`
      );
    },

    async fechar(cancela, descricao) {
      log.log(
        descricao
          ? `[CANCELA] ${descricao} foi fechada (simulado: nenhuma cancela foi acionada)`
          : `[CANCELA] FECHAR cancela=${cancela} (simulado: nenhuma cancela foi acionada)`
      );
    },
  };
}

module.exports = { criarDriverSimulado };
