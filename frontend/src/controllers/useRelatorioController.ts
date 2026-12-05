import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";

import { useSessao } from "@/contexts/SessaoContext";
import { Acesso, Periodo, donoLegivel, formatarHora, ladoLegivel } from "@/models/Relatorio";
import { relatorioService } from "@/services/relatorioService";
import { useVoltar } from "@/utils/navegacao";

export function useRelatorioController() {
  const router = useRouter();
  const voltar = useVoltar();
  const { empresaAtual } = useSessao();
  const nomeEmpresa = empresaAtual?.nome ?? "";

  // Só empresa e adm veem o relatório. O atalho já não aparece para o comum e a API responde 403;
  // isto cobre quem chegar à rota por outro caminho.
  const ehComum = empresaAtual?.funcao === "comum";
  useEffect(() => {
    if (ehComum) router.replace("/home-empresa");
  }, [ehComum, router]);

  const [periodo, setPeriodo] = useState<Periodo>("hoje");
  const [busca, setBusca] = useState("");
  const [termo, setTermo] = useState(""); // busca com atraso, para não chamar a API a cada tecla
  const [acessos, setAcessos] = useState<Acesso[]>([]);
  const [pagina, setPagina] = useState(1);
  const [temMais, setTemMais] = useState(false);
  const [carregando, setCarregando] = useState(true);
  const [carregandoMais, setCarregandoMais] = useState(false);
  const [erro, setErro] = useState("");
  const [selecionado, setSelecionado] = useState<Acesso | null>(null);
  // leituras cuja imagem não carregou nem com um link novo: mostram "imagem indisponível"
  const [indisponiveis, setIndisponiveis] = useState<Record<string, true>>({});
  // link novo já pedido, no máximo um por leitura: messageId -> link recebido ("" se o pedido falhou)
  const linksNovos = useRef(new Map<string, string>());
  const pedindoLink = useRef(new Set<string>()); // pedidos a caminho

  // cada recarga ganha um número; respostas de recargas antigas são ignoradas
  const geracao = useRef(0);

  useEffect(() => {
    const t = setTimeout(() => setTermo(busca), 350);
    return () => clearTimeout(t);
  }, [busca]);

  const carregar = useCallback(async () => {
    if (ehComum) return;
    const minha = ++geracao.current;
    try {
      setCarregando(true);
      setErro("");
      const lista = await relatorioService.listar(periodo, 1, termo || undefined);
      if (minha !== geracao.current) return;
      setAcessos(lista.acessos);
      setPagina(1);
      setTemMais(lista.temMais);
      // links novos, assinados agora: cada leitura volta a poder pedir um link, se precisar
      setIndisponiveis({});
      linksNovos.current.clear();
      pedindoLink.current.clear();
    } catch (error) {
      if (minha !== geracao.current) return;
      setErro(error instanceof Error ? error.message : "Não foi possível carregar o relatório.");
    } finally {
      if (minha === geracao.current) setCarregando(false);
    }
  }, [ehComum, periodo, termo]);

  // recarrega ao abrir a tela, ao voltar para ela e quando o período ou a busca mudam
  useFocusEffect(
    useCallback(() => {
      carregar();
    }, [carregar])
  );

  async function carregarMais() {
    if (carregandoMais || !temMais) return;
    const minha = geracao.current;
    try {
      setCarregandoMais(true);
      const proxima = pagina + 1;
      const lista = await relatorioService.listar(periodo, proxima, termo || undefined);
      if (minha !== geracao.current) return;
      // acessos novos empurram a lista; um item pode reaparecer na página seguinte
      setAcessos((atual) => {
        const vistos = new Set(atual.map((a) => a.messageId));
        return [...atual, ...lista.acessos.filter((a) => !vistos.has(a.messageId))];
      });
      setPagina(proxima);
      setTemMais(lista.temMais);
    } catch (error) {
      setErro(error instanceof Error ? error.message : "Não foi possível carregar mais acessos.");
    } finally {
      setCarregandoMais(false);
    }
  }

  function imagemDe(acesso: Acesso): string | null {
    if (indisponiveis[acesso.messageId]) return null;
    return relatorioService.urlDaImagem(acesso.imagemUrl);
  }

  function marcarIndisponivel(messageId: string) {
    setIndisponiveis((atual) => ({ ...atual, [messageId]: true }));
  }

  // põe o link novo na lista e no modal: as imagens recarregam com ele
  function trocarLink(messageId: string, imagemUrl: string) {
    const trocar = (a: Acesso) => (a.messageId === messageId ? { ...a, imagemUrl } : a);
    setAcessos((atual) => atual.map(trocar));
    setSelecionado((atual) => (atual ? trocar(atual) : atual));
  }

  // A imagem (miniatura ou a do modal) não carregou: o link pode ter vencido (vale 60 minutos)
  // com a tela aberta. Pede um link novo, no máximo uma vez por leitura, e tenta de novo; se
  // ainda assim não carregar, mostra "imagem indisponível".
  async function aoFalharImagem(acesso: Acesso) {
    const id = acesso.messageId;
    if (pedindoLink.current.has(id)) return; // a miniatura e o modal podem falhar juntos
    const novo = linksNovos.current.get(id);
    if (novo !== undefined) {
      // falhou com o link novo (ou o pedido falhou). Erro atrasado do link antigo é ignorado.
      if (novo === "" || acesso.imagemUrl === novo) marcarIndisponivel(id);
      return;
    }

    const minha = geracao.current;
    pedindoLink.current.add(id);
    try {
      const { imagemUrl } = await relatorioService.linkDaImagem(id);
      if (minha !== geracao.current) return;
      linksNovos.current.set(id, imagemUrl);
      trocarLink(id, imagemUrl);
    } catch {
      // 404: a imagem saiu (limpeza) depois que a lista foi carregada
      if (minha !== geracao.current) return;
      linksNovos.current.set(id, "");
      marcarIndisponivel(id);
    } finally {
      // numa recarga no meio do caminho, a lista nova já limpou os pedidos (e pode ter o seu)
      if (minha === geracao.current) pedindoLink.current.delete(id);
    }
  }

  return {
    nomeEmpresa,
    periodo,
    setPeriodo,
    busca,
    setBusca: (v: string) => setBusca(v.replace(/[^A-Za-z0-9]/g, "").toUpperCase()),
    acessos,
    temMais,
    carregando,
    carregandoMais,
    erro,
    recarregar: carregar,
    carregarMais,
    imagemDe,
    aoFalharImagem,
    selecionado,
    abrir: setSelecionado,
    fechar: () => setSelecionado(null),
    legenda: (a: Acesso) =>
      `${ladoLegivel(a.lado)} · ${nomeEmpresa} · ${a.placa} · ${donoLegivel(a)} · ${formatarHora(a.capturadoEm)}`,
    voltar,
  };
}
