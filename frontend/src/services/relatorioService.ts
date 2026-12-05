import { EstatisticasAcessos, PaginaAcessos, Periodo } from "@/models/Relatorio";
import { API_URL, apiRequest } from "./api";

export const relatorioService = {
  listar: (periodo: Periodo, pagina: number, placa?: string) =>
    apiRequest<PaginaAcessos>(
      `/api/acessos?periodo=${periodo}&pagina=${pagina}${placa ? `&placa=${encodeURIComponent(placa)}` : ""}`
    ),

  estatisticas: (periodo: Periodo) =>
    apiRequest<EstatisticasAcessos>(`/api/acessos/estatisticas?periodo=${periodo}`),

  // a API devolve o caminho relativo do link assinado; a imagem precisa do endereço completo
  urlDaImagem: (caminho: string) => `${API_URL}${caminho}`,
};
