/* Configurações da imobiliária.

   Duas seções, e a divisão não é estética: são coisas de dono diferente.

   - MENSAGENS AUTOMÁTICAS: texto de abordagem. Muda toda semana conforme o
     que está convertendo, e quem sabe isso é quem atende — por isso gestor E
     atendente editam.
   - CONEXÃO: o WhatsApp da imobiliária. Mexer aqui derruba o atendimento de
     todo mundo, então é só do gestor. */

import { Router } from "express";
import { configDoRobo, dentroDaJanela, paraConferir, conferir, orientacoes } from "../services/robo.js";
import { situacaoDoRecurso } from "../services/recursos.js";
import { listarFichas, criarFicha, editarFicha, apagarFicha, ErroFicha } from "../services/ia-produtos.js";
import { lerHorario } from "../services/expediente.js";
import { randomUUID } from "crypto";
import db from "../db.js";
import { authRequired, roles, soMaster, supervisiona, rolesOuPermissao, temPermissao } from "../auth.js";
import { instanceStatus, desconectarInstancia, conectarInstancia, uazapiConfigured, salvarCredenciais, PROVEDORES, citacaoDiagnostico, envioSemIdDiagnostico } from "../services/uazapi.js";
import { canalDaCasa, salvarConexao, salvarConexaoOficial, verificadorDaCasa, garantirCasa } from "../services/canais.js";
import { iaConfigurada, modeloIA, LIMITE_ORIENTACOES } from "../services/ia.js";
import { garantirWebhook, garantirWebhooksDaOrg, enderecoDoWebhook } from "../services/webhook-uazapi.js";
import { hashToken } from "../services/segredo-whatsapp.js";
import { resumoDeUso } from "../services/iauso.js";
import { configDaEntrada, gerarToken as gerarTokenSite, salvarConfig as salvarEntradaSite, ErroEntrada } from "../services/entrada-site.js";
import { marcaDaOrg, validarCor, COR_PADRAO } from "../services/marca.js";
import { salvar, apagar, tipoPermitido, ehVideo, ehDocumento, limiteBytes, chaveDaUrl } from "../services/storage.js";

const r = Router();
r.use(authRequired);

/* ===== MENSAGENS RÁPIDAS =====

   Os textos que a Conecta já usava viram o ponto de partida da imobiliária na
   primeira vez que a tela abre. Assim ninguém começa com a lista vazia, e o
   que a equipe já conhecia continua ali — só que agora editável. */
const PADRAO = [
  { titulo: "Primeiro contato (forte)", corpo: "Oi {nome}! Aqui é o time da imobiliária e vou dar continuidade ao seu atendimento. Você se cadastrou pra realizar o sonho da casa própria e eu não quero que você perca as condições dessa fase. Posso te mostrar agora quanto ficaria a sua entrada e a parcela que cabe no seu bolso?" },
  { titulo: "Follow-up", corpo: "Oi {nome}, passando aqui rapidinho 🙂 As unidades dessa fase estão saindo. Quer que eu segure uma simulação no seu nome hoje?" },
  { titulo: "Agendar visita", corpo: "{nome}, que tal conhecer o imóvel de pertinho? Consigo te agendar essa semana. Prefere durante a semana ou no sábado?" },
  { titulo: "Pedir documentação", corpo: "{nome}, pra eu já adiantar a sua pasta e a simulação de crédito, consegue me enviar seus documentos (RG, CPF e comprovante de renda)?" },
];

/* O ambiente interno do CETRO vende o CETRO, não imóvel: começa com
   textos de demonstração e teste, que a equipe edita como quiser. */
const PADRAO_INTERNO = [
  { titulo: "Primeiro contato", corpo: "Oi {nome}! Aqui é do CETRO. Vi que você se interessou pelo nosso CRM para imobiliárias e corretores. Posso te mostrar em 15 minutos como ele funciona na prática?" },
  { titulo: "Agendar demonstração", corpo: "{nome}, que tal uma demonstração rápida do CETRO? Consigo essa semana. Prefere de manhã ou à tarde?" },
  { titulo: "Acompanhar o teste", corpo: "Oi {nome}, como está sendo o teste do CETRO? Ficou alguma dúvida que eu possa resolver?" },
];

/* Corretor autônomo (11/12/2026): o primeiro texto falava em "time da
   imobiliária". Na casa de um corretor só quem fala é ele. */
export const PRIMEIRO_CONTATO_IMOBILIARIA = PADRAO[0].corpo;
export const PRIMEIRO_CONTATO_AUTONOMO = "Oi {nome}! Vou dar continuidade ao seu atendimento. Você se cadastrou pra realizar o sonho da casa própria e eu não quero que você perca as condições dessa fase. Posso te mostrar agora quanto ficaria a sua entrada e a parcela que cabe no seu bolso?";
const PADRAO_AUTONOMO = PADRAO.map((m, i) => i === 0 ? { ...m, corpo: PRIMEIRO_CONTATO_AUTONOMO } : m);

function semear(orgId) {
  const tem = db.prepare("SELECT COUNT(*) n FROM mensagens_rapidas WHERE org_id = ?").get(orgId).n;
  if (tem) return;
  const tipo = db.prepare("SELECT tipo FROM orgs WHERE id = ?").get(orgId)?.tipo;
  const interna = tipo === "interna";
  const gravar = db.transaction(() => {
    (interna ? PADRAO_INTERNO : tipo === "autonomo" ? PADRAO_AUTONOMO : PADRAO).forEach((m, i) => db.prepare(
      `INSERT INTO mensagens_rapidas (id,org_id,titulo,corpo,ordem,ativo,created_at)
       VALUES (?,?,?,?,?,1,?)`).run("mr_" + randomUUID(), orgId, m.titulo, m.corpo, i, Date.now()));
  });
  gravar();
}

/* ETAPAS DA MENSAGEM (24/09/2026, pedido do Ali: "separar essas mensagens
   por etapa que o lead se encontra... só pra que o corretor não tenha que
   puxar lá pro final pra achar").

   É ORGANIZAÇÃO, não trava: na conversa as mensagens da etapa do lead vêm
   primeiro e as outras continuam a um toque. Esconder de vez faria o corretor
   perder o texto justamente quando o lead pulou uma etapa.

   Guardadas por ID da etapa, e a lista é LIMPA NA LEITURA: etapa apagada ou
   funil apagado some da lista aqui, num lugar só, em vez de cada caminho de
   exclusão ter que lembrar de avisar as mensagens. Mensagem que perde todas
   as etapas vira "todas as etapas" — continua à vista em vez de sumir. */
