import { processarAgendadas } from "./services/agendadas.js";
import "dotenv/config";
import "./tz.js";   // fuso da operação — antes de qualquer conta com data
import express from "express";
import zlib from "node:zlib";
import { agirNosVencidosEmTodas } from "./services/prazo-vencido.js";
import { avisarVencimentosEmTodas } from "./services/avisos-vencimento.js";
import { agirSemRespostaEmTodas } from "./services/catraca-tempo.js";
import cors from "cors";
import path from "path";
import { readFileSync } from "fs";
import { fileURLToPath } from "url";
import authRoutes from "./routes/auth.routes.js";
import leadsRoutes from "./routes/leads.routes.js";
import distRoutes from "./routes/distribution.routes.js";
import msgRoutes from "./routes/messages.routes.js";
import anexoDownloadRoutes from "./routes/anexo-download.routes.js";
import tarefasRoutes, { tarefasPorId } from "./routes/tarefas.routes.js";
import etapaPedidosRoutes from "./routes/etapa-pedidos.routes.js";
import leadImoveisRoutes from "./routes/lead-imoveis.routes.js";
import leadAnexosRoutes from "./routes/lead-anexos.routes.js";
import metaWebhook from "./routes/meta.webhook.js";
import uazapiWebhook from "./routes/uazapi.webhook.js";
import whatsappOficialWebhook from "./routes/whatsapp-oficial.webhook.js";
import pushRoutes from "./routes/push.routes.js";
import assinaturaRoutes from "./routes/assinatura.routes.js";
import diagRoutes from "./routes/diag.routes.js";
import reportsRoutes from "./routes/reports.routes.js";
import produtosRoutes from "./routes/produtos.routes.js";
import cartasRoutes from "./routes/cartas.routes.js";
import pipelinesRoutes from "./routes/pipelines.routes.js";
import tagsRoutes from "./routes/tags.routes.js";
import estruturaRoutes from "./routes/estrutura.routes.js";
import triagemRoutes from "./routes/triagem.routes.js";
import lotesRoutes from "./routes/lotes.routes.js";
import agenteRoutes from "./routes/agente.routes.js";
import financeiroRoutes from "./routes/financeiro.routes.js";
import { avisoDaManha as avisoDoFinanceiro } from "./services/financeiro.js";
import maquinasRoutes, { paginaDoOperador } from "./routes/maquinas.routes.js";
import { cobrarFaltas as faltasDasMaquinas, enviarAvisos as avisosDasMaquinas } from "./services/maquinas.js";
import { retomarPendentes as retomarAgente, rodarRelatorios as relatoriosDaAgente } from "./services/agente-admin.js";
import { expirarVencidas as expirarReservasDeLote, ligarModo as ligarModoEmpreendimento } from "./services/lotes.js";
import db from "./db.js";
import gruposRoutes from "./routes/grupos.routes.js";
import { gestao as googleRoutes, retorno as googleRetorno } from "./routes/google.routes.js";
import { paginas as sitePaginas, gestao as siteGestao, dominioProprio, previas as sitePrevias } from "./routes/site.routes.js";
import marketingRoutes from "./routes/marketing.routes.js";
import redesRoutes from "./routes/redes.routes.js";
import { assistente as assistenteRoutes, suporte as suporteRoutes } from "./routes/assistente.routes.js";
import { gestao as metaConexaoGestao, retorno as metaConexaoRetorno } from "./routes/meta-conexao.routes.js";
import { feeds as portaisFeeds, webhook as portaisWebhook, gestao as portaisGestao } from "./routes/portais.routes.js";
import canaisRoutes from "./routes/canais.routes.js";
import publicoRoutes from "./routes/publico.routes.js";
import entradaSiteRoutes from "./routes/entrada-site.routes.js";
import propostaRoutes from "./routes/proposta.routes.js";
import painelRoutes from "./routes/painel.routes.js";
import orgsRoutes, { fundoDoLogin } from "./routes/orgs.routes.js";
import plantaoRoutes from "./routes/plantao.routes.js";
import configRoutes from "./routes/config.routes.js";
import { pastaLocal, modoArmazenamento, conferirR2, conferirPublicoR2 } from "./services/storage.js";
import { ambienteConfere } from "./services/asaas.js";
import { ambientePagarmeConfere } from "./services/pagarme.js";
import { mailConfigured } from "./services/mail.js";
import { uazapiConfigured } from "./services/uazapi.js";
import { bootstrap } from "./bootstrap.js";
import { authRequired } from "./auth.js";
import { cabecalhosDeSeguranca } from "./seguranca.js";
import { cofreLigado } from "./services/cofre.js";
import { porteiro } from "./services/assinatura.js";
import { agendarCorte } from "./services/expediente.js";
import { backupSePassouDaHora } from "./services/backup.js";
import { avisarPlantaoEmTodas } from "./services/plantao.js";
import { avisarSemRespostaEmTodas } from "./services/alerta.js";
import { garantirContaDemo, reseedDemoSePassouDaHora } from "./services/demo.js";
import { garantirContaDemoCca, reseedDemoCcaSePassouDaHora } from "./services/demo-cca.js";
import { ajustarAtendentesDoCorrespondente } from "./services/kit-cca.js";
import { processarDisparos } from "./services/disparo.js";
import { processarRedes } from "./services/redes.js";
import { garantirWebhooksEmTodas } from "./services/webhook-uazapi.js";
import { conferirDominiosPendentes } from "./services/site.js";
import { tratarFotosPendentes, passarFotosParaR2 } from "./services/fotos-imovel.js";

const app = express();

/* Atrás do Railway/Cloudflare o endereço de quem chamou vem no cabeçalho
   `x-forwarded-for`, e o `req.ip` é o do proxy — igual para todo mundo. Sem
   isto, os freios por IP (login, esqueci-senha, cadastro pelo site) veriam UM
   IP só e bloqueariam a internet inteira junto na primeira tentativa errada. */
