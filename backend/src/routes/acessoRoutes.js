const router = require("express").Router();

const { autenticar, exigirContexto } = require("../middlewares/autenticar");
const AcessoController = require("../controllers/AcessoController");

// Relatório e estatísticas de acessos: só o login da empresa/condomínio e os administradores (o comum não vê)
const gestores = exigirContexto("empresa", "adm");

router.get("/", autenticar, gestores, AcessoController.listar);
router.get("/estatisticas", autenticar, gestores, AcessoController.estatisticas);
// link novo da imagem de uma leitura da empresa (o da lista vale 60 minutos)
router.get("/:messageId/imagem", autenticar, gestores, AcessoController.linkDaImagem);

module.exports = router;
