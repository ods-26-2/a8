import {
  Poppins_400Regular,
  Poppins_500Medium,
  Poppins_600SemiBold,
  Poppins_700Bold,
} from "@expo-google-fonts/poppins";
import { useFonts } from "expo-font";
import { SymbolView } from "expo-symbols";
import { ActivityIndicator, Image, Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { CampoTexto } from "@/components/Input";
import { Cores } from "@/constants/parkflow";
import { useRelatorioController } from "@/controllers/useRelatorioController";
import {
  Acesso,
  PERIODOS,
  formatarDataHora,
  ladoLegivel,
  motivoLegivel,
  resultadoLegivel,
} from "@/models/Relatorio";

export default function RelatorioView() {
  const [fontsLoaded] = useFonts({
    Poppins_400Regular,
    Poppins_500Medium,
    Poppins_600SemiBold,
    Poppins_700Bold,
  });

  const {
    nomeEmpresa, periodo, setPeriodo, busca, setBusca, cartoes, acessos, temMais, carregando, carregandoMais,
    erro, recarregar, carregarMais, imagemDe, marcarImagemComErro, selecionado, abrir, fechar, legenda, voltar,
  } = useRelatorioController();

  if (!fontsLoaded) return null;

  const imagemSelecionada = selecionado ? imagemDe(selecionado) : null;

  return (
    <SafeAreaView style={s.safe}>
      <ScrollView contentContainerStyle={s.content} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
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

        <Text style={s.titulo}>Relatório</Text>
        <Text style={s.subtitulo} numberOfLines={1}>{nomeEmpresa}</Text>

        <View style={s.periodos}>
          {PERIODOS.map((p) => {
            const ativo = p.id === periodo;
            return (
              <Pressable key={p.id} style={[s.periodo, ativo && s.periodoAtivo]} onPress={() => setPeriodo(p.id)}>
                <Text style={[s.periodoTxt, ativo && s.periodoTxtAtivo]}>{p.titulo}</Text>
              </Pressable>
            );
          })}
        </View>

        <View style={s.grade}>
          {cartoes.map((c) => (
            <View key={c.id} style={s.cartao}>
              <Text style={s.cartaoValor}>{c.valor}</Text>
              <Text style={s.cartaoTitulo}>{c.titulo}</Text>
              {!!c.detalhe && <Text style={s.cartaoDetalhe}>{c.detalhe}</Text>}
            </View>
          ))}
        </View>

        <CampoTexto
          label="Buscar por placa"
          icone={{ ios: "magnifyingglass", android: "search", web: "search" }}
          placeholder="Ex.: ABC1D23"
          autoCapitalize="characters"
          maxLength={7}
          value={busca}
          onChangeText={setBusca}
        />

        {carregando && <ActivityIndicator color={Cores.texto} style={s.espaco} />}

        {!!erro && (
          <Pressable onPress={recarregar}>
            <Text style={s.erro}>{erro} Toque para tentar de novo.</Text>
          </Pressable>
        )}

        {!carregando && !erro && acessos.length === 0 && (
          <Text style={s.vazio}>
            {busca ? "Nenhum acesso com essa placa no período." : "Nenhum acesso registrado no período."}
          </Text>
        )}

        <View style={s.lista}>
          {acessos.map((a) => (
            <ItemAcesso
              key={a.messageId}
              acesso={a}
              imagem={imagemDe(a)}
              onErroImagem={() => marcarImagemComErro(a.messageId)}
              onPress={() => abrir(a)}
            />
          ))}
        </View>

        {temMais && !carregando && (
          <Pressable style={[s.botaoMais, carregandoMais && s.off]} onPress={carregarMais} disabled={carregandoMais}>
            {carregandoMais ? <ActivityIndicator color={Cores.texto} /> : <Text style={s.botaoMaisTxt}>Carregar mais</Text>}
          </Pressable>
        )}
      </ScrollView>

      <Modal visible={!!selecionado} transparent animationType="fade" onRequestClose={fechar}>
        <View style={s.fundoModal}>
          <View style={s.caixaModal}>
            {imagemSelecionada ? (
              <Image
                source={{ uri: imagemSelecionada }}
                style={s.imagemGrande}
                resizeMode="contain"
                onError={() => selecionado && marcarImagemComErro(selecionado.messageId)}
              />
            ) : (
              <View style={[s.imagemGrande, s.semImagem]}>
                <Text style={s.semImagemTxt}>imagem expirada</Text>
              </View>
            )}
            {!!selecionado && <Text style={s.legenda}>{legenda(selecionado)}</Text>}
            <Pressable style={s.botaoFechar} onPress={fechar}>
              <Text style={s.botaoFecharTxt}>Fechar</Text>
            </Pressable>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

type ItemProps = {
  acesso: Acesso;
  imagem: string | null;
  onErroImagem: () => void;
  onPress: () => void;
};

function ItemAcesso({ acesso, imagem, onErroImagem, onPress }: ItemProps) {
  const liberado = acesso.resultado === "liberado";
  return (
    <Pressable
      style={({ pressed }) => [s.item, pressed && s.itemPressionado]}
      onPress={onPress}
      accessibilityLabel={`Acesso da placa ${acesso.placa}`}>
      {imagem ? (
        <Image source={{ uri: imagem }} style={s.miniatura} resizeMode="cover" onError={onErroImagem} />
      ) : (
        <View style={[s.miniatura, s.semImagem]}>
          <Text style={s.semImagemMini}>imagem expirada</Text>
        </View>
      )}

      <View style={s.itemTexto}>
        <View style={s.itemLinha}>
          <Text style={s.itemPlaca}>{acesso.placa}</Text>
          {!!acesso.lado && (
            <View style={s.selo}>
              <Text style={s.seloTxt}>{ladoLegivel(acesso.lado)}</Text>
            </View>
          )}
        </View>
        <Text style={s.itemData}>{formatarDataHora(acesso.capturadoEm)}</Text>
        <Text style={s.itemMotivo} numberOfLines={1}>
          <Text style={{ color: liberado ? Cores.sucesso : Cores.erro }}>{resultadoLegivel(acesso.resultado)}</Text>
          {` · ${motivoLegivel(acesso.motivo)}`}
        </Text>
      </View>
    </Pressable>
  );
}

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

  grade: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", rowGap: 16, marginBottom: 24 },
  cartao: { width: "48%", backgroundColor: Cores.cartao, borderRadius: 20, padding: 14 },
  cartaoValor: { color: Cores.botaoTexto, fontSize: 28, fontFamily: "Poppins_700Bold" },
  cartaoTitulo: { color: Cores.botaoTexto, fontSize: 13, fontFamily: "Poppins_600SemiBold" },
  cartaoDetalhe: { color: Cores.botaoTexto, fontSize: 11, marginTop: 2, opacity: 0.8 },

  espaco: { marginTop: 24 },
  erro: { color: Cores.erro, textAlign: "center", marginTop: 16 },
  vazio: { color: Cores.textoSecundario, textAlign: "center", marginTop: 24 },

  lista: { gap: 12 },
  item: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    backgroundColor: Cores.campo,
    borderWidth: 1,
    borderColor: Cores.borda,
    borderRadius: 16,
    padding: 12,
  },
  itemPressionado: { borderColor: Cores.texto },
  miniatura: { width: 72, height: 54, borderRadius: 8, backgroundColor: Cores.fundo },
  semImagem: { alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: Cores.borda },
  semImagemMini: { color: Cores.textoSecundario, fontSize: 10, textAlign: "center", paddingHorizontal: 4 },
  itemTexto: { flex: 1 },
  itemLinha: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  itemPlaca: { color: Cores.texto, fontSize: 16, letterSpacing: 1, fontFamily: "Poppins_700Bold" },
  selo: { borderWidth: 1, borderColor: Cores.borda, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 2 },
  seloTxt: { color: Cores.texto, fontSize: 12, fontFamily: "Poppins_600SemiBold" },
  itemData: { color: Cores.textoSecundario, fontSize: 13, marginTop: 2, fontFamily: "Poppins_400Regular" },
  itemMotivo: { color: Cores.texto, fontSize: 13, marginTop: 2, fontFamily: "Poppins_500Medium" },

  botaoMais: { borderWidth: 1, borderColor: Cores.borda, paddingVertical: 14, borderRadius: 12, alignItems: "center", marginTop: 20 },
  botaoMaisTxt: { color: Cores.texto, fontFamily: "Poppins_600SemiBold" },
  off: { opacity: 0.6 },

  // modal no estilo do ModalConfirmar
  fundoModal: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.65)",
    justifyContent: "center",
    alignItems: "center",
    padding: 24,
  },
  caixaModal: {
    width: "100%",
    maxWidth: 480,
    backgroundColor: Cores.campo,
    borderWidth: 1,
    borderColor: Cores.borda,
    borderRadius: 20,
    padding: 16,
    alignItems: "center",
  },
  imagemGrande: { width: "100%", aspectRatio: 4 / 3, borderRadius: 12, backgroundColor: Cores.fundo },
  semImagemTxt: { color: Cores.textoSecundario, fontSize: 14, fontFamily: "Poppins_500Medium" },
  legenda: { color: Cores.texto, fontSize: 14, marginTop: 12, textAlign: "center", fontFamily: "Poppins_500Medium" },
  botaoFechar: { marginTop: 16, paddingVertical: 12, paddingHorizontal: 32, borderRadius: 12, borderWidth: 1, borderColor: Cores.borda },
  botaoFecharTxt: { color: Cores.texto, fontFamily: "Poppins_600SemiBold" },
});
