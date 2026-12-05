import {
  Poppins_400Regular,
  Poppins_500Medium,
  Poppins_600SemiBold,
  Poppins_700Bold,
} from "@expo-google-fonts/poppins";
import { useFonts } from "expo-font";
import { SymbolView } from "expo-symbols";
import { ActivityIndicator, Image, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { Cores } from "@/constants/parkflow";
import { useEstatisticasController } from "@/controllers/useEstatisticasController";
import { PERIODOS_ESTATISTICAS } from "@/models/Relatorio";

// cores das partes de cada barra (e da legenda)
const COR = {
  liberados: Cores.sucesso,
  negados: Cores.erro,
  incertas: Cores.textoSecundario,
};

export default function EstatisticasView() {
  const [fontsLoaded] = useFonts({
    Poppins_400Regular,
    Poppins_500Medium,
    Poppins_600SemiBold,
    Poppins_700Bold,
  });

  const {
    nomeEmpresa, periodo, setPeriodo, temDados, semLeituras, cartoes, barras, maximo, tituloDoGrafico,
    carregando, erro, recarregar, voltar,
  } = useEstatisticasController();

  if (!fontsLoaded) return null;

  return (
    <SafeAreaView style={s.safe}>
      <ScrollView contentContainerStyle={s.content} showsVerticalScrollIndicator={false}>
        <View style={s.topo}>
          <Pressable onPress={voltar} hitSlop={10}>
            <SymbolView
              name={{ ios: "chevron.left", android: "chevron_left", web: "chevron_left" }}
              tintColor={Cores.texto}
              size={22}
            />
          </Pressable>
          <Image source={require("@/assets/images/logo.png")} style={s.logo} />
        </View>

        <Text style={s.titulo}>Estatísticas</Text>
        <Text style={s.subtitulo} numberOfLines={1}>{nomeEmpresa}</Text>

        <View style={s.periodos}>
          {PERIODOS_ESTATISTICAS.map((p) => {
            const ativo = p.id === periodo;
            return (
              <Pressable key={p.id} style={[s.periodo, ativo && s.periodoAtivo]} onPress={() => setPeriodo(p.id)}>
                <Text style={[s.periodoTxt, ativo && s.periodoTxtAtivo]}>{p.titulo}</Text>
              </Pressable>
            );
          })}
        </View>

        {carregando && <ActivityIndicator color={Cores.texto} style={s.carregando} />}

        {!!erro && (
          <Pressable onPress={recarregar}>
            <Text style={s.erro}>{erro} Toque para tentar de novo.</Text>
          </Pressable>
        )}

        {temDados && (
          <>
            <View style={s.grade}>
              {cartoes.map((c) => (
                <View key={c.id} style={s.cartao}>
                  <Text style={s.cartaoValor}>{c.valor}</Text>
                  <Text style={s.cartaoTitulo}>{c.titulo}</Text>
                  {!!c.detalhe && <Text style={s.cartaoDetalhe}>{c.detalhe}</Text>}
                </View>
              ))}
            </View>

            {semLeituras ? (
              <Text style={s.vazio}>Nenhum acesso neste período</Text>
            ) : (
              <View style={s.grafico}>
                <View style={s.graficoTopo}>
                  <Text style={s.graficoTitulo}>{tituloDoGrafico}</Text>
                  <Text style={s.graficoMaximo}>máx. {maximo}</Text>
                </View>

                <View style={s.legenda}>
                  <ItemLegenda cor={COR.liberados} texto="Liberados" />
                  <ItemLegenda cor={COR.negados} texto="Negados" />
                  <ItemLegenda cor={COR.incertas} texto="Incertas" />
                </View>

                <View style={s.barras}>
                  {barras.map((b) => (
                    <View key={b.id} style={s.coluna} accessible accessibilityLabel={b.descricao}>
                      {b.total > 0 && (
                        <View style={[s.pilha, { height: `${b.altura * 100}%` }]}>
                          {b.incertas > 0 && <View style={{ flex: b.incertas, backgroundColor: COR.incertas }} />}
                          {b.negados > 0 && <View style={{ flex: b.negados, backgroundColor: COR.negados }} />}
                          {b.liberados > 0 && <View style={{ flex: b.liberados, backgroundColor: COR.liberados }} />}
                        </View>
                      )}
                    </View>
                  ))}
                </View>

                {/* rótulos espaçados (ex.: a cada 3 horas ou a cada 5 dias), centralizados sob a barra */}
                <View style={s.rotulos} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
                  {barras.map((b) => (
                    <View key={b.id} style={s.rotuloLugar}>
                      {!!b.rotulo && (
                        <Text style={s.rotulo} numberOfLines={1}>
                          {b.rotulo}
                        </Text>
                      )}
                    </View>
                  ))}
                </View>
              </View>
            )}
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

function ItemLegenda({ cor, texto }: { cor: string; texto: string }) {
  return (
    <View style={s.legendaItem}>
      <View style={[s.legendaCor, { backgroundColor: cor }]} />
      <Text style={s.legendaTxt}>{texto}</Text>
    </View>
  );
}

const ALTURA_DO_GRAFICO = 160;

const s = StyleSheet.create({
  safe: { flex: 1, backgroundColor: Cores.fundo },
  content: { padding: 24, paddingBottom: 40, width: "100%", maxWidth: 480, alignSelf: "center" },
  topo: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  logo: { width: 100, height: 100 },
  titulo: { color: Cores.texto, fontSize: 30, marginTop: 24, fontFamily: "Poppins_700Bold" },
  subtitulo: { color: Cores.textoSecundario, fontSize: 14, marginBottom: 24, fontFamily: "Poppins_500Medium" },

  periodos: { flexDirection: "row", gap: 12, marginBottom: 20 },
  periodo: { flex: 1, paddingVertical: 10, borderRadius: 12, borderWidth: 1, borderColor: Cores.borda, alignItems: "center" },
  periodoAtivo: { backgroundColor: Cores.botao, borderColor: Cores.botao },
  periodoTxt: { color: Cores.texto, fontSize: 14, fontFamily: "Poppins_600SemiBold" },
  periodoTxtAtivo: { color: Cores.botaoTexto },

  carregando: { marginBottom: 16 },
  erro: { color: Cores.erro, textAlign: "center", marginBottom: 16 },
  vazio: { color: Cores.textoSecundario, textAlign: "center", marginTop: 8, fontFamily: "Poppins_500Medium" },

  grade: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", rowGap: 16, marginBottom: 24 },
  cartao: { width: "48%", backgroundColor: Cores.cartao, borderRadius: 20, padding: 14 },
  cartaoValor: { color: Cores.botaoTexto, fontSize: 28, fontFamily: "Poppins_700Bold" },
  cartaoTitulo: { color: Cores.botaoTexto, fontSize: 13, fontFamily: "Poppins_600SemiBold" },
  cartaoDetalhe: { color: Cores.botaoTexto, fontSize: 11, marginTop: 2, opacity: 0.8 },

  grafico: { backgroundColor: Cores.campo, borderWidth: 1, borderColor: Cores.borda, borderRadius: 16, padding: 14 },
  graficoTopo: { flexDirection: "row", justifyContent: "space-between", alignItems: "baseline" },
  graficoTitulo: { color: Cores.texto, fontSize: 16, fontFamily: "Poppins_600SemiBold" },
  graficoMaximo: { color: Cores.textoSecundario, fontSize: 12, fontFamily: "Poppins_400Regular" },

  legenda: { flexDirection: "row", flexWrap: "wrap", gap: 14, marginTop: 6, marginBottom: 14 },
  legendaItem: { flexDirection: "row", alignItems: "center", gap: 6 },
  legendaCor: { width: 10, height: 10, borderRadius: 3 },
  legendaTxt: { color: Cores.texto, fontSize: 12, fontFamily: "Poppins_500Medium" },

  barras: {
    height: ALTURA_DO_GRAFICO,
    flexDirection: "row",
    alignItems: "flex-end",
    borderBottomWidth: 1,
    borderBottomColor: Cores.borda,
  },
  coluna: { flex: 1, height: "100%", justifyContent: "flex-end", marginHorizontal: 1 },
  pilha: { minHeight: 2, borderTopLeftRadius: 3, borderTopRightRadius: 3, overflow: "hidden" },

  rotulos: { flexDirection: "row", marginTop: 6 },
  rotuloLugar: { flex: 1, alignItems: "center", marginHorizontal: 1, overflow: "visible" },
  // mais largo que a barra: o texto passa para os lados, onde não há outro rótulo
  rotulo: { width: 44, textAlign: "center", color: Cores.textoSecundario, fontSize: 10, fontFamily: "Poppins_500Medium" },
});
