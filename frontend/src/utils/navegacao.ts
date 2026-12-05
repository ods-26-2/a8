import { Href, useRouter } from "expo-router";
import { useCallback } from "react";

import { useSessao } from "@/contexts/SessaoContext";

// Tela inicial da sessão atual: dentro de uma empresa, a home da empresa; usuário logado que ainda
// não escolheu empresa, a home do usuário; sem sessão, a tela de acesso.
export function useIrParaInicio() {
  const router = useRouter();
  const { usuario, empresaAtual } = useSessao();
  const destino: Href = empresaAtual ? "/home-empresa" : usuario ? "/home-usuario" : "/acesso";

  // dismissTo volta para ela se já estiver na pilha (evita empilhar a home duas vezes); senão,
  // navega até ela
  return useCallback(() => router.dismissTo(destino), [router, destino]);
}

// Botão "voltar" do app. Com tela anterior, volta para ela, como sempre. Sem tela anterior (no
// navegador, depois de recarregar a página com F5), router.back() dá "The action 'GO_BACK' was
// not handled by any navigator": vai então para a tela inicial da sessão.
export function useVoltar() {
  const router = useRouter();
  const irParaInicio = useIrParaInicio();
  return useCallback(() => (router.canGoBack() ? router.back() : irParaInicio()), [router, irParaInicio]);
}
