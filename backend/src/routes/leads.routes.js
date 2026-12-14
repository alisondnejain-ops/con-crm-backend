import { Router } from "express";
import { randomUUID } from "crypto";
import db, { versaoDosLeads, emLotes } from "../db.js";
import { ehEmpreendimento, SO_NUMERO_DA_CASA } from "../services/lotes.js";
import { filaPorEtapaLigada, filaAgora } from "../services/fila-etapa.js";
import { authRequired, roles, supervisiona, semMaster, podeVerLead } from "../auth.js";
import { alcanceDe } from "../services/acesso.js";
import { mascararTelefone } from "../seguranca.js";
import { exportar as exportarLGPD, anonimizar as anonimizarLGPD } from "../services/lgpd.js";
import { paisDaOrg } from "../services/pais-da-org.js";
import { possiveisDuplicados, marcarNaoDuplicado } from "../services/duplicados.js";
import { gruposDuplicados, unirGrupos, unirGrupo, chave as chaveDoCelular } from "../services/unir-leads.js";
import { STAGES, LINEAR, GATILHOS, normalizePhone, inferStage, gatilhosNaConversa } from "../services/stages.js";
import { validarTelefone, paisPorIso, leadPorTelefone, formasDoTelefone, normalizarPeloPadrao } from "../services/telefone.js";
import { salvar } from "../services/storage.js";
import { lerPlanilha } from "../services/xlsx.js";
import { lerPrintSimulacao, iaConfigurada, resumirConversa, etapaDaConversa, proximaMensagem, CAMPOS_SIMULACAO } from "../services/ia.js";
import { textoDasFichas } from "../services/ia-produtos.js";
import { registrar as registrarUsoIA } from "../services/iauso.js";
import { sendText } from "../services/uazapi.js";
import { numero as numeroBR } from "./produtos.routes.js";
import { advanceStage } from "./messages.routes.js";
import { cutucar, limparCutucada } from "../services/alerta.js";
import { moverLead, transferenciasDoLead, aoFalarComOCliente, resolverDestino } from "../services/movimento.js";
import { precisaAprovacao, pedir as pedirEtapa, pedidoDoLead } from "../services/etapa-aprovacao.js";
import { linhaDoTempo } from "../services/linha-do-tempo.js";
import { tagsDoLead, tagsDeLeads, marcarTag, desmarcarTag } from "../services/tags.js";
import { dispararGatilho } from "../services/automacoes.js";
import { gravarCampos, ErroCampo } from "../services/campos-lead.js";
import { slaDoLead, temTarefaFutura } from "../services/etapas.js";
import { etapaPorId, pipelinePorId, formatarEtapa } from "../services/pipelines.js";
import { moverEtapa, etapaDesdePorLead, historicoDoLead } from "../services/etapas.js";
import { estadoNoLead, ligarNoLead, ASSINATURA_ROBO } from "../services/robo.js";
import { semDisparo } from "../services/marca-disparo.js";
import { previaTemperatura, limparTemperatura, previaEtapaIA, rodarEtapaIA,
  corretoresParaTemperatura, previaTemperaturaIA, rodarTemperaturaIA, previaMoverFunil, moverParaFunil, previaPassarLeads, passarLeads } from "../services/lote.js";
import { tarefasAbertasPorLead, listar as listarTarefas } from "./tarefas.routes.js";

import { canalDoUsuario, canalPorId, canalDaCasa } from "../services/canais.js";
import { acaoDaCadencia, entrarNaCadencia } from "../services/cadencias.js";
import { catracaAtiva, pegarProximoDoLead } from "../services/catracas.js";
import { entradaPadrao, entradaDe } from "../services/pipelines.js";
import { avisar, configurado as pushConfigurado, inscricoesDe } from "../services/push.js";
import { corpoParaIA } from "../services/leitura-midia.js";
import { simularPronto, simularLancamento } from "../services/simulador.js";
import { previaLote, aplicarLote } from "../services/lote-selecao.js";

const r = Router();
r.use(authRequired);

// Colunas calculadas usadas nas listagens: quantas mensagens do lead ainda não
// foram lidas e qual foi a última mensagem da conversa.
const SELECT_LEAD = `
  SELECT l.*,
    /* NÃO LIDAS = mensagens do cliente depois da última leitura E depois da
       última RESPOSTA DE GENTE (08/10/2026, reclamação da atendente da Conecta:
       "mesmo eu tendo respondido aparece como mensagem nova"). Responder é a
       prova mais forte de ter lido — vale a resposta pelo CRM e a digitada no
       celular (eco sem autor). Disparo, automação e robô não contam: não são
       gente olhando a conversa. */
    (SELECT COUNT(*) FROM messages m
      WHERE m.lead_id = l.id AND m.direction = 'in'
        AND m.created_at > COALESCE(l.last_read_at, 0)
        AND m.created_at > COALESCE((SELECT MAX(o.created_at) FROM messages o
          WHERE o.lead_id = l.id AND o.direction = 'out' AND ${semDisparo("o.")}
            AND COALESCE(o.from_name, '') <> '${ASSINATURA_ROBO}'), 0)) AS unread,
    (SELECT CASE WHEN m.apagada_em IS NOT NULL THEN 'Mensagem apagada' ELSE m.body END FROM messages m WHERE m.lead_id = l.id ORDER BY m.created_at DESC LIMIT 1) AS last_body,
    (SELECT m.direction FROM messages m WHERE m.lead_id = l.id ORDER BY m.created_at DESC LIMIT 1) AS last_direction,
    (SELECT m.created_at FROM messages m WHERE m.lead_id = l.id ORDER BY m.created_at DESC LIMIT 1) AS last_at,
    (SELECT u.name FROM users u WHERE u.id = l.assigned_to) AS assigned_name,
    /* PEDIU CONTATO E NINGUÉM FALOU COM ELE (01/10/2026). O lead do formulário
       do anúncio e do portal nasce SEM mensagem — o cliente pediu contato fora
       do WhatsApp. Sem mensagem não há "não lida", e a lista punha esse lead
       abaixo de todas as conversas com mensagem por ler: numa casa com
       centenas delas, o lead que acabou de pagar anúncio sumia. Conta como
       esperando até a primeira mensagem enviada ou a primeira ligação. Sete
       dias de janela: lead antigo que ninguém contatou é assunto da Base de
       leads, não do topo da caixa de hoje. */
    CASE WHEN l.source IN ('meta','portal') AND l.closed_at IS NULL
          AND l.created_at > CAST(strftime('%s','now') AS INTEGER) * 1000 - 604800000
          AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.lead_id = l.id AND m.direction = 'out'
            -- A mensagem de disparo ou de automação não é contato de gente (services/marca-disparo.js).
            AND NOT (m.from_user_id IS NULL AND (COALESCE(m.from_name,'') LIKE 'Disparo%' OR COALESCE(m.from_name,'') LIKE 'Automação%')))
          AND NOT EXISTS (SELECT 1 FROM ligacoes g WHERE g.lead_id = l.id)
         THEN 1 ELSE 0 END AS aguarda_contato
  FROM leads l`;

const parse = (l) => l && ({ ...l, qual: JSON.parse(l.qual_json || "{}"), unread: l.unread || 0 });

/* O QUE A LISTA LEVA DE CADA LEAD (28/09/2026, teste de carga). Ia a linha
   inteira do banco — cerca de cem colunas, entre elas o resumo e a leitura da
   IA, o JSON da qualificação e dezenas de carimbos que só a ficha usa — e cada
   lead pesava ~1,4 KB. Numa imobiliária grande isso era a lista de 39 MB. Os
   campos abaixo são exatamente os que `adaptLead` (app.jsx) lê da lista; o
   resto chega ao abrir a conversa (`GET /leads/:id`), como sempre chegou.
   Campo novo que a lista precise mostrar entra AQUI e lá. */
const CAMPOS_DA_LISTA = ["id", "name", "phone", "email", "priority", "origem", "created_at", "first_resp_at",
  "assigned_to", "assigned_name", "assigned_at", "stage", "stage_id", "pipeline_id", "canal_id", "stage_entered_at",
  "last_interaction_at", "custom_fields", "campaign_name", "adset_name", "ad_name", "form_name", "platform", "source", "unread", "last_direction", "last_at",
  "closed_at", "cutucado_em", "cutucado_recado", "sale_value", "sale_date", "sale_property", "sale_commission_pct", "sale_commission_value", "sale_produto_id", "sale_unidade_id", "sale_moeda",
  "sugestao_etapa", "aguarda_contato", "catraca_id", "valor_negociacao", "conversa_encerrada_em"];
const enxuto = (l) => {
  const o = {};
  // Nulo vai como nulo, e não omitido: `adaptLead` lê "não veio" como "use o
  // valor anterior", e um lead devolvido à fila ficaria com o dono antigo.
  for (const k of CAMPOS_DA_LISTA) o[k] = l[k] ?? null;
  o.unread = l.unread || 0;
  o.qual = JSON.parse(l.qual_json || "{}");
  // A lista mostra só uma linha da última mensagem.
  if (l.last_body) o.last_body = String(l.last_body).slice(0, 160);
  return o;
};

// A ADM enxerga tudo; corretor e SDR só o que está com eles.
// Filtros (pensados para a supervisão da ADM):
//   ?atendente=<id|fila>  ?etapa=<etapa>  ?prioridade=QUENTE  ?q=<nome ou telefone>
r.get("/", (req, res) => {
  const { id, org_id } = req.user;
  const where = [], args = [];

  /* ALCANCE (28/11/2026, services/acesso.js): quem tem regra de escopo vê só
     os leads das pessoas do alcance dele (e a fila, se for atendente). O
     corretor com escopo de equipe/operação também cai neste ramo. */
  const alcance = alcanceDe(req.user);
  const amplo = supervisiona(req.user) || alcance.tipo !== "proprio";
  if (amplo) {
    where.push("l.org_id = ?"); args.push(org_id);
    if (alcance.ids) {
      const ids = [...alcance.ids];
      // Funis com visão completa (08/12/2026): os leads desses funis, com qualquer dono.
      const funis = alcance.funis ? [...alcance.funis] : [];
      const semFunil = funis.includes(alcance.funilPadrao) ? " OR l.pipeline_id IS NULL" : "";
      where.push(`(l.assigned_to IN (${ids.map(() => "?").join(",")})${alcance.fila ? " OR l.assigned_to IS NULL" : ""}`
        + (funis.length ? ` OR ((l.pipeline_id IN (${funis.map(() => "?").join(",")})${semFunil})`
          + " AND (l.assigned_to IS NULL OR l.assigned_to IN (SELECT id FROM users WHERE org_id = ? AND role = 'sdr')))" : "") + ")");
      args.push(...ids, ...funis, ...(funis.length ? [org_id] : []));
    }
    // Caixa de atendimento da atendente: só o que está com ela e o que ainda não
    // tem dono. Sem isto ela enxerga a imobiliária inteira (é supervisora), e o
    // lead que ela acabou de repassar continuava na tela dela, atrapalhando o
    // próprio atendimento. A visão geral continua a um clique, no escopo "todos",
    // e os filtros abaixo seguem valendo dentro dos dois escopos.
    if (req.query.escopo === "meus") { where.push("(l.assigned_to = ? OR l.assigned_to IS NULL)"); args.push(id); }
    const { atendente, etapa, prioridade, q, de, ate } = req.query;
    /* Uma pessoa, várias ("id1,id2") ou a fila — UNIÃO dentro da dimensão
       (CETRO 04.1). A conta (org_id) já está no WHERE, então id de fora não
       acha nada. */
    const donos = [...new Set(String(atendente || "").split(",").map(x => x.trim()).filter(Boolean))];
    if (donos.length) {
      const ids = donos.filter(x => x !== "fila"), partes = [];
      if (ids.length) { partes.push(`l.assigned_to IN (${ids.map(() => "?").join(",")})`); args.push(...ids); }
      if (donos.includes("fila")) partes.push("l.assigned_to IS NULL");
      where.push("(" + partes.join(" OR ") + ")");
    }
    if (etapa) { where.push("l.stage = ?"); args.push(etapa); }
    if (prioridade) { where.push("l.priority = ?"); args.push(prioridade); }
    if (q) { where.push("(l.name LIKE ? OR l.phone LIKE ?)"); args.push(`%${q}%`, `%${q}%`); }
    // Período de entrada do lead. O "até" cobre o dia inteiro, senão o filtro
    // exclui tudo que chegou depois da meia-noite da data escolhida.
    const inicio = de && new Date(`${de}T00:00:00`).getTime();
    const fim = ate && new Date(`${ate}T23:59:59.999`).getTime();
    if (inicio && isFinite(inicio)) { where.push("l.created_at >= ?"); args.push(inicio); }
    if (fim && isFinite(fim)) { where.push("l.created_at <= ?"); args.push(fim); }
  } else {
    where.push("l.assigned_to = ?"); args.push(id);
  }

  // Atendimento finalizado sai da caixa de entrada, mas continua no funil e nos
  // relatórios. ?finalizados=1 traz de volta, para reabrir ou consultar.
  if (req.query.finalizados !== "1") where.push("l.closed_at IS NULL");

  /* SÓ O QUE MUDOU (28/09/2026, ver `versaoDosLeads` em db.js). A versão é
     lida ANTES da consulta: o que mudar durante ela volta de novo na próxima
     vez, em vez de se perder entre as duas. `?versao=1` pede a lista inteira
     já com a versão; `?desde=N` pede só o que mudou depois de N. Sem nenhum
     dos dois a resposta continua sendo a lista pura de sempre. */
  const versao = versaoDosLeads();
  const desde = req.query.desde !== undefined ? Number(req.query.desde) : null;
  const incremental = Number.isFinite(desde) && desde >= 0;
  if (incremental) { where.push("COALESCE(l.versao, 0) > ?"); args.push(desde); }

  const rows = db.prepare(`${SELECT_LEAD} WHERE ${where.join(" AND ")} ORDER BY l.created_at DESC`).all(...args);

  /* Duas informações que o FUNIL precisa em todo card: desde quando o lead está
     na etapa, e se tem tarefa marcada. Buscadas de uma vez para a imobiliária
     inteira — uma consulta por card deixaria o funil lento com a base
     crescendo, e é o funil que a gestão deixa aberto o dia todo. */
  const desdeEtapa = etapaDesdePorLead(org_id, incremental ? rows.map(l => l.id) : null);
  const tarefas = tarefasAbertasPorLead(org_id, incremental ? rows.map(l => l.id) : null);
  /* O SLA de cada card, calculado com UMA consulta de etapas para a lista
     inteira. Uma por card deixaria a tela que recarrega de 10 em 10 segundos
     fazendo centenas de consultas — o custo que os índices de 27/08 vieram
     justamente tirar. */
  const etapasDaCasa = new Map(db.prepare(
    "SELECT * FROM pipeline_stages WHERE org_id = ?").all(org_id)
    .map(e => [e.id, formatarEtapa(e)]));
  const tagsPorLead = tagsDeLeads(rows.map(l => l.id));
  /* FOLLOW-UP AUTOMÁTICO RODANDO (CETRO 07.1): o nome do fluxo de cada lead
     que está no meio de uma automação. Uma consulta para a conta inteira —
     as execuções ativas são poucas perto dos leads. */
  const fluxos = new Map();
  try {
    for (const r of db.prepare(`SELECT e.lead_id, c.nome FROM marketing_execucoes e JOIN marketing_campanhas c ON c.id = e.campanha_id
        WHERE e.org_id = ? AND e.lead_id IS NOT NULL AND e.estado IN ('ativa','aguardando_resposta')
          AND c.status = 'rodando' AND e.primeira_enviada = 1`).all(org_id))
      if (!fluxos.has(r.lead_id)) fluxos.set(r.lead_id, r.nome);
  } catch { /* conta sem marketing: nada a mostrar */ }
  const agoraMs = Date.now();
  const lista = rows.map(l => ({
    ...enxuto(l),
    sla: l.stage_id ? slaDoLead(etapasDaCasa.get(l.stage_id), l, agoraMs, !!(tarefas.get(l.id) || {}).futura || !!l.conversa_encerrada_em) : null,
    // null quando o lead nunca mudou de etapa desde que o histórico existe. A
    // tela mostra "—": inventar a data de criação seria dizer que ele está ali
    // desde que entrou, o que muitas vezes é falso.
    /* `stage_entered_at` primeiro, o histórico como reserva.

       A coluna é preenchida por `moverEtapa` e pela migração, então responde
       para TODO lead; o histórico só tem linha para quem se mexeu depois de
       13/08/2026. Na ordem inversa, a base inteira mostrava "nesta etapa há —"
       mesmo com a data disponível ao lado. */
    etapa_desde: l.stage_entered_at || desdeEtapa.get(l.id) || null,
    tarefas: tarefas.get(l.id) || null,
    /* As tags vêm JUNTO, numa consulta só para a lista inteira. Buscá-las
       depois, por lead, seriam sessenta requisições a cada dez segundos em
       todo aparelho da equipe — e o card do funil precisa delas para desenhar. */
    tags: tagsPorLead.get(l.id) || [],
    fluxo_ativo: fluxos.get(l.id) || null,
  }));
  if (!incremental) return res.json(req.query.versao === "1" ? { versao, leads: lista } : lista);

  /* O que o aparelho precisa TIRAR da tela: leads que mudaram e deixaram de
     caber nesta lista (repassados para outra pessoa, finalizados quando a
     lista não traz finalizados) e os apagados. Para quem supervisiona, é todo
     lead da casa que mudou e não voltou acima. Para o corretor, só os que um
     dia foram dele — senão a resposta listaria os ids dos leads dos colegas. */
  const voltaram = new Set(rows.map(l => l.id));
  const mudaram = amplo
    ? db.prepare("SELECT id FROM leads WHERE org_id = ? AND COALESCE(versao, 0) > ?").all(org_id, desde)
    : db.prepare(`SELECT l.id FROM leads l WHERE l.org_id = ? AND COALESCE(l.versao, 0) > ? AND l.assigned_to IS NOT ?
        AND EXISTS (SELECT 1 FROM lead_transfers t WHERE t.lead_id = l.id AND (t.from_user_id = ? OR t.to_user_id = ?))`)
      .all(org_id, desde, id, id, id);
  const fora = mudaram.map(r => r.id).filter(x => !voltaram.has(x));
  for (const a of db.prepare("SELECT lead_id FROM leads_apagados WHERE org_id = ? AND versao > ?").all(org_id, desde)) fora.push(a.lead_id);
  res.json({ versao, leads: lista, fora });
});