function etapasValidas(orgId, bruto) {
  let ids = bruto;
  if (typeof ids === "string") { try { ids = JSON.parse(ids); } catch { ids = []; } }
  if (!Array.isArray(ids) || !ids.length) return [];
  const existem = new Set(db.prepare(
    `SELECT s.id FROM pipeline_stages s JOIN pipelines p ON p.id = s.pipeline_id
     WHERE s.org_id = ? AND p.org_id = ?`).all(orgId, orgId).map(x => x.id));
  return [...new Set(ids.map(String))].filter(id => existem.has(id));
}

const listar = (orgId, todas) => db.prepare(
  `SELECT id,titulo,corpo,ordem,ativo,etapas,midia_url,midia_mime,midia_nome FROM mensagens_rapidas
   WHERE org_id = ?${todas ? "" : " AND ativo = 1"} ORDER BY ordem, created_at`).all(orgId)
  .map(m => ({ ...m, ativo: !!m.ativo, etapas: etapasValidas(orgId, m.etapas) }));

/* A LISTA é para todo mundo: é o corretor que usa os botões na conversa.
   `?todas=1` traz também as desligadas — só a tela de configuração precisa.
   Quem pode pedir é quem supervisiona, e não só `adm`/`sdr` pelo papel: o
   dono de uma conta autônoma é `corretor` e edita a tela também — pedindo só
   as ativas, a mensagem que ele desligasse sumia da tela dele para sempre. */
r.get("/mensagens", (req, res) => {
  semear(req.user.org_id);
  const todas = req.query.todas === "1" && (supervisiona(req.user) || temPermissao(req.user, "editar_mensagens"));
  res.json({ mensagens: listar(req.user.org_id, todas) });
});

const limpa = (t, max) => String(t || "").trim().slice(0, max);
const gravarEtapas = (orgId, bruto) => {
  const ids = etapasValidas(orgId, bruto);
  return ids.length ? JSON.stringify(ids) : null;
};

r.post("/mensagens", rolesOuPermissao("editar_mensagens", "adm", "sdr"), (req, res) => {
  const titulo = limpa(req.body?.titulo, 40), corpo = limpa(req.body?.corpo, 1200);
  if (!titulo || !corpo) return res.status(400).json({ error: "Preencha o nome do botão e o texto." });
  const ordem = (db.prepare("SELECT MAX(ordem) m FROM mensagens_rapidas WHERE org_id=?").get(req.user.org_id).m ?? -1) + 1;
  db.prepare(`INSERT INTO mensagens_rapidas (id,org_id,titulo,corpo,ordem,ativo,etapas,criado_por,created_at)
    VALUES (?,?,?,?,?,1,?,?,?)`).run("mr_" + randomUUID(), req.user.org_id, titulo, corpo, ordem,
    gravarEtapas(req.user.org_id, req.body?.etapas), req.user.id, Date.now());
  res.json({ ok: true, mensagens: listar(req.user.org_id, true) });
});

r.patch("/mensagens/:id", rolesOuPermissao("editar_mensagens", "adm", "sdr"), (req, res) => {
  const m = db.prepare("SELECT * FROM mensagens_rapidas WHERE id=? AND org_id=?").get(req.params.id, req.user.org_id);
  if (!m) return res.status(404).json({ error: "Mensagem não encontrada." });

  const titulo = req.body?.titulo !== undefined ? limpa(req.body.titulo, 40) : m.titulo;
  const corpo = req.body?.corpo !== undefined ? limpa(req.body.corpo, 1200) : m.corpo;
  if (!titulo || !corpo) return res.status(400).json({ error: "O nome do botão e o texto não podem ficar vazios." });
  const ativo = req.body?.ativo !== undefined ? (req.body.ativo ? 1 : 0) : m.ativo;
  // `ordem` chega quando a gestão sobe ou desce a mensagem na lista.
  const ordem = req.body?.ordem !== undefined ? Number(req.body.ordem) : m.ordem;

  // Sem `etapas` no corpo, fica como estava — ligar/desligar e mover não mexem nelas.
  const etapas = req.body?.etapas !== undefined ? gravarEtapas(req.user.org_id, req.body.etapas) : m.etapas;

  db.prepare("UPDATE mensagens_rapidas SET titulo=?, corpo=?, ativo=?, ordem=?, etapas=? WHERE id=?")
    .run(titulo, corpo, ativo, ordem, etapas, m.id);
  res.json({ ok: true, mensagens: listar(req.user.org_id, true) });
});

/* O ARQUIVO DA MENSAGEM PRONTA (30/10/2026, lista do Fernando). Um por
   mensagem: foto, vídeo, áudio ou documento, com o mesmo limite de tamanho do
   anexo da conversa. Trocar apaga o anterior do armazenamento. */
