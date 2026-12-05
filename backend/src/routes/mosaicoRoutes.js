const express = require("express");
const router = express.Router();

const { lerConfigAcessos } = require("../config/acessos");
const MosaicoController = require("../controllers/MosaicoController");

// Corpo cru (bytes do JPEG), só nesta rota. O limite (MOSAICO_TAMANHO_MAX_KB) é lido ao subir.
const lerJpeg = express.raw({ type: "image/jpeg", limit: lerConfigAcessos().mosaicoTamanhoMaxKb * 1024 });

// I7 -> A8: token, tipo e id são conferidos ANTES de ler o corpo
router.post(
  "/:messageId",
  MosaicoController.exigirToken,
  MosaicoController.exigirJpeg,
  MosaicoController.validarMessageId,
  lerJpeg,
  MosaicoController.receber
);

// App -> A8: link assinado devolvido por GET /api/acessos ou GET /api/acessos/:messageId/imagem (sem login)
router.get("/:messageId", MosaicoController.enviar);

router.use(MosaicoController.erroAoLerCorpo);

module.exports = router;