app.set("trust proxy", 1);
app.use(cabecalhosDeSeguranca);

/* CORS: por padrão, SÓ A PRÓPRIA ORIGEM. (02/09/2026)

   Estava `origin: "*"` — qualquer site do mundo podia chamar esta API do
   navegador de quem o visitasse. O estrago era limitado porque o crachá vai
   num cabeçalho e não num cookie (o site de terceiro não consegue lê-lo), mas
   "limitado" não é "nenhum", e `*` também abre as rotas públicas de escrita
   para automação a partir de qualquer página.

   Hoje a tela é servida por ESTE servidor (`/app`), então mesma origem: não há
   CORS nenhum a permitir. `FRONTEND_ORIGIN` continua existindo para o dia em
   que o CRM voltar a ser hospedado à parte, e aceita uma lista separada por
   vírgula — `https://www.conhubcrm.com.br,https://app.conhubcrm.com.br` — que
   é justamente o que a separação de domínios planejada vai precisar. */
/* O FORMULÁRIO DO SITE DA IMOBILIÁRIA (11/11/2026): CORS próprio (só os
   sites que alguma conta cadastrou) e corpo lido lá dentro — por isso antes
   do cors() global, com caminho explícito. */
app.use("/publico/leads", entradaSiteRoutes);

const ORIGENS = String(process.env.FRONTEND_ORIGIN || "").split(",").map(s => s.trim()).filter(Boolean);
app.use(cors({
  origin: ORIGENS.length ? ORIGENS : false,
  credentials: false,
}));

/* O CORPO GRANDE VALE SÓ ONDE ELE É NECESSÁRIO. (02/09/2026)

   Era `express.json({ limit: "30mb" })` para o sistema inteiro — inclusive
   para as rotas que a internet chama sem login: o login, o cadastro pelo site
   e os dois webhooks. Ou seja, qualquer pessoa podia mandar 30 MB de JSON
   repetidas vezes e fazer o servidor gastar memória e CPU só para analisar o
   que ia jogar fora. É o jeito mais barato de derrubar um CRM.

   Os MB continuam onde eles existem por um motivo real — foto e vídeo de
   imóvel sobem em base64 no corpo —, e o resto passa a caber em 1 MB, que é
   muito para uma mensagem de WhatsApp e pouco para servir de ataque.

   SUBIU DE 30 PARA 45 MB (14/09/2026, pedido do Ali): junto do limite de
   vídeo em `storage.js`, que subiu de 20 para 30 MB. Os dois números têm
   que andar juntos sempre — este é o teto do TRANSPORTE, aquele é o teto do
   ARQUIVO depois de decodificado; 30 MB em base64 pedem uns 40 MB de corpo,
   e o resto é folga para o JSON em volta. */
// "/marketing": a lista de contatos sobe em base64 (até 8 MB, igual à escala do plantão).
// "/assistente": o gestor manda foto, print e PDF ao Claude (até 16 MB por mensagem, em base64).
const CORPO_GRANDE = ["/leads", "/produtos", "/auth/me/foto", "/config/marca", "/config/mensagens", "/plantoes", "/orgs", "/marketing", "/assistente", "/redes", "/site/conteudo/atalho", "/site/capa", "/anuncios-meta/criar", "/financeiro/documentos", "/financeiro/importar"];
const jsonGrande = express.json({ limit: "45mb" });
// "/m/": o checklist da máquina (aberto, sem login) manda a foto do painel e as dos problemas.
const jsonMaquina = express.json({ limit: "8mb" });
/* Os webhooks guardam o corpo CRU: a assinatura da Meta é sobre os bytes
   que ela mandou, e refazer o texto com JSON.stringify não reproduz o
   original quando ele vem com "\u00e3" ou "\/" — a conferência recusava
   aviso verdadeiro (01/10/2026, "assinatura não confere" com a chave certa). */
const jsonNormal = express.json({ limit: "1mb",
  verify: (req, res, buf) => { if (req.originalUrl.startsWith("/webhooks/")) req.rawBody = buf; } });
app.use((req, res, next) =>
  (req.path.startsWith("/m/") ? jsonMaquina : CORPO_GRANDE.some(p => req.path.startsWith(p)) ? jsonGrande : jsonNormal)(req, res, next));

/* RESPOSTAS COMPACTADAS (28/09/2026, teste de carga). O servidor mandava tudo
   cru: a lista de leads de uma imobiliária grande passava de 20 MB, e a
   própria página do CRM (~900 KB) ia inteira a cada abertura, no 4G do
   corretor. Texto JSON compacta 8 a 50 vezes. `zlib.gzip` roda FORA da linha
   principal do Node, então compactar não para o servidor (e não segura o
   webhook que chega no mesmo instante). Nível 1: o mais rápido, e a
   diferença de tamanho para os níveis altos é pequena neste tipo de texto.
   Só a partir de 8 KB — abaixo disso a economia não paga o trabalho. Não
   bloqueia nem responde nada sozinho: só troca a forma de enviar o que a
   rota já ia mandar, por isso pode ficar antes de todas elas. */
const aceitaGzip = (req) => /\bgzip\b/.test(req.headers["accept-encoding"] || "");
app.use("/", (req, res, next) => {
  if (!aceitaGzip(req)) return next();
  const jsonOriginal = res.json.bind(res);
  res.json = (corpo) => {
    const texto = JSON.stringify(corpo);
    if (texto === undefined || texto.length < 8192) return jsonOriginal(corpo);
    zlib.gzip(texto, { level: 1 }, (erro, compactado) => {
      if (res.headersSent) return;
      if (erro) return res.type("json").send(texto);
      res.set({ "Content-Type": "application/json; charset=utf-8", "Content-Encoding": "gzip", Vary: "Accept-Encoding" });
      res.setHeader("Content-Length", compactado.length);
      res.end(compactado);
    });
    return res;
  };
  next();
});

