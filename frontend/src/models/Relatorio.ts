export type Periodo = "hoje" | "7d"; // lista do relatório
export type PeriodoEstatisticas = Periodo | "30d";
export type ResultadoAcesso = "liberado" | "negado" | "baixa_confianca";
export type LadoAcesso = "entrada" | "saida";

export const PERIODOS: { id: Periodo; titulo: string }[] = [
  { id: "hoje", titulo: "Hoje" },
  { id: "7d", titulo: "7 dias" },
];

export const PERIODOS_ESTATISTICAS: { id: PeriodoEstatisticas; titulo: string }[] = [
  ...PERIODOS,
  { id: "30d", titulo: "30 dias" },
];

export interface Acesso {
  messageId: string;
  placa: string;
  lado: LadoAcesso | null; // null: câmera desconhecida
  resultado: ResultadoAcesso;
  motivo: string;
  confianca: number | null;
  capturadoEm: string; // ISO em UTC, ex.: "2026-12-02T14:05:00Z"
  // nomes de quem tem o veículo no condomínio e de quem o cadastrou como convidado, pelos cadastros de agora (null: ninguém)
  dono: string | null;
  convidadoDe: string | null;
  // caminho relativo, com link assinado que vale 60 minutos. Sempre vem: a lista só traz leituras
  // com imagem guardada
  imagemUrl: string;
}

export interface PaginaAcessos {
  acessos: Acesso[];
  pagina: number;
  porPagina: number;
  temMais: boolean;
}

// Um ponto do gráfico da tela Estatísticas: uma hora (período "hoje") ou um dia (7 e 30 dias),
// no fuso do condomínio
export interface PontoSerie {
  inicio: string; // ISO em UTC
  rotulo: string; // "14h" ou "04/12"
  liberados: number;
  negados: number;
  baixaConfianca: number;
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
  agrupamento: "hora" | "dia";
  serie: PontoSerie[];
}

const plural = (n: number, um: string, varios: string) => `${n} ${n === 1 ? um : varios}`;

// Texto do leitor de tela de cada barra, ex.: "14h: 3 liberados, 1 negado, 0 incertas"
export function descreverPonto(p: PontoSerie): string {
  return (
    `${p.rotulo}: ${plural(p.liberados, "liberado", "liberados")}, ` +
    `${plural(p.negados, "negado", "negados")}, ${plural(p.baixaConfianca, "incerta", "incertas")}`
  );
}

// Rótulos do eixo espaçados para caber no celular: a cada 3 horas (00h, 03h, 06h...); por dia,
// todos até 7 pontos e, acima disso, a cada 5 dias contando de hoje para trás.
export function mostrarRotulo(agrupamento: "hora" | "dia", indice: number, quantidade: number): boolean {
  if (agrupamento === "hora") return indice % 3 === 0;
  if (quantidade <= 7) return true;
  return (quantidade - 1 - indice) % 5 === 0;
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

// Texto da lista e da legenda: o dono, "Convidado de <nome>" ou "Sem cadastro"
export function donoLegivel(acesso: Acesso): string {
  if (acesso.dono) return acesso.dono;
  if (acesso.convidadoDe) return `Convidado de ${acesso.convidadoDe}`;
  return "Sem cadastro";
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
