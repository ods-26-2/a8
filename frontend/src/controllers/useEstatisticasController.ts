import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";

import { useSessao } from "@/contexts/SessaoContext";
import { EstatisticasAcessos, PeriodoEstatisticas, descreverPonto, mostrarRotulo } from "@/models/Relatorio";
import { relatorioService } from "@/services/relatorioService";
import { useVoltar } from "@/utils/navegacao";

export function useEstatisticasController() {
  const router = useRouter();
  const voltar = useVoltar();
  const { empresaAtual } = useSessao();
  const nomeEmpresa = empresaAtual?.nome ?? "";

  // Só empresa e adm veem as estatísticas, como o relatório. O atalho já não aparece para o comum
  // e a API responde 403; isto cobre quem chegar à rota por outro caminho.
  const ehComum = empresaAtual?.funcao === "comum";
  useEffect(() => {
    if (ehComum) router.replace("/home-empresa");
  }, [ehComum, router]);

  const [periodo, setPeriodo] = useState<PeriodoEstatisticas>("hoje");
  // números com o período a que se referem: ao trocar de período, os do anterior não aparecem
  const [carregados, setCarregados] = useState<{ periodo: PeriodoEstatisticas; numeros: EstatisticasAcessos } | null>(
    null
  );
  const [carregando, setCarregando] = useState(true);
  const [erro, setErro] = useState("");

  // cada recarga ganha um número; respostas de recargas antigas são ignoradas
  const geracao = useRef(0);

  const carregar = useCallback(async () => {
    if (ehComum) return;
    const minha = ++geracao.current;
    try {
      setCarregando(true);
      setErro("");
      const numeros = await relatorioService.estatisticas(periodo);
      if (minha !== geracao.current) return;
      setCarregados({ periodo, numeros });
    } catch (error) {
      if (minha !== geracao.current) return;
      setErro(error instanceof Error ? error.message : "Não foi possível carregar as estatísticas.");
    } finally {
      if (minha === geracao.current) setCarregando(false);
    }
  }, [ehComum, periodo]);

  // recarrega ao abrir a tela, ao voltar para ela e quando o período muda
  useFocusEffect(
    useCallback(() => {
      carregar();
    }, [carregar])
  );

  const dados = carregados?.periodo === periodo ? carregados.numeros : null;

  const cartoes = [
    { id: "total", titulo: "Total", valor: dados?.total ?? 0 },
    { id: "liberados", titulo: "Liberados", valor: dados?.liberados ?? 0 },
    {
      id: "negados",
      titulo: "Negados",
      valor: dados?.negados ?? 0,
      // leituras incertas também não liberam, mas não são "negadas": aparecem à parte
      detalhe: dados?.baixaConfianca ? `+ ${dados.baixaConfianca} leitura(s) incerta(s)` : undefined,
    },
    { id: "entradas", titulo: "Entradas", valor: dados?.entradas ?? 0 },
    { id: "saidas", titulo: "Saídas", valor: dados?.saidas ?? 0 },
  ];

  // Gráfico de barras empilhadas: a altura de cada barra é proporcional ao maior total da série
  const agrupamento = dados?.agrupamento ?? "hora";
  const serie = dados?.serie ?? [];
  const totalDo = (p: (typeof serie)[number]) => p.liberados + p.negados + p.baixaConfianca;
  const maximo = serie.reduce((m, p) => Math.max(m, totalDo(p)), 0);
  const barras = serie.map((p, i) => ({
    id: p.inicio,
    total: totalDo(p),
    liberados: p.liberados,
    negados: p.negados,
    incertas: p.baixaConfianca,
    altura: maximo > 0 ? totalDo(p) / maximo : 0, // fração da altura do gráfico
    rotulo: mostrarRotulo(agrupamento, i, serie.length) ? p.rotulo : "",
    descricao: descreverPonto(p),
  }));

  return {
    nomeEmpresa,
    periodo,
    setPeriodo,
    temDados: !!dados,
    semLeituras: !!dados && dados.total === 0,
    cartoes,
    barras,
    maximo,
    tituloDoGrafico: agrupamento === "hora" ? "Leituras por hora" : "Leituras por dia",
    carregando,
    erro,
    recarregar: carregar,
    voltar,
  };
}