// Três vezes hoje a gente perdeu tempo sem saber se o servidor já estava
// rodando o código novo ou ainda o antigo. A lista de recursos responde isso
// em cinco segundos, sem precisar do painel da hospedagem: se o recurso não
// está aqui, o deploy não chegou — não adianta procurar erro na tela.
const NO_AR_DESDE = Date.now();
const RECURSOS = [
  "catraca-atendentes",   // lead novo cai direto na atendente da vez
  "finalizar-conversa",   // botões Finalizar / Marcar como lida
  "midia-recebida",       // foto, áudio e documento do cliente aparecem no chat
  "anexos-enviados",      // clipe: fotos, vídeo, áudio gravado
  "localizacao",          // envio do ponto no mapa
  "push",                 // notificação no celular
  "score",                // ranking e recomendação de direcionamento
  "base-leads",           // exportação e importação da base
  "simulacoes",           // simulação de financiamento na ficha do lead
  "assinatura",           // mensalidade e bloqueio por atraso (Asaas)
  "conferencia-r2",       // /integracoes aponta qual variável do R2 está errada
  "pagamentos",           // histórico da mensalidade: apagar, corrigir, reorganizar
  "titular-assinatura",   // mensalidade só para o dono da conta
  "importacao-em-lote",   // conferir antes de subir e desfazer a lista inteira
  "gestor-master",        // dono da plataforma, invisivel para a equipe da imobiliaria
  "hub-de-contas",        // o master escolhe em qual imobiliaria vai trabalhar
  "expediente",           // prontidao cai no fim do dia + historico de disponibilidade
  "ponto-atendente",      // a chave da atendente vira registro de ponto, com relatorio
  "crm-no-backend",       // o proprio servidor entrega o CRM (raiz e /app)
  "plantao",              // escala de plantao, lembrete no painel e aviso as 08:00
  "escala-xlsx",          // sobe a escala direto da planilha do Excel (.xlsx)
  "plantao-no-relatorio", // leads por dia + escala e prontidao no relatorio individual
  "escala-apagar",        // apagar a escala do mes inteiro pela tela
  "filtro-por-dia",       // leads por dia abre num dia so; historico conta dia de calendario
  "etapa-por-palavra",    // o funil so anda quando a palavra da etapa e dita na conversa
  "reanalise-funil",      // passa a regra nova nos leads que ja existem (conferir e aplicar)
  "catraca-do-gestor",    // o gestor enxerga a catraca, como a atendente
  "alerta-sem-resposta",  // avisa o corretor e deixa a gestao cutucar o atendimento parado
  "responder-mensagem",   // citar uma mensagem especifica, como o Responder do WhatsApp
  "editar-mensagem",      // editar em ate 15 min, e so se a Orkesio editar de verdade
  "link-nova-senha",      // gestor gera link de redefinicao, sem depender de e-mail
  "lead-clicavel",        // base de leads e relatorio abrem a conversa no clique
  "venda-por-data",       // KPI de venda conta pela data da venda, nao pela entrada do lead
  "sugestao-da-semana",   // recomendacao sai do desempenho da semana entre os 5 melhores
  "previa-da-colagem",    // imagem colada aparece antes de ir para o cliente
  "resultado-da-ligacao", // popup depois de ligar: o que aconteceu na chamada
  "configuracoes",        // aba Configuracoes: mensagens automaticas + conexao
  "whatsapp-oficial",     // API oficial da Meta (Cloud API) como segundo provedor de WhatsApp
];
/* O SITE NO DOMÍNIO DA IMOBILIÁRIA (04/10/2026): pedido que chega pelo
   domínio de um site cadastrado é o site, na raiz. A única peça montada SEM
   caminho no servidor, e de propósito: ela não barra nada do endereço do
   CETRO — pedido de outro endereço passa direto, sem consulta ao banco
   (routes/site.routes.js → dominioProprio). Fica antes de tudo para que o
   domínio do cliente nunca abra o CRM nem a API. */
app.use(dominioProprio);
app.get("/health", (_req, res) => res.json({
  ok: true,
  service: "con-crm",
  versao: (process.env.RAILWAY_GIT_COMMIT_SHA || "").slice(0, 7) || "desconhecida",
  no_ar_desde: new Date(NO_AR_DESDE).toISOString(),
  recursos: RECURSOS,
}));

// Onde ficam as páginas servidas pelo próprio backend: o CRM, o cadastro e a
// página de definir senha. Declarado aqui porque tudo abaixo depende dele.
const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public");

/* O CRM servido pelo próprio backend, em /app.

   Rota de fuga: o site tem domínio e hospedagem próprios (Cloudflare), mas
   quando aquela publicação falha a equipe fica com a tela antiga e o servidor
   novo — e nada funciona. Aqui a tela vem do mesmo deploy que o servidor,
   então as duas pontas nunca ficam em versões diferentes.

   ANTES do express.static de propósito: o static responderia primeiro (ele
   resolve /app -> app.html pela opção `extensions`) e aplicaria o cache dele.
   E cache é exatamente o que esta rota existe para não ter — `cacheControl:
   false` porque o sendFile sobrescreve o cabeçalho se a gente não desligar. */
const semCache = { cacheControl: false, headers: { "Cache-Control": "no-store" } };

/* Servido daqui, o CRM precisa falar com ESTE servidor.

   O arquivo publicado no site aponta para o endereco fixo do backend, o que e
   certo la (origens diferentes). Aqui a origem e a mesma, entao injetamos o
   endereco na hora: sem isso a tela abria e o login dava "sem conexao com o
   servidor", porque ela procurava a API do lado de fora.

   Como bonus, some o CORS: mesma origem para tela e API. */
