import { EstatisticasAcessos, PaginaAcessos, Periodo, PeriodoEstatisticas } from "@/models/Relatorio";
import { API_URL, apiRequest } from "./api";

export const relatorioService = {
  listar: (periodo: Periodo, pagina: number, placa?: string) =>
    apiRequest<PaginaAcessos>(
      `/api/acessos?periodo=${periodo}&pagina=${pagina}${placa ? `&placa=${encodeURIComponent(placa)}` : ""}`
    ),

  estatisticas: (periodo: PeriodoEstatisticas) =>
    apiRequest<EstatisticasAcessos>(`/api/acessos/estatisticas?periodo=${periodo}`),

  // link novo (assinado agora) da imagem de uma leitura, quando o da lista já venceu
  linkDaImagem: (messageId: string) =>
    apiRequest<{ imagemUrl: string }>(`/api/acessos/${encodeURIComponent(messageId)}/imagem`),

  // a API devolve o caminho relativo do link assinado; a imagem precisa do endereço completo
  urlDaImagem: (caminho: string) => `${API_URL}${caminho}`,
};