/* ===== CADASTRAR UM LEAD NA MÃO =====
   (01/09/2026, pedido do Ali)

   Até aqui o lead só nascia de três jeitos: o cliente escrevia no WhatsApp, o
   formulário do Meta disparava, ou o gestor subia uma planilha. Faltava o
   caminho mais comum do dia a dia — **alguém ligou, alguém indicou, alguém
   apareceu na porta** — e ele não tinha lugar nenhum no sistema. Na prática o
   lead ficava num papel ou no bloco de notas do celular, que é onde o
   atendimento deixa de ser medido.

   QUEM PODE: todo mundo. O corretor cadastra o cliente que ligou para ele; a
   atendente cadastra e já entrega para um corretor. Restringir isso à gestão
   empurraria de volta para o papel justamente quem atende.

   O QUE MUDA CONFORME QUEM ESTÁ CADASTRANDO: o corretor cadastra **para si** —
   o campo "corretor responsável" não existe para ele, porque a resposta é uma
   só e um campo com uma opção é um campo que só serve para errar. A supervisão
   escolhe o dono e deixa uma observação, que é o caso que motivou o pedido: a
   atendente recebe a ligação, anota o que descobriu e passa adiante. */
r.post("/", (req, res) => {
  const { nome, telefone, stage_id, assigned_to, observacao, origem, email, pais } = req.body || {};

  const limpo = String(nome || "").trim().slice(0, 120);
  if (!limpo) return res.status(400).json({ error: "Escreva o nome do lead." });

  /* O TELEFONE PASSA PELA MESMA NORMALIZAÇÃO DO WHATSAPP.

     É o que faz o cadastro manual e a conversa serem a MESMA pessoa: se o
     número entrasse aqui como "(87) 9 9999-8888" e o webhook gravasse
     "5587999998888", o cliente que respondesse criaria um segundo lead ao lado
     do primeiro, e ninguém veria nada de errado — duas fichas do mesmo cliente,
     cada uma com metade da história. */
  /* `pais` é o país escolhido no cadastro (padrão: Brasil). Número escrito com
     "+" na frente vale como veio, seja qual for o país escolhido. */
  if (pais && !paisPorIso(pais)) return res.status(400).json({ error: "País desconhecido." });
  const phone = (pais ? normalizePhone(String(telefone || "").trim(), { pais }) : normalizarPeloPadrao(String(telefone || "").trim(), paisDaOrg(req.user.org_id)));
  /* `normalizePhone` é PERMISSIVA de propósito — no webhook, devolver os
     dígitos que vieram é melhor do que perder um lead por causa de um formato
     estranho. Aqui é o contrário: quem digita está criando o registro do zero,
     e um lead com telefone "123" é um lead com quem ninguém consegue falar,
     que entraria no funil e no relatório contando como atendimento. Por isso a
     conferência do tamanho fica NESTA rota, e não dentro da função. */
  // E-mail é opcional; se veio, precisa ter cara de e-mail (CETRO 09.3).
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email).trim()))
    return res.status(400).json({ error: "Esse e-mail não parece válido." });
  const problemaNoTelefone = validarTelefone(phone);
  if (problemaNoTelefone) return res.status(400).json({ error: problemaNoTelefone });

  /* NÚMERO REPETIDO NÃO VIRA LEAD NOVO — e a recusa devolve QUAL é o lead que
     já existe, para a tela abrir a conversa dele em vez de só dizer "não".

     Sem isso o caminho fácil seria cadastrar de novo, e um cliente com duas
     fichas quebra tudo que este CRM faz: o histórico se parte, o funil conta
     duas vezes e o relatório do corretor mede metade do atendimento. */
  const jaExiste = leadPorTelefone(db, req.user.org_id, phone, "id, name, assigned_to");
  if (jaExiste) {
    const dono = jaExiste.assigned_to
      ? db.prepare("SELECT name FROM users WHERE id = ?").get(jaExiste.assigned_to)?.name : null;
    return res.status(409).json({
      error: `Esse número já está cadastrado como ${jaExiste.name}${dono ? ` (com ${dono.split(" ")[0]})` : " (na fila)"}.`,
      lead_id: jaExiste.id, lead_nome: jaExiste.name,
    });
  }

  /* A ETAPA VEM DO FUNIL DA EMPRESA, não de uma lista escrita no código.

     Sem `stage_id` cai na entrada do funil padrão, que é o começo honesto para
     quem não quer escolher. Etapa de outra imobiliária é recusada — o id chega
     do navegador e não pode ser a única coisa que decide onde o lead entra. */
  let etapa = null;
  if (stage_id) {
    etapa = etapaPorId(req.user.org_id, stage_id);
    if (!etapa) return res.status(400).json({ error: "Essa etapa não é de um funil desta imobiliária." });
  }
  /* DE QUEM É.

     O corretor cadastra para si, SEMPRE — mandar `assigned_to` de outra pessoa
     no corpo da requisição não pode virar um jeito de empurrar lead para o
     colega por fora da catraca.

     A supervisão escolhe. E não escolher nada devolve o lead a QUEM CADASTROU,
     não à fila: a atendente que acabou de atender a ligação é a dona natural
     daquele atendimento, e esta casa tem uma regra própria sobre isso — lead
     novo nasce com dono, senão fica parado esperando alguém reparar nele. Para
     deixá-lo sem dono é preciso dizer isso, escolhendo "fila". */
  let dono = req.user.id;
  let catracaEscolhida = undefined;   // undefined = não foi pela catraca
  if (supervisiona(req.user)) {
    const escolha = String(assigned_to === undefined || assigned_to === null ? "" : assigned_to).trim();
    /* PELA CATRACA (CETRO 09.3): "catraca:principal" ou "catraca:<id>" — o
       próximo disponível dela recebe, e a vez anda. Ninguém disponível é
       recusa explícita: lead "entregue à catraca" sem dono seria lead parado. */
    if (escolha.startsWith("catraca:")) {
      const cid = escolha.slice(8);
      const c = cid === "principal" ? null : catracaAtiva(req.user.org_id, cid);
      if (cid !== "principal" && !c) return res.status(400).json({ error: "Essa catraca não existe ou está desativada." });
      const vez = pegarProximoDoLead(req.user.org_id, { catraca_id: c ? c.id : null });
      if (!vez.userId || (c && vez.reserva))
        return res.status(409).json({ error: `Ninguém disponível na catraca ${c ? c.nome : "principal"} agora. Escolha uma pessoa ou deixe na fila.` });
      dono = vez.userId; catracaEscolhida = c ? c.id : null;
    } else dono = escolha === "fila" ? null : (escolha || req.user.id);
    if (dono && catracaEscolhida === undefined) {
      const u = db.prepare(`SELECT id FROM users u WHERE u.id = ? AND u.org_id = ? AND u.status = 'ativo'${semMaster("u")}`)
        .get(dono, req.user.org_id);
      if (!u) return res.status(400).json({ error: "Escolha alguém da equipe que esteja ativo." });
    }
  }

  /* SEM ETAPA ESCOLHIDA, O FUNIL É O DE QUEM VAI FICAR com o lead — a mesma
     regra da entrada pelo WhatsApp. Por isso esta conta vem DEPOIS de decidir
     o dono: com a ordem invertida, o lead cadastrado pela atendente cairia no
     funil padrão da casa mesmo com ela tendo um funil próprio. */
  const entrada = entradaDe(req.user.org_id, dono);
  const pipelineId = etapa ? etapa.pipeline_id : entrada.pipeline_id;
  const stageId = etapa ? etapa.id : entrada.stage_id;
  const stageNome = etapa ? etapa.name : entrada.nome;

  const agora = Date.now();
  const id = "l_" + randomUUID();
  const texto = String(observacao || "").trim().slice(0, 2000);

  const criar = db.transaction(() => {
    db.prepare(`INSERT INTO leads (id,org_id,name,phone,email,origem,priority,qual_json,stage,assigned_to,
                created_at,assigned_at,pipeline_id,stage_id,stage_entered_at,last_interaction_at,source)
      VALUES (?,?,?,?,?,?,NULL,'{}',?,?,?,?,?,?,?,?,'manual')`)
      .run(id, req.user.org_id, limpo, phone, String(email || "").trim() || null,
        String(origem || "").trim().slice(0, 80) || "Cadastro manual",
        stageNome, dono, agora,
        // `assigned_at` é o que faz o lead subir ao topo da caixa de quem o
        // recebeu, com o selo "novo com você". Sem ele, um lead cadastrado
        // agora afundaria atrás dos antigos por causa da ordem.
        dono ? agora : null,
        pipelineId, stageId, agora, agora);
    entrarNaCadencia(id, { entrada: agora });   // a cadência da etapa em que nasceu (CETRO 10)
    if (catracaEscolhida) db.prepare("UPDATE leads SET catraca_id = ? WHERE id = ?").run(catracaEscolhida, id);

    /* A OBSERVAÇÃO ENTRA COMO OBSERVAÇÃO, e não como mensagem da conversa.

       É o caso que motivou o pedido: a atendente atende a ligação, descobre o
       que importa e passa adiante. Escrita na conversa, ela apareceria como se
       tivesse sido enviada ao cliente; na faixa âmbar acima da conversa, é
       lida por quem for atender antes de falar — que é onde ela serve. */
    if (texto)
      db.prepare("INSERT INTO observacoes (id,org_id,lead_id,texto,autor_id,created_at) VALUES (?,?,?,?,?,?)")
        .run("ob_" + randomUUID(), req.user.org_id, id, texto, req.user.id, agora);
  });
  criar();

  /* O AVISO DIZ SE O CORRETOR VAI MESMO SER CHAMADO — mesma regra do repasse.
     Lead entregue a quem não sabe que recebeu fica parado exatamente como se
     não tivesse sido entregue. Só quando o dono não é quem cadastrou: avisar a
     própria pessoa do lead que ela acabou de digitar seria ruído. */
  const aviso = dono && dono !== req.user.id ? avisarLeadNovo(dono, id, limpo) : null;

  console.log(`[leads] cadastro manual (${mascararTelefone(phone)}) por ${req.user.name} — ${dono ? "para " + dono : "fila"}`);
  // Gatilho "lead novo" dos fluxos (services/automacoes.js). A planilha importada fica de fora de propósito.
  dispararGatilho(req.user.org_id, "lead_novo", { leadId: id, origem: "manual" });
  const criado = db.prepare(`${SELECT_LEAD} WHERE l.id = ?`).get(id);
  res.status(201).json({ ...parse(criado), aviso });
});

function avisarLeadNovo(userId, leadId, nome) {
  avisar(userId, {
    titulo: "Novo lead com você",
    corpo: `${nome} acabou de ser cadastrado na sua lista. Fale agora — os primeiros minutos decidem.`,
    tipo: "lead_novo", leadId,
  });
  if (!pushConfigurado()) return { push: false, motivo: "sem_push_no_servidor" };
  if (!inscricoesDe(userId)) return { push: false, motivo: "corretor_sem_notificacao" };
  return { push: true };
}

/* Exportação da base de leads, para o gestor abrir no Excel.

   Sai como CSV com ponto e vírgula e BOM: é o que o Excel em português abre
   direto, sem a tela de importação em que todo mundo trava. Vírgula como
   separador quebraria os valores em reais, que já usam vírgula decimal. */
r.get("/export", roles("adm"), (req, res) => {
  const linhas = db.prepare(`
    SELECT l.*, (SELECT u.name FROM users u WHERE u.id = l.assigned_to) AS corretor
    FROM leads l WHERE l.org_id = ? ORDER BY l.created_at DESC`).all(req.user.org_id);

  const data = (ms) => ms ? new Date(ms).toLocaleString("pt-BR") : "";
  const cabecalho = ["Nome","Telefone","E-mail","Origem","Temperatura","Etapa","Corretor responsável",
    "Entrou em","1ª resposta em","Minutos até a 1ª resposta","Atendimento finalizado em",
    "Valor da venda","Data da venda","Imóvel vendido"];

  const campos = (l) => [
    l.name || "", l.phone || "", l.email || "", l.origem || "", l.priority || "", l.stage || "",
    // Sem corretor é estado real, não campo vazio: "na fila" evita a leitura de
    // que faltou preencher.
    l.corretor || "na fila",
    data(l.created_at), data(l.first_resp_at),
    l.first_resp_at ? Math.round((l.first_resp_at - l.created_at) / 60000) : "",
    data(l.closed_at),
    l.sale_value != null ? String(l.sale_value).replace(".", ",") : "",
    data(l.sale_date), l.sale_property || "",
  ];

  // Aspas dobradas e o campo entre aspas: nome com ponto e vírgula ou quebra de
  // linha não pode partir a planilha em duas colunas.
  const escapar = (v) => `"${String(v).replace(/"/g, '""')}"`;
  const csv = [cabecalho, ...linhas.map(campos)].map(l => l.map(escapar).join(";")).join("\r\n");

  const arquivo = `leads-conecta-${new Date().toISOString().slice(0, 10)}.csv`;
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${arquivo}"`);
  res.send("\uFEFF" + csv);   // BOM: sem ele o Excel come os acentos
});

/* Importação de leads vindos de outro CRM.

   O frontend lê a planilha e manda as linhas já separadas — assim o servidor
   não precisa adivinhar codificação nem separador, que é onde importação
   costuma quebrar.

   Três decisões que evitam estrago numa base que já está rodando:
   - telefone repetido é IGNORADO, não sobrescrito. Se o cliente já está no
     CETRO com histórico de conversa, uma planilha antiga não pode apagar isso
   - lead importado entra SEM dono por padrão. Quem distribui é a catraca ou o
     gestor; adivinhar corretor por nome parecido daria lead na mão errada
   - etapa desconhecida vira "Lead". Melhor entrar no começo do funil do que
     recusar a linha inteira por causa de um nome de coluna diferente */
/* Data vinda de planilha brasileira. O JS lê "10/03/2026" como OUTUBRO — é o
   padrão americano — e o lead de março entraria no sistema como de outubro,
   bagunçando relatório e antiguidade. Aqui dd/mm/aaaa é lido como dd/mm/aaaa. */
function dataBR(valor) {
  const t = String(valor || "").trim();
  if (!t) return NaN;
  const br = t.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/);
  if (br) {
    const [, d, m, a] = br;
    const ms = new Date(Number(a), Number(m) - 1, Number(d)).getTime();
    return isFinite(ms) ? ms : NaN;
  }
  return new Date(t).getTime();   // 2026-03-10 e afins
}

/* Valor de planilha brasileira: "275000", "275.000", "R$ 275.000,00",
   "275000.50". Ponto seguido de 3 dígitos é milhar; vírgula é decimal. */
function valorBR(valor) {
  let t = String(valor || "").replace(/[^\d.,]/g, "");
  if (!t) return null;
  if (t.includes(",")) t = t.replace(/\./g, "").replace(",", ".");
  else if (/\.\d{3}(\.|$)/.test(t)) t = t.replace(/\./g, "");
  const n = Number(t);
  return isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
}

/* LÊ A PLANILHA NO SERVIDOR (05/12/2026, leads da Chiabai exportados da Univen
   em .xls). A tela só sabia ler CSV; .xlsx, .xls e os ".xls" que por dentro são
   tabela HTML, XML do Excel 2003 ou texto com tabulação chegam aqui como
   base64 e voltam como linhas. Não grava nada: a conferência (prévia) e a
   importação continuam sendo a rota de baixo, com as mesmas regras. */
r.post("/import/ler", roles("adm"), (req, res) => {
  const { base64 } = req.body || {};
  if (!base64 || typeof base64 !== "string") return res.status(400).json({ error: "Escolha o arquivo da planilha." });
  const buf = Buffer.from(base64, "base64");
  if (buf.length > 30 * 1024 * 1024) return res.status(413).json({ error: "Planilha maior que 30 MB. Divida em partes." });
  try {
    const linhas = lerPlanilha(buf).map(l => l.map(c => String(c ?? "").trim())).filter(l => l.some(Boolean));
    if (linhas.length < 2) return res.status(422).json({ error: "A planilha parece vazia — precisa ter o cabeçalho e ao menos uma linha." });
    res.json({ linhas });
  } catch (e) {
    res.status(422).json({ error: e.message || "Não consegui ler a planilha." });
  }
});