/* A pagina pronta fica guardada por endereco. Sem isto, cada abertura criava
   uma copia de 400 KB do arquivo so para injetar uma linha — 1000 aberturas
   somavam 20 MB de lixo esperando o coletor. Sao poucos enderecos (o do
   Railway e, quando houver, o dominio proprio), entao o mapa nao cresce. */
const paginaApp = new Map();
/* Vale para o CRM E para as páginas públicas (cadastro, definir senha).

   Elas traziam o endereço do backend escrito no código, com o do Railway como
   padrão. Enquanto a produção FOR o Railway isso funciona por coincidência —
   mas o link de cadastro ou de nova senha aberto por qualquer outro endereço
   (domínio próprio, teste local) ia falar com o servidor errado e dizer que o
   link é inválido. Servidas daqui, elas passam a falar com quem as entregou. */
function servirPagina(arquivo, req, res, erroSeFaltar) {
  const base = (process.env.APP_URL || `${req.protocol}://${req.get("host")}`).replace(/\/$/, "");
  const chave = `${arquivo}|${base}`;
  try {
    if (!paginaApp.has(chave)) {
      const bruto = readFileSync(path.join(publicDir, arquivo), "utf8");
      const texto = bruto.replace("<script>",
        `<script>window.CON_CRM_API=${JSON.stringify(base)}</script>\n<script>`);
      // A versão compactada é feita uma vez e guardada junto (ver "RESPOSTAS COMPACTADAS").
      paginaApp.set(chave, { texto, gz: zlib.gzipSync(texto, { level: 6 }) });
    }
    const pagina = paginaApp.get(chave);
    res.set("Cache-Control", "no-store").type("html");
    if (!aceitaGzip(req)) return res.send(pagina.texto);
    res.set({ "Content-Encoding": "gzip", Vary: "Accept-Encoding" });
    res.setHeader("Content-Length", pagina.gz.length);
    res.end(pagina.gz);
  } catch (e) {
    res.status(404).send(erroSeFaltar);
  }
}
/* A tela do CRM (o login) não vai para o Google (05/10/2026): o resultado da
   busca por "CETRO" passou a ser "CETRO: Login". Quem procura o CETRO tem
   que cair no site de vendas (`conhubcrm.com.br`), que é o que se indexa. */
const servirApp = (req, res) => {
  res.set("X-Robots-Tag", "noindex");
  servirPagina("app.html", req, res, "O CRM ainda nao foi publicado neste servidor.");
};
app.get(["/app", "/app.html"], servirApp);
// Qual versão do CRM este servidor está entregando.
app.get("/versao.txt", (_req, res) =>
  res.type("text/plain").sendFile(path.join(publicDir, "versao.txt"), semCache));

/* ANTES do express.static, pelo mesmo motivo do /app: com `extensions:
   ["html"]` o static resolve /definir-senha -> definir-senha.html e responde
   primeiro, servindo o arquivo cru — sem o endereco do servidor injetado. Foi
   o que fez o link de nova senha dizer "link invalido" fora da producao. */
app.get("/cadastro", (req, res) => servirPagina("cadastro.html", req, res, "Pagina de cadastro nao encontrada."));
app.get("/definir-senha", (req, res) => servirPagina("definir-senha.html", req, res, "Pagina de senha nao encontrada."));
/* A porta do DONO de imobiliária. O corretor entra pelo /cadastro com o código
   da casa dele no link; quem ainda não tem casa vem por aqui e sai com o
   código na mão. Dois endereços porque são duas pessoas diferentes. */
const paginaImobiliaria = (req, res) => servirPagina("criar-imobiliaria.html", req, res, "Pagina de cadastro da imobiliaria nao encontrada.");
app.get("/criar-imobiliaria", paginaImobiliaria);
// Apelido curto: é o que cabe num card de anúncio e o que as pessoas chutam.
app.get("/nova-imobiliaria", paginaImobiliaria);

/* A PORTA DO CORRETOR AUTÔNOMO — o botão "Testar 14 dias grátis" do site.

   Ela existe como PÁGINA, e não como um formulário dentro do site de vendas,
   por um motivo prático que vale mais do que parece: assim o botão do site é
   um link simples (`href`), sem código, sem chave de API, sem CORS. O dia em
   que o texto do cadastro mudar, muda aqui — sem tocar no site, sem depender
   de crédito de ferramenta nenhuma.

   Três endereços para a mesma página porque são três palpites de gente: o que
   escrevo no anúncio, o que a pessoa digita e o que o site linka. */
const paginaComecar = (req, res) => servirPagina("comecar.html", req, res, "Pagina de cadastro nao encontrada.");
app.get("/comecar", paginaComecar);
app.get("/teste-gratis", paginaComecar);
// Cadastro do Correspondente Caixa Aqui (15/12/2026): 90 dias grátis, sem cartão (services/kit-cca.js).
app.get("/correspondente", (req, res) => servirPagina("correspondente.html", req, res, "Pagina de cadastro nao encontrada."));
// Cadastro de empresa de outro ramo (22/12/2026): a conta é montada na conversa com o assistente (services/kit-negocio.js).
const paginaNegocio = (req, res) => servirPagina("negocio.html", req, res, "Pagina de cadastro nao encontrada.");
app.get("/negocio", paginaNegocio);
app.get("/comecar-negocio", paginaNegocio);
app.get("/proposta/:codigo", (req, res) => {
  res.set("X-Robots-Tag", "noindex, nofollow");
  servirPagina("proposta.html", req, res, "Pagina da proposta nao encontrada.");
});
app.get("/sou-corretor", paginaComecar);
/* CHECKLIST DA MÁQUINA (01/01/2027): a página que o código colado na máquina
   abre. Pública de propósito — o operador não tem login — e antes do porteiro:
   conta em atraso não pode deixar máquina com defeito rodando sem registro. */
