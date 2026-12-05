export type Periodo = "hoje" | "7d";
export type ResultadoAcesso = "liberado" | "negado" | "baixa_confianca";
export type LadoAcesso = "entrada" | "saida";

export const PERIODOS: { id: Periodo; titulo: string }[] = [
  { id: "hoje", titulo: "Hoje" },
  { id: "7d", titulo: "7 dias" },
];

export interface Acesso {
  messageId: string;
  placa: string;
  lado: LadoAcesso | null; // null: câmera desconhecida
  resultado: ResultadoAcesso;
  motivo: string;
  confianca: number | null;
  capturadoEm: string; // ISO em UTC, ex.: "2026-12-02T14:05:00Z"
  imagemUrl: string | null; // caminho relativo, com link assinado; null quando a imagem já foi apagada
}

export interface PaginaAcessos {
  acessos: Acesso[];
  pagina: number;
  porPagina: number;
  temMais: boolean;
}

export interface EstatisticasAcessos {
  total: number;
  liberados: number;
  negados: number;
  baixaConfianca: number;
  entradas: number;
  saidas: number;
  porMotivo: Record<string, number>;
  placasMaisFrequentes: { placa: string; total: number }[];
}

const MOTIVOS: Record<string, string> = {
  veiculo_vinculado: "Veículo cadastrado",
  convidado_no_periodo: "Convidado no período",
  convidado_fora_do_periodo: "Convidado fora do período",
  nao_cadastrado: "Não cadastrado",
  saida: "Saída liberada",
  confianca_abaixo_do_minimo: "Leitura incerta",
};

export function motivoLegivel(motivo: string): string {
  return MOTIVOS[motivo] ?? motivo;
}

export function resultadoLegivel(resultado: ResultadoAcesso): string {
  if (resultado === "liberado") return "Liberado";
  if (resultado === "negado") return "Negado";
  return "Não liberado";
}

export function ladoLegivel(lado: LadoAcesso | null): string {
  if (lado === "entrada") return "Entrada";
  if (lado === "saida") return "Saída";
  return "Câmera desconhecida";
}

const doisDigitos = (n: number) => String(n).padStart(2, "0");

// ISO em UTC -> "dd/mm/aaaa hh:mm" no horário do aparelho
export function formatarDataHora(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return (
    `${doisDigitos(d.getDate())}/${doisDigitos(d.getMonth() + 1)}/${d.getFullYear()} ` +
    `${doisDigitos(d.getHours())}:${doisDigitos(d.getMinutes())}`
  );
}

// ISO em UTC -> "hh:mm" no horário do aparelho
export function formatarHora(iso: string): string {
  return formatarDataHora(iso).slice(11);
}
