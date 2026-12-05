import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";

import { useSessao } from "@/contexts/SessaoContext";
import { Acesso, EstatisticasAcessos, Periodo, formatarHora, ladoLegivel } from "@/models/Relatorio";
import { relatorioService } from "@/services/relatorioService";

export function useRelatorioController() {
  const router = useRouter();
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
  const [estatisticas, setEstatisticas] = useState<EstatisticasAcessos | null>(null);
  const [pagina, setPagina] = useState(1);
  const [temMais, setTemMais] = useState(false);
  const [carregando, setCarregando] = useState(true);
  const [carregandoMais, setCarregandoMais] = useState(false);
  const [erro, setErro] = useState("");
  const [selecionado, setSelecionado] = useState<Acesso | null>(null);
  // imagens que falharam ao carregar (link expirado ou imagem já apagada): mostram "imagem expirada"
  const [imagensComErro, setImagensComErro] = useState<Record<string, true>>({});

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
      const [lista, numeros] = await Promise.all([
        relatorioService.listar(periodo, 1, termo || undefined),
        relatorioService.estatisticas(periodo),
      ]);
      if (minha !== geracao.current) return;
      setAcessos(lista.acessos);
      setPagina(1);
      setTemMais(lista.temMais);
      setEstatisticas(numeros);
      setImagensComErro({}); // links novos, assinados agora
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
    if (!acesso.imagemUrl || imagensComErro[acesso.messageId]) return null;
    return relatorioService.urlDaImagem(acesso.imagemUrl);
  }

  const cartoes = [
    { id: "total", titulo: "Total", valor: estatisticas?.total ?? 0 },
    { id: "liberados", titulo: "Liberados", valor: estatisticas?.liberados ?? 0 },
    {
      id: "negados",
      titulo: "Negados",
      valor: estatisticas?.negados ?? 0,
      // leituras incertas também não liberam, mas não são "negadas": aparecem à parte
      detalhe: estatisticas?.baixaConfianca ? `+ ${estatisticas.baixaConfianca} leitura(s) incerta(s)` : undefined,
    },
    { id: "entradas", titulo: "Entradas", valor: estatisticas?.entradas ?? 0 },
    { id: "saidas", titulo: "Saídas", valor: estatisticas?.saidas ?? 0 },
  ];

  return {
    nomeEmpresa,
    periodo,
    setPeriodo,
    busca,
    setBusca: (v: string) => setBusca(v.replace(/[^A-Za-z0-9]/g, "").toUpperCase()),
    cartoes,
    acessos,
    temMais,
    carregando,
    carregandoMais,
    erro,
    recarregar: carregar,
    carregarMais,
    imagemDe,
    marcarImagemComErro: (id: string) => setImagensComErro((atual) => ({ ...atual, [id]: true })),
    selecionado,
    abrir: setSelecionado,
    fechar: () => setSelecionado(null),
    legenda: (a: Acesso) => `${ladoLegivel(a.lado)} · ${nomeEmpresa} · ${a.placa} · ${formatarHora(a.capturadoEm)}`,
    voltar: () => router.back(),
  };
}