app.use("/m", paginaDoOperador((req, res) => servirPagina("maquina.html", req, res, "Pagina do checklist nao encontrada."),
  (req, res) => servirPagina("maquina-autorizar.html", req, res, "Pagina de autorizacao nao encontrada.")));

/* A FOTO DA TELA DE ENTRADA, sem exigir login.

   O CSS do login pede `/login-fundo.jpg` e a tela é desenhada antes de existir
   sessão — então este caminho precisa responder para qualquer visitante. O
   arquivo em si vive no armazenamento (R2 ou disco), como as fotos dos
   imóveis: aqui só redirecionamos para ele.

   Sem foto escolhida a resposta é 404, e o navegador simplesmente não pinta a
   camada — o verde profundo que está embaixo continua ali. É por isso que a
   tela de entrada nunca depende deste arquivo existir.

   Fica ANTES do express.static de propósito: se um dia alguém puser um
   login-fundo.jpg dentro de public/, o static responderia primeiro e a escolha
   feita na tela deixaria de valer, sem nenhum erro aparecer. */
app.get("/login-fundo.jpg", (_req, res) => {
  const fundo = fundoDoLogin();
  if (!fundo || !fundo.url) return res.status(404).end();
  res.redirect(302, fundo.url);
});

app.use(express.static(publicDir, { extensions: ["html"] }));
/* A raiz abre o CRM.

   Antes ela redirecionava para o cadastro, o que fazia sentido quando este
   servidor era só a API e o site morava em outro lugar. Com o domínio próprio
   apontando para cá, a porta da frente tem que ser o sistema — quem vai se
   cadastrar chega pelo link com o código (/cadastro?c=...), que continua igual. */
app.get("/", (req, res) => servirApp(req, res));

/* Assinatura e webhook do Asaas entram ANTES do porteiro: é esta rota que
   desenha a tela de bloqueio e é por este webhook que o desbloqueio chega.
   Trancá-las junto seria trancar a chave do lado de dentro. */
/* A PORTA DO SITE, e ela vem ANTES do porteiro da assinatura.

   Quem chega aqui não tem conta nenhuma — é justamente o que ele vem criar.
   Montada depois de qualquer middleware de cobrança ou de login, esta rota
   responderia 401 ou 402 para todo visitante do site, e o sintoma seria o pior
   possível: o botão "Testar 14 dias grátis" falhando calado, sem ninguém de
   dentro perceber que parou de entrar cliente.

   Caminho explícito no `app.use`, como manda a regra desta casa. */
/* O SITE DAS IMOBILIÁRIAS (24/09/2026): público, sem login, e por isso ANTES
   de qualquer roteador montado na raiz — se um deles um dia ganhar um
   `r.use(authRequired)`, o visitante do site não pode ser quem descobre. */
app.use("/imoveis", sitePaginas);
// A prévia de um modelo com imóveis de exemplo (services/cetrolab/demonstracao.js): pública, sem banco.
app.use("/cetrolab/previa", sitePrevias);

app.use("/", publicoRoutes);
/* A proposta personalizada (10/11/2026): pública, antes do porteiro — quem
   paga ainda não tem conta. */
app.use("/", propostaRoutes);

app.use("/", assinaturaRoutes);

app.use("/auth", authRoutes);
/* Porteiro da mensalidade. Fica só nas rotas de TRABALHO.

   Precisa rodar DEPOIS da autenticação: sem saber quem é o usuário, não há
   como saber de qual imobiliária é a cobrança — e ele deixava tudo passar.
   Por isso autentica aqui antes de conferir.

   De fora, de propósito: os webhooks da Meta e da Orkesio (lead que chega
   bloqueado e não é gravado está perdido para sempre) e /leads/export
   (bloquear alguém dos próprios dados de clientes é problema jurídico). */
const cobrando = (req, res, next) => authRequired(req, res, () => porteiro(req, res, next));

app.use("/leads", (req, res, next) => (req.path === "/export" ? next() : cobrando(req, res, next)));
app.use("/leads", leadsRoutes);
app.use("/distribution", cobrando, distRoutes);
app.use("/reports", cobrando, reportsRoutes);
app.use("/plantoes", cobrando, plantaoRoutes);
app.use("/config", cobrando, configRoutes);
app.use("/produtos", cobrando, produtosRoutes);
app.use("/cartas", cobrando, cartasRoutes);     // catálogo de cartas de crédito (correspondente bancário)
/* O core de gestão: funis, etapas e campos personalizados. Caminho explícito,
   como todo o resto — a regra de 13/08/2026 que já custou os webhooks uma vez. */
app.use("/pipelines", cobrando, pipelinesRoutes);
app.use("/canais", cobrando, canaisRoutes);
app.use("/painel", cobrando, painelRoutes);
app.use("/tags", cobrando, tagsRoutes);
app.use("/etapa-pedidos", cobrando, etapaPedidosRoutes);
app.use("/estrutura", cobrando, estruturaRoutes);
app.use("/triagem", cobrando, triagemRoutes); // números novos: é lead ou é pessoal?
app.use("/lotes", cobrando, lotesRoutes); // espelho de lotes da conta de empreendimento (services/lotes.js)
app.use("/financeiro", cobrando, financeiroRoutes); // financeiro, obras e documentos (services/financeiro.js), só na conta liberada
app.use("/maquinas", cobrando, maquinasRoutes); // checklist de máquinas (services/maquinas.js), só na conta liberada
app.use("/agente", cobrando, agenteRoutes); // agente administrativa (services/agente-admin.js), só na conta liberada
app.use("/grupos", cobrando, gruposRoutes);
app.use("/google", cobrando, googleRoutes);   // Google Agenda de cada pessoa (31/10/2026)   // grupos do WhatsApp, quando a linha liga (31/10/2026)
app.use("/portais", cobrando, portaisGestao);   // tela de Portais (só gestor)
app.use("/anuncios-meta", cobrando, metaConexaoGestao); // "Conectar com Facebook" (só gestor)
app.use("/site", cobrando, siteGestao);         // tela "Site" (só gestor)
app.use("/marketing", cobrando, marketingRoutes); // Marketing: termo, listas, bloqueio, número de disparo (só gestor)
app.use("/redes", cobrando, redesRoutes); // Redes sociais: posts programados, engajamento e automação de comentários (só gestor)
app.use("/assistente", cobrando, assistenteRoutes); // assistente de configuração (Claude), só gestão
/* A nuvem de suporte fica FORA do porteiro: conta travada por pagamento é a
   que mais precisa falar com o suporte. O router exige login sozinho. */