r.post("/import", roles("adm"), (req, res) => {
  const { linhas, origem_fixa, corretores: mapaEnviado, rotulo, arquivo, previa, pais } = req.body || {};
  /* País dos números SEM código (03/10/2026). Padrão: Brasil. Número que já
     vem com "+" na planilha vale como veio, e número comprido demais para ser
     brasileiro (um 54 9 11… colado sem "+") também — `normalizePhone` só põe
     o 55 em quem tem tamanho de número brasileiro. */
  if (pais && !paisPorIso(pais)) return res.status(400).json({ error: "País desconhecido." });
  if (!Array.isArray(linhas) || !linhas.length)
    return res.status(400).json({ error: "Nenhuma linha recebida." });
  if (linhas.length > 5000)
    return res.status(413).json({ error: "Máximo de 5.000 leads por importação. Divida a planilha." });

  const corretores = db.prepare(`SELECT u.id,u.name FROM users u WHERE u.org_id=? AND u.status='ativo'${semMaster("u")}`).all(req.user.org_id);
  const porNome = {};
  for (const u of corretores) porNome[u.name.trim().toLowerCase()] = u.id;
  const idsValidos = new Set(corretores.map(u => u.id));

  /* Mapa "nome na planilha" → id do corretor, montado na tela antes de subir.
     Vale mais que o acerto automático por nome: a planilha do CRM antigo traz
     "Ana C.", "ana costa", "ANA" — tudo a mesma pessoa, e nenhum bate exato.
     Quem sabe quem é quem é o gestor, então quem decide é ele.

     "" (vazio) é uma escolha legítima: manda para a fila da catraca. */
  const mapa = {};
  if (mapaEnviado && typeof mapaEnviado === "object")
    for (const [nome, id] of Object.entries(mapaEnviado))
      mapa[String(nome).trim().toLowerCase()] = idsValidos.has(id) ? id : null;

  const origemFixa = String(origem_fixa || "").trim().slice(0, 80);

  const TEMPERATURAS = ["QUENTE", "MORNO", "FRIO"];
  const importId = "imp_" + randomUUID();
  const resultado = { criados: 0, ignorados: 0, motivos: {}, import_id: previa ? null : importId, exemplos: [] };
  /* `exemplos`: as primeiras linhas que ficaram de fora, com o valor que veio
     na coluna de telefone. "500 sem telefone válido" não diz o que fazer;
     "5,58799E+12" diz — é o Excel que transformou o número em notação
     científica. Só o telefone e o nome, nada além do que está na planilha. */
  const anota = (motivo, l) => {
    resultado.ignorados++; resultado.motivos[motivo] = (resultado.motivos[motivo] || 0) + 1;
    if (resultado.exemplos.length < 5)
      resultado.exemplos.push({ nome: String(l.nome || "").trim().slice(0, 60), telefone: String(l.telefone || "").trim().slice(0, 30), motivo });
  };

  /* O LEAD IMPORTADO PRECISA NASCER LIGADO AO FUNIL.

     Achado em 01/09/2026, ao construir o cadastro manual ao lado: esta
     importação gravava só `stage` (o nome) e deixava `pipeline_id` e
     `stage_id` nulos — que era o certo antes de o funil ser configurável e
     passou a ser defeito depois. O Kanban mostra só os leads do funil
     escolhido, então trezentos leads importados ficavam FORA de todas as
     colunas, com o contador ao lado dizendo que existiam.

     O `garantirPipelinePadrao` do start conserta isso sozinho, ligando pelo
     nome da etapa — mas só no próximo reinício do servidor. Entre a
     importação e ele, o gestor sobe a base e não a encontra em lugar nenhum. */
  /* `is_active`, e não `active` (02/10/2026): a coluna nunca se chamou
     `active`, e esta consulta derrubava TODA importação com erro 500 desde
     01/09/2026 — o aviso aparecia no topo da Base de leads, longe do botão, e
     do lado de quem usa parecia que os leads simplesmente não subiam. */
  const ativas = db.prepare(
    "SELECT id, name, pipeline_id FROM pipeline_stages WHERE org_id = ? AND is_active = 1").all(req.user.org_id);
  const etapasDaCasa = new Map(ativas.map(e => [e.name, e]));
  const etapaPorIdNaCasa = new Map(ativas.map(e => [e.id, e]));

  /* ETAPA DA PLANILHA → ETAPA DO FUNIL (02/10/2026, relato do Ali: "não está
     reconhecendo a etapa que o lead tá, tá indo tudo pra etapa Lead"). Cada
     CRM chama as etapas de um jeito — "Atendimento Frio", "Compra Futura",
     "Venda Ganha" — e só o nome IGUAL a uma das 11 etapas antigas casava; o
     resto caía na primeira etapa. Agora o popup liga cada nome da planilha a
     uma etapa (`etapas`: nome → stage_id), como já fazia com os corretores.
     Id que não é etapa ativa desta conta é ignorado — o corpo da requisição
     não escolhe etapa de outra imobiliária. */
  const mapaEtapas = {};
  if (req.body.etapas && typeof req.body.etapas === "object")
    for (const [nome, id] of Object.entries(req.body.etapas))
      if (etapaPorIdNaCasa.has(id)) mapaEtapas[String(nome).trim().toLowerCase()] = etapaPorIdNaCasa.get(id);

  const inserir = db.prepare(`INSERT INTO leads
    (id,org_id,name,phone,email,origem,priority,qual_json,stage,assigned_to,created_at,import_id,
     pipeline_id,stage_id,stage_entered_at)
    VALUES (?,?,?,?,?,?,?,'{}',?,?,?,?,?,?,?)`);

  /* PRÉVIA (02/10/2026): `previa: true` faz a MESMA conferência, linha a
     linha, e não grava nada. É o que o popup de conferência mostra antes do
     botão — "480 vão entrar, 20 ficam de fora, e por quê". Uma regra só: se
     a prévia fosse uma conta à parte, ela diria um número e a importação
     faria outro. */
  /* O MESMO TELEFONE EM DUAS LINHAS fica UMA vez — e fica a linha que tem a
     VENDA, se alguma tiver (02/10/2026: na planilha da Veronica a venda estava
     na segunda linha de um telefone repetido, e ficar com a primeira apagava
     a venda do relatório). Sem venda, fica a primeira. */
  const paisDaPlanilha = pais || paisDaOrg(req.user.org_id);
  const telDaLinha = linhas.map(l => normalizarPeloPadrao(String(l.telefone || "").trim(), paisDaPlanilha));
  const escolhida = new Map();
  linhas.forEach((l, i) => {
    const t = telDaLinha[i]; if (!t) return;
    if (!escolhida.has(t) || (valorBR(l.valor_venda) && !valorBR(linhas[escolhida.get(t)].valor_venda))) escolhida.set(t, i);
  });
  const importar = db.transaction((lista) => {
    for (const [i, l] of lista.entries()) {
      const phone = telDaLinha[i];
      /* Número incompleto não vira lead: um lead com telefone "123" entraria
         no funil e no relatório como atendimento. A régua é a mesma do
         cadastro na mão (`validarTelefone`), para o país de cada número. */
      if (!phone || validarTelefone(phone)) { anota("sem telefone válido", l); continue; }
      if (escolhida.get(phone) !== i) { anota("telefone repetido na planilha", l); continue; }
      if (leadPorTelefone(db, req.user.org_id, phone, "1")) {
        anota("telefone já cadastrado", l); continue;
      }
      /* Sem temperatura na planilha, o lead entra SEM temperatura — a regra
         de 16/08/2026 ("nenhum caminho de entrada marca temperatura") valia
         para tudo menos para esta rota, que ainda preenchia MORNO. */
      /* "Quente", "quente 🔥", "Lead frio" também valem (09/12/2026): a
         planilha de outro CRM raramente escreve a palavra sozinha. */
      const tBruta = String(l.temperatura || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase();
      const temperatura = TEMPERATURAS.find(t => tBruta.includes(t.slice(0, 4))) || null;
      /* Dono: primeiro o que o gestor decidiu na tela; se ele não decidiu
         aquele nome, o acerto exato pelo nome da equipe; senão, fila. */
      const chave = String(l.corretor || "").trim().toLowerCase();
      const dono = chave
        ? (Object.prototype.hasOwnProperty.call(mapa, chave) ? mapa[chave] : (porNome[chave] || null))
        : null;
      const entrada = dataBR(l.entrou_em);

      /* A etapa: o que o gestor escolheu no popup; senão o nome igual ao de
         uma etapa da casa; senão a entrada do funil de quem recebe o lead —
         nunca fora do funil, que é onde ele some de todas as colunas. */
      const nomeEtapa = String(l.etapa || "").trim();
      const destino = mapaEtapas[nomeEtapa.toLowerCase()] || etapasDaCasa.get(nomeEtapa)
        || (() => { const e = entradaDe(req.user.org_id, dono); return { name: e.nome, pipeline_id: e.pipeline_id, id: e.stage_id }; })();
      const quando = isFinite(entrada) ? entrada : Date.now();
      /* A VENDA QUE A PLANILHA TRAZ (02/10/2026). "Venda Ganha · 275000" do CRM
         antigo entrava como um lead qualquer, e a venda não existia em relatório
         nenhum — é `sale_value`/`sale_date` que todo número de dinheiro lê. */
      const valorVenda = valorBR(l.valor_venda);
      const dataVenda = dataBR(l.data_venda);
      if (previa) { resultado.criados++; if (valorVenda) resultado.vendas = (resultado.vendas || 0) + 1; continue; }
      const id = "l_" + randomUUID();
      inserir.run(id, req.user.org_id,
        String(l.nome || "Sem nome").trim().slice(0, 120), phone,
        String(l.email || "").trim() || null,
        // A origem digitada na tela manda em tudo: é ela que separa "Feirão de
        // março" de "Base antiga do RD" na hora de medir o que deu resultado.
        origemFixa || String(l.origem || "").trim() || "Importado",
        temperatura, destino.name || "Lead", dono,
        quando, importId, destino.pipeline_id || null, destino.id || null, quando);
      if (valorVenda) {
        db.prepare("UPDATE leads SET sale_value = ?, sale_date = ?, sale_property = ? WHERE id = ?")
          .run(valorVenda, isFinite(dataVenda) ? dataVenda : quando, String(l.imovel_vendido || "").trim().slice(0, 160) || null, id);
        resultado.vendas = (resultado.vendas || 0) + 1;
      }
      resultado.criados++;
    }
  });
  if (previa) {
    importar(linhas);   // a mesma conferência, sem gravar nada
    return res.json(resultado);
  }
  importar(linhas);
  if (!resultado.criados) return res.json(resultado);

  db.prepare(`INSERT INTO importacoes (id,org_id,rotulo,origem,arquivo,total,criados,criado_por,created_at)
              VALUES (?,?,?,?,?,?,?,?,?)`).run(importId, req.user.org_id,
    String(rotulo || "").trim().slice(0, 80) || null, origemFixa || null,
    String(arquivo || "").trim().slice(0, 120) || null,
    linhas.length, resultado.criados, req.user.id, Date.now());

  res.json(resultado);
});

/* Importações feitas, com quantos leads de cada uma ainda estão na base.

   `com_conversa` é o número que importa na hora de apagar: lead que já trocou
   mensagem não é mais "linha de planilha", é atendimento em andamento. */
r.get("/importacoes", roles("adm"), (req, res) => {
  const linhas = db.prepare(`
    SELECT i.*,
      (SELECT COUNT(*) FROM leads l WHERE l.import_id = i.id) AS na_base,
      (SELECT COUNT(*) FROM leads l WHERE l.import_id = i.id
         AND EXISTS (SELECT 1 FROM messages m WHERE m.lead_id = l.id)) AS com_conversa
    FROM importacoes i WHERE i.org_id = ? ORDER BY i.created_at DESC`).all(req.user.org_id);
  res.json(linhas);
});

/* Leads que entraram ANTES de a importação passar a registrar lote.

   Eles têm import_id nulo, e por isso não aparecem em /importacoes. Só que
   import_id nulo também é o caso de todo lead que chega pela Meta e pelo
   WhatsApp — apagar "tudo que não tem lote" levaria a operação junto.

   Por isso o agrupamento é por ORIGEM, com o período e quantos já têm
   conversa. Assim dá para enxergar "Importado de base-antiga" separado de
   "Meta Lead Ads" e apagar só o que é planilha velha. Quem escolhe é o gestor;
   o servidor não adivinha qual grupo é descartável. */
r.get("/grupos-antigos", roles("adm"), (req, res) => {
  const linhas = db.prepare(`
    SELECT COALESCE(NULLIF(TRIM(l.origem), ''), '(sem origem)') AS origem,
           COUNT(*) AS quantos,
           MIN(l.created_at) AS primeiro,
           MAX(l.created_at) AS ultimo,
           SUM(CASE WHEN EXISTS (SELECT 1 FROM messages m WHERE m.lead_id = l.id) THEN 1 ELSE 0 END) AS com_conversa
    FROM leads l
    WHERE l.org_id = ? AND l.import_id IS NULL
    GROUP BY origem ORDER BY quantos DESC`).all(req.user.org_id);
  res.json(linhas);
});

/* Apaga um grupo desses, pela origem exata. Mesmo cuidado do lote: por padrão
   poupa quem já tem conversa, e ?tudo=1 leva todos. */
r.delete("/grupos-antigos", roles("adm"), (req, res) => {
  const origem = String(req.query.origem ?? "");
  if (!origem) return res.status(400).json({ error: "Informe a origem do grupo." });
  const tudo = req.query.tudo === "1";
  // '(sem origem)' é rótulo da tela, não valor no banco: ali a origem é nula ou vazia.
  const filtroOrigem = origem === "(sem origem)"
    ? "(l.origem IS NULL OR TRIM(l.origem) = '')" : "TRIM(l.origem) = ?";
  const args = origem === "(sem origem)" ? [req.user.org_id] : [req.user.org_id, origem.trim()];

  const alvos = db.prepare(`SELECT l.id FROM leads l
    WHERE l.org_id = ? AND l.import_id IS NULL AND ${filtroOrigem}
    ${tudo ? "" : "AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.lead_id = l.id)"}`).all(...args);

  const apagar = db.transaction(() => {
    for (const { id } of alvos) {
      db.prepare("DELETE FROM messages WHERE lead_id = ?").run(id);
      db.prepare("DELETE FROM ligacoes WHERE lead_id = ?").run(id);
      db.prepare("DELETE FROM simulacoes WHERE lead_id = ?").run(id);
      db.prepare("DELETE FROM leads WHERE id = ?").run(id);
    }
  });
  apagar();

  const { n } = db.prepare(`SELECT COUNT(*) n FROM leads l
    WHERE l.org_id = ? AND l.import_id IS NULL AND ${filtroOrigem}`).get(...args);

  res.json({ ok: true, apagados: alvos.length, mantidos: n,
    aviso: n ? `${n} lead(s) foram mantidos porque já têm conversa.` : null });
});

/* Desfaz uma importação.

   Por padrão POUPA quem já tem conversa: apagar um lead que o corretor já
   atendeu joga fora o trabalho dele, e isso não tem volta. Para levar tudo,
   ?tudo=1 — a tela pergunta antes, mostrando quantos seriam.

   Os leads saem de vez, junto com mensagens, ligações e simulações. Deixar
   filho órfão no banco só cria contagem errada em relatório mais tarde. */
r.delete("/importacoes/:id", roles("adm"), (req, res) => {
  const imp = db.prepare("SELECT * FROM importacoes WHERE id = ? AND org_id = ?").get(req.params.id, req.user.org_id);
  if (!imp) return res.status(404).json({ error: "Importação não encontrada." });
  const tudo = req.query.tudo === "1";

  const alvos = db.prepare(`SELECT l.id FROM leads l WHERE l.import_id = ?
    ${tudo ? "" : "AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.lead_id = l.id)"}`).all(imp.id);

  const apagar = db.transaction(() => {
    for (const { id } of alvos) {
      db.prepare("DELETE FROM messages WHERE lead_id = ?").run(id);
      db.prepare("DELETE FROM ligacoes WHERE lead_id = ?").run(id);
      db.prepare("DELETE FROM simulacoes WHERE lead_id = ?").run(id);
      db.prepare("DELETE FROM leads WHERE id = ?").run(id);
    }
    // A importação some do histórico só quando não sobrou lead dela.
    const { n } = db.prepare("SELECT COUNT(*) n FROM leads WHERE import_id = ?").get(imp.id);
    if (!n) db.prepare("DELETE FROM importacoes WHERE id = ?").run(imp.id);
    return n;
  });
  const sobraram = apagar();

  res.json({ ok: true, apagados: alvos.length, mantidos: sobraram,
    aviso: sobraram ? `${sobraram} lead(s) foram mantidos porque já têm conversa.` : null });
});

// Fila da catraca (leads sem dono). SDR e ADM.
r.get("/queue", roles("sdr", "adm"), (req, res) => {
  /* O gerente (services/acesso.js) não vê a fila da casa (lead sem dono): só,
     com a fila pela primeira etapa, os leads parados com os corretores dele. */
  const a = alcanceDe(req.user);
  const doAlcance = (rows) => a.gerente ? rows.filter(l => l.assigned_to && a.ids.has(l.assigned_to)) : rows;
  /* Com a fila pela primeira etapa ligada (services/fila-etapa.js), a fila da
     Catraca são os leads na primeira etapa do funil comercial que nenhum
     corretor pegou ainda — não mais "todo lead sem dono", que misturava o
     cliente do SDR. Desligada, a régua de sempre. */
  if (filaPorEtapaLigada(req.user.org_id)) {
    const ids = filaAgora(req.user.org_id).corretor;
    const rows = emLotes(ids, (m, lote) => db.prepare(`${SELECT_LEAD} WHERE l.org_id = ? AND l.id IN (${m})`).all(req.user.org_id, ...lote))
      .sort((a, b) => (b.created_at || 0) - (a.created_at || 0));
    return res.json(doAlcance(rows).map(parse));
  }
  const rows = db.prepare(`${SELECT_LEAD} WHERE l.org_id = ? AND l.assigned_to IS NULL ORDER BY l.created_at DESC`).all(req.user.org_id);
  res.json(doAlcance(rows).map(parse));
});

/* ===== REANÁLISE DO FUNIL =====

   A regra de avanço mudou (agora é por palavra-chave), mas os leads que já
   estavam no sistema continuaram onde a regra ANTIGA os deixou — e a antiga
   era frouxa: abrir a conversa virava "Atendimento", um "sábado" solto virava
   "Agendamento". Sem passar a régua nova por cima, o funil ficaria metade
   numa regra e metade na outra, e o relatório não valeria para nada.

   Aqui a etapa é recalculada DO ZERO, a partir da etapa "Lead", lendo a
   conversa inteira. Por isso lead pode DESCER: é o ponto — tirar da frente do
   funil quem nunca deveria ter chegado lá.

   Três grupos ficam de fora, e cada um por um motivo diferente:

   - SEM CONVERSA. Se não há mensagem, não há palavra — a conversa não tem
     nada a dizer sobre esse lead. E como a regra antiga também não movia lead
     sem mensagem, uma etapa aí só pode ter sido posta por uma pessoa ou pela
     importação. Recalcular jogaria a base importada inteira para "Lead".
   - VENDA REGISTRADA. Tem valor e data lançados; é dinheiro, não palpite.
   - ETAPA MANUAL (Perdido, Recaptação, Transferido por ligação). Mesma regra
     de sempre: quem marcou sabe de algo que a conversa não mostra. */
function reanalisar(orgId, aplicar) {
  const vagas = LINEAR.map(() => "?").join(",");
  const candidatos = db.prepare(`SELECT id,name,stage,etapa_ia_json FROM leads
    WHERE org_id=? AND sale_value IS NULL AND stage IN (${vagas})`).all(orgId, ...LINEAR);

  const conta = (sql, ...args) => db.prepare(sql).get(orgId, ...args).n;
  const fora = {
    venda_registrada: conta("SELECT COUNT(*) n FROM leads WHERE org_id=? AND sale_value IS NOT NULL"),
    etapa_manual: conta(`SELECT COUNT(*) n FROM leads WHERE org_id=? AND stage NOT IN (${vagas})`, ...LINEAR),
    sem_conversa: 0,
    confirmado_na_mao: 0,
  };

  /* Etapa que uma PESSOA confirmou depois da leitura da IA não é recalculada
     aqui — seria o sistema desfazendo o que alguém decidiu.

     O caso é real e apareceu na primeira tela: a IA lê "me manda o RG /
     mandei os dois", o corretor confirma Pasta, e a palavra "documentação"
     nunca foi escrita. Na reanálise seguinte o lead voltava para Atendimento,
     em silêncio. Duas regras brigando no mesmo campo, e quem perde é sempre a
     pessoa que clicou. */
  const confirmadoNaMao = (l) => {
    if (!l.etapa_ia_json) return false;
    try { return JSON.parse(l.etapa_ia_json).etapa === l.stage; } catch { return false; }
  };

  const daConversa = db.prepare("SELECT direction,body,media_url FROM messages WHERE lead_id=? AND apagada_em IS NULL ORDER BY created_at ASC");
  const mudancas = [];
  let comConversa = 0;

  /* ===== POR QUE O FUNIL NÃO ANDA =====

     "O avanço por palavra-chave não está funcionando" pode ser três coisas bem
     diferentes, e o conserto de cada uma é outro:

     - a palavra nunca é dita na conversa (é treino de equipe, não é código);
     - a conversa acontece por ÁUDIO, e áudio não tem texto para procurar
       (aí nenhuma regra de palavra vai funcionar, hoje ou nunca);
     - o gatilho existe mas não casa com o jeito que a equipe escreve
       (aí é código, e dá para consertar aqui).

     Sem separar as três, a gente mexeria no regex torcendo para acertar. Estes
     contadores dizem qual das três é, antes de mexer em qualquer coisa. */
  const diag = { sem_gatilho: 0, so_midia: 0, mensagens: 0, mensagens_sem_texto: 0 };
  const porGatilho = new Map(GATILHOS.map(g => [g.etapa, { etapa: g.etapa, palavra: g.palavra, leads: 0 }]));
  // Rótulo que o próprio CRM grava quando a mensagem é só mídia: não é conversa,
  // é o nome do anexo. Contar isso como texto inflaria o diagnóstico.
  const soRotulo = /^(foto|video|vídeo|audio|áudio|documento|\[.*\])$/i;

  for (const l of candidatos) {
    if (confirmadoNaMao(l)) { fora.confirmado_na_mao++; continue; }
    const msgs = daConversa.all(l.id);
    if (!msgs.length) { fora.sem_conversa++; continue; }
    comConversa++;

    diag.mensagens += msgs.length;
    const semTexto = msgs.filter(m => !String(m.body || "").trim() || soRotulo.test(String(m.body).trim()));
    diag.mensagens_sem_texto += semTexto.length;
    if (semTexto.length === msgs.length) diag.so_midia++;

    const bateram = gatilhosNaConversa(msgs);
    if (!bateram.length) diag.sem_gatilho++;
    for (const g of bateram) porGatilho.get(g.etapa).leads++;

    const novo = inferStage("Lead", msgs);
    if (novo !== l.stage) mudancas.push({ id: l.id, nome: l.name, de: l.stage, para: novo });
  }

  /* APLICAR AQUI NÃO MOVE MAIS NADA: grava a RECOMENDAÇÃO em cada lead.

     Até 26/08/2026 este botão reposicionava centenas de leads de uma vez pela
     palavra-chave. Saiu junto com o avanço automático, e pelo mesmo motivo: o
     gestor não tinha como conferir 300 mudanças antes de aplicar, e depois não
     dava para separar o que era leitura de gente do que era palpite de regra.

     Agora cada lead recebe a sugestão e ela aparece na ficha e no popup do
     funil, para ser confirmada uma a uma por quem conhece o atendimento. */
  if (aplicar && mudancas.length) {
    const agora = Date.now();
    const gravar = db.transaction(() => {
      for (const m of mudancas)
        db.prepare("UPDATE leads SET sugestao_etapa=?, sugestao_de=?, sugestao_em=? WHERE id=? AND org_id=?")
          .run(m.para, m.de, agora, m.id, req.user.org_id);
    });
    gravar();
  }

  // Agrupado por "de → para": é assim que dá para conferir de bate-pronto se o
  // resultado faz sentido antes de aplicar.
  const mapa = new Map();
  for (const m of mudancas) {
    const k = `${m.de} ${m.para}`;
    if (!mapa.has(k)) mapa.set(k, { de: m.de, para: m.para, quantos: 0 });
    mapa.get(k).quantos++;
  }
  const ordem = (s) => LINEAR.indexOf(s);
  return {
    aplicado: !!aplicar,
    // O que "aplicado" quer dizer agora: recomendações gravadas, nada movido.
    so_recomendacao: true,
    com_conversa: comConversa,
    fora,
    mudam: mudancas.length,
    resumo: [...mapa.values()].sort((a, b) => b.quantos - a.quantos || ordem(a.de) - ordem(b.de)),
    exemplos: mudancas.slice(0, 15),
    diagnostico: {
      ...diag,
      // "Nenhuma palavra apareceu" só quer dizer alguma coisa comparado com o
      // total: 40 de 45 é problema de regra; 40 de 900 é ruído.
      com_gatilho: comConversa - diag.sem_gatilho,
      gatilhos: [...porGatilho.values()],
    },
  };
}

/* ===== ARRUMAR A BASE INTEIRA =====

   Duas operações de gestor, as duas com PRÉVIA antes de aplicar. Mexer em
   centenas de leads de uma vez é o tipo de coisa que não se desfaz na mão.

   Só ADM: é decisão sobre a base da imobiliária, e a segunda gasta dinheiro. */
/* ===== MOVER OS LEADS DE UMA PESSOA PARA OUTRO FUNIL =====

   Sem isto, ter vários funis não serve para nada: criar o funil do SDR não
   muda nada se os leads que deveriam estar nele continuam no comercial, e
   mover trezentos leads um a um não é uma opção que se ofereça a alguém.

   `soDono` não: é ADM como as outras operações em massa. Mexe na base inteira
   da imobiliária e não se desfaz na mão. */
/* Ações em lote sobre leads escolhidos na Base de leads (CETRO 22.2). */
r.post("/lote/acao/previa", roles("adm"), (req, res) => {
  const p = previaLote(req.user.org_id, req.body || {});
  if (p.erro) return res.status(400).json({ error: p.erro });
  const { _aplicar, ...resto } = p; res.json(resto);
});
r.post("/lote/acao", roles("adm"), (req, res) => {
  const r2 = aplicarLote(req.user.org_id, req.user.id, req.body || {});
  if (r2.erro) return res.status(r2.status || 400).json({ error: r2.erro });
  res.json(r2);
});

r.get("/lote/mover-funil", roles("adm"), (req, res) => {
  const r1 = previaMoverFunil(req.user.org_id, {
    userId: req.query.user_id, pipelineId: req.query.pipeline_id,
    stageId: req.query.stage_id || null,
    manterEtapa: req.query.manter === "1" });
  if (r1.erro) return res.status(400).json({ error: r1.erro });
  res.json(r1);
});

r.post("/lote/mover-funil", roles("adm"), (req, res) => {
  const r1 = moverParaFunil(req.user.org_id, {
    userId: req.body?.user_id, pipelineId: req.body?.pipeline_id,
    stageId: req.body?.stage_id || null,
    manterEtapa: !!req.body?.manter_etapa, quemMandou: req.user.id });
  if (r1.erro) return res.status(400).json({ error: r1.erro });
  res.json(r1);
});

/* Passar os leads de uma pessoa para outra (02/11/2026, pedido do Fernando).
   Só gestor, como o resto de "Arrumar a base". Detalhes em services/lote.js. */
r.get("/lote/passar", roles("adm"), (req, res) => {
  const r1 = previaPassarLeads(req.user.org_id, { deId: req.query.de, paraId: req.query.para,
    incluirFinalizados: req.query.finalizados === "1" });
  if (r1.erro) return res.status(400).json({ error: r1.erro });
  res.json(r1);
});

r.post("/lote/passar", roles("adm"), (req, res) => {
  const r1 = passarLeads(req.user.org_id, { deId: req.body?.de, paraId: req.body?.para,
    incluirFinalizados: !!req.body?.incluir_finalizados, quemMandou: req.user.id });
  if (r1.erro) return res.status(400).json({ error: r1.erro });
  res.json(r1);
});

/* Unir leads duplicados (03/11/2026) — ver services/unir-leads.js. Em lote só
   o gestor, com a prévia antes; o par da ficha também a atendente. */
r.get("/lote/duplicados", roles("adm"), (req, res) => {
  const dias = Number(req.query.dias) || null;
  res.json(gruposDuplicados(req.user.org_id, { desdeDias: dias && dias > 0 ? dias : null }));
});
r.post("/lote/duplicados/unir", roles("adm"), (req, res) => {
  const grupos = req.body?.grupos;
  if (!Array.isArray(grupos) || !grupos.length) return res.status(400).json({ error: "Escolha os leads para unir." });
  res.json(unirGrupos(req.user.org_id, req.user.id, grupos));
});

r.get("/lote/temperatura", roles("adm"), (req, res) =>
  res.json(previaTemperatura(req.user.org_id, String(req.query.t || "MORNO").toUpperCase())));

r.post("/lote/temperatura", roles("adm"), (req, res) => {
  const t = String(req.body?.temperatura || "").toUpperCase();
  if (!["QUENTE", "MORNO", "FRIO"].includes(t))
    return res.status(400).json({ error: "Temperatura inválida." });
  res.json(limparTemperatura(req.user.org_id, t));
});

// Prévia da leitura de etapa por IA: quantos leads, de quem, e quanto custa.
r.get("/lote/etapa-ia", roles("adm"), (req, res) => res.json(previaEtapaIA(req.user.org_id)));

/* Roda a IA num pedaço da fila. A tela chama de novo enquanto `restam > 0`.

   Em pedaços porque são centenas de conversas: uma requisição só levaria
   minutos e o navegador desistiria no meio, sem ninguém saber o que foi feito. */
r.post("/lote/etapa-ia", roles("adm"), async (req, res) => {
  const limite = Math.min(Math.max(Number(req.body?.limite) || 20, 1), 40);
  const out = await rodarEtapaIA(req.user.org_id, { limite, userId: req.user.id });
  if (out.erro) return res.status(503).json({ error: out.erro });
  res.json(out);
});

/* ===== TEMPERATURA LIDA PELA IA, UM CORRETOR POR VEZ =====

   A lista de quem pode ser analisado, com quantos leads cada um tem na mão. */
r.get("/lote/temperatura-ia", roles("adm"), (req, res) =>
  res.json(corretoresParaTemperatura(req.user.org_id)));

// Prévia de UM corretor: quantos seriam lidos, quantos já foram, e o preço.
r.get("/lote/temperatura-ia/:corretorId", roles("adm"), (req, res) => {
  const out = previaTemperaturaIA(req.user.org_id, req.params.corretorId);
  if (out.erro) return res.status(400).json({ error: out.erro });
  res.json(out);
});

// Roda um pedaço. A tela chama de novo enquanto `restam > 0`.
r.post("/lote/temperatura-ia/:corretorId", roles("adm"), async (req, res) => {
  const limite = Math.min(Math.max(Number(req.body?.limite) || 20, 1), 40);
  const out = await rodarTemperaturaIA(req.user.org_id,
    { corretorId: req.params.corretorId, limite, userId: req.user.id });
  if (out.erro) return res.status(400).json({ error: out.erro });
  res.json(out);
});

/* Religar o robô num lead específico. `POST /leads/:id/robo`

   Só a supervisão: é a mesma decisão de ligar o robô, tomada num atendimento
   só. O corretor não entra porque, se o lead está com ele, o robô não fala de
   qualquer jeito — a trava do dono continua valendo depois de religar. */
/* ===== OBSERVAÇÕES DO LEAD =====

   O quadro de recados do atendimento. Quem pode ABRIR a conversa pode ler e
   escrever: o corretor dono do lead e a supervisão. É de propósito que a
   atendente escreva na ficha de um lead que já é do corretor — o caso que
   motivou o recurso é exatamente esse, ela deixar o aviso antes de repassar.

   Apagar é mais restrito: o autor apaga o que escreveu, e a supervisão apaga
   qualquer um. O corretor não apaga o recado que a atendente deixou para ele. */
r.get("/:id/observacoes", (req, res) => {
  const lead = db.prepare("SELECT * FROM leads WHERE id = ?").get(req.params.id);
  if (!lead) return res.status(404).json({ error: "Lead não encontrado" });
  if (!podeVer(req.user, lead)) return res.status(403).json({ error: "Este lead não está com você" });
  res.json({ observacoes: observacoesDoLead(lead.id) });
});

r.post("/:id/observacoes", (req, res) => {
  const lead = db.prepare("SELECT * FROM leads WHERE id = ?").get(req.params.id);
  if (!lead) return res.status(404).json({ error: "Lead não encontrado" });
  if (!podeVer(req.user, lead)) return res.status(403).json({ error: "Este lead não está com você" });

  const texto = String(req.body?.texto || "").trim();
  if (!texto) return res.status(400).json({ error: "Escreva a observação." });

  db.prepare(`INSERT INTO observacoes (id,org_id,lead_id,texto,autor_id,created_at)
    VALUES (?,?,?,?,?,?)`).run("ob_" + randomUUID(), lead.org_id, lead.id,
      texto.slice(0, 1000), req.user.id, Date.now());
  res.json({ observacoes: observacoesDoLead(lead.id) });
});

/* MARCAR E DESMARCAR TAG NUM LEAD.

   Permissão de OBSERVAÇÃO e não de configuração: quem pode abrir a conversa
   pode marcar. É de propósito que a atendente marque "investidor" num lead que
   já é do corretor, e que o corretor marque sozinho o que ele descobriu na
   ligação — pedir para a gestão marcar seria o mesmo que não ter a tag.

   Criar a tag continua sendo da supervisão (`/tags`): marcar é usar o
   vocabulário da casa, criar é inventar palavra nova nele. */
r.post("/:id/tags/:tagId", (req, res) => {
  const lead = db.prepare("SELECT * FROM leads WHERE id = ?").get(req.params.id);
  if (!lead) return res.status(404).json({ error: "Lead não encontrado" });
  if (!podeVer(req.user, lead)) return res.status(403).json({ error: "Este lead não está com você" });
  const r1 = marcarTag(lead.org_id, lead.id, req.params.tagId, req.user.id);
  // `erro` vira `error`: é o campo que o navegador lê. Sem isto a recusa chega
  // na tela como a frase genérica, e a explicação escrita aqui se perde.
  if (r1.erro) return res.status(400).json({ error: r1.erro });
  res.json(r1);
});

r.delete("/:id/tags/:tagId", (req, res) => {
  const lead = db.prepare("SELECT * FROM leads WHERE id = ?").get(req.params.id);
  if (!lead) return res.status(404).json({ error: "Lead não encontrado" });
  if (!podeVer(req.user, lead)) return res.status(403).json({ error: "Este lead não está com você" });
  res.json(desmarcarTag(lead.org_id, lead.id, req.params.tagId));
});

r.delete("/:id/observacoes/:obsId", (req, res) => {
  const lead = db.prepare("SELECT * FROM leads WHERE id = ?").get(req.params.id);
  if (!lead) return res.status(404).json({ error: "Lead não encontrado" });
  if (!podeVer(req.user, lead)) return res.status(403).json({ error: "Este lead não está com você" });

  const obs = db.prepare("SELECT * FROM observacoes WHERE id = ? AND lead_id = ?").get(req.params.obsId, lead.id);
  if (!obs) return res.status(404).json({ error: "Observação não encontrada" });
  // O recado que a atendente deixou para o corretor não é dele para apagar.
  if (obs.autor_id !== req.user.id && !supervisiona(req.user))
    return res.status(403).json({ error: "Só quem escreveu pode apagar esta observação." });

  db.prepare("DELETE FROM observacoes WHERE id = ?").run(obs.id);
  res.json({ observacoes: observacoesDoLead(lead.id) });
});

/* Ligar/desligar a IA num lead: quem pode abrir a conversa (dono e
   supervisão). Até 05/11/2026 era só da supervisão, e o corretor não tinha
   como tirar a IA de um atendimento dele. */
r.post("/:id/robo", (req, res) => {
  const lead = db.prepare("SELECT * FROM leads WHERE id = ?").get(req.params.id);
  if (!lead) return res.status(404).json({ error: "Lead não encontrado" });
  if (!podeVer(req.user, lead)) return res.status(403).json({ error: "Este lead não está com você" });
  const out = ligarNoLead(req.user.org_id, req.params.id, req.body?.ativo !== false);
  if (out.erro) return res.status(404).json({ error: out.erro });
  res.json(out);
});

/* A gestão cutuca um atendimento parado: o corretor recebe o aviso no celular
   e o pedido fica marcado no lead. `POST /leads/:id/cutucar` */
r.post("/:id/cutucar", roles("adm", "sdr"), async (req, res) => {
  const out = await cutucar({ orgId: req.user.org_id, leadId: req.params.id,
    autor: req.user, recado: req.body && req.body.recado });
  if (!out.ok) return res.status(400).json(out);
  res.json(out);
});

// O corretor dá o "vi". Só quem está com o lead — e a supervisão, para poder
// limpar um pedido feito por engano.
r.post("/:id/cutucar/vi", (req, res) => {
  const lead = db.prepare("SELECT * FROM leads WHERE id = ? AND org_id = ?").get(req.params.id, req.user.org_id);
  if (!lead) return res.status(404).json({ error: "Lead não encontrado" });
  if (!supervisiona(req.user) && lead.assigned_to !== req.user.id)
    return res.status(403).json({ error: "Este lead não está com você" });
  limparCutucada(lead.id);
  res.json({ ok: true });
});

// Conferir antes (GET) e aplicar depois (POST). Mexer na etapa da base inteira
// de uma vez não é coisa para acontecer por engano num clique.
r.get("/reanalise", roles("adm"), (req, res) => res.json(reanalisar(req.user.org_id, false)));
r.post("/reanalise", roles("adm"), (req, res) => res.json(reanalisar(req.user.org_id, true)));

// Gestor e atendente abrem a conversa de qualquer um da PRÓPRIA imobiliária; o
// corretor fica nos leads dele. A regra mora em auth.js para valer igual aqui e
// nas rotas de mensagem — duas cópias da mesma regra é como uma delas fica para
// trás. Antes desta checagem, qualquer usuário logado lia qualquer lead pelo id.
const podeVer = podeVerLead;

/* Possível lead duplicado (02/11/2026) — ver services/duplicados.js. É só um
   aviso na ficha; nada é juntado nem apagado. */
r.get("/:id/duplicados", (req, res) => {
  const lead = db.prepare("SELECT * FROM leads WHERE id = ?").get(req.params.id);
  if (!podeVer(req.user, lead)) return res.status(403).json({ error: "Este lead não está com você" });
  res.json(possiveisDuplicados(req.user, lead));
});
/* Unir este lead com um que o aviso apontou. Só quem supervisiona, e só
   quando os dois são o mesmo celular — por nome ou e-mail a junção é decisão
   grande demais para um toque; aí vale o "abrir este lead" e conferir. */
r.post("/:id/duplicados/:outroId/unir", (req, res) => {
  if (!supervisiona(req.user)) return res.status(403).json({ error: "Só a gestão e a atendente unem leads." });
  const a = db.prepare("SELECT * FROM leads WHERE id = ? AND org_id = ?").get(req.params.id, req.user.org_id);
  const b = db.prepare("SELECT * FROM leads WHERE id = ? AND org_id = ?").get(req.params.outroId, req.user.org_id);
  if (!a || !b) return res.status(404).json({ error: "Lead não encontrado." });
  const ka = chaveDoCelular(a.phone), kb = chaveDoCelular(b.phone);
  if (!ka || ka !== kb) return res.status(409).json({ error: "Os dois não têm o mesmo celular. Confira abrindo o outro lead e, se for a mesma pessoa, corrija o telefone de um deles primeiro." });
  const g = gruposDuplicados(req.user.org_id).grupos.find(x => x.leads.some(l => l.id === a.id) && x.leads.some(l => l.id === b.id));
  const principal = g ? g.principal_id : a.id;
  const r2 = unirGrupo(req.user.org_id, req.user.id, principal, [a.id, b.id].filter(id => id !== principal));
  if (r2.erro) return res.status(r2.status || 400).json({ error: r2.erro });
  res.json(r2);
});
r.post("/:id/duplicados/:outroId/nao-e", (req, res) => {
  const lead = db.prepare("SELECT * FROM leads WHERE id = ?").get(req.params.id);
  if (!podeVer(req.user, lead)) return res.status(403).json({ error: "Este lead não está com você" });
  const r2 = marcarNaoDuplicado(req.user, lead, req.params.outroId);
  if (r2.erro) return res.status(r2.status || 400).json({ error: r2.erro });
  res.json({ ok: true, ...possiveisDuplicados(req.user, lead) });
});

/* As observações, da mais nova para a mais antiga: o recado de agora é o que
   interessa quando o corretor abre a conversa com o cliente esperando. */
function observacoesDoLead(leadId) {
  return db.prepare(`SELECT o.id, o.texto, o.autor_id, o.created_at, u.name AS autor
    FROM observacoes o LEFT JOIN users u ON u.id = o.autor_id
    WHERE o.lead_id = ? ORDER BY o.created_at DESC`).all(leadId);
}

/* A RECOMENDAÇÃO DE ETAPA, e quando ela deixa de valer.

   A palavra-chave não move mais o lead (ver `sugerirEtapa`). Ela recomenda, e
   a recomendação fica esperando alguém confirmar.

   `sugestao_de` é a etapa em que o lead estava quando a leitura foi feita. Se
   ele andou desde então — na mão, pela IA, por venda — a recomendação é velha
   e some. Confirmar uma leitura feita sobre outro estado moveria o lead para
   uma etapa que já foi superada, e ninguém entenderia o retrocesso. */
function sugestaoGuardada(lead) {
  if (!lead.sugestao_etapa || lead.sugestao_de !== lead.stage) return null;
  const g = GATILHOS.find(x => x.etapa === lead.sugestao_etapa);
  return {
    para: lead.sugestao_etapa,
    de: lead.sugestao_de,
    em: lead.sugestao_em || null,
    // A palavra que disparou: sem ela a tela diria "mude para Pasta" sem dizer
    // por quê, e uma recomendação sem motivo não dá para conferir.
    palavra: g ? g.palavra : null,
  };
}

/* A linha do tempo do lead (services/linha-do-tempo.js): só quando alguém
   abre o cartão, não a cada vez que a conversa abre. Vê quem pode ver o lead. */
r.get("/:id/linha-do-tempo", (req, res) => {
  const lead = db.prepare("SELECT * FROM leads WHERE id = ?").get(req.params.id);
  if (!lead) return res.status(404).json({ error: "Lead não encontrado" });
  if (!podeVer(req.user, lead)) return res.status(403).json({ error: "Este lead não está com você" });
  res.json(linhaDoTempo(lead));
});

r.get("/:id", (req, res) => {
  const lead = db.prepare(`${SELECT_LEAD} WHERE l.id = ?`).get(req.params.id);
  if (!lead) return res.status(404).json({ error: "Lead não encontrado" });
  if (!podeVer(req.user, lead)) return res.status(403).json({ error: "Este lead não está com você" });
  /* A mensagem citada vem junto, já resolvida. Montar isso no navegador daria
     na mesma para uma conversa, mas o CRM recarrega a conversa aberta a cada
     dez segundos — é conta repetida à toa em todo aparelho da equipe. */
  const messages = db.prepare(`
    SELECT m.*,
      q.body AS reply_body, q.direction AS reply_direction,
      q.from_name AS reply_from_name, q.media_mime AS reply_media_mime,
      q.wa_id AS reply_wa_id, q.apagada_em AS reply_apagada,
      (SELECT name FROM users WHERE id = m.apagada_por) AS apagada_por_nome
    FROM messages m
    LEFT JOIN messages q ON q.id = m.reply_to
    WHERE m.lead_id = ? ORDER BY m.created_at ASC`).all(lead.id)
    /* Mensagem apagada: só a supervisão continua vendo o que era (o registro
       do atendimento); para o resto, como no WhatsApp, só "foi apagada". */
    .map(m => {
      if (m.reply_apagada) m.reply_body = "";
      if (!m.apagada_em || supervisiona(req.user)) return m;
      return { ...m, body: "", body_original: null, media_url: null, media_name: null, media_mime: null, leitura: null, leitura_erro: null };
    });

  /* As ligações entram na MESMA linha do tempo da conversa.

     Ligação não é mensagem e não vai para a tabela de mensagens — mas para
     quem lê o atendimento é o mesmo fio: "mandei foto, liguei, não atendeu,
     mandei mensagem". Separadas em outro lugar, ninguém cruzaria as duas
     coisas de cabeça. A junção é só na leitura. */
  const ligacoes = db.prepare(`
    SELECT g.id, g.created_at, g.resultado, g.obs, u.name AS quem
    FROM ligacoes g LEFT JOIN users u ON u.id = g.user_id
    WHERE g.lead_id = ? ORDER BY g.created_at ASC`).all(lead.id)
    .map(g => ({ ...g, tipo: "ligacao", direction: "sys", body: "" }));

  const linhaDoTempo = [...messages, ...ligacoes].sort((a, b) => a.created_at - b.created_at);
  const etapas = historicoDoLead(lead.id);
  res.json({ ...parse(lead), messages: linhaDoTempo, resumo: resumoGuardado(lead, messages.length),
    etapa_ia: etapaIaGuardada(lead, messages.length),
    // A etapa que a CONVERSA sugere, e que ninguém aplicou ainda.
    sugestao_etapa: sugestaoGuardada(lead),
    // Nome diferente do resumo que a LISTA manda (`tarefas`): um é a lista
    // inteira, o outro é "quantas em aberto e qual a próxima". Mesmo nome para
    // formatos diferentes é armadilha para quem vier depois.
    lista_tarefas: listarTarefas(lead.id),
    historico_etapas: etapas,
    // Desde quando está na etapa atual — a última entrada que aponta para ela.
    etapa_desde: lead.stage_entered_at
      || [...etapas].reverse().find(e => e.para === lead.stage)?.created_at || null,
    /* ONDE ESTE LEAD ESTA, NO VOCABULARIO DA EMPRESA.

       A ficha mostrava só o nome da etapa. Com funil configurável isso deixou
       de bastar: a mesma tela atende uma imobiliária com cinco funis, e "está
       em Visita" não diz em qual deles. Vai junto o SLA — o cronômetro que
       responde "este atendimento está abandonado?" sem ninguém ter que
       procurar. */
    pipeline: lead.pipeline_id ? pipelinePorId(lead.org_id, lead.pipeline_id) : null,
    etapa: lead.stage_id ? etapaPorId(lead.org_id, lead.stage_id) : null,
    sla: lead.stage_id ? slaDoLead(etapaPorId(lead.org_id, lead.stage_id), lead, Date.now(), temTarefaFutura(lead.id)) : null,
    // Por onde passou: funil e dono. Outra pergunta que o histórico de etapas
    // não responde.
    transferencias: transferenciasDoLead(lead.id),
    /* A IA neste lead. Quem pode abrir a conversa liga e desliga (05/11/2026,
       pedido do Ali: o corretor também precisa desligar a IA no lead dele). */
    robo: estadoNoLead(lead.org_id, lead.id),
    // Junto com o lead: a faixa de observações precisa aparecer no mesmo
    // instante em que a conversa abre, e não uma requisição depois.
    observacoes: observacoesDoLead(lead.id),
    tags: tagsDoLead(lead.id),
    /* O imóvel de interesse (a aba Imóveis da ficha completa, CETRO 09.2):
       só o que é público do catálogo — título, código e valor. */
    produto: (() => { try { const p = lead.produto_id ? db.prepare(
      "SELECT id, titulo, valor, finalidade, status FROM produtos WHERE id = ? AND org_id = ?").get(lead.produto_id, lead.org_id) : null;
      return p || null; } catch { return null; } })(),
    /* POR QUAL NÚMERO ESTA CONVERSA SAI, e se quem está olhando pode mudar.

       Vai junto do lead, não numa requisição depois, pelo mesmo motivo da
       marca da imobiliária: a barra acima do campo diria "WhatsApp da
       imobiliária" por um instante e trocaria para "seu número" em seguida —
       e quem lesse rápido mandaria a mensagem achando que ela sai por outra
       linha. Aqui isso não é estética: é a diferença entre o cliente receber
       de um número que conhece ou de um desconhecido. */
    canal: canalDaConversa(req.user, lead) });
});

/* A linha desta conversa, do ponto de vista de quem está olhando.

   `pode_trocar` é a resposta a uma pergunta só: este botão faria alguma coisa?
   Ele exige TRÊS coisas ao mesmo tempo — a pessoa tem linha ligada, o lead é
   dela, e a linha da casa está conectada (senão a volta não teria caminho). Um
   botão que aparece e recusa é pior que botão nenhum. */
function canalDaConversa(user, lead) {
  const atual = lead.canal_id ? canalPorId(lead.canal_id) : null;
  const meu = canalDoUsuario(lead.org_id, user.id);
  const meuLigado = !!(meu && meu.ativo && meu.token);
  return {
    atual: atual && atual.ativo ? { id: atual.id, tipo: atual.tipo, nome: atual.nome, wa_number: atual.wa_number,
      minha: atual.user_id === user.id } : null,
    // Nulo em `atual` é a linha da casa. A tela escreve o nome, não o nulo.
    onde: atual && atual.ativo ? "corretor" : "imobiliaria",
    /* O número da CASA, para a faixa "Sai pelo WhatsApp da imobiliária ·
       final 2066" (CETRO 07.4). Só o número — nada da credencial. */
    casa_numero: (() => { try { return canalDaCasa(lead.org_id)?.wa_number || null; } catch { return null; } })(),
    tenho_linha: meuLigado,
    minha_linha_id: meuLigado ? meu.id : null,
    pode_trocar: meuLigado && lead.assigned_to === user.id && !ehEmpreendimento(lead.org_id),
    /* A gestão traz a conversa de volta para o número da IMOBILIÁRIA (30/10/2026,
       pedido do Fernando) — o número é da casa. Mandar para o WhatsApp pessoal
       de alguém continua sendo só do dono do lead. */
    pode_voltar_casa: !!(atual && atual.ativo) && supervisiona(user) && lead.assigned_to !== user.id,
  };
}

/* O ATALHO: passar esta conversa para o meu WhatsApp, e voltar.

   É o pedido do Ali em uma rota. Trocar a linha NÃO manda mensagem nenhuma
   sozinha — só diz por onde a PRÓXIMA vai sair. Mandar um texto automático de
   apresentação seria o CRM falando com o cliente no lugar do corretor, com
   palavras que ele não escolheu, a partir de um número que o cliente ainda não
   conhece: a pior primeira impressão possível.

   O que a tela faz por ele é sugerir o texto no campo. Escrever é dele.

   SÓ O DONO DO LEAD TROCA. O gestor supervisiona a conversa, mas mandar o
   atendimento de alguém para o WhatsApp pessoal de outra pessoa é uma decisão
   que não é dele — o número é do corretor. */
r.post("/:id/canal", (req, res) => {
  const lead = db.prepare("SELECT * FROM leads WHERE id = ?").get(req.params.id);
  if (!lead) return res.status(404).json({ error: "Lead não encontrado" });
  if (!podeVer(req.user, lead)) return res.status(403).json({ error: "Este lead não está com você" });
  const para = String(req.body?.para || "").trim();   // 'minha' | 'imobiliaria'
  const gestaoVoltando = para === "imobiliaria" && supervisiona(req.user);
  if (lead.assigned_to !== req.user.id && !gestaoVoltando)
    return res.status(403).json({ error: "Só quem está com o lead pode mudar o número da conversa." });
  if (para === "imobiliaria") {
    db.prepare("UPDATE leads SET canal_id = NULL WHERE id = ?").run(lead.id);
    return res.json({ ok: true, canal: canalDaConversa(req.user, { ...lead, canal_id: null }) });
  }
  if (para !== "minha") return res.status(400).json({ error: "Escolha 'minha' ou 'imobiliaria'." });
  if (ehEmpreendimento(lead.org_id)) return res.status(403).json({ error: SO_NUMERO_DA_CASA });

  const meu = canalDoUsuario(lead.org_id, req.user.id);
  if (!meu || !meu.ativo || !meu.token)
    return res.status(409).json({ error: "Você ainda não ligou o seu WhatsApp. Vá em Minha conta → Meu WhatsApp." });

  db.prepare("UPDATE leads SET canal_id = ? WHERE id = ?").run(meu.id, lead.id);
  res.json({
    ok: true,
    canal: canalDaConversa(req.user, { ...lead, canal_id: meu.id }),
    /* A sugestão de texto vai daqui, e não do navegador, por um motivo prático:
       ela usa o nome da imobiliária, que o servidor tem e a tela nem sempre. E
       é SUGESTÃO — vai para o campo, não para o cliente. */
    sugestao: sugestaoDeTroca(lead, req.user),
  });
});

function sugestaoDeTroca(lead, user) {
  const nome = (user.name || "").split(" ")[0];
  const org = db.prepare("SELECT name FROM orgs WHERE id = ?").get(lead.org_id) || {};
  const primeiro = (lead.name || "").split(" ")[0];
  /* SEM ARTIGO ANTES DO NOME. "Aqui é o Marina" saía errado, e o certo não é
     trocar por "a": o sistema não sabe o gênero de ninguém e não vai deduzir
     pelo nome. Em português do Brasil "aqui é Marina" é natural e não erra com
     pessoa nenhuma. */
  return `Oi${primeiro && !/^contato do/i.test(lead.name || "") ? ", " + primeiro : ""}! Aqui é ${nome}`
    + `${org.name ? `, da ${org.name}` : ""}. Salva esse número, que a partir de agora eu falo com você por aqui. 😊`;
}

/* O resumo que já está no banco, com a informação que muda tudo: quantas
   mensagens entraram DEPOIS dele. Resumo de ontem mostrado como se fosse de
   agora é pior do que resumo nenhum — o corretor age com base em algo que já
   mudou. */
function resumoGuardado(lead, quantasMensagens) {
  if (!lead.resumo_json) return { disponivel: iaConfigurada(), gerado: null };
  let dados = null;
  try { dados = JSON.parse(lead.resumo_json); } catch { return { disponivel: iaConfigurada(), gerado: null }; }
  return {
    disponivel: iaConfigurada(),
    gerado: { ...dados, em: lead.resumo_em || null },
    novas: Math.max(0, quantasMensagens - (lead.resumo_msgs || 0)),
  };
}

/* Resumir a conversa (IA).

   Só quem já pode abrir a conversa pode pedir o resumo — é o mesmo conteúdo,
   lido de outro jeito. O texto sai do servidor e vai para o provedor de IA:
   por isso a chamada é sob demanda, num clique consciente, e nunca automática
   em toda conversa aberta. */
r.post("/:id/resumo", async (req, res) => {
  const lead = db.prepare("SELECT * FROM leads WHERE id = ?").get(req.params.id);
  if (!podeVer(req.user, lead)) return res.status(403).json({ error: "Este lead não está com você" });
  if (!iaConfigurada()) return res.status(503).json({ error: "O resumo automático não está ligado nesta instalação." });

  const msgs = db.prepare(`SELECT direction, ${corpoParaIA()} AS body FROM messages WHERE lead_id = ? AND apagada_em IS NULL ORDER BY created_at ASC`).all(lead.id);
  const r2 = await resumirConversa({
    nome: lead.name,
    mensagens: msgs.map(m => ({ de: m.direction === "in" ? "cliente" : "imobiliaria", texto: m.body })),
  });
  if (!r2.ok) return res.status(422).json({ error: r2.erro });

  db.prepare("UPDATE leads SET resumo_json = ?, resumo_em = ?, resumo_msgs = ? WHERE id = ?")
    .run(JSON.stringify(r2.resumo), Date.now(), msgs.length, lead.id);
  /* Fica registrado quem clicou: é dinheiro saindo, e a gestão precisa poder
     responder "quanto já usamos e quem usou" sem caçar linha de log. */
  registrarUsoIA({ orgId: lead.org_id, userId: req.user.id, leadId: lead.id, recurso: "resumo", uso: r2.uso });
  if (r2.uso) console.log(`[ia] resumo de ${lead.name}: ${r2.uso.entrada} tokens de entrada, ${r2.uso.saida} de saída`);
  res.json({ ok: true, resumo: { ...r2.resumo, em: Date.now() }, novas: 0 });
});

/* A próxima mensagem, escrita pela IA como RASCUNHO para quem atende
   (31/10/2026). Nada é enviado nem gravado na conversa: o texto volta para o
   campo, e quem manda é a pessoa. Só quem pode abrir a conversa pede — é o
   mesmo conteúdo. Freio de 30 por hora por pessoa: cada clique é uma chamada
   paga, e um dedo nervoso não pode virar fatura. */
const pedidosDeSugestao = new Map();
r.post("/:id/proxima-mensagem", async (req, res) => {
  const lead = db.prepare("SELECT * FROM leads WHERE id = ?").get(req.params.id);
  if (!podeVer(req.user, lead)) return res.status(403).json({ error: "Este lead não está com você" });
  if (!iaConfigurada()) return res.status(503).json({ error: "A IA não está ligada nesta instalação." });
  const agora = Date.now();
  const meus = (pedidosDeSugestao.get(req.user.id) || []).filter(t => agora - t < 3600000);
  if (meus.length >= 30) return res.status(429).json({ error: "São até 30 sugestões por hora. Tente de novo daqui a pouco." });
  meus.push(agora); pedidosDeSugestao.set(req.user.id, meus);

  const msgs = db.prepare(`SELECT direction, ${corpoParaIA()} AS body FROM messages WHERE lead_id = ? AND apagada_em IS NULL ORDER BY created_at ASC`).all(lead.id);
  const org = db.prepare("SELECT name FROM orgs WHERE id = ?").get(lead.org_id) || {};
  const ensino = db.prepare("SELECT texto FROM robo_ensino WHERE org_id = ? AND ativo = 1 ORDER BY ordem, created_at").all(lead.org_id).map(x => x.texto);
  const r2 = await proximaMensagem({
    nome: lead.name, quem: req.user.name, imobiliaria: org.name, orientacoes: ensino,
    pedido: String(req.body?.pedido || "").slice(0, 300),
    // As fichas de produto, como no Autoatendimento (ia-produtos.js).
    produtos: textoDasFichas(lead.org_id, lead, msgs.filter(m => m.direction === "in").map(m => m.body || "").join(" ")),
    mensagens: msgs.map(m => ({ de: m.direction === "in" ? "cliente" : "imobiliaria", texto: m.body })),
  });
  if (!r2.ok) return res.status(422).json({ error: r2.erro });
  registrarUsoIA({ orgId: lead.org_id, userId: req.user.id, leadId: lead.id, recurso: "proxima_mensagem", uso: r2.uso });
  res.json({ ok: true, mensagem: r2.mensagem, porque: r2.porque });
});

/* ===== A IA LÊ A CONVERSA E DIZ EM QUE ETAPA O LEAD ESTÁ =====

   A palavra-chave só acerta quando a palavra é dita. "Me manda seus
   comprovantes" é Pasta e nenhum gatilho pega; "já fui lá ver ontem" é Visita
   e nenhum gatilho pega. Quem lê a conversa inteira entende.

   O QUE ESTA ROTA NÃO FAZ: gravar a etapa. Ela devolve a sugestão com o motivo
   e o trecho que a sustenta, e para por aí. Quem muda o funil é o corretor,
   no botão, pela rota manual de sempre — a mesma que registra que foi ele.

   Não é preciosismo: a etapa alimenta o relatório que vira cobrança em
   reunião. Se o número mudar sozinho, o corretor descobre na reunião que o
   sistema disse uma coisa que ele não fez, e aí ninguém confia em nada. */
r.post("/:id/etapa-ia", async (req, res) => {
  const lead = db.prepare("SELECT * FROM leads WHERE id = ?").get(req.params.id);
  if (!podeVer(req.user, lead)) return res.status(403).json({ error: "Este lead não está com você" });
  if (!iaConfigurada()) return res.status(503).json({ error: "A leitura de etapa por IA não está ligada nesta instalação." });

  const msgs = db.prepare(`SELECT direction, ${corpoParaIA()} AS body FROM messages WHERE lead_id = ? AND apagada_em IS NULL ORDER BY created_at ASC`).all(lead.id);
  const r2 = await etapaDaConversa({
    nome: lead.name,
    mensagens: msgs.map(m => ({ de: m.direction === "in" ? "cliente" : "imobiliaria", texto: m.body })),
  });
  if (!r2.ok) return res.status(422).json({ error: r2.erro });

  db.prepare("UPDATE leads SET etapa_ia_json = ?, etapa_ia_em = ?, etapa_ia_msgs = ? WHERE id = ?")
    .run(JSON.stringify(r2.sugestao), Date.now(), msgs.length, lead.id);
  registrarUsoIA({ orgId: lead.org_id, userId: req.user.id, leadId: lead.id, recurso: "etapa", uso: r2.uso });
  if (r2.uso) console.log(`[ia] etapa de ${lead.name}: ${r2.sugestao.etapa} (${r2.sugestao.confianca}) — ${r2.uso.entrada} tokens de entrada, ${r2.uso.saida} de saída`);
  res.json({ ok: true, sugestao: { ...r2.sugestao, em: Date.now() }, atual: lead.stage, novas: 0 });
});

/* A sugestão guardada, com a informação que decide se ela ainda vale: quantas
   mensagens entraram depois dela, e se o lead já se mexeu desde então. */
function etapaIaGuardada(lead, quantasMensagens) {
  if (!lead.etapa_ia_json) return { disponivel: iaConfigurada(), sugestao: null };
  let dados = null;
  try { dados = JSON.parse(lead.etapa_ia_json); } catch { return { disponivel: iaConfigurada(), sugestao: null }; }
  return {
    disponivel: iaConfigurada(),
    sugestao: { ...dados, em: lead.etapa_ia_em || null },
    novas: Math.max(0, quantasMensagens - (lead.etapa_ia_msgs || 0)),
    // Sugestão que aponta para onde o lead já está não é sugestão: a tela some
    // com ela em vez de pedir para confirmar o que já está feito.
    igual_a_atual: dados.etapa === lead.stage,
  };
}

// Marca a conversa como lida até agora. A ADM supervisionando NÃO marca:
// senão ela apagaria o aviso de "cliente aguardando" do corretor.
r.post("/:id/read", (req, res) => {
  const lead = db.prepare("SELECT * FROM leads WHERE id = ?").get(req.params.id);
  if (!podeVer(req.user, lead)) return res.status(403).json({ error: "Sem acesso a este lead" });
  /* Lead SEM DONO (a fila) é da caixa de quem supervisiona: não há aviso de
     corretor nenhum a preservar, e sem isto o lead da fila que a atendente
     abriu e respondeu continuava como "novo" na caixa dela (08/10/2026). */
  if (supervisiona(req.user) && lead.assigned_to && lead.assigned_to !== req.user.id)
    return res.json({ ok: true, ignorado: "supervisão não marca como lida" });
  db.prepare("UPDATE leads SET last_read_at = ? WHERE id = ?").run(Date.now(), lead.id);
  res.json({ ok: true });
});

/* "NÃO PRECISA RESPONDER" (18/11/2026, pedido do Fernando; services/encerra.js).
   Para o fechamento que a lista automática não reconhece ("perfeito, vou ver
   com meu marido e te falo"): as mensagens do cliente desde a última resposta
   de gente deixam de pedir resposta. Não finaliza o atendimento. Fica gravado
   quem tocou (`encerra_por`) — a gestão confere se o botão esconde lead.
   Quem pode: quem pode abrir a conversa. Responder ou o cliente escrever de
   novo volta tudo ao normal (gatilho trg_msg_encerra). */
r.post("/:id/sem-resposta", (req, res) => {
  const lead = db.prepare("SELECT * FROM leads WHERE id = ?").get(req.params.id);
  if (!podeVer(req.user, lead)) return res.status(403).json({ error: "Sem acesso a este lead" });
  const ultimaResp = db.prepare(`SELECT MAX(created_at) t FROM messages WHERE lead_id = ? AND direction = 'out' AND ${semDisparo()}`).get(lead.id)?.t || 0;
  const agora = Date.now();
  const r1 = db.prepare(`UPDATE messages SET encerra = 2, encerra_por = ?, encerra_em = ?
    WHERE lead_id = ? AND direction = 'in' AND created_at > ? AND encerra IS NULL`).run(req.user.id, agora, lead.id, ultimaResp);
  if (!r1.changes && !db.prepare(`SELECT 1 FROM messages WHERE lead_id = ? AND direction = 'in' AND created_at > ?`).get(lead.id, ultimaResp))
    return res.status(409).json({ error: "Não há mensagem do cliente esperando resposta nesta conversa." });
  db.prepare("UPDATE leads SET conversa_encerrada_em = ? WHERE id = ?").run(agora, lead.id);
  res.json({ ok: true, conversa_encerrada_em: agora });
});

// Marca como NÃO lida: abrir a conversa marca como lida sozinho, então sem isto
// o botão de leitura seria um clique sem efeito. Serve para o atendente deixar
// o aviso vermelho de propósito e voltar depois. Recua a leitura para logo antes
// da última mensagem do cliente — volta a pendência, sem inventar mensagem nova.
r.post("/:id/nao-lida", (req, res) => {
  const lead = db.prepare("SELECT * FROM leads WHERE id = ?").get(req.params.id);
  if (!podeVer(req.user, lead)) return res.status(403).json({ error: "Sem acesso a este lead" });
  const ultima = db.prepare(
    "SELECT created_at FROM messages WHERE lead_id = ? AND direction = 'in' ORDER BY created_at DESC LIMIT 1"
  ).get(lead.id);
  if (!ultima) return res.json({ ok: true, ignorado: "o cliente ainda não mandou mensagem" });
  db.prepare("UPDATE leads SET last_read_at = ? WHERE id = ?").run(ultima.created_at - 1, lead.id);
  res.json({ ok: true });
});

// Finaliza o atendimento: a conversa sai da caixa de entrada e para de cobrar
// resposta. A etapa do funil NÃO muda — encerra o atendimento, não o negócio.
// Se o lead voltar a mandar mensagem, o webhook reabre sozinho (ver messages).
r.post("/:id/finalizar", (req, res) => {
  const lead = db.prepare("SELECT * FROM leads WHERE id = ?").get(req.params.id);
  if (!podeVer(req.user, lead)) return res.status(403).json({ error: "Este lead não está com você" });
  db.prepare("UPDATE leads SET closed_at = ?, last_read_at = ? WHERE id = ?").run(Date.now(), Date.now(), lead.id);
  res.json({ ok: true, finalizado: true });
});

r.post("/:id/reabrir", (req, res) => {
  const lead = db.prepare("SELECT * FROM leads WHERE id = ?").get(req.params.id);
  if (!podeVer(req.user, lead)) return res.status(403).json({ error: "Este lead não está com você" });
  db.prepare("UPDATE leads SET closed_at = NULL WHERE id = ?").run(lead.id);
  res.json({ ok: true, finalizado: false });
});

// Registro de tentativa de ligação. O botão "Ligar" abre o discador do
// aparelho e o navegador não fica sabendo se atenderam — então guardamos a
// TENTATIVA. Serve ao score: mostra quem está correndo atrás do lead.
r.post("/:id/ligacao", (req, res) => {
  const lead = db.prepare("SELECT * FROM leads WHERE id = ?").get(req.params.id);
  if (!podeVer(req.user, lead)) return res.status(403).json({ error: "Este lead não está com você" });
  // Modo empreendimento: tudo pelo número da casa; ligar sairia do celular pessoal.
  if (ehEmpreendimento(lead.org_id)) return res.status(403).json({ error: SO_NUMERO_DA_CASA });
  const id = "lig_" + randomUUID();
  db.prepare("INSERT INTO ligacoes (id,lead_id,user_id,created_at) VALUES (?,?,?,?)")
    .run(id, lead.id, req.user.id, Date.now());
  aoFalarComOCliente(lead.id, req.user.id);   // a etapa "ao pegar, mover para" (07/11/2026)
  acaoDaCadencia(lead.id, "ligacao", { userId: req.user.id, evidencia: "ligação registrada no Ligar" });
  // Devolve o id: é com ele que a tela grava, logo depois, o que aconteceu.
  res.json({ ok: true, ligacao_id: id });
});

/* O que aconteceu na ligação, respondido no popup depois da chamada.

   Sem isto o relatório contava toques no botão. "Fez 20 ligações" e "falou com
   3 pessoas" são coisas muito diferentes na hora de cobrar, e só a segunda diz
   alguma coisa sobre o atendimento.

   Fica separado do registro da tentativa de propósito: a chamada é registrada
   na hora do clique (senão o corretor sai para o discador e nunca volta), e o
   resultado entra quando ele volta. Se não voltar, a tentativa continua lá,
   como era antes. */
const RESULTADOS = {
  falou: "Falei com o cliente",
  nao_atendeu: "Não atendeu",
  caixa_postal: "Caiu na caixa postal",
  numero_errado: "Número errado ou não existe",
};

r.patch("/:id/ligacao/:ligId", (req, res) => {
  const { resultado, obs } = req.body || {};
  if (!RESULTADOS[resultado]) return res.status(400).json({ error: "Resultado inválido." });

  const lead = db.prepare("SELECT * FROM leads WHERE id = ?").get(req.params.id);
  if (!podeVer(req.user, lead)) return res.status(403).json({ error: "Este lead não está com você" });

  const lig = db.prepare("SELECT * FROM ligacoes WHERE id = ? AND lead_id = ?").get(req.params.ligId, lead.id);
  if (!lig) return res.status(404).json({ error: "Ligação não encontrada." });
  // Quem ligou é quem diz o que aconteceu — a gestão não adivinha por ele.
  if (lig.user_id !== req.user.id) return res.status(403).json({ error: "Essa ligação foi de outra pessoa." });

  db.prepare("UPDATE ligacoes SET resultado=?, obs=?, respondido_em=? WHERE id=?")
    .run(resultado, String(obs || "").trim().slice(0, 300) || null, Date.now(), lig.id);
  // Ligação atendida é conversa efetiva (CETRO 10); tentativa sem resposta não é.
  if (resultado === "falou") acaoDaCadencia(lead.id, "conversa", { userId: req.user.id, evidencia: "ligação atendida" });
  res.json({ ok: true, rotulo: RESULTADOS[resultado] });
});

/* ── Simulação de financiamento ─────────────────────────────────────────────
   A simulação acontece no site da Caixa; aqui a gente registra o resultado,
   guarda no histórico do lead e manda o resumo para o cliente.

   Fica no lead, e não no catálogo de imóveis, porque simulação é de PESSOA:
   os números dependem da renda e do subsídio de quem vai comprar. */

r.get("/:id/simulacoes", (req, res) => {
  const lead = db.prepare("SELECT * FROM leads WHERE id = ?").get(req.params.id);
  if (!podeVer(req.user, lead)) return res.status(403).json({ error: "Este lead não está com você" });
  res.json({
    ia: iaConfigurada(),
    simulacoes: db.prepare("SELECT * FROM simulacoes WHERE lead_id = ? ORDER BY created_at DESC").all(lead.id),
  });
});

/* Lê o print e devolve um RASCUNHO. Não grava nada de propósito: o corretor
   confere na tela antes. Número de financiamento errado indo para o cliente é
   estrago que não se desfaz com pedido de desculpas. */
r.post("/:id/simulacao/ler", async (req, res) => {
  const lead = db.prepare("SELECT * FROM leads WHERE id = ?").get(req.params.id);
  if (!podeVer(req.user, lead)) return res.status(403).json({ error: "Este lead não está com você" });
  const { base64, mime } = req.body || {};
  const r1 = await lerPrintSimulacao({ base64, mime });
  if (!r1.ok) return res.status(422).json({ error: r1.erro });
  registrarUsoIA({ orgId: lead.org_id, userId: req.user.id, leadId: lead.id, recurso: "print_simulacao", uso: r1.uso });
  res.json({ rascunho: r1.dados });
});

const numero = (v) => { const n = Number(v); return isFinite(n) && n >= 0 ? n : null; };

/* A conta sem gravar: a tela pede enquanto a pessoa digita, para mostrar o
   mesmo número que vai ser gravado. */
r.post("/:id/simulacao/calcular", (req, res) => {
  const lead = db.prepare("SELECT * FROM leads WHERE id = ?").get(req.params.id);
  if (!podeVer(req.user, lead)) return res.status(403).json({ error: "Este lead não está com você" });
  const b = req.body || {};
  const r2 = b.tipo === "lancamento" ? simularLancamento(b.premissas || {}) : simularPronto(b.premissas || {});
  if (r2.erro) return res.status(400).json({ error: r2.erro });
  res.json(r2);
});
r.post("/:id/simulacao", async (req, res) => {
  const lead = db.prepare("SELECT * FROM leads WHERE id = ?").get(req.params.id);
  if (!podeVer(req.user, lead)) return res.status(403).json({ error: "Este lead não está com você" });
  const b = req.body || {};
  /* SIMULAÇÃO CALCULADA (CETRO 13): o servidor refaz a conta e grava
     premissas + resultado; o que a tela mostrou não é confiado. */
  if (b.tipo === "pronto" || b.tipo === "lancamento") {
    const premissas = b.premissas || {};
    const r2 = b.tipo === "pronto" ? simularPronto(premissas) : simularLancamento(premissas);
    if (r2.erro) return res.status(400).json({ error: r2.erro });
    let produtoId = null, unidadeId = null;
    if (b.produto_id) {
      const p = db.prepare("SELECT id FROM produtos WHERE id = ? AND org_id = ?").get(String(b.produto_id), req.user.org_id);
      if (!p) return res.status(404).json({ error: "Imóvel não encontrado." });
      produtoId = p.id;
      if (b.unidade_id) {
        const u = db.prepare("SELECT id FROM produto_unidades WHERE id = ? AND produto_id = ?").get(String(b.unidade_id), p.id);
        if (!u) return res.status(404).json({ error: "Unidade não encontrada neste imóvel." });
        unidadeId = u.id;
      }
    }
    const moeda = premissas.moeda === "USD" ? "USD" : "BRL";
    const id = "sim_" + randomUUID();
    db.prepare(`INSERT INTO simulacoes (id,lead_id,org_id,user_id,valor_imovel,entrada,subsidio,financiado,prazo_meses,parcela,juros_aa,renda,
      modalidade,observacoes,origem,tipo,sistema,moeda,produto_id,unidade_id,premissas_json,resultado_json,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, lead.id, req.user.org_id, req.user.id,
      r2.preco, r2.tipo === "pronto" ? r2.entrada : null, r2.tipo === "pronto" ? r2.subsidio : null,
      r2.tipo === "pronto" ? r2.financiado : r2.saldo_financiar, r2.prazo_meses || null,
      r2.tipo === "pronto" ? r2.parcela_inicial : null, r2.juros_aa ?? null, r2.renda ?? null,
      null, (b.observacoes || "").trim().slice(0, 400) || null, "calculada", r2.tipo, r2.sistema || null, moeda,
      produtoId, unidadeId, JSON.stringify(premissas).slice(0, 8000), JSON.stringify(r2), Date.now());
    return res.json({ ok: true, simulacao: db.prepare("SELECT * FROM simulacoes WHERE id = ?").get(id), resultado: r2 });
  }
  if (numero(b.parcela) == null && numero(b.valor_imovel) == null)
    return res.status(400).json({ error: "Informe ao menos o valor do imóvel ou a parcela." });

  // O print fica guardado junto: dá para conferir de onde veio o número meses depois.
  let printUrl = null;
  if (b.print_base64 && b.print_mime) {
    try {
      const buffer = Buffer.from(String(b.print_base64).replace(/^data:[^;]+;base64,/, ""), "base64");
      if (buffer.length) ({ url: printUrl } = await salvar({ buffer, mime: b.print_mime, prefixo: "simulacoes" }));
    } catch (e) { console.warn("[simulacao] print não foi guardado:", e.message); }
  }

  const id = "sim_" + randomUUID();
  db.prepare(`INSERT INTO simulacoes
    (id,lead_id,org_id,user_id,valor_imovel,entrada,subsidio,financiado,prazo_meses,parcela,juros_aa,renda,
     modalidade,observacoes,print_url,origem,created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    id, lead.id, req.user.org_id, req.user.id,
    numero(b.valor_imovel), numero(b.entrada), numero(b.subsidio), numero(b.financiado),
    numero(b.prazo_meses), numero(b.parcela), numero(b.juros_aa), numero(b.renda),
    (b.modalidade || "").trim().slice(0, 60) || null, (b.observacoes || "").trim().slice(0, 400) || null,
    printUrl, b.origem === "print" ? "print" : "manual", Date.now());

  /* A simulação preenche a qualificação do lead. Renda e entrada estavam
     vazias na ficha e o corretor teria que digitar duas vezes a mesma coisa.
     Só preenche o que está em branco: informação conferida por pessoa não
     pode ser sobrescrita por leitura de imagem. */
  const qual = JSON.parse(lead.qual_json || "{}");
  const moeda = (v) => v == null ? null : v.toLocaleString("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 0 });
  if (!qual.renda && numero(b.renda) != null) qual.renda = moeda(numero(b.renda));
  if (!qual.entrada && numero(b.entrada) != null) qual.entrada = moeda(numero(b.entrada));
  db.prepare("UPDATE leads SET qual_json = ? WHERE id = ?").run(JSON.stringify(qual), lead.id);

  res.json({ ok: true, simulacao: db.prepare("SELECT * FROM simulacoes WHERE id = ?").get(id) });
});

// Monta o resumo do jeito que o cliente lê — sem jargão e sem prometer nada
// que a análise de crédito ainda pode mudar.
export function textoDaSimulacao(s, nomeImovel) {
  const moeda = (v) => Number(v).toLocaleString("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 0 });
  const l = ["*Simulação de financiamento*"];
  if (nomeImovel) l.push(`🏠 ${nomeImovel}`);
  if (s.valor_imovel) l.push(`Valor do imóvel: ${moeda(s.valor_imovel)}`);
  if (s.entrada) l.push(`Entrada: ${moeda(s.entrada)}`);
  if (s.subsidio) l.push(`Subsídio: ${moeda(s.subsidio)}`);
  if (s.financiado) l.push(`Financiado: ${moeda(s.financiado)}`);
  if (s.prazo_meses) l.push(`Prazo: ${s.prazo_meses} meses`);
  if (s.parcela) l.push(`*Primeira parcela: ${moeda(s.parcela)}*`);
  if (s.juros_aa) l.push(`Juros: ${String(s.juros_aa).replace(".", ",")}% ao ano`);
  if (s.modalidade) l.push(`Programa: ${s.modalidade}`);
  if (s.observacoes) l.push("", s.observacoes);
  l.push("", "_Simulação feita no site oficial da Caixa. Os valores podem mudar conforme a análise de crédito._");
  return l.join("\n");
}

r.post("/:id/simulacao/:simId/enviar", async (req, res) => {
  const lead = db.prepare("SELECT * FROM leads WHERE id = ?").get(req.params.id);
  if (!podeVer(req.user, lead)) return res.status(403).json({ error: "Este lead não está com você" });
  const sim = db.prepare("SELECT * FROM simulacoes WHERE id = ? AND lead_id = ?").get(req.params.simId, lead.id);
  if (!sim) return res.status(404).json({ error: "Simulação não encontrada" });

  const produto = lead.produto_id ? db.prepare("SELECT titulo FROM produtos WHERE id = ?").get(lead.produto_id) : null;
  const texto = textoDaSimulacao(sim, produto?.titulo);
  const firstName = (req.user.name || "").split(" ")[0];
  try {
    await sendText({ orgId: lead.org_id, toPhone: lead.phone, text: texto, signedBy: firstName });
  } catch (e) {
    return res.status(502).json({ error: "Falha ao enviar pelo WhatsApp", detail: e.message });
  }

  const agora = Date.now();
  db.prepare(`INSERT INTO messages (id,lead_id,direction,from_user_id,from_name,body,created_at)
    VALUES (?,?,?,?,?,?,?)`).run("m_" + randomUUID(), lead.id, "out", req.user.id, firstName, texto, agora);
  db.prepare("UPDATE simulacoes SET enviada_em = ? WHERE id = ?").run(agora, sim.id);
  if (!lead.first_resp_at) db.prepare("UPDATE leads SET first_resp_at = ? WHERE id = ?").run(agora, lead.id);
  advanceStage(lead.id);
  res.json({ ok: true });
});

r.delete("/:id/simulacao/:simId", (req, res) => {
  const lead = db.prepare("SELECT * FROM leads WHERE id = ?").get(req.params.id);
  if (!podeVer(req.user, lead)) return res.status(403).json({ error: "Este lead não está com você" });
  db.prepare("DELETE FROM simulacoes WHERE id = ? AND lead_id = ?").run(req.params.simId, lead.id);
  res.json({ ok: true });
});

/* Qualificação do lead editável na mão. Os campos existiam na ficha mas eram
   só leitura: vinham do formulário da Meta e, se o cliente contasse a renda na
   conversa, não havia onde anotar. */
const FICHA_CAMPOS = ["estado_civil", "profissao", "filhos", "cidade_atual", "pais_residencia", "idioma", "objetivo", "finalidade", "tipo_imovel",
  "motivacao", "quartos", "vagas", "bairros", "area", "caracteristicas", "parcela", "fgts", "financiamento", "valor_max"];
r.patch("/:id/qualificacao", (req, res) => {
  const lead = db.prepare("SELECT * FROM leads WHERE id = ?").get(req.params.id);
  if (!podeVer(req.user, lead)) return res.status(403).json({ error: "Este lead não está com você" });
  /* A FICHA DO CLIENTE (07/11/2026, pedido do Fernando): além dos cinco campos
     da simulação, o que organiza o atendimento — dados pessoais, interesse,
     motivação, o imóvel desejado, a capacidade de investimento e o prazo.
     Moram no mesmo `qual_json` (renda, entrada e prazo são os MESMOS campos da
     simulação, não uma cópia). Lista fechada: chave fora dela é ignorada. */
  const permitidos = [...CAMPOS_SIMULACAO, ...FICHA_CAMPOS];
  const qual = JSON.parse(lead.qual_json || "{}");
  for (const campo of permitidos) {
    if (!(campo in (req.body || {}))) continue;
    const v = String(req.body[campo] ?? "").trim().slice(0, CAMPOS_SIMULACAO.includes(campo) ? 80 : 400);
    if (v) qual[campo] = v; else delete qual[campo];
  }
  db.prepare("UPDATE leads SET qual_json = ? WHERE id = ?").run(JSON.stringify(qual), lead.id);
  res.json({ ok: true, qual });
});

/* Valor dos campos personalizados de UM lead (28/08/2026 criou a definição e o
   "campo obrigatório para entrar na etapa" — mas nunca ganhou onde preencher o
   valor. Sem esta rota, marcar um campo como obrigatório numa etapa travava o
   lead com "preencha: Orçamento máximo" sem nenhum lugar no CRM que
   escrevesse nesse campo: a trava existia, a porta para passar por ela não. */
r.patch("/:id/campos", (req, res) => {
  const lead = db.prepare("SELECT * FROM leads WHERE id = ?").get(req.params.id);
  if (!podeVer(req.user, lead)) return res.status(403).json({ error: "Este lead não está com você" });
  // A tipagem e o gatilho "campo preenchido" moram em services/campos-lead.js.
  try {
    const { campos } = gravarCampos(req.user.org_id, lead.id, req.body || {});
    res.json({ ok: true, campos });
  } catch (e) {
    if (e instanceof ErroCampo) return res.status(400).json({ error: e.message });
    throw e;
  }
});

// Ajuste manual de etapa. NÃO existe mais avanço automático: desde 26/08/2026 a
// palavra na conversa apenas recomenda (ver `sugerirEtapa`), e quem grava a
// etapa é sempre uma pessoa — aqui, na confirmação da recomendação, ou no
// registro da venda.
r.get("/:id/etapa-pedido", (req, res) => {
  const lead = db.prepare("SELECT * FROM leads WHERE id = ?").get(req.params.id);
  if (!lead || !podeVer(req.user, lead)) return res.status(404).json({ error: "Lead não encontrado" });
  res.json({ pedido: pedidoDoLead(lead.id) });
});

r.patch("/:id/stage", (req, res) => {
  const { stage, stage_id } = req.body || {};
  const lead = db.prepare("SELECT * FROM leads WHERE id = ?").get(req.params.id);
  if (!podeVer(req.user, lead)) return res.status(403).json({ error: "Este lead não está com você" });
  if (!stage && !stage_id) return res.status(400).json({ error: "Diga para qual etapa." });
  /* `motivo` separa a mudança feita na mão da que veio da leitura da IA. As
     duas são cliques de gente — mas saber que a segunda partiu de uma sugestão
     é o que permite, depois, medir se a IA está acertando. */
  const motivo = req.body?.origem === "ia" ? "ia" : "mao";

  /* A validação saiu da lista fixa STAGES e passou a ser o funil DA
     IMOBILIÁRIA. Com etapa configurável, recusar o que não está na lista do
     código recusaria justamente as etapas que a empresa criou.

     Quem responde agora é o moverLead: ele resolve o destino no funil do lead,
     confere os campos que a etapa exige e roda a automação. Etapa que não
     existe volta como erro de destino. */
  /* Avanço sem conversa pede aprovação da gestão (14/12/2026), quando a conta liga. */
  const destinoPedido = resolverDestino(lead.org_id, lead, { para: stage || null, paraEtapaId: stage_id || null });
  if (precisaAprovacao(req.user, lead, destinoPedido)) return res.status(202).json(pedirEtapa(req.user, lead, destinoPedido));

  const r1 = moverLead({ leadId: lead.id, para: stage || null, paraEtapaId: stage_id || null,
    motivo, userId: req.user.id });

  if (r1.erro) return res.status(400).json({ error: r1.erro });
  /* 422 e não 400: o pedido está bem formado, o que falta é dado do lead. A
     tela usa isso para abrir os campos em vez de mostrar "deu erro". */
  if (r1.bloqueado) return res.status(422).json(r1);
  res.json(r1);
});

/* Corrigir o nome do lead.

   O nome que entra pelo WhatsApp é o que a PESSOA escolheu no aparelho dela:
   às vezes é "Jr 🏡", às vezes é o número puro, às vezes é o nome do marido. O
   CRM guardava aquilo e não havia como arrumar — e é esse nome que aparece na
   lista de conversas, no relatório e na assinatura da mensagem.

   Quem atende corrige, e a supervisão também. Não precisa ser só do gestor:
   quem descobre o nome verdadeiro é justamente quem está conversando.

   O nome só é gravado quando o lead nasce (ver uazapi.webhook.js), nunca
   atualizado depois — então a correção feita aqui não corre risco de ser
   desfeita pela próxima mensagem que chegar. */
/* CONFIRMAR OU DISPENSAR A RECOMENDAÇÃO DE ETAPA.

   Confirmar grava com `motivo='mao'` — porque foi mesmo uma pessoa que
   decidiu. É o que faz a etapa contar como confirmada no score (as visitas do
   relatório só contam quando alguém confirmou) e o que permite, meses depois,
   separar o funil que a equipe leu do funil que a máquina chutou.

   Dispensar apaga a recomendação sem mexer na etapa. Não é "ignorar por
   enquanto": é dizer que a leitura estava errada. Se a conversa continuar e a
   palavra aparecer de novo, a recomendação volta — e aí é uma pergunta nova
   sobre uma conversa nova, não a mesma insistindo.

   Quem confirma é quem pode abrir a conversa: dono e supervisão. */
r.post("/:id/sugestao-etapa", (req, res) => {
  const lead = db.prepare("SELECT * FROM leads WHERE id = ?").get(req.params.id);
  if (!lead) return res.status(404).json({ error: "Lead não encontrado" });
  if (!podeVer(req.user, lead)) return res.status(403).json({ error: "Este lead não está com você" });

  const limpar = () => db.prepare(
    "UPDATE leads SET sugestao_etapa=NULL, sugestao_de=NULL, sugestao_em=NULL WHERE id=?").run(lead.id);

  if (req.body?.acao === "dispensar") { limpar(); return res.json({ ok: true, etapa: lead.stage }); }

  const para = lead.sugestao_etapa;
  if (!para) return res.status(400).json({ error: "Não há recomendação para este lead." });
  /* A recomendação foi feita sobre a etapa em que o lead estava naquele
     momento. Se ele andou desde então, aplicar agora seria movê-lo para trás
     sem ninguém ter pedido. */
  if (lead.sugestao_de !== lead.stage) {
    limpar();
    return res.status(409).json({ error: "O lead mudou de etapa depois desta leitura — a recomendação foi descartada." });
  }
  if (!STAGES.includes(para)) { limpar(); return res.status(400).json({ error: "Etapa inválida." }); }

  /* Passa por `moverLead`, não `moverEtapa` direto — e não é o caminho de
     sempre: até 19/09/2026 este botão confirmava a leitura da palavra-chave
     chamando `moverEtapa` sozinho, sem conferir o que a etapa de destino
     exige. Quase sempre é inofensivo (a maioria das etapas não exige nada) —
     mas "contrato" é um dos gatilhos (`GATILHOS`, services/stages.js) e ele
     aponta para "Venda", uma etapa `ganho`: confirmar essa sugestão gravava
     "Venda" sem `sale_value`, a mesma venda-fantasma do arrasto no Kanban,
     só que por um caminho diferente. `moverLead` já sabe recusar isso — é a
     mesma trava, chamada do lugar certo desta vez. */
  const destinoPedido = resolverDestino(lead.org_id, lead, { para, paraEtapaId: null });
  if (precisaAprovacao(req.user, lead, destinoPedido)) { limpar(); return res.status(202).json(pedirEtapa(req.user, lead, destinoPedido)); }
  const r1 = moverLead({ leadId: lead.id, para, motivo: "mao", userId: req.user.id });
  if (r1.bloqueado) { limpar(); return res.status(422).json(r1); }
  limpar();
  console.log(`[etapa] ${req.user.name} confirmou "${lead.name}": ${lead.stage} -> ${para}`);
  res.json({ ok: true, etapa: para });
});

/* O TELEFONE DO CLIENTE, CORRIGÍVEL (26/09/2026).

   Até aqui só o nome dava para arrumar. Número digitado errado no cadastro na
   mão, na planilha ou no portal virava um lead com quem ninguém conseguia
   falar — e o erro "não está no WhatsApp" mandava conferir o número sem haver
   onde corrigi-lo. Mesmas regras do cadastro manual (POST /leads): o formato
   do WhatsApp (`normalizePhone`), DDD obrigatório, e número que já é de OUTRO
   lead desta imobiliária é recusado dizendo qual — dois leads com o mesmo
   número partem a conversa em duas. */
r.patch("/:id/telefone", (req, res) => {
  const lead = db.prepare("SELECT * FROM leads WHERE id = ?").get(req.params.id);
  if (!podeVer(req.user, lead)) return res.status(403).json({ error: "Este lead não está com você" });
  const pais = req.body?.pais || null;
  if (pais && !paisPorIso(pais)) return res.status(400).json({ error: "País desconhecido." });
  const phone = pais ? normalizePhone(String(req.body?.telefone || "").trim(), { pais })
    : normalizarPeloPadrao(String(req.body?.telefone || "").trim(), paisDaOrg(lead?.org_id));
  const problema = validarTelefone(phone);
  if (problema) return res.status(400).json({ error: problema });
  if (phone === lead.phone) return res.json({ ok: true, telefone: phone });
  const f = formasDoTelefone(phone);
  const outro = db.prepare(`SELECT id, name FROM leads WHERE org_id = ? AND phone IN (${f.map(() => "?").join(",")}) AND id <> ? LIMIT 1`)
    .get(lead.org_id, ...f, lead.id);
  if (outro) return res.status(409).json({ error: `Esse número já é do lead ${outro.name}.`, lead_id: outro.id, lead_nome: outro.name });
  db.prepare("UPDATE leads SET phone = ? WHERE id = ?").run(phone, lead.id);
  console.log(`[lead] ${req.user.name} corrigiu o telefone de "${lead.name}"`);
  res.json({ ok: true, telefone: phone });
});

/* E-MAIL DO LEAD, EDITÁVEL (25/11/2026, pedido do Ali: todo campo da ficha
   precisa ser editável). Quem pode abrir a conversa edita; vazio apaga. */
r.patch("/:id/email", (req, res) => {
  const email = String(req.body?.email || "").trim().slice(0, 120);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
    return res.status(400).json({ error: "Esse e-mail não parece válido." });
  const lead = db.prepare("SELECT * FROM leads WHERE id = ?").get(req.params.id);
  if (!lead) return res.status(404).json({ error: "Lead não encontrado" });
  if (!podeVer(req.user, lead)) return res.status(403).json({ error: "Este lead não está com você" });
  db.prepare("UPDATE leads SET email = ? WHERE id = ?").run(email || null, lead.id);
  res.json({ ok: true, email: email || null });
});

r.patch("/:id/nome", (req, res) => {
  const nome = String(req.body?.nome || "").replace(/\s+/g, " ").trim().slice(0, 80);
  if (!nome) return res.status(400).json({ error: "Escreva o nome do cliente." });
  const lead = db.prepare("SELECT * FROM leads WHERE id = ?").get(req.params.id);
  if (!podeVer(req.user, lead)) return res.status(403).json({ error: "Este lead não está com você" });
  db.prepare("UPDATE leads SET name = ? WHERE id = ?").run(nome, lead.id);
  console.log(`[lead] ${req.user.name} renomeou "${lead.name}" para "${nome}"`);
  res.json({ ok: true, nome });
});

/* Temperatura na mão (28/10/2026, pedido do Fernando: o filtro existia e não
   havia onde preencher). Quem pode abrir a conversa marca; vazio = sem
   temperatura, que é estado válido. `priority_por='mao'` separa a leitura de
   gente da leitura da IA (`ia`), como a regra de 16/08/2026 pede. */
/* VALOR EM NEGOCIAÇÃO (30/10/2026, lista do Fernando: "VGV em aberto por
   etapa"). O valor do negócio que está sendo conversado — o imóvel de interesse,
   a proposta. Não é venda: venda é `sale_value`, gravada só por "Registrar
   venda", e é ela que conta nos relatórios de dinheiro. Este número só
   soma nas colunas do Funil, para a gestão ver quanto está parado em cada
   etapa. Quem pode abrir a conversa edita; vazio apaga. */
r.patch("/:id/negociacao", (req, res) => {
  const lead = db.prepare("SELECT * FROM leads WHERE id = ?").get(req.params.id);
  if (!lead) return res.status(404).json({ error: "Lead não encontrado" });
  if (!podeVer(req.user, lead)) return res.status(403).json({ error: "Este lead não está com você" });
  const bruto = req.body?.valor;
  let v = null;
  if (!(bruto === null || bruto === "" || bruto === undefined)) {
    // "R$ 350.000" vem do próprio campo da ficha, que mostra o valor formatado.
    v = numeroBR(typeof bruto === "number" ? bruto : String(bruto).replace(/[^\d.,]/g, ""));
    if (!v || v <= 0 || v > 1e10) return res.status(400).json({ error: "Informe um valor válido, ex.: 350.000" });
  }
  db.prepare("UPDATE leads SET valor_negociacao = ? WHERE id = ?").run(v, lead.id);
  res.json({ ok: true, valor_negociacao: v });
});

r.patch("/:id/temperatura", (req, res) => {
  const bruto = req.body?.temperatura;
  const t = bruto === null || bruto === "" ? null : String(bruto).toUpperCase();
  if (t !== null && !["QUENTE", "MORNO", "FRIO"].includes(t))
    return res.status(400).json({ error: "Temperatura inválida: use quente, morno, frio ou nenhuma." });
  const lead = db.prepare("SELECT * FROM leads WHERE id = ?").get(req.params.id);
  if (!podeVer(req.user, lead)) return res.status(403).json({ error: "Este lead não está com você" });
  db.prepare("UPDATE leads SET priority = ?, priority_por = ?, priority_em = ? WHERE id = ?")
    .run(t, t ? "mao" : null, t ? Date.now() : null, lead.id);
  res.json({ ok: true, temperatura: t });
});

// Registro da venda: valor do imóvel, data, qual unidade e a comissão desta
// venda. Registrar a venda também move o lead para a etapa "Venda" — as duas
// coisas andam juntas.
r.patch("/:id/venda", (req, res) => {
  const { valor, data, imovel, comissao, comissao_valor, produto_id, unidade_id } = req.body || {};
  const lead = db.prepare("SELECT * FROM leads WHERE id = ?").get(req.params.id);
  if (!podeVer(req.user, lead)) return res.status(403).json({ error: "Este lead não está com você" });
  const fotoVenda = (l) => ({ valor: l.sale_value, data: l.sale_date, imovel: l.sale_property, comissao_pct: l.sale_commission_pct,
    comissao_valor: l.sale_commission_value, produto_id: l.sale_produto_id, unidade_id: l.sale_unidade_id });
  const auditar = (tipo, antes, depois) => db.prepare(`INSERT INTO venda_eventos (id,org_id,lead_id,user_id,tipo,antes_json,depois_json,created_at)
    VALUES (?,?,?,?,?,?,?,?)`).run("ve_" + randomUUID(), lead.org_id, lead.id, req.user.id, tipo, antes ? JSON.stringify(antes) : null,
    depois ? JSON.stringify(depois) : null, Date.now());
  // A unidade vendida por ESTA venda volta a ficar disponível quando a venda sai.
  const soltarUnidade = (uid) => { if (uid) db.prepare("UPDATE produto_unidades SET status='disponivel', updated_at=? WHERE id=? AND status='vendido'").run(Date.now(), uid); };

  // Valor vazio desfaz o registro (correção de engano). A auditoria fica.
  if (valor === null || valor === "") {
    if (!lead.sale_date) return res.json({ ok: true, removido: true });
    db.transaction(() => {
      auditar("cancelamento", fotoVenda(lead), null);
      soltarUnidade(lead.sale_unidade_id);
      db.prepare(`UPDATE leads SET sale_value=NULL, sale_date=NULL, sale_property=NULL, sale_commission_pct=NULL, sale_commission_value=NULL,
        sale_produto_id=NULL, sale_unidade_id=NULL, sale_moeda=NULL WHERE id=?`).run(lead.id);
    })();
    return res.json({ ok: true, removido: true });
  }
  // Mesmo tratamento do catálogo: aceita 285000 e "285.000,50" sem virar 285.
  const v = numeroBR(valor);
  if (!v || v <= 0) return res.status(400).json({ error: "Informe um valor de venda válido." });

  /* `data` vem do CRM como "AAAA-MM-DD" (o `<input type="date">` do
     navegador nunca manda outra coisa). `new Date("2026-09-19")`, sem hora,
     é interpretado como MEIA-NOITE EM UTC — e Recife é UTC-3, então virava
     "2026-09-18 21:00" local: a venda de HOJE gravava com data de ONTEM.
     Os relatórios filtram `sale_date BETWEEN` os limites do dia em hora
     LOCAL (`inicioDoDia`/`fimDoDia`, `resolverPeriodo`), então a venda
     ficava fora de "hoje" bem na tela que devia mostrá-la — o "registrei a
     venda e não apareceu" relatado pelo Ali. Mesmo ajuste que essas duas
     funções já fazem: ancorar em meia-noite LOCAL, não em UTC. */
  const quando = data ? new Date(`${data}T00:00:00`).getTime() : Date.now();
  if (!isFinite(quando)) return res.status(400).json({ error: "Data da venda inválida." });

  /* Comissão é OPCIONAL — nem toda venda tem o percentual à mão na hora do
     registro, e obrigar o campo travaria o registro da venda em si por causa
     de um número que dá para completar depois. Vazio/ausente vira NULL: some
     do VGC (com a cobertura escrita na tela), nunca vira 0% inventado. */
  let comissaoPct = null;
  if (comissao !== undefined && comissao !== null && comissao !== "") {
    comissaoPct = numeroBR(comissao);
    if (comissaoPct == null || comissaoPct < 0 || comissaoPct > 100)
      return res.status(400).json({ error: "A comissão deve ser um percentual entre 0 e 100." });
  }

  /* Imóvel e unidade do CATÁLOGO (CETRO 13.3): o título do imóvel vira o
     texto da venda quando ninguém escreveu outro. */
  let produto = null, unidade = null;
  if (produto_id) {
    produto = db.prepare("SELECT id, titulo, moeda FROM produtos WHERE id = ? AND org_id = ?").get(String(produto_id), lead.org_id);
    if (!produto) return res.status(404).json({ error: "Imóvel não encontrado no catálogo." });
    if (unidade_id) {
      unidade = db.prepare("SELECT id, identificacao, bloco, status, moeda FROM produto_unidades WHERE id = ? AND produto_id = ?").get(String(unidade_id), produto.id);
      if (!unidade) return res.status(404).json({ error: "Unidade não encontrada neste imóvel." });
      if (unidade.status === "vendido" && lead.sale_unidade_id !== unidade.id)
        return res.status(409).json({ error: `A unidade ${unidade.identificacao} já está vendida.` });
    }
  }
  // Comissão em VALOR: convertida para o percentual, que é o que o VGC soma.
  let comissaoValor = null;
  if (comissao_valor !== undefined && comissao_valor !== null && comissao_valor !== "") {
    comissaoValor = numeroBR(comissao_valor);
    if (comissaoValor == null || comissaoValor < 0 || comissaoValor > v) return res.status(400).json({ error: "Comissão em valor inválida (entre zero e o valor da venda)." });
    comissaoPct = Math.round(comissaoValor / v * 1e6) / 1e4;
  } else if (comissaoPct != null) comissaoValor = Math.round(v * comissaoPct) / 100;
  const textoImovel = (imovel || "").trim() || (produto ? produto.titulo + (unidade ? ` · ${unidade.bloco ? unidade.bloco + " " : ""}${unidade.identificacao}` : "") : null);
  const moedaVenda = (unidade?.moeda || produto?.moeda) === "USD" ? "USD" : "BRL";
  const depois = { valor: v, data: quando, imovel: textoImovel, comissao_pct: comissaoPct, comissao_valor: comissaoValor,
    produto_id: produto?.id || null, unidade_id: unidade?.id || null };
  /* Dois cliques no Salvar: a mesma venda de novo não move a etapa outra vez
     nem cria outro evento de auditoria. */
  const antes = fotoVenda(lead);
  if (lead.sale_date && antes.valor === depois.valor && antes.data === depois.data && (antes.produto_id || null) === depois.produto_id
    && (antes.unidade_id || null) === depois.unidade_id && (antes.comissao_pct ?? null) === (depois.comissao_pct ?? null) && (antes.imovel || null) === depois.imovel)
    return res.json({ ok: true, repetida: true, stage: lead.stage });
  db.transaction(() => {
    auditar(lead.sale_date ? "alteracao" : "registro", lead.sale_date ? antes : null, depois);
    if (lead.sale_unidade_id && lead.sale_unidade_id !== depois.unidade_id) soltarUnidade(lead.sale_unidade_id);
    if (unidade) db.prepare("UPDATE produto_unidades SET status='vendido', updated_at=? WHERE id=?").run(Date.now(), unidade.id);
    db.prepare(`UPDATE leads SET sale_value=?, sale_date=?, sale_property=?, sale_commission_pct=?, sale_commission_value=?,
      sale_produto_id=?, sale_unidade_id=?, sale_moeda=? WHERE id=?`)
      .run(v, quando, textoImovel, comissaoPct, comissaoValor, depois.produto_id, depois.unidade_id, moedaVenda, lead.id);
  })();
  if (lead.sale_date) return res.json({ ok: true, alterada: true, stage: lead.stage });
  // A etapa vai junto, mas pelo caminho que deixa rastro — registrar venda é a
  // mudança de etapa que mais importa no histórico.
  /* Funil sem etapa chamada "Venda" (o do ambiente interno fecha em
     "Cliente"; funil próprio pode fechar em "Assinado"): vai para a etapa de
     GANHO dele. Sem isto o lead ficava com a etapa "Venda" num funil que não
     a tem — fora de todas as colunas do Kanban. */
  const temVenda = lead.pipeline_id && db.prepare(`SELECT 1 FROM pipeline_stages
    WHERE pipeline_id = ? AND name = 'Venda' AND is_active = 1`).get(lead.pipeline_id);
  const ganho = lead.pipeline_id && !temVenda ? db.prepare(`SELECT id, name FROM pipeline_stages
    WHERE pipeline_id = ? AND status_type = 'ganho' AND is_active = 1 ORDER BY ordem LIMIT 1`).get(lead.pipeline_id) : null;
  moverEtapa({ leadId: lead.id, para: ganho ? ganho.name : "Venda", paraEtapaId: ganho ? ganho.id : null,
    motivo: "venda", userId: req.user.id });
  res.json({ ok: true, stage: ganho ? ganho.name : "Venda" });
});

/* ===== OS DIREITOS DO TITULAR (LGPD, art. 18) =====

   O "titular" aqui é o CLIENTE da imobiliária — a pessoa cujo telefone,
   conversa e simulação estão guardados. Ele tem direito de perguntar o que
   existe sobre ele e de pedir que seja apagado, e até 02/09/2026 o CRM não
   tinha resposta para nenhuma das duas coisas: atender um pedido desses
   exigiria alguém abrir o banco na mão.

   AS DUAS SÃO SÓ DO GESTOR, e não da supervisão inteira. A exportação despeja
   a conversa completa de um cliente num arquivo, e a anonimização é
   irreversível: são as duas ações mais pesadas que existem sobre um lead, e
   quem responde por elas perante a LGPD é quem responde pela empresa.

   O porquê de anonimizar em vez de apagar está em `services/lgpd.js`. */
r.get("/:id/lgpd", roles("adm"), (req, res) => {
  const dados = exportarLGPD(req.user.org_id, req.params.id);
  if (!dados) return res.status(404).json({ error: "Lead não encontrado" });
  console.log(`[lgpd] ${req.user.name} exportou os dados do atendimento ${req.params.id}`);
  res.json(dados);
});

r.post("/:id/lgpd/anonimizar", roles("adm"), (req, res) => {
  /* Confirmação ESCRITA, como o "DESCONECTAR" da tela de conexão. Não tem
     desfazer: depois disto ninguém — nem nós — consegue dizer de quem era
     aquele atendimento. Um clique só seria pouco para uma ação assim. */
  if (String(req.body?.confirmar || "").toUpperCase() !== "ANONIMIZAR")
    return res.status(400).json({
      error: "Escreva ANONIMIZAR para confirmar. Esta ação apaga em definitivo o nome, o telefone e o conteúdo das conversas deste atendimento — e não tem desfazer." });
  const out = anonimizarLGPD(req.user.org_id, req.params.id, { por: req.user.id });
  if (out.erro) return res.status(400).json({ error: out.erro });
  res.json({ ...out,
    aviso: "Os dados pessoais foram removidos. O histórico do atendimento (datas, etapas e quem atendeu) continua nos relatórios, sem identificar ninguém." });
});

export default r;