r.post("/mensagens/:id/midia", rolesOuPermissao("editar_mensagens", "adm", "sdr"), async (req, res) => {
  const m = db.prepare("SELECT * FROM mensagens_rapidas WHERE id=? AND org_id=?").get(req.params.id, req.user.org_id);
  if (!m) return res.status(404).json({ error: "Mensagem não encontrada." });
  const mime = String(req.body?.mime || "").toLowerCase();
  const nome = String(req.body?.nome || "arquivo").replace(/[\r\n\/\\]/g, " ").slice(0, 120);
  if (!/^(image|video|audio)\//.test(mime) && !ehDocumento(mime))
    return res.status(400).json({ error: "Dá para anexar foto, vídeo, áudio, PDF, Word, Excel, PowerPoint, texto e ZIP." });
  const buffer = Buffer.from(String(req.body?.base64 || "").replace(/^data:[^;]+;base64,/, ""), "base64");
  if (!buffer.length) return res.status(400).json({ error: "Arquivo vazio." });
  if (buffer.length > limiteBytes(mime))
    return res.status(413).json({ error: `O arquivo passa do limite de ${Math.round(limiteBytes(mime) / 1048576)} MB.` });
  const { url } = await salvar({ buffer, mime, prefixo: "mensagens" });
  if (m.midia_url) apagar(chaveDaUrl(m.midia_url)).catch(() => {});
  db.prepare("UPDATE mensagens_rapidas SET midia_url=?, midia_mime=?, midia_nome=? WHERE id=?").run(url, mime, nome, m.id);
  res.json({ ok: true, mensagens: listar(req.user.org_id, true) });
});
r.delete("/mensagens/:id/midia", rolesOuPermissao("editar_mensagens", "adm", "sdr"), (req, res) => {
  const m = db.prepare("SELECT * FROM mensagens_rapidas WHERE id=? AND org_id=?").get(req.params.id, req.user.org_id);
  if (!m) return res.status(404).json({ error: "Mensagem não encontrada." });
  if (m.midia_url) apagar(chaveDaUrl(m.midia_url)).catch(() => {});
  db.prepare("UPDATE mensagens_rapidas SET midia_url=NULL, midia_mime=NULL, midia_nome=NULL WHERE id=?").run(m.id);
  res.json({ ok: true, mensagens: listar(req.user.org_id, true) });
});

r.delete("/mensagens/:id", rolesOuPermissao("editar_mensagens", "adm", "sdr"), (req, res) => {
  const antes = db.prepare("SELECT midia_url FROM mensagens_rapidas WHERE id=? AND org_id=?").get(req.params.id, req.user.org_id);
  if (antes && antes.midia_url) apagar(chaveDaUrl(antes.midia_url)).catch(() => {});
  const info = db.prepare("DELETE FROM mensagens_rapidas WHERE id=? AND org_id=?").run(req.params.id, req.user.org_id);
  if (!info.changes) return res.status(404).json({ error: "Mensagem não encontrada." });
  res.json({ ok: true, mensagens: listar(req.user.org_id, true) });
});

// Troca a posição de duas mensagens — é como a gestão pensa a ordem dos botões.
r.post("/mensagens/:id/mover", rolesOuPermissao("editar_mensagens", "adm", "sdr"), (req, res) => {
  const lista = listar(req.user.org_id, true);
  const i = lista.findIndex(m => m.id === req.params.id);
  if (i < 0) return res.status(404).json({ error: "Mensagem não encontrada." });
  const j = req.body?.direcao === "cima" ? i - 1 : i + 1;
  if (j < 0 || j >= lista.length) return res.json({ ok: true, mensagens: lista });

  const trocar = db.transaction(() => {
    db.prepare("UPDATE mensagens_rapidas SET ordem=? WHERE id=?").run(j, lista[i].id);
    db.prepare("UPDATE mensagens_rapidas SET ordem=? WHERE id=?").run(i, lista[j].id);
  });
  trocar();
  res.json({ ok: true, mensagens: listar(req.user.org_id, true) });
});

/* ===== CONSUMO DA IA — SÓ DO MASTER (02/09/2026, pedido do Ali) =====

   Quem paga a conta pergunta duas coisas: quanto já usamos, e quem usou. A
   questão é QUEM paga: a chave da IA é uma só, do CETRO (`ANTHROPIC_API_KEY`
   no servidor), e não existe chave por imobiliária. O dólar que aparece aqui
   nunca foi despesa do cliente — é a nossa, e cobrá-la dele não está no plano
   que ele assinou.

   Mostrá-la ao cliente fazia duas coisas ruins ao mesmo tempo: dava a ele um
   número de custo que não é dele (e que ele naturalmente leria como conta a
   pagar, ou como argumento de desconto), e abria a estrutura de custo da
   plataforma para quem assina a plataforma. No corretor autônomo, que foi o
   caso que o Ali levantou, ficava ainda mais estranho: uma tela de controle de
   gasto de IA na conta de quem só quer que a IA responda o lead dele.

   Fica com o master, que é quem paga a Anthropic e quem precisa saber se o
   recurso pegou na equipe ou está parado. Para o cliente a régua continua
   sendo a de sempre: o custo estimado aparece ANTES do botão, nas rodadas em
   lote, que é onde ele decide gastar.

   O SALDO da conta não sai daqui: ele mora no painel do provedor de IA, e o
   CRM não tem como consultá-lo. A tela diz isso em vez de inventar um número. */
r.get("/ia", soMaster, (req, res) => {
  if (!iaConfigurada())
    return res.json({ configurada: false, modelo: null });
  const dias = Math.min(Math.max(Number(req.query.dias) || 30, 1), 365);
  res.json({ configurada: true, ...resumoDeUso(req.user.org_id, dias) });
});

/* ===== CONEXÃO =====

   Orkesio (não oficial) e, desde 03/09/2026, a API oficial da Meta — os dois
   ficam na mesma lista de provedores, cada um com o próprio risco escrito na
   tela: quem assina a conta precisa saber que o número da Orkesio pode ser
   banido pelo WhatsApp, e que na Meta oficial não dá para editar mensagem
   nem mandar texto livre fora da janela de 24h. */
/* "MARQUEI A MENSAGEM NO CRM E NÃO APARECEU NO WHATSAPP" (22/09/2026,
   relatado pelo Ali). O código já manda o campo certo (`replyid`, conferido
   contra a documentação oficial da Orkesio) junto de quatro apelidos — o que
   falta não é adivinhar mais um nome de campo, é ENXERGAR o que a Orkesio
   respondeu de verdade na última tentativa, porque essa citação falha
   CALADA: a conta pode responder 200 e simplesmente ignorar o campo.

   Até aqui esse dado só existia em `/integracoes` — JSON cru, atrás de um
   token que o Ali não tem como colar numa aba do navegador. Aqui ele lê a
   MESMA informação, em português, na tela que já abre todo santo dia
   (Configurações → Conexão), sem precisar de mim para traduzir um payload.

   Não muda o comportamento do envio — é só o que faltava para a próxima
   tentativa virar evidência em vez de "funciona/não funciona" sem mais
   detalhe. */
function diagnosticoCitacao() {
  const c = citacaoDiagnostico();
  const semId = envioSemIdDiagnostico();
  if (!c) {
    return {
      status: "sem_tentativa",
      texto: "Nenhuma tentativa de marcar/citar uma mensagem desde a última vez que o servidor foi religado. Peça para alguém responder uma mensagem agora e recarregue esta tela — a próxima tentativa aparece aqui.",
    };
  }
  const quandoTxt = new Date(c.quando).toLocaleString("pt-BR");
  if (c.status === "recusado") {
    return {
      status: "recusado",
      texto: `Na última tentativa (${quandoTxt}), a Orkesio RECUSOU marcar a mensagem — motivo: "${c.resposta}". A mensagem foi enviada mesmo assim, com o trecho citado escrito em cima do texto, para não se perder.`,
    };
  }
  // "aceito (200)" não é garantia nenhuma: é exatamente o caso em que a
  // Orkesio engole o campo sem reclamar e sem aplicar a citação.
  const avisoSemId = semId
    ? ` Além disso, pelo menos um envio recente voltou SEM nenhum identificador do WhatsApp (${new Date(semId.em).toLocaleString("pt-BR")}) — mensagens assim nunca poderão ser citadas, porque não existe o que citar.`
    : "";
  return {
    status: "aceito_sem_garantia",
    texto: `Na última tentativa (${quandoTxt}), a Orkesio aceitou o envio (respondeu 200) — mas isso NÃO garante que a citação apareceu no WhatsApp do cliente. Se o corretor confirmar que não apareceu, o problema é que esta conta da Orkesio usa outro nome de campo para citação, diferente dos que o CRM já tenta.${avisoSemId} Me avise o que o corretor viu (apareceu ou não) que eu sigo a partir daqui.`,
  };
}

/* O selo "WhatsApp conectado" do topo e da conversa (29/09/2026). Lia o
   `/integracoes`, que é o da imobiliária mais antiga do servidor — toda conta
   nova via o WhatsApp da Conecta como se fosse o dela. Agora cada pessoa lê o
   da PRÓPRIA conta (a do crachá; o master, a conta em que entrou). Aberto a
   toda a equipe, porque o corretor também vê o selo — e por isso só sai o
   estado e o número mascarado, nunca QR, token ou endereço. */
r.get("/conexao/estado", async (req, res) => {
  const w = await instanceStatus(req.user.org_id);
  res.json({ whatsapp: { configurado: w.configurado, ok: w.ok, conectado: w.conectado, numero: w.numero || "" } });
});

r.get("/conexao", roles("adm", "sdr"), async (req, res) => {
  const base = (process.env.APP_URL || `${req.protocol}://${req.get("host")}`).replace(/\/$/, "");
  const casa = garantirCasa(req.user.org_id);
  res.json({
    provedores: PROVEDORES,
    ativo: (casa?.provider === "meta" && casa.token) ? "meta" : (uazapiConfigured(req.user.org_id) ? "uazapi" : null),
    whatsapp: await instanceStatus(req.user.org_id),
    // Diagnóstico de "marcar/citar mensagem": em texto simples, para o
    // gestor ler direto na tela — ver diagnosticoCitacao() logo abaixo.
    citacao: diagnosticoCitacao(),
    // O que a última conferência do recebimento disse sobre a linha da casa.
    recebimento: casa && casa.webhook_estado ? { estado: casa.webhook_estado, em: casa.webhook_em, detalhe: casa.webhook_detalhe } : null,
    recebimento_automatico: !!enderecoDoWebhook(),
    webhook: {
      uazapi: {
        url: `${base}/webhooks/uazapi`,
        // O que precisa estar ligado do lado da Orkesio para a conversa chegar.
        eventos: ["Mensagens (messages)"],
        observacao: "Cole esta URL no campo de Webhook da instância. Sem ela, o CRM envia mas não recebe.",
      },
      meta: {
        url: `${base}/webhooks/whatsapp-oficial`,
        /* Gerado (e guardado) na hora, mesmo que a linha ainda não tenha
           nenhum outro dado da Meta preenchido — é o que o gestor precisa
           colar na tela de Webhook do aplicativo ANTES de acabar de
           preencher o resto, porque a Meta pede os dois juntos para
           verificar. */
        verify_token: verificadorDaCasa(req.user.org_id),
        observacao: "Cole esta URL e este Verify Token na tela de Webhook do seu aplicativo (Configurações do WhatsApp, no Gerenciador de Negócios da Meta) e marque o campo \"messages\" para inscrever.",
      },
    },
  });
});

/* Conectar a API OFICIAL da Meta, na linha da casa.

   Diferente da Orkesio: aqui não há endereço para conferir formato, e sim
   quatro campos que só a própria Meta valida de verdade (o primeiro envio,
   ou o `instanceStatus` logo abaixo, é quem avisa se algum está errado).
   Só o gestor — é quem assina o aplicativo na Meta e responde pela conta. */
r.post("/conexao/oficial", roles("adm"), async (req, res) => {
  const phoneNumberId = String(req.body?.phone_number_id || "").trim();
  const wabaId = String(req.body?.waba_id || "").trim();
  const token = String(req.body?.token || "").trim();
  const appSecret = String(req.body?.app_secret || "").trim();
  if (!phoneNumberId || !wabaId || !token || !appSecret)
    return res.status(400).json({ error: "Preencha o Phone Number ID, o WABA ID, o token de acesso permanente e o App Secret." });

  const casa = garantirCasa(req.user.org_id);
  /* Phone Number ID repetido apontaria duas linhas do CETRO para o MESMO
     número da Meta — o índice do banco já barra a gravação; a mensagem aqui
     é só para dizer o motivo, em vez de um erro genérico de banco. */
  const emUso = db.prepare(`SELECT o.name AS imobiliaria FROM canais c JOIN orgs o ON o.id = c.org_id
    WHERE c.phone_number_id = ? AND c.id <> ?`).get(phoneNumberId, casa.id);
  if (emUso) return res.status(409).json({ error: `Esse Phone Number ID já está ligado a outra conta (${emUso.imobiliaria}). Cada imobiliária precisa do próprio número registrado na Meta.` });

  try {
    salvarConexaoOficial(casa.id, { phoneNumberId, wabaId, token, appSecret });
  } catch (e) {
    return res.status(400).json({ error: e.message });
  }
  const whatsapp = await instanceStatus(req.user.org_id);
  res.json({
    ok: true, whatsapp,
    aviso: whatsapp.ok ? null : "Salvei, mas a Meta não respondeu com esses dados. Confira o Phone Number ID e o token de acesso.",
  });
});

/* Conectar o WhatsApp DESTA imobiliária.

   O endereço e o token vêm da instância que a própria imobiliária contratou na
   Orkesio (o tutorial da tela ensina onde achar). Ficam guardados na linha dela
   — nunca em variável do servidor, que era o que fazia uma imobiliária enxergar
   o WhatsApp da outra.

   Só o gestor: é ele quem assina a conta da Orkesio e quem responde se o número
   for bloqueado. */
r.post("/conexao/credenciais", roles("adm"), async (req, res) => {
  const host = String(req.body?.host || "").trim();
  const token = String(req.body?.token || "").trim();
  if (!host || !token)
    return res.status(400).json({ error: "Informe o endereço (host) e o token da instância." });
  if (!/^https?:\/\//i.test(host))
    return res.status(400).json({ error: "O endereço precisa começar com https:// (é o que a Orkesio mostra no painel)." });

  /* Token repetido é quase sempre o mesmo da imobiliária vizinha, copiado por
     engano. Deixar passar recria o problema que esta mudança veio corrigir:
     duas casas mandando pelo mesmo número. */
  /* Token repetido: agora a conferência é contra TODAS as linhas, não só
     contra as outras imobiliárias. Desde que o corretor pode ligar a dele,
     colar aqui o token da linha pessoal de alguém faria o número da casa e o
     dele apontarem para a mesma instância — e o webhook entregaria a mensagem
     à primeira que casasse, sem erro nenhum aparecer. */
  const casa = canalDaCasa(req.user.org_id);
  const jaUsado = db.prepare(`SELECT c.tipo, c.nome, o.name AS imobiliaria FROM canais c
    JOIN orgs o ON o.id = c.org_id WHERE (c.token_hash = ? OR c.token = ?) AND c.id <> COALESCE(?, '')`)
    .get(hashToken(token), token, casa ? casa.id : null);
  if (jaUsado)
    return res.status(409).json({ error: jaUsado.tipo === "corretor"
      ? `Esse token já é o da linha pessoal de ${jaUsado.nome}. O número da imobiliária precisa da própria instância na Orkesio.`
      : `Esse token já é usado por outra imobiliária (${jaUsado.imobiliaria}). Cada uma precisa da sua própria instância na Orkesio.` });

  /* Grava PELO CANAL, e não direto em `orgs`. É o único lugar que mantém as
     duas cópias em par — `orgs.uazapi_*`, que o resto do sistema lê, e a linha
     da casa em `canais`, que é por onde o webhook reconhece a mensagem que
     chega. Escrever só numa das duas deixaria o CRM enviando por um número e
     recebendo por outro. */
  if (casa) salvarConexao(casa.id, { host, token, quem: req.user.id });
  else salvarCredenciais(req.user.org_id, { host, token });
  const whatsapp = await instanceStatus(req.user.org_id);
  // Liga o recebimento na instância (services/webhook-uazapi.js): sem isso o
  // CRM envia e não recebe, e era um passo manual que ninguém lembrava.
  const recebimento = whatsapp.ok ? await garantirWebhook(req.user.org_id, null) : null;
  // Token errado só aparece na hora de perguntar o estado — e é melhor dizer
  // agora do que na primeira mensagem que não sair.
  res.json({ ok: true, whatsapp, recebimento,
    aviso: !whatsapp.ok ? "Salvei, mas a Orkesio não respondeu com esses dados. Confira o endereço e o token da instância."
      : recebimento && recebimento.estado !== "ok" ? `Conectado, mas o recebimento das mensagens não foi ligado: ${recebimento.detalhe}` : null });
});

/* "CONFERIR RECEBIMENTO": confere (e liga, faltando) o webhook de todas as
   linhas da imobiliária — a da casa e as dos corretores. É o botão que
   responde "por que a mensagem do cliente não chega?" sem ninguém precisar
   abrir o painel da Orkesio. Supervisão, porque a atendente também cuida da
   caixa de entrada. */
r.post("/conexao/recebimento", roles("adm", "sdr"), async (req, res) => {
  res.json({ ok: true, linhas: await garantirWebhooksDaOrg(req.user.org_id), automatico: !!enderecoDoWebhook() });
});

/* Desconectar derruba o WhatsApp da imobiliária inteira: ninguém envia nem
   recebe até parear de novo. Por isso é só do gestor e pede confirmação
   escrita na tela. */
r.post("/conexao/desconectar", roles("adm"), async (req, res) => {
  if (String(req.body?.confirmar || "").toUpperCase() !== "DESCONECTAR")
    return res.status(400).json({ error: "Escreva DESCONECTAR para confirmar." });
  try {
    const casa = canalDaCasa(req.user.org_id);
    const out = await desconectarInstancia(req.user.org_id, casa ? casa.id : null);
    res.json({ ok: true, ...out });
  } catch (e) {
    res.status(502).json({ error: "Não consegui desconectar", detail: e.message });
  }
});

/* Gerar o QR Code para parear o número de novo, dentro do CRM (24/09/2026).
   Só o gestor, como desconectar: parear decide qual WhatsApp a imobiliária
   inteira usa. `forcar` derruba a sessão velha antes — é o caminho para a
   sessão travada que nem o Desconectar consegue derrubar. */
r.post("/conexao/conectar", roles("adm"), async (req, res) => {
  try {
    const casa = canalDaCasa(req.user.org_id);
    const out = await conectarInstancia(req.user.org_id, casa ? casa.id : null, {
      forcar: !!req.body?.forcar, telefone: req.body?.telefone,
    });
    res.json({ ok: true, ...out });
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
});

/* ===== PRIMEIRO ATENDIMENTO AUTOMÁTICO =====

   Ligar e desligar o robô que atende fora do expediente, e a janela dele.

   LIGAR É SÓ DO ADM. A atendente edita as mensagens rápidas porque o texto de
   abordagem é o trabalho dela; um robô conversando sozinho com cliente no
   WhatsApp da imobiliária é decisão de quem responde pela empresa. Ver, a
   supervisão inteira vê. */
r.get("/robo", roles("adm", "sdr"), (req, res) => {
  const cfg = configDoRobo(req.user.org_id);
  res.json({ ...cfg, ferramenta: situacaoDoRecurso(req.user.org_id, "autoatendimento"),
    agora_atenderia: cfg.incluido && cfg.ativo && cfg.configurada && dentroDaJanela(cfg) });
});

r.post("/robo", roles("adm"), (req, res) => {
  const b = req.body || {};
  const hora = (v, padrao) => (lerHorario(v) ? String(v).trim() : padrao);
  const atual = configDoRobo(req.user.org_id);
  /* Ligar exige a ferramenta. Desligar e ajustar horário continuam valendo
     sem ela: é configuração guardada para o dia em que ela vier. */
  if (b.ativo && !atual.incluido)
    return res.status(403).json({ error: "O Autoatendimento não está no seu plano. Contrate a ferramenta ou mude de plano em Minha conta → Assinatura." });

  /* Atender a qualquer hora, sem janela nenhuma. (02/09/2026)

     Vem ANTES da conferência da janela de propósito: quem escolheu "a qualquer
     hora" não tem janela para validar, e recusar o salvamento por causa de dois
     horários que não valem mais seria barrar a pessoa por um campo que a
     própria escolha dela desligou. */
  const sempre = b.sempre === undefined ? atual.sempre : !!b.sempre;

  const inicio = hora(b.inicio, atual.inicio), fim = hora(b.fim, atual.fim);
  // Janela de tamanho zero deixaria o robô ligado e mudo — e "ligado e mudo" é
  // exatamente o estado que ninguém consegue diagnosticar olhando a tela.
  if (!sempre && inicio === fim) return res.status(400).json({ error: "O início e o fim da janela não podem ser o mesmo horário." });

  // O teto por conta saiu (07/11/2026): vale a trava contra loop (robo.js → travaLoop).
  const teto = atual.teto;
  /* Dias de expediente. Lista vazia é escolha válida ("não temos expediente
     fixo"), e aí o robô atende o dia inteiro, todo dia — por isso a string
     vazia é gravada de propósito em vez de virar nulo, que cairia no padrão. */
  const dias = Array.isArray(b.dias)
    ? [...new Set(b.dias.map(Number).filter(x => Number.isInteger(x) && x >= 0 && x <= 6))].sort()
    : atual.dias;

  /* `robo_sempre` sai de nulo no primeiro salvamento e nunca mais volta: a
     partir daqui a escolha é de quem mexeu, não do tipo da conta. Um corretor
     autônomo que ligou a janela não pode voltar a atender 24h porque alguém
     mexeu noutro campo qualquer da tela. */
  db.prepare("UPDATE orgs SET robo_ativo=?, robo_inicio=?, robo_fim=?, robo_teto=?, robo_dias=?, robo_sempre=? WHERE id=?")
    // `ativo` ausente mantém o que estava: mudar só o horário não desliga a IA.
    .run((b.ativo === undefined ? atual.ativo : b.ativo) ? 1 : 0, inicio, fim, teto, dias.join(","), sempre ? 1 : 0, req.user.org_id);
  // Aprender com cada atendimento (07/11/2026, services/aprendizado.js): ligado por padrão.
  if (typeof b.aprender === "boolean")
    db.prepare("UPDATE orgs SET robo_aprender = ? WHERE id = ?").run(b.aprender ? 1 : 0, req.user.org_id);

  const cfg = configDoRobo(req.user.org_id);
  console.log(`[robo] ${cfg.ativo ? "LIGADO" : "desligado"} por ${req.user.name} — ${cfg.sempre ? "a QUALQUER hora" : `janela ${cfg.inicio}→${cfg.fim} nos dias [${cfg.dias}]`}, teto ${cfg.teto}`);
  res.json({ ...cfg, ferramenta: situacaoDoRecurso(req.user.org_id, "autoatendimento"),
    agora_atenderia: cfg.incluido && cfg.ativo && cfg.configurada && dentroDaJanela(cfg) });
});

/* ===== ONDE A IA ATUA E O QUE ELA FAZ NO LEAD (08/10/2026) =====
   Só o gestor, como ligar: é decidir o que uma máquina faz sozinha com o
   cliente e com o funil. Cada campo é opcional — ausente, fica como estava. */
/* ===== FORMULÁRIO DO SITE (11/11/2026, services/entrada-site.js) =====
   Só o gestor: o token decide em que conta entram os leads do site. */
const baseDoSite = (req) => (process.env.APP_URL || `${req.protocol}://${req.get("host")}`).replace(/\/$/, "");
const comEndereco = (req, c) => ({ ...c, endereco: `${baseDoSite(req)}/publico/leads`,
  // Para quem não consegue mandar cabeçalho (GreatPages, Elementor, RD…): o token vai no endereço.
  endereco_webhook: c.token ? `${baseDoSite(req)}/publico/leads?token=${encodeURIComponent(c.token)}` : null });
r.get("/formulario-site", roles("adm"), (req, res) => res.json(comEndereco(req, configDaEntrada(req.user.org_id))));
r.post("/formulario-site/token", roles("adm"), (req, res) => {
  console.log(`[site] token do formulário gerado por ${req.user.name}`);
  res.json(comEndereco(req, gerarTokenSite(req.user.org_id)));
});
r.patch("/formulario-site", roles("adm"), (req, res) => {
  try { res.json(comEndereco(req, salvarEntradaSite(req.user.org_id, req.body || {}))); }
  catch (e) { if (e instanceof ErroEntrada) return res.status(e.status).json({ error: e.message }); throw e; }
});

r.post("/robo/acoes", roles("adm"), (req, res) => {
  const b = req.body || {};
  const org = req.user.org_id;
  const atual = configDoRobo(org);
  let escopo = atual.escopo;
  if (b.escopo !== undefined) {
    const e = b.escopo || {};
    const pipelines = [...new Set((Array.isArray(e.pipelines) ? e.pipelines : []).map(String))].slice(0, 30);
    const etapas = [...new Set((Array.isArray(e.etapas) ? e.etapas : []).map(String))].slice(0, 60);
    for (const id of pipelines) if (!db.prepare("SELECT 1 FROM pipelines WHERE id = ? AND org_id = ?").get(id, org))
      return res.status(400).json({ error: "Um dos funis escolhidos não é desta conta." });
    for (const id of etapas) if (!db.prepare("SELECT 1 FROM pipeline_stages WHERE id = ? AND org_id = ?").get(id, org))
      return res.status(400).json({ error: "Uma das etapas escolhidas não é desta conta." });
    escopo = { pipelines, etapas };
  }
  let campos = atual.campos;
  if (b.campos !== undefined) {
    campos = [...new Set((Array.isArray(b.campos) ? b.campos : []).map(String))].slice(0, 15);
    for (const k of campos) if (!db.prepare("SELECT 1 FROM custom_fields WHERE key = ? AND org_id = ? AND is_active = 1").get(k, org))
      return res.status(400).json({ error: `O campo "${k}" não existe nesta conta. Crie-o em Configurações → Funis e etapas.` });
  }
  let etapaFinal = atual.etapa_final;
  if (b.etapa_final !== undefined) {
    etapaFinal = b.etapa_final ? String(b.etapa_final) : null;
    if (etapaFinal && !db.prepare(`SELECT 1 FROM pipeline_stages s JOIN pipelines p ON p.id = s.pipeline_id WHERE s.id = ? AND s.org_id = ?
        AND COALESCE(s.is_active,1) = 1 AND COALESCE(p.is_active,1) = 1`).get(etapaFinal, org))
      return res.status(400).json({ error: "A etapa escolhida não existe ou está desativada." });
  }
  const observacao = b.observacao === undefined ? atual.observacao : !!b.observacao;
  /* Abrir a conversa com o lead do formulário (12/11/2026). Ligar também passa
     o formulário do site de "corretor da vez" para a regra de sempre: lead que
     nasce com corretor a IA não atende, e a opção ligada não faria nada. */
  const abre = b.abre_formulario === undefined ? atual.abre_formulario : !!b.abre_formulario;
  let formularioSiteMudou = false;
  if (abre && !atual.abre_formulario) {
    const e = db.prepare("SELECT quem_recebe FROM entrada_site WHERE org_id = ?").get(org);
    if (e && e.quem_recebe === "corretor") {
      db.prepare("UPDATE entrada_site SET quem_recebe = 'regra', atualizado_em = ? WHERE org_id = ?").run(Date.now(), org);
      formularioSiteMudou = true;
    }
  }
  db.prepare("UPDATE orgs SET robo_escopo = ?, robo_campos = ?, robo_observacao = ?, robo_etapa_final = ?, robo_abre_formulario = ? WHERE id = ?")
    .run(JSON.stringify(escopo), JSON.stringify(campos), observacao ? 1 : 0, etapaFinal, abre ? 1 : null, org);
  const cfg = configDoRobo(org);
  console.log(`[robo] ações/escopo atualizados por ${req.user.name}`);
  res.json({ ...cfg, ferramenta: situacaoDoRecurso(org, "autoatendimento"), formulario_site_mudou: formularioSiteMudou,
    agora_atenderia: cfg.incluido && cfg.ativo && cfg.configurada && dentroDaJanela(cfg) });
});

/* ===== AS FICHAS DE PRODUTO (08/10/2026) =====
   Escrevem a atendente e o gestor, como as orientações: é conteúdo sobre o
   que se vende, e quem sabe é quem atende. Ligar ficha a formulário é do
   gestor (fica na rota dos formulários); a catraca, na rota da catraca. */
const trataFicha = (fn) => (req, res) => {
  try { fn(req, res); }
  catch (e) {
    if (e instanceof ErroFicha) return res.status(e.status).json({ error: e.message });
    console.error("[fichas]", e); res.status(500).json({ error: "Não consegui salvar a ficha." });
  }
};
r.get("/robo/produtos", roles("adm", "sdr"), trataFicha((req, res) => res.json({ fichas: listarFichas(req.user.org_id) })));
r.post("/robo/produtos", roles("adm", "sdr"), trataFicha((req, res) => res.status(201).json({ ficha: criarFicha(req.user.org_id, req.user.id, req.body || {}) })));
r.patch("/robo/produtos/:id", roles("adm", "sdr"), trataFicha((req, res) => res.json({ ficha: editarFicha(req.user.org_id, req.params.id, req.body || {}) })));
r.delete("/robo/produtos/:id", roles("adm", "sdr"), trataFicha((req, res) => { apagarFicha(req.user.org_id, req.params.id); res.json({ ok: true }); }));

/* ===== O QUE A EQUIPE ENSINA AO ROBÔ =====

   A ATENDENTE EDITA, e não só o gestor. É a mesma razão das mensagens rápidas:
   quem sabe como se fala com o cliente da Conecta é quem fala com ele todo
   dia. O robô cobre a ausência dela — se as duas não soam iguais, o cliente
   percebe a troca de turno.

   Ligar o robô continua sendo só do ADM. Ensinar o que dizer é do trabalho de
   quem atende; decidir que existe um robô falando, não. */
r.get("/robo/ensino", roles("adm", "sdr"), (req, res) =>
  res.json({ linhas: orientacoes(req.user.org_id, true), limite: LIMITE_ORIENTACOES }));

r.post("/robo/ensino", roles("adm", "sdr"), (req, res) => {
  const texto = String(req.body?.texto || "").trim();
  if (!texto) return res.status(400).json({ error: "Escreva a orientação." });
  /* Recusa em vez de cortar (09/10/2026): cortava calado em 500, e a IA lia só
     o começo do que a equipe escreveu — produto descrito como orientação
     chegava pela metade, e ninguém sabia. */
  if (texto.length > 500) return res.status(400).json({ error: "Cada orientação tem até 500 letras (esta tem " + texto.length + "). Para descrever um produto ou empreendimento, use as Fichas de produto, na mesma tela, logo acima — lá cabem 4.000 e a IA usa quando o cliente fala dele." });
  /* Teto de LIMITE_ORIENTACOES linhas (era 30; 100 desde 31/10/2026). Cada
     uma entra no pedido de TODA mensagem que o robô responde, então o texto
     acumulado vira dinheiro em toda conversa — a tela mostra o total. */
  // O teto é das orientações da EQUIPE; as aprendidas pela IA têm o próprio (services/aprendizado.js).
  const quantas = db.prepare("SELECT COUNT(*) n FROM robo_ensino WHERE org_id=? AND COALESCE(origem,'') <> 'ia'").get(req.user.org_id).n;
  if (quantas >= LIMITE_ORIENTACOES) return res.status(400).json({ error: `São no máximo ${LIMITE_ORIENTACOES} orientações. Apague ou junte alguma antes de criar outra.` });

  const ordem = (db.prepare("SELECT MAX(ordem) m FROM robo_ensino WHERE org_id=?").get(req.user.org_id).m || 0) + 1;
  const id = "en_" + randomUUID();
  db.prepare(`INSERT INTO robo_ensino (id,org_id,texto,ordem,ativo,criado_por,created_at)
    VALUES (?,?,?,?,1,?,?)`).run(id, req.user.org_id, texto.slice(0, 500), ordem, req.user.id, Date.now());
  console.log(`[robo] ${req.user.name} ensinou: "${texto.slice(0, 60)}"`);
  res.json({ linhas: orientacoes(req.user.org_id, true), limite: LIMITE_ORIENTACOES });
});

r.patch("/robo/ensino/:id", roles("adm", "sdr"), (req, res) => {
  const linha = db.prepare("SELECT * FROM robo_ensino WHERE id=? AND org_id=?").get(req.params.id, req.user.org_id);
  if (!linha) return res.status(404).json({ error: "Orientação não encontrada." });
  const texto = req.body?.texto === undefined ? linha.texto : String(req.body.texto).trim();
  if (!texto) return res.status(400).json({ error: "A orientação não pode ficar vazia." });
  if (req.body?.texto !== undefined && texto.length > 500) return res.status(400).json({ error: "Cada orientação tem até 500 letras (esta tem " + texto.length + "). Para descrever um produto ou empreendimento, use as Fichas de produto, na mesma tela, logo acima — lá cabem 4.000 e a IA usa quando o cliente fala dele." });
  const ativo = req.body?.ativo === undefined ? linha.ativo : (req.body.ativo ? 1 : 0);
  db.prepare("UPDATE robo_ensino SET texto=?, ativo=? WHERE id=?").run(texto, ativo, linha.id);
  res.json({ linhas: orientacoes(req.user.org_id, true), limite: LIMITE_ORIENTACOES });
});

r.delete("/robo/ensino/:id", roles("adm", "sdr"), (req, res) => {
  db.prepare("DELETE FROM robo_ensino WHERE id=? AND org_id=?").run(req.params.id, req.user.org_id);
  res.json({ linhas: orientacoes(req.user.org_id, true), limite: LIMITE_ORIENTACOES });
});

/* A lista de segunda-feira. É o par obrigatório do robô: a conversa que ele
   atendeu tem a última mensagem da imobiliária, e por isso SAI da fila de
   "cliente esperando". Sem esta lista, o robô trocaria "ninguém respondeu"
   por "ninguém percebeu que ainda faltava responder". */
r.get("/robo/conferir", roles("adm", "sdr"), (req, res) =>
  res.json({ leads: paraConferir(req.user.org_id) }));

r.post("/robo/conferir/:leadId", roles("adm", "sdr"), (req, res) => {
  const out = conferir(req.user.org_id, req.params.leadId,
    { gravarNaFicha: req.body?.gravar_na_ficha !== false, userId: req.user.id });
  if (out.erro) return res.status(404).json({ error: out.erro });
  res.json(out);
});

/* ===== A MARCA DA IMOBILIÁRIA =====

   Logo e cor da barra. É do GESTOR, não da atendente: identidade visual não é
   decisão de quem atende, e trocar a logo mexe no que a equipe inteira vê ao
   abrir o sistema. A regra de contraste mora em services/marca.js. */

const orgAtual = (req) => db.prepare("SELECT * FROM orgs WHERE id = ?").get(req.user.org_id);

r.get("/marca", roles("adm", "sdr"), (req, res) =>
  res.json({ ...marcaDaOrg(orgAtual(req)), padrao: COR_PADRAO }));

r.post("/marca/logo", roles("adm"), async (req, res) => {
  const { mime, base64 } = req.body || {};
  if (!mime || !base64) return res.status(400).json({ error: "Escolha uma imagem." });
  if (ehVideo(mime) || !tipoPermitido(mime))
    return res.status(400).json({ error: "Use uma imagem PNG, JPG ou WEBP." });

  const buffer = Buffer.from(String(base64).replace(/^data:[^;]+;base64,/, ""), "base64");
  if (buffer.length > 2 * 1024 * 1024)
    return res.status(413).json({ error: "Imagem muito grande. O limite é 2 MB." });

  const org = orgAtual(req);
  try {
    const { url, chave } = await salvar({ buffer, mime, prefixo: `marca/${org.id}` });
    /* A logo antiga sai do armazenamento na troca. Sem isto, cada ajuste de
       marca deixaria um arquivo pago para sempre, sem nada apontando para ele. */
    if (org.logo_key) apagar(org.logo_key);
    db.prepare("UPDATE orgs SET logo_url=?, logo_key=? WHERE id=?").run(url, chave, org.id);
    res.json({ ok: true, ...marcaDaOrg(orgAtual(req)) });
  } catch (e) {
    console.error("[marca] falha ao salvar a logo:", e.message);
    res.status(500).json({ error: "Não consegui guardar a logo. Tente de novo." });
  }
});

r.delete("/marca/logo", roles("adm"), (req, res) => {
  const org = orgAtual(req);
  if (org.logo_key) apagar(org.logo_key);
  db.prepare("UPDATE orgs SET logo_url=NULL, logo_key=NULL WHERE id=?").run(org.id);
  res.json({ ok: true, ...marcaDaOrg(orgAtual(req)) });
});

/* Cor clara volta 400 COM a versão escura da mesma cor. A recusa seca faria o
   gestor abandonar a cor da marca dele; com a sugestão, ele aceita num clique. */
r.patch("/marca", roles("adm"), (req, res) => {
  const { cor, erro, sugestao } = validarCor(req.body?.cor);
  if (erro) return res.status(400).json({ error: erro, sugestao });
  db.prepare("UPDATE orgs SET cor_barra=? WHERE id=?").run(cor, req.user.org_id);
  res.json({ ok: true, ...marcaDaOrg(orgAtual(req)) });
});

export default r;