app.use("/suporte", suporteRoutes);
// Fotos e vídeos dos imóveis enquanto o armazenamento é o disco da hospedagem.
// Com o Cloudflare R2 ligado, as URLs passam a apontar direto para lá e esta
// rota deixa de ser usada sozinha.
/* O `nosniff` e o `Content-Disposition` aqui não são zelo repetido: esta pasta
   guarda arquivo que veio de FORA (o cliente manda no WhatsApp, o corretor
   sobe do celular). Sem eles, um "documento" com HTML dentro abriria como
   página no MESMO endereço do CRM — e uma página que roda no endereço do CRM
   consegue ler o crachá de quem estiver logado. `attachment` faz o navegador
   baixar em vez de abrir, que é o comportamento certo para arquivo alheio. */
app.use("/arquivos", (req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (!/\.(jpe?g|png|gif|webp|mp4|webm|ogg|mp3|m4a|wav)$/i.test(req.path))
    res.setHeader("Content-Disposition", "attachment");
  next();
}, express.static(pastaLocal(), { maxAge: "7d" }));
// Montado no mesmo prefixo de leadsRoutes — os dois routers se completam.
// Antes ficava em "/", e como ele exige login, bloqueava toda rota registrada depois.
app.use("/leads", msgRoutes);         // POST /leads/:id/messages
/* FORA de `/leads` DE PROPÓSITO — não seria só mais uma rota sem caminho
   explícito (a armadilha de 13/08/2026): `cobrando`, logo acima, protege
   TODO o prefixo `/leads` com `authRequired` antes de qualquer rota deste
   arquivo rodar, e esta é a única do sistema que PRECISA aceitar um pedido
   SEM o cabeçalho Authorization (é a navegação de verdade que o download
   no celular exige — ver o comentário grande em anexo-download.routes.js).
   Ela faz a própria conferência, com um crachá de 2 minutos só seu. */
app.use("/anexo-baixar", anexoDownloadRoutes);
/* Tarefas, com CAMINHO EXPLÍCITO nos dois casos.

   Estava como `app.use(cobrando, tarefasRoutes)` — sem caminho. Sem caminho, o
   `cobrando` vale para toda rota registrada DEPOIS, e as que vinham depois eram
   os webhooks da Meta e da Orkesio: todo lead que chegava pelo WhatsApp levava
   401 e ia para o lixo. É o mesmo tropeço que o comentário acima já descreve. */
app.use("/leads", cobrando, tarefasRoutes);      // /leads/:id/tarefas
app.use("/leads", cobrando, leadImoveisRoutes);  // /leads/:id/imoveis-vinculados e /propostas
app.use("/leads", cobrando, leadAnexosRoutes);   // /leads/:id/anexos
app.use("/tarefas", cobrando, tarefasPorId);     // /tarefas/:id
app.use("/webhooks", metaWebhook);              // GET/POST /webhooks/meta (Lead Ads)
app.use("/webhooks", uazapiWebhook);            // POST /webhooks/uazapi
app.use("/webhooks", whatsappOficialWebhook);   // GET/POST /webhooks/whatsapp-oficial (Cloud API)
/* Portais de imóveis: o portal LÊ o feed e ENTREGA o lead, sem login nenhum —
   quem identifica a imobiliária é o token do endereço (um para cada porta). */
app.use("/webhooks", portaisWebhook);           // POST /webhooks/portais/:token (lead do ZAP, VivaReal, OLX…)
/* A janela do Facebook devolve a pessoa por uma navegação comum, SEM o crachá:
   esta rota confere o `state` assinado em vez do login. */
app.use("/conectar-facebook", metaConexaoRetorno); // GET /conectar-facebook/retorno
app.use("/conectar-google", googleRetorno);       // GET /conectar-google/retorno (31/10/2026)
app.use("/feeds", portaisFeeds);                // GET /feeds/:token/zap.xml e /chavesnamao.xml
app.use("/", pushRoutes);        // GET /push/chave, POST /push/inscrever
app.use("/orgs", orgsRoutes);         // hub de contas (só o master)
app.use("/", diagRoutes);             // GET /integracoes

/* CORPO MAIOR QUE O TETO NÃO PODE FALHAR CALADO (09/09/2026, relatado pelo
   Ali: "os vídeos carregam e não vai"). Quando o `express.json` recusa um
   corpo maior que o limite, ele lança ANTES de chegar em qualquer rota — a
   mensagem 413 escrita à mão em `messages.routes.js` nunca dispara, porque o
   arquivo nem chegou lá. Sem este bloco, o Express respondia com texto puro
   (não `{error:...}`), o `api()` do navegador não sabia ler aquilo, e o
   corretor via o anexo "carregando" para sempre, sem explicação nenhuma.

   O limite de vídeo em `storage.js` foi ajustado para nunca esbarrar aqui de
   novo (ver o comentário lá) — isto é a rede de segurança para quando alguém
   tentar mandar algo grande demais mesmo assim. */
app.use((err, req, res, next) => {
  if (err && err.type === "entity.too.large") {
    return res.status(413).json({ error: "O arquivo é grande demais para o servidor aceitar." });
  }
  next(err);
});

const PORT = process.env.PORT || 4000;
app.listen(PORT, () => {
  const org = bootstrap();
  const base = (process.env.APP_URL || `http://localhost:${PORT}`).replace(/\/$/, "");
  console.log(`Con CRM backend rodando — org: ${org.name}`);
  console.log(`Link de cadastro dos corretores: ${base}/cadastro?c=${org.adm_code}`);
  if (!mailConfigured()) console.log("Atenção: e-mail não configurado (RESEND_API_KEY/MAIL_FROM). Os links de confirmação vão aparecer aqui no log.");
  console.log(`WhatsApp (Orkesio) de ${org.name}: ${uazapiConfigured(org.id) ? "conectado" : "NÃO conectado — ligue em Configurações → Conexão"}`);
  console.log(`Fotos e vídeos dos imóveis: ${modoArmazenamento()}`);
  /* O endereço público do R2 abre? Sem isso, áudio e foto ficam guardados num
     endereço que ninguém abre (ver conferirPublicoR2). A cada 10 minutos,
     para voltar ao R2 sozinho quando o Cloudflare for arrumado. */
  conferirPublicoR2().catch(() => {});
  setInterval(() => conferirPublicoR2().catch(() => {}), 10 * 60000).unref();
  // Erro de digitação nas variáveis é o que mais trava a instalação, e o erro
  // que Cloudflare e Asaas devolvem não diz qual campo está errado. Aqui diz.
  const r2 = conferirR2();
  // Só reclama de quem tentou ligar o R2. Quem roda no disco não preencheu
  // nada de propósito, e não precisa ver cinco linhas de "está vazia".
  if (Object.values(r2.campos).some(v => v === "preenchida"))
    for (const p of r2.problemas) console.log(`Atenção (R2): ${p}`);
  const asaas = ambienteConfere();
  if (asaas) console.log(`Atenção (Asaas): ${asaas}`);
  const pgm = ambientePagarmeConfere();
  if (pgm) console.log(`Atenção (Pagar.me): ${pgm}`);
  /* Fim de expediente: derruba a prontidão de quem ficou de ontem. Roda aqui
     no start (cobre o servidor que estava fora do ar às 18:00) e a cada minuto
     (para o corte acontecer na hora certa com o sistema em uso). */
  agendarCorte();
  /* Aviso das 08:00 de quem está de plantão. No mesmo minuto do corte de
     expediente, e pelo mesmo motivo: o que garante o disparo é o registro de
     "até quando já avisei", não o relógio — servidor que reiniciou às 07:59
     ainda avisa, e servidor que reinicia três vezes não avisa três. */
  avisarPlantaoEmTodas();
  /* Cliente esperando resposta. Mesmo batimento e mesmo princípio: quem
     controla a repetição é o carimbo no lead, não o relógio. */
  avisarSemRespostaEmTodas();
  /* Cópia de segurança diária do banco, para o Cloudflare R2. Entra no mesmo
     batimento pelo mesmo motivo dos dois acima: quem decide se roda hoje é o
     registro de "já fiz hoje" (config_plataforma), não o relógio — servidor
     que estava fora do ar às 03:00 faz a cópia quando voltar, e servidor que
     reinicia dez vezes no mesmo dia continua fazendo uma.

     Sem R2 configurado ela não acontece, de propósito: cópia gravada no disco
     da hospedagem fica no mesmo volume do banco que ela deveria proteger. */
  backupSePassouDaHora().catch(e => console.error("[backup] erro no start:", e.message));
  /* Conta de demonstração (Configurações comerciais, 03/09/2026): a org e o
     login existem sempre, sem depender do relógio — é o que sustenta a
     senha que o Ali já decorou. Os LEADS é que se renovam de madrugada,
     mesmo batimento do backup e pelo mesmo motivo (registro manda, não o
     relógio) — ver services/demo.js. */
  garantirContaDemo();
  reseedDemoSePassouDaHora();
  // A demo do correspondente bancário (services/demo-cca.js), mesma regra.
  try { garantirContaDemoCca(); } catch (e) { console.error("[demo] correspondente:", e.message); }
  try { ajustarAtendentesDoCorrespondente(); } catch (e) { console.error("[cca] atendentes:", e.message); }
  reseedDemoCcaSePassouDaHora();
  /* Conta no modo empreendimento: só o número da casa. Confere no start (vale
     para a conta que ligou o modo antes desta regra existir). */
  try {
    for (const o of db.prepare("SELECT id FROM orgs WHERE empreendimento = 1").all()) {
      const r = ligarModoEmpreendimento(o.id, true);
      if (r.linhas_desligadas) console.log(`[lotes] ${r.linhas_desligadas} linha(s) pessoal(is) desligada(s) numa conta de empreendimento`);
    }
  } catch (e) { console.error("[lotes] linhas pessoais:", e.message); }
  setInterval(() => {
    avisarPlantaoEmTodas(); avisarSemRespostaEmTodas();
    // Reserva de lote vencida volta a ficar disponível (services/lotes.js).
    try { expirarReservasDeLote(); } catch (e) { console.error("[lotes] expiração:", e.message); }
    // Prazo da etapa vencido com consequência (services/prazo-vencido.js).
    if (process.env.PRAZO_AGENDADOR !== "0")
      agirNosVencidosEmTodas().catch(e => console.error("[prazo] erro no ciclo:", e.message));
    // Aviso ao corretor: prazo da etapa vencido e tarefa vencida.
    if (process.env.AVISOS_VENCIMENTO !== "0") {
      try { avisarVencimentosEmTodas(); } catch (e) { console.error("[avisos] erro no ciclo:", e.message); }
    }
    if (process.env.CATRACA_TEMPO_AGENDADOR !== "0")
      agirSemRespostaEmTodas().catch(e => console.error("[catraca] erro no ciclo:", e.message));
    // `catch` explícito: é async, e promessa rejeitada solta derruba o Node.
    backupSePassouDaHora().catch(e => console.error("[backup] erro no ciclo:", e.message));
    reseedDemoSePassouDaHora();
    reseedDemoCcaSePassouDaHora();
  }, 60000);
  /* Disparos em massa (services/disparo.js). Batimento curto porque é ele
     que respeita o intervalo entre mensagens; quem decide se algo sai é o
     registro de cada execução ("próxima ação em"), não o relógio — servidor
     que reiniciou continua de onde parou. `MARKETING_AGENDADOR=0` desliga
     (os testes controlam o tempo chamando a função direto). */
  /* O RECEBIMENTO DE CADA NÚMERO (29/09/2026, services/webhook-uazapi.js):
     confere se a instância de cada linha conectada manda as mensagens para
     cá, e liga quando não manda. 20s depois do start (deixa o servidor
     terminar de subir) e a cada 30 minutos — é o que conserta as contas que
     já existem, e a que alguém configurou errado depois, sem ninguém mexer. */
  setTimeout(() => garantirWebhooksEmTodas(), 20000);
  setInterval(() => garantirWebhooksEmTodas(), 30 * 60000);
  /* DOMÍNIO PRÓPRIO DO SITE (04/10/2026): o que ainda não está no ar é
     conferido sozinho a cada 15 minutos — a imobiliária cria o DNS e o site
     passa a abrir sem ela voltar à tela. `SITE_DOMINIO_AGENDADOR=0` desliga. */
  if (process.env.SITE_DOMINIO_AGENDADOR !== "0")
    setInterval(() => conferirDominiosPendentes().catch(e => console.error("[site] conferência:", e.message)), 15 * 60000);
  /* FOTOS ANTIGAS DOS IMÓVEIS (12/10/2026): as que entraram antes do
     tratamento automático são tratadas aos poucos, uma por vez, até acabar.
     Eram três a cada 20 s; com as 38 mil fotos da Chiabai (02/12/2026) isso
     dava três dias, e enquanto a foto não é copiada o site mostra a original
     do Tokko (pesada, e some se a conta de lá for encerrada). Cada foto leva
     ~1 s de processamento fora da linha principal do Node, então dez a cada
     20 s ocupa metade de um núcleo e não trava o atendimento.
     `FOTOS_POR_RODADA` ajusta (1 a 30); `FOTOS_AGENDADOR=0` desliga. */
  if (process.env.FOTOS_AGENDADOR !== "0") {
    const porRodada = Math.min(30, Math.max(1, Number(process.env.FOTOS_POR_RODADA) || 10));
    setInterval(() => tratarFotosPendentes(porRodada).catch(e => console.error("[fotos] tratamento:", e.message)), 20000);
    // As que ficaram no disco enquanto o R2 não abria sobem para o R2 (02/12/2026).
    setInterval(() => passarFotosParaR2(20).catch(e => console.error("[fotos] passagem ao R2:", e.message)), 20000);
  }
  /* MENSAGENS AGENDADAS NA CONVERSA (28/10/2026, services/agendadas.js).
     `AGENDADAS_AGENDADOR=0` desliga (os testes chamam a função direto). */
  if (process.env.AGENDADAS_AGENDADOR !== "0")
    setInterval(() => processarAgendadas().catch(e => console.error("[agendadas] erro no ciclo:", e.message)), 20000);
  /* AGENTE ADMINISTRATIVA: o relatório do dia e a mensagem que ficou pela
     metade. `AGENTE_AGENDADOR=0` desliga (os testes chamam as funções direto). */
  if (process.env.AGENTE_AGENDADOR !== "0")
    setInterval(() => {
      relatoriosDaAgente().catch(e => console.error("[agente] relatório:", e.message));
      retomarAgente().catch(e => console.error("[agente] pendentes:", e.message));
    }, 30000);
  /* CHECKLIST DE MÁQUINAS: quem não fez até o horário, e a fila de avisos.
     `MAQUINAS_AGENDADOR=0` desliga. */
  if (process.env.MAQUINAS_AGENDADOR !== "0")
    setInterval(() => { try { faltasDasMaquinas(); } catch (e) { console.error("[maquinas] faltas:", e.message); }
      avisosDasMaquinas().catch(e => console.error("[maquinas] avisos:", e.message)); }, 60000);
  // Financeiro: o que vence hoje, uma vez por manhã. `FINANCEIRO_AGENDADOR=0` desliga.
  if (process.env.FINANCEIRO_AGENDADOR !== "0")
    setInterval(() => { try { avisoDoFinanceiro(); } catch (e) { console.error("[financeiro] aviso:", e.message); } }, 60000);
  if (process.env.MARKETING_AGENDADOR !== "0")
    setInterval(() => processarDisparos().catch(e => console.error("[disparo] erro no ciclo:", e.message)), 5000);
  /* POSTS PROGRAMADOS DAS REDES SOCIAIS (20/10/2026, services/redes.js): o
     CETRO publica ele mesmo na hora marcada. `REDES_AGENDADOR=0` desliga
     (os testes chamam a função direto). */
  if (process.env.REDES_AGENDADOR !== "0")
    setInterval(() => processarRedes().catch(e => console.error("[redes] erro no ciclo:", e.message)), 10000);
  console.log(`Diagnóstico das integrações: ${base}/integracoes`);
});
