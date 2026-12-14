/* MOVER UM LEAD, COM AS REGRAS DA ETAPA DE DESTINO (28/08/2026).

   `moverEtapa` (services/etapas.js) grava a mudança. Este arquivo é o que
   acontece EM VOLTA dela: conferir o que a etapa exige antes, e disparar o que
   a etapa manda depois.

   POR QUE NUM LUGAR SO

   Lead muda de etapa por cinco caminhos diferentes hoje — a rota manual, o
   arrasto no kanban, a confirmação da recomendação da IA, o registro da venda
   e a reanálise em lote. Se a regra de campo obrigatório morasse na rota, ela
   valeria para um caminho e não para os outros quatro: o gestor configuraria
   "Proposta exige orçamento", veria funcionar ao clicar, e descobriria meses
   depois que arrastar no kanban passa direto. Regra que vale às vezes é pior
   que regra nenhuma, porque ninguém sabe quando confiar nela.

   A ORDEM IMPORTA, E É ESTA:

   1. conferir campos obrigatórios — antes de mexer em qualquer coisa;
   2. mover a etapa;
   3. rodar a automação da etapa de destino.

   O passo 1 vem primeiro porque bloquear DEPOIS de mover é não bloquear. E o
   passo 3 vem por último porque distribuir um lead que não chegou a entrar na
   etapa é entregar trabalho que não existe.

   O QUE ESTE ARQUIVO NAO FAZ: decidir se a pessoa pode. Permissão é da rota,
   que sabe quem está pedindo. Aqui a pergunta é outra — se a operação faz
   sentido. */

import { randomUUID } from "crypto";
import db from "../db.js";
import { moverEtapa, camposQueFaltam } from "./etapas.js";
import { etapaPorId, etapaPorNome, pipelinePadrao, primeiraEtapa, entradaDe, pipelinePorId, ehFunilDeSdr } from "./pipelines.js";
import { pegarProximoDoLead, marcarQueRecebeuNoLead, catracaDaEtapa } from "./catracas.js";
import { avisar } from "./push.js";
import { marcarTag, desmarcarTag, tagComNome } from "./tags.js";
import { soltarLinhaDoAntigo } from "./linha-solta.js";
import { QUEM_RECEBE } from "./rodizio.js";

/* Resolve o destino aceitando nome OU id.

   O nome existe porque é o que todo o código de hoje usa; o id é o caminho
   novo. Os dois chegam aqui e saem como a mesma etapa. */
export function resolverDestino(orgId, lead, { para, paraEtapaId }) {
  if (paraEtapaId) return etapaPorId(orgId, paraEtapaId);
  const pipelineId = lead.pipeline_id || pipelinePadrao(orgId)?.id;
  return pipelineId ? etapaPorNome(orgId, pipelineId, para) : null;
}

/* Move o lead aplicando as regras. Devolve um dos três desfechos:

   { bloqueado: true, faltam: [...] }  — a etapa exige o que o lead não tem
   { ok: true, mudou: false }          — já estava lá
   { ok: true, mudou: true, ... }      — moveu, e conta o que a automação fez

   `forcar` existe para os caminhos em que a exigência não faz sentido: a venda
   registrada leva o lead para a etapa de ganho porque a venda ACONTECEU, e
   segurar isso por falta de um campo seria o CRM discordando de um fato. */
export function moverLead({ leadId, para = null, paraEtapaId = null, motivo = "mao",
  userId = null, forcar = false }) {
  const lead = db.prepare("SELECT * FROM leads WHERE id = ?").get(leadId);
  if (!lead) return { erro: "Lead não encontrado." };

  const destino = resolverDestino(lead.org_id, lead, { para, paraEtapaId });
  const nomeDestino = destino ? destino.name : para;
  if (!nomeDestino) return { erro: "Etapa de destino não encontrada." };

  // 1. O que a etapa exige.
  if (!forcar && destino) {
    const faltam = camposQueFaltam(lead.org_id, destino, lead);
    if (faltam.length) return {
      bloqueado: true, faltam, etapa: destino.name,
      /* A frase sai daqui e não da tela porque quem move o lead são cinco
         telas diferentes, e a mensagem tem que ser a mesma nas cinco. */
      error: faltam.length === 1
        ? `Para mover para "${destino.name}", preencha: ${faltam[0].label}.`
        : `Para mover para "${destino.name}", preencha: ${faltam.map(f => f.label).join(", ")}.`,
    };
  }

  // 2. A mudança.
  const mudou = moverEtapa({ leadId, para: nomeDestino, paraEtapaId: destino?.id || null, motivo, userId });
  if (!mudou) return { ok: true, mudou: false, stage: nomeDestino };

  /* 3. A catraca que esta etapa aciona (03/10/2026). Vem antes da automação
     da etapa porque é a regra mais específica — vale só para os leads dos
     canais daquela catraca; a automação vale para todo lead. Quando a
     catraca entrega, a automação não troca o dono de novo. */
  const daCatraca = destino ? acionarCatraca(lead.id, destino.id, userId) : null;
  // 4. O que a etapa manda fazer.
  const automacao = destino ? rodarAutomacao(lead, destino, userId, { semResponsavel: !!daCatraca?.responsavel }) : {};
  /* A automação trocou de funil (o "Lead qualificado" do SDR leva ao
     comercial): a etapa em que o lead chegou também pode acionar uma catraca. */
  let depois = null;
  if (!daCatraca?.responsavel && automacao.responsavel === undefined && automacao.stage_id && automacao.stage_id !== destino?.id)
    depois = acionarCatraca(lead.id, automacao.stage_id, userId);
  // 5. Etiquetas da etapa — por último, para a do corretor sair com o dono final.
  const etiquetas = destino ? aplicarEtiquetas(lead.id, destino) : null;
  return { ok: true, mudou: true, stage: nomeDestino, stage_id: destino?.id || null, ...automacao, ...(daCatraca || {}), ...(depois || {}),
    ...(etiquetas?.aviso && !automacao.aviso && !daCatraca?.aviso && !depois?.aviso ? { aviso: etiquetas.aviso } : {}) };
}

/* ===== A ETAPA QUE ACIONA UMA CATRACA (03/10/2026) =====

   Pedido do Ali: na catraca se escolhe o funil e a etapa, e "quando o lead
   entra nessa etapa, essa catraca é ativada para aquele lead" — o lead dos
   canais dela vai para o próximo corretor disponível dela. O caso típico: a
   atendente qualifica e move para "Qualificado", e o lead segue sozinho.

   NÃO TIRA LEAD DE CORRETOR. Se o lead já está com um corretor (o próprio
   corretor moveu o lead dele para a etapa), nada acontece — senão mover o
   próprio lead seria o jeito de perdê-lo. Só o lead sem dono, com a
   atendente ou com a gestão é entregue. Nunca lança. */
function acionarCatraca(leadId, stageId, userId) {
  try {
    const lead = db.prepare("SELECT * FROM leads WHERE id = ?").get(leadId);
    if (!lead) return null;
    if (lead.assigned_to && db.prepare("SELECT role FROM users WHERE id = ?").get(lead.assigned_to)?.role === "corretor") return null;
    const r = catracaDaEtapa(lead.org_id, lead, stageId);
    if (!r) return null;
    if (r.ninguem) return { aviso: `Ninguém da catraca ${r.catraca.nome} está disponível agora — o lead entrou na etapa sem trocar de responsável.` };
    db.prepare("UPDATE leads SET catraca_id = ? WHERE id = ?").run(r.catraca.id, lead.id);
    trocarResponsavel({ ...lead, catraca_id: r.catraca.id }, r.userId, userId, "automatica");
    const nome = db.prepare("SELECT name FROM users WHERE id = ?").get(r.userId)?.name || null;
    avisar(r.userId, { titulo: "Novo lead com você", corpo: `${lead.name || "Um lead"} chegou pela catraca ${r.catraca.nome}. Fale agora.`, tipo: "lead_novo", leadId: lead.id }).catch(() => {});
    console.log(`[catraca] etapa acionou "${r.catraca.nome}" em ${lead.org_id} — lead entregue`);
    return { responsavel: r.userId, responsavel_nome: nome, catraca: r.catraca };
  } catch (e) {
    console.error("[catraca] etapa não acionou:", e.message);
    return { aviso: "A catraca desta etapa não pôde ser aplicada. O lead foi movido mesmo assim." };
  }
}

/* ===== AUTOMACAO DA ETAPA =====

   `automation_config` é um JSON na etapa. Hoje entende três coisas, e cada uma
   resolve um problema que a operação tem hoje:

     { "distribuir": "rodizio" }        entrega ao próximo corretor da fila
     { "distribuir": "<user_id>" }      entrega sempre à mesma pessoa
     { "mover_para_pipeline": "<id>" }  o lead troca de funil ao chegar aqui
     { "limpar_responsavel": true }     volta para a fila, sem dono

   É o caso principal do sprint: o lead chega em "Lead qualificado" no funil do
   SDR e, sozinho, vai para o comercial na mão de um corretor.

   POR QUE UM JSON E NAO COLUNAS: porque a lista vai crescer (criar tarefa,
   notificar, mandar mensagem, chamar a IA) e cada ação nova viraria uma
   migração de coluna. O JSON aceita o que ainda não existe; o que ele NÃO
   aceita é regra escondida — tudo que este arquivo entende está escrito acima.

   NUNCA LANCA. Automação que derruba a movimentação transformaria uma
   configuração errada do gestor numa etapa em que ninguém consegue entrar. O
   lead move; o que falhou vira aviso na resposta. */
function rodarAutomacao(lead, etapa, userId, { semResponsavel = false } = {}) {
  const cfg = etapa.automation_config || {};
  if (!cfg || !Object.keys(cfg).length) return {};
  const resultado = {};

  try {
    // 1. Troca de funil.
    if (cfg.mover_para_pipeline) {
      const alvo = primeiraEtapa(lead.org_id, cfg.mover_para_pipeline);
      if (alvo) {
        moverEtapa({ leadId: lead.id, paraEtapaId: alvo.id, motivo: "automatica", userId });
        resultado.movido_para_pipeline = cfg.mover_para_pipeline;
        resultado.stage = alvo.name;
        resultado.stage_id = alvo.id;
      } else {
        resultado.aviso = "A etapa manda mover para um funil que não tem etapas. O lead ficou onde estava.";
      }
    }

    // 2. Responsável (a catraca da etapa já entregou: não troca de novo).
    if (semResponsavel) {
      // nada
    } else if (cfg.limpar_responsavel) {
      trocarResponsavel(lead, null, userId, "automatica");
      resultado.responsavel = null;
    } else if (cfg.distribuir && cfg.so_sem_corretor && lead.assigned_to
        && db.prepare(`SELECT 1 FROM users u WHERE u.id = ? AND ${QUEM_RECEBE("u")} AND u.status = 'ativo'`).get(lead.assigned_to)) {
      // o lead já está com um corretor: a etapa não o tira dele.
    } else if (cfg.distribuir) {
      /* O rodízio é o da catraca do produto do lead, quando ele tem uma
         (03/10/2026); senão, ou sem ninguém disponível nela, o principal. */
      let alvo = lead, reserva = false;
      /* Catraca de produto escolhida na etapa (08/10/2026): o lead passa a
         lembrá-la (é ela que o próximo repasse usa) e vai ao próximo dela. */
      if (cfg.distribuir === "catraca" && cfg.catraca_id) {
        if (db.prepare("SELECT 1 FROM catracas WHERE id = ? AND org_id = ? AND ativa = 1").get(cfg.catraca_id, lead.org_id)) {
          db.prepare("UPDATE leads SET catraca_id = ? WHERE id = ?").run(cfg.catraca_id, lead.id);
          alvo = { ...lead, catraca_id: cfg.catraca_id };
        } else resultado.aviso = "A catraca escolhida nesta etapa foi desativada — o lead foi pela catraca principal.";
      }
      let novo;
      if (cfg.distribuir === "rodizio" || cfg.distribuir === "catraca") {
        const vez = pegarProximoDoLead(lead.org_id, alvo);
        novo = vez.userId; reserva = !!vez.reserva;
      } else novo = validarPessoa(lead.org_id, cfg.distribuir);
      if (novo && reserva && cfg.distribuir === "catraca")
        resultado.aviso = "Ninguém da catraca desta etapa estava disponível — o lead foi pela catraca principal.";
      if (novo) {
        if (cfg.distribuir !== "rodizio" && cfg.distribuir !== "catraca") marcarQueRecebeuNoLead(lead.org_id, lead, novo);
        trocarResponsavel(lead, novo, userId, "automatica");
        resultado.responsavel = novo;
        resultado.responsavel_nome = db.prepare("SELECT name FROM users WHERE id = ?").get(novo)?.name || null;
      } else {
        /* NINGUEM DISPONIVEL É UM AVISO, NAO UM SILENCIO.
           O lead entrou na etapa e não tem dono: sem esta frase ele fica na
           fila parecendo distribuído, e ninguém descobre até o cliente
           reclamar. */
        resultado.aviso = cfg.distribuir === "rodizio" || cfg.distribuir === "catraca"
          ? "Ninguém está disponível no rodízio agora — o lead entrou na etapa sem responsável."
          : "A pessoa configurada nesta etapa não está mais ativa — o lead entrou sem responsável.";
      }
    }
  } catch (e) {
    console.error("[movimento] automação da etapa falhou:", e.message);
    resultado.aviso = "A automação desta etapa não pôde ser aplicada. O lead foi movido mesmo assim.";
  }
  return resultado;
}

/* ===== ETIQUETAS DA ETAPA (08/10/2026) =====
   `adicionar_tags`, `remover_tags` e `tag_do_corretor` na automação da etapa:
   a etiqueta por etapa e a de follow-up sem precisar de fluxo. A do corretor
   leva o nome de quem ficou com o lead DEPOIS da catraca e da automação —
   lead sem dono não ganha etiqueta nenhuma. Nunca lança. */
function aplicarEtiquetas(leadId, etapa) {
  const cfg = etapa.automation_config || {};
  if (!cfg.adicionar_tags && !cfg.remover_tags && !cfg.tag_do_corretor) return null;
  try {
    const lead = db.prepare("SELECT id, org_id, assigned_to FROM leads WHERE id = ?").get(leadId);
    if (!lead) return null;
    for (const t of cfg.remover_tags || []) desmarcarTag(lead.org_id, lead.id, t);
    for (const t of cfg.adicionar_tags || []) marcarTag(lead.org_id, lead.id, t, null);
    if (cfg.tag_do_corretor && lead.assigned_to) {
      const nome = db.prepare("SELECT name FROM users WHERE id = ?").get(lead.assigned_to)?.name;
      const t = nome ? tagComNome(lead.org_id, nome) : null;
      if (t?.erro) return { aviso: `A etiqueta do corretor não foi colocada: ${t.erro}` };
      if (t?.id) marcarTag(lead.org_id, lead.id, t.id, null);
    }
    return {};
  } catch (e) {
    console.error("[movimento] etiquetas da etapa falharam:", e.message);
    return { aviso: "As etiquetas desta etapa não puderam ser aplicadas. O lead foi movido mesmo assim." };
  }
}

/* ===== A ROLETA DA ETAPA TAMBÉM DISTRIBUI O LEAD QUE NASCE NELA (18/11/2026) =====

   Pedido do Fernando, decidido pelo Ali: "a roleta distribui o lead novo".
   Até aqui o lead que NASCIA na etapa não passava pela automação dela (só o
   que era MOVIDO para lá) — o dono vinha da catraca das atendentes, e a
   roleta configurada em "Lead Novo" parecia não funcionar.

   Vale quando a etapa de entrada manda entregar (roleta, catraca de produto
   ou uma pessoa) e o lead ia nascer SEM DONO ou com uma ATENDENTE. Quem já
   nasce com corretor (linha pessoal, catraca "direto ao corretor", corretor da
   vez do site, autônomo) não é mexido. Ninguém disponível: fica como ia
   nascer, sem aviso nenhum quebrando a entrada.

   Devolve `{ dono, entrada }` ou null. Quem chama decide o resto (e devolve a
   vez da atendente que não chegou a receber). O lead nasce na etapa da
   roleta; se ela for de um funil de SDR, nasce no funil de quem recebeu — o
   mesmo que acontece quando o lead é movido para lá e a roleta entrega. */
export function roletaDaEntrada(orgId, entrada, { dono = null, catracaId = null } = {}) {
  try {
    if (!entrada?.stage_id) return null;
    if (dono) {
      const p = db.prepare("SELECT role FROM users WHERE id = ? AND org_id = ?").get(dono, orgId);
      if (p && p.role !== "sdr") return null;
    }
    const cfg = etapaPorId(orgId, entrada.stage_id)?.automation_config || {};
    if (!cfg.distribuir || cfg.limpar_responsavel) return null;
    let novo = null;
    if (cfg.distribuir === "rodizio" || cfg.distribuir === "catraca") {
      const cat = cfg.distribuir === "catraca" && cfg.catraca_id
        && db.prepare("SELECT 1 FROM catracas WHERE id = ? AND org_id = ? AND ativa = 1").get(cfg.catraca_id, orgId)
        ? cfg.catraca_id : catracaId;
      novo = pegarProximoDoLead(orgId, { org_id: orgId, catraca_id: cat }).userId;
    } else {
      novo = validarPessoa(orgId, cfg.distribuir);
      if (novo) marcarQueRecebeuNoLead(orgId, { catraca_id: catracaId }, novo);
    }
    if (!novo || novo === dono) return null;
    const final = ehFunilDeSdr(orgId, entrada.pipeline_id) ? entradaDe(orgId, novo) : entrada;
    return { dono: novo, entrada: final };
  } catch (e) {
    console.error("[movimento] roleta no nascimento falhou:", e.message);
    return null;
  }
}

const validarPessoa = (orgId, userId) =>
  db.prepare("SELECT id FROM users WHERE id = ? AND org_id = ? AND status = 'ativo'").get(userId, orgId)?.id || null;

/* ===== TROCA DE RESPONSAVEL =====

   Fica aqui, e não solto num UPDATE, porque toda troca precisa deixar rastro.
   "Quem estava com este lead em março" é uma das perguntas que a gestão mais
   faz, e ela não tem resposta se a atribuição só sobrescrever a anterior.

   `assigned_at` continua sendo carimbado: é ele que faz o lead repassado subir
   ao topo da caixa do corretor com o selo "novo com você" (regra de
   13/08/2026). */
export function trocarResponsavel(lead, novoUserId, quemMandou, motivo = "mao", { manterFunil = false } = {}) {
  const atual = typeof lead === "string"
    ? db.prepare("SELECT * FROM leads WHERE id = ?").get(lead) : lead;
  if (!atual) return false;
  if (atual.assigned_to === novoUserId) return false;

  const quando = Date.now();
  const aplicar = db.transaction(() => {
    db.prepare("UPDATE leads SET assigned_to = ?, assigned_at = ? WHERE id = ?")
      .run(novoUserId, novoUserId ? quando : null, atual.id);
    db.prepare(`INSERT INTO lead_transfers
      (id,org_id,lead_id,from_pipeline_id,from_stage_id,to_pipeline_id,to_stage_id,
       from_user_id,to_user_id,triggered_by_user_id,trigger_reason,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      "tr_" + randomUUID(), atual.org_id, atual.id,
      atual.pipeline_id, atual.stage_id, atual.pipeline_id, atual.stage_id,
      atual.assigned_to, novoUserId, quemMandou, motivo, quando);
    /* AGENDADAS DO DONO ANTERIOR SÃO CANCELADAS NA HORA (CETRO 07.7,
       13/11/2026), com o motivo escrito — vale para todo repasse, inclusive em
       lote, porque todos passam por aqui. Antes elas só eram barradas no
       instante de sair; agora a tela mostra o cancelamento já no repasse. */
    if (atual.assigned_to) db.prepare(`UPDATE mensagens_agendadas SET status = 'cancelada',
        motivo = 'Cancelada: o lead passou para outra pessoa antes do horário.'
      WHERE lead_id = ? AND user_id = ? AND status = 'pendente'`).run(atual.id, atual.assigned_to);
    // As tarefas da cadência em aberto são trabalho da etapa: vão com o lead.
    db.prepare(`UPDATE tarefas SET user_id = ? WHERE lead_id = ? AND cadencia_passo_id IS NOT NULL AND feito_em IS NULL`)
      .run(novoUserId || null, atual.id);
  });
  aplicar();

  /* O WhatsApp pessoal do antigo dono sai do lead (05/11/2026, services/
     linha-solta.js): a conversa volta para o número da imobiliária, e o que
     ele conversar com o cliente pelo celular daqui em diante não entra mais. */
  soltarLinhaDoAntigo(atual, novoUserId);

  /* O FUNIL SEGUE QUEM ESTÁ COM O LEAD — quando essa pessoa tem um funil
     escolhido.

     É a outra metade da regra de 01/09/2026. Sem ela, o lead entrava no funil
     de pré-atendimento com a atendente e FICAVA lá depois de repassado: o
     corretor abria o kanban dele, no comercial, e o lead que acabou de receber
     não estava em coluna nenhuma.

     Só move quando o destinatário tem `pipeline_entrada` ESCRITO. Vazio
     significa "uso o funil padrão da casa", e mover por causa disso puxaria de
     volta para o padrão um lead que alguém pôs de propósito num funil especial
     — uma mudança silenciosa em quem nunca configurou nada. */
  /* `manterFunil`: o prazo vencido (services/prazo-vencido.js) troca QUEM
     atende, não onde o lead está — devolver à atendente não pode jogá-lo de
     volta para o começo do funil de SDR. */
  const funil = novoUserId && !manterFunil ? mudarParaOFunilDe(atual, novoUserId, quemMandou) : null;
  return { trocou: true, funil };
}

/* SDR NÃO É DESTINO — É SÓ PASSAGEM. (22/09/2026, relatado pelo Ali: "os
   corretores estão automaticamente na etapa da SDR".)

   A trava original, `if (!entrada.proprio) return null`, tratava TODO
   pipeline diferente do padrão do mesmo jeito: "a pessoa pôs este lead aqui
   de propósito, não desfaça". Isso está certo para um lead que o gestor
   moveu de propósito para "Locação" (`MoverParaOutroFunil`, 17/09/2026) — mas
   está errado para o funil de SDR, porque SDR não é um lugar onde um lead
   deveria DESCANSAR: é a sala de espera antes de ir para um corretor. Como
   quase nenhum corretor configura `pipeline_entrada` pessoal (esse campo foi
   pensado para a ATENDENTE, que escolhe SDR para si), `entrada.proprio` dava
   `false` para praticamente todo corretor — e a trava, pensada para proteger
   Locação, acabava prendendo TODO repasse manual dentro do SDR para sempre.
   A automação de "Lead qualificado" (que chama `mover_para_pipeline` ANTES
   de `trocarResponsavel`) escapava dessa doença por acidente; o repasse
   manual pela ficha ou pelo rodízio — o caminho que a SDR usa todo dia — não.

   A regra fica então: sem funil próprio escolhido, o lead só é FORÇADO para
   fora do pipeline atual quando esse pipeline é do TIPO `sdr` — aí ele vai
   para o padrão da casa (`entradaDe` já devolve isso quando `proprio` é
   falso). Qualquer outro tipo (comercial, locação, recaptação, personalizado)
   continua intocado: é exatamente o "alguém pôs aqui de propósito" que a
   trava original queria proteger, só que agora ela sabe distinguir os dois
   casos em vez de tratar os dois como um só. */
function mudarParaOFunilDe(lead, userId, quemMandou) {
  /* O `pipeline_id` vem FRESCO do banco, não do objeto `lead` recebido.

     Na automação de "Lead qualificado", o passo 1 (`mover_para_pipeline`) já
     escreveu um pipeline novo no banco ANTES deste passo rodar — mas o
     objeto `lead` que chega até aqui foi lido no início da chamada, antes de
     qualquer coisa acontecer, e continuaria mostrando o SDR mesmo depois do
     passo 1 já ter tirado o lead de lá. Confiar nele faria esta função
     "encontrar" um SDR que já não existe mais e mover o lead uma segunda
     vez, por cima da escolha explícita que o passo 1 acabou de fazer. */
  const pipelineAtualId = db.prepare("SELECT pipeline_id FROM leads WHERE id = ?").get(lead.id)?.pipeline_id;
  const entrada = entradaDe(lead.org_id, userId);
  // SDR é o do modelo OU o que a atendente escolheu como entrada (01/10/2026):
  // funil de pré-atendimento montado do zero também é SDR.
  const saiuDoSdr = ehFunilDeSdr(lead.org_id, pipelineAtualId);
  if (!entrada.proprio && !saiuDoSdr) return null;          // não escolheu funil, e não estava preso no SDR
  if (entrada.pipeline_id === pipelineAtualId) return null; // já está nele
  if (!entrada.stage_id) return null;                       // funil sem etapa ativa
  moverEtapa({ leadId: lead.id, paraEtapaId: entrada.stage_id, motivo: "automatica", userId: quemMandou });
  const p = db.prepare("SELECT name FROM pipelines WHERE id = ?").get(entrada.pipeline_id);
  console.log(`[movimento] ${lead.name} foi para o funil "${p?.name}" junto com o novo responsável`);
  return { pipeline_id: entrada.pipeline_id, pipeline: p?.name || null, etapa: entrada.nome };
}

/* ===== HISTÓRICO DE ATRIBUIÇÃO, FIEL AO QUE ACONTECEU =====

   (19/09/2026, relatado pelo Ali: "se eu transferir um lead de um corretor
   para o outro, ele não pode sair do relatório do antigo, porque ele teve um
   atendimento feito por aquele antigo... o relatório tem que ser fiel a tudo
   que foi feito.")

   Um relatório de período responde duas perguntas que o estado ATUAL do lead
   não sabe responder:

     "quantos leads PASSARAM pela mão de X entre `de` e `ate`" (recebidos)
     "quantos leads SAÍRAM da mão de X entre `de` e `ate`" (perdidos)

   Filtrar `leads.assigned_to` (o dono de AGORA) errava as duas: um lead
   recebido dia 4 e repassado dia 6 saía do "recebidos" de dia 4 assim que
   alguém abrisse o relatório DEPOIS do repasse — o número de um dia já
   fechado mudava sozinho, para trás, sem ninguém ter mexido em nada naquele
   dia. O relatório deixava de ser um registro do que aconteceu e virava uma
   foto do que é verdade agora.

   `lead_transfers` já registra toda troca de dono — `trocarResponsavel`
   grava uma linha em CADA chamada, e é o único caminho por onde o dono muda
   depois que o lead já tem um (ver o cabeçalho deste arquivo: era 6 rotas
   duplicando o mesmo UPDATE até 01/09/2026, depois uma 7ª achada em
   08/09/2026 — hoje é uma só). Mas `lead_transfers` só nasce a partir da
   SEGUNDA vez que o lead tem dono: a PRIMEIRA atribuição acontece no
   `INSERT` que cria o lead (a catraca já entrega com dono; o cadastro manual
   escolhe um responsável) — é criação, não troca, e não tem "de onde" para
   registrar.

   Por isso o dono de NASCENÇA de cada lead não mora numa coluna própria: ele
   é o `from_user_id` da mais ANTIGA linha de `lead_transfers` do lead, se ele
   já trocou de mão alguma vez — ou o `assigned_to` de agora, se nunca trocou
   (nesse caso "agora" e "no nascimento" são a mesma resposta, porque nada
   mudou desde então). */
/* Com histórico em lead_transfers, o evento de nascença é a CRIAÇÃO do lead
   (é quando o dono de nascença o recebeu). Sem histórico nenhum, cai no mesmo
   COALESCE que o sistema inteiro já usa para "desde quando é dele"
   (assigned_at — carimbado mesmo sem troca de mão registrada, ex.: lead que
   nasce direto com dono; se não tiver, created_at). É o que mantém compatível
   o lead que nunca passou por trocarResponsavel: sem essa segunda metade, um
   assigned_at mais recente que created_at sem linha de transferência (uma
   atribuição direta, sem passar pelo caminho que grava histórico) ficaria
   invisível — o evento voltaria para a data de criação do lead, e não para a
   data em que ele de fato ficou com essa pessoa. */
/* O QUE NÃO É "RECEBER UM LEAD" (07/11/2026, relato do Fernando na VJ: "a
   Blanca recebeu 16 leads hoje se só entraram 10?"). Quatro furos, todos
   inflando o número:

   1. O DONO DE NASCENÇA ERA INVENTADO. Lead que nasce na FILA (sem dono — o
      caso normal quando a IA faz o pré-atendimento) e depois é repassado tem a
      primeira transferência saindo de "ninguém". O COALESCE caía no dono de
      HOJE e criava um segundo "recebido" para ele, na data de criação. Agora:
      com transferência, o dono de nascença é o `from_user_id` dela — nulo é
      "nasceu na fila", e não há evento.
   2. LEAD DA LINHA PESSOAL do corretor nasce dele (ver lead-whatsapp.js): é o
      cliente que já era dele escrevendo no número dele, não lead que a casa
      entregou. Fica fora do nascimento (a primeira mensagem do lead ter
      chegado por uma linha `tipo='corretor'`).
   3. PLANILHA IMPORTADA (`import_id`) é base antiga carregada, não lead que
      chegou hoje.
   4. CARTEIRA REPASSADA EM BLOCO (`lote`, "Passar os leads de uma pessoa para
      outra") e redistribuída porque alguém saiu da equipe (`saida_equipe`):
      é reorganização da gestão — trezentos leads herdados num clique não são
      trezentos leads recebidos.

   E só leads que ainda existem: transferência de lead apagado (conversa
   pessoal) não conta. A contagem por pessoa TIRA OS REPETIDOS
   (`recebidosEm`): o lead que vai e volta para a mesma pessoa no mesmo
   período é UM lead recebido. */
const MOTIVOS_QUE_NAO_SAO_RECEBER = ["lote", "saida_equipe"];
/* GUARDADO POR CONTA (12/11/2026, instabilidade relatada pela Conecta): esta
   conta lê a casa inteira — numa base de 30 mil leads, meio segundo com o
   servidor PARADO —, e Painel, Relatórios, Score, Operação e SDR a pediam a
   cada abertura, inclusive na atualização de minuto em minuto de cada
   aparelho. Com vários corretores no Painel, o servidor não respondia mais
   ninguém (o login ficava em "Entrando…").

   O resultado é guardado e refeito quando muda o que ele lê: a quantidade de
   leads, o dono/hora de atribuição/planilha de algum lead, ou as
   transferências. A IMPRESSÃO custa uma fração da conta. O teto de 60 s cobre
   o caso raro que a impressão não vê (a primeira mensagem de um lead de
   formulário chegando depois pela linha pessoal de alguém) — o mesmo intervalo
   em que as telas já se atualizam sozinhas. Ninguém altera as listas
   devolvidas (só leem e filtram), então devolver a mesma é seguro. */
const GUARDA_EVENTOS = new Map();
const TETO_GUARDA_MS = 60000;
function impressaoDaAtribuicao(orgId) {
  const l = db.prepare(`SELECT COUNT(*) n, TOTAL(COALESCE(assigned_at, 0)) a, TOTAL(LENGTH(COALESCE(assigned_to, ''))) d,
      COUNT(import_id) i, MAX(created_at) c FROM leads WHERE org_id = ?`).get(orgId);
  const t = db.prepare("SELECT COUNT(*) n, MAX(rowid) r FROM lead_transfers WHERE org_id = ?").get(orgId);
  return [l.n, l.a, l.d, l.i, l.c, t.n, t.r].join("|");
}
export function eventosDeAtribuicao(orgId) {
  const imp = impressaoDaAtribuicao(orgId);
  const g = GUARDA_EVENTOS.get(orgId);
  if (g && g.imp === imp && Date.now() - g.em < TETO_GUARDA_MS) return g.valor;
  const valor = calcularEventosDeAtribuicao(orgId);
  GUARDA_EVENTOS.set(orgId, { imp, em: Date.now(), valor });
  return valor;
}
function calcularEventosDeAtribuicao(orgId) {
  const fora = MOTIVOS_QUE_NAO_SAO_RECEBER.map(() => "?").join(",");
  /* OS LEADS DA PESSOA SÃO OS DO KANBAN DELA (25/11/2026, regra do Ali: "se no
     Kanban é registrado um número, esse número tem que vir fiel no relatório").
     "Recebidos" de uma pessoa = leads que ESTÃO com ela e chegaram na mão dela
     no período (`assigned_at`; sem ele, a entrada do lead) — exatamente o que
     o Kanban mostra com a pessoa e o período no filtro (o Kanban usa a mesma
     data quando há pessoa no filtro). Antes contava todo lead que PASSOU pela mão dela
     (cada giro da catraca, cada repasse): o mesmo lead era "recebido" por dez
     corretores, e o cartão não batia com quadro nenhum. `chegou` guarda quando
     o lead ficou com ela, para os tempos de resposta contarem dali.
     `passagens` é a lista antiga (quem passou pela mão de quem): só o
     pré-atendimento a usa, porque o trabalho da atendente É passar adiante. */
  const recebidos = db.prepare(`
    SELECT l.id AS lead_id, COALESCE(l.assigned_at, l.created_at) AS quando, l.assigned_to AS user_id,
      COALESCE(l.assigned_at, l.created_at) AS chegou, 'com_ela' AS como
    FROM leads l WHERE l.org_id = ? AND l.assigned_to IS NOT NULL
    ORDER BY quando`).all(orgId);
  const passagens = db.prepare(`
    SELECT l.id AS lead_id,
      CASE WHEN EXISTS (SELECT 1 FROM lead_transfers t WHERE t.lead_id = l.id)
        THEN l.created_at
        ELSE COALESCE(l.assigned_at, l.created_at)
      END AS quando,
      CASE WHEN EXISTS (SELECT 1 FROM lead_transfers t WHERE t.lead_id = l.id)
        THEN (SELECT t.from_user_id FROM lead_transfers t WHERE t.lead_id = l.id ORDER BY t.created_at ASC, t.rowid ASC LIMIT 1)
        ELSE l.assigned_to
      END AS user_id,
      'nascimento' AS como
    FROM leads l WHERE l.org_id = ? AND l.import_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM canais c WHERE c.org_id = l.org_id AND c.tipo = 'corretor'
        AND c.id = (SELECT m.canal_id FROM messages m WHERE m.lead_id = l.id ORDER BY m.created_at ASC LIMIT 1))
    UNION ALL
    SELECT t.lead_id, t.created_at AS quando, t.to_user_id AS user_id, COALESCE(t.trigger_reason, '') AS como
    FROM lead_transfers t JOIN leads l ON l.id = t.lead_id AND l.org_id = t.org_id
    WHERE t.org_id = ? AND t.to_user_id IS NOT NULL AND COALESCE(t.trigger_reason, '') NOT IN (${fora})
  `).all(orgId, orgId, ...MOTIVOS_QUE_NAO_SAO_RECEBER).filter(e => e.user_id)
    .sort((a, b) => a.quando - b.quando);

  /* "Perdido" aqui é ownership saindo da mão de alguém — nada a ver com a
     etapa "Perdido" do funil (aquilo é negócio que não fechou; isto é lead
     que foi para outra pessoa, vendido ou não). `motivo` vai junto porque nem
     toda saída é a mesma coisa: `trocarResponsavel` grava `mao` (decisão de
     gente), `automatica` (a etapa configurada redistribuiu sozinha) e
     `saida_equipe` (a pessoa saiu da imobiliária e os leads dela foram
     redistribuídos) — quem lê decide o que entra em cada pergunta. */
  const perdidos = db.prepare(`
    SELECT t.lead_id, t.created_at AS quando, t.from_user_id AS user_id, t.trigger_reason AS motivo
    FROM lead_transfers t JOIN leads l ON l.id = t.lead_id AND l.org_id = t.org_id
    WHERE t.org_id = ? AND t.from_user_id IS NOT NULL
  `).all(orgId);

  for (const e of passagens) e.chegou = e.quando;
  return { recebidos, passagens, perdidos };
}

/* Os leads que CHEGARAM na mão de uma pessoa no período — um por lead (o
   primeiro momento em que chegou). É a conta única de "recebidos": Relatórios,
   Painel, Operação (Equipe), Score e Indicadores do SDR leem daqui. */
export function passagensEm(eventos, userId, de, ate) {
  const vistos = new Set();
  return noPeriodo(eventos.passagens, userId, de, ate).filter(e => {
    if (vistos.has(e.lead_id)) return false;
    vistos.add(e.lead_id); return true;
  });
}
export function recebidosEm(eventos, userId, de, ate) {
  const vistos = new Set();
  return noPeriodo(eventos.recebidos, userId, de, ate).filter(e => {
    if (vistos.has(e.lead_id)) return false;
    vistos.add(e.lead_id); return true;
  });
}

// Conta os eventos de uma lista (recebidos OU perdidos) para uma pessoa, num
// intervalo — a mesma pergunta, feita várias vezes por `reports.routes.js` e
// `services/score.js`. Função só para as duas nunca voltarem a divergir.
//
// Os eventos são separados por pessoa UMA vez por lista (28/09/2026, teste de
// carga): percorrer a lista inteira para cada pessoa, numa imobiliária com 70
// corretores e 30 mil leads, gastava meio segundo por relatório — com o
// servidor parado. A ordem dentro de cada pessoa é a da lista original.
const porPessoa = new WeakMap();
export const noPeriodo = (eventos, userId, de, ate) => {
  let indice = porPessoa.get(eventos);
  if (!indice) {
    indice = new Map();
    for (const e of eventos) {
      if (!indice.has(e.user_id)) indice.set(e.user_id, []);
      indice.get(e.user_id).push(e);
    }
    porPessoa.set(eventos, indice);
  }
  return (indice.get(userId) || []).filter(e => e.quando >= de && e.quando <= ate);
};

/* Por onde o lead passou: funil, etapa e dono, em ordem. É o que a ficha mostra
   quando alguém pergunta "de onde veio este atendimento". */
export const transferenciasDoLead = (leadId) => db.prepare(`
  SELECT t.*, de.name AS de_nome, para.name AS para_nome,
         pde.name AS pipeline_de, ppara.name AS pipeline_para, q.name AS quem
  FROM lead_transfers t
  LEFT JOIN users de ON de.id = t.from_user_id
  LEFT JOIN users para ON para.id = t.to_user_id
  LEFT JOIN users q ON q.id = t.triggered_by_user_id
  LEFT JOIN pipelines pde ON pde.id = t.from_pipeline_id
  LEFT JOIN pipelines ppara ON ppara.id = t.to_pipeline_id
  WHERE t.lead_id = ? ORDER BY t.created_at DESC`).all(leadId);

/* QUEM ESTÁ COM O LEAD FALOU COM O CLIENTE (07/11/2026, pedido do Fernando:
   "quando o corretor coletar o lead na etapa de roleta, mover para LEAD").
   Chamado em todo envio de gente pelo CRM (texto, arquivo, imóvel,
   localização) e no registro de ligação. Se a etapa em que o lead está tem
   "ao pegar, mover para", e quem falou é o dono, o lead vai para lá — pela
   porta de sempre (`moverLead`). Nunca lança: falar com o cliente não pode
   falhar por causa disto. */
export function aoFalarComOCliente(leadId, userId) {
  try {
    if (!userId) return null;
    const lead = db.prepare("SELECT id, org_id, stage_id, assigned_to, assigned_at, created_at FROM leads WHERE id = ?").get(leadId);
    if (!lead || !lead.stage_id || lead.assigned_to !== userId) return null;
    /* SÓ O PRIMEIRO CONTATO (14/12/2026, Chiabai: leads avançando sozinhos).
       A regra dizia "pela primeira vez", mas movia a CADA mensagem do dono
       com o lead naquela etapa: o lead que a gestão devolvia à etapa voltava
       a avançar na mensagem seguinte, e duas etapas seguidas com a regra
       empurravam o lead uma etapa por mensagem. Agora vale só o primeiro
       contato do dono desde que recebeu o lead (a mensagem ou ligação que
       acabou de acontecer é a única). */
    const desde = lead.assigned_at || lead.created_at || 0;
    const contatos =
      db.prepare("SELECT COUNT(*) AS n FROM messages WHERE lead_id = ? AND direction = 'out' AND from_user_id = ? AND created_at >= ?").get(leadId, userId, desde).n +
      db.prepare("SELECT COUNT(*) AS n FROM ligacoes WHERE lead_id = ? AND user_id = ? AND created_at >= ?").get(leadId, userId, desde).n;
    if (contatos > 1) return null;
    const etapa = db.prepare("SELECT automation_config FROM pipeline_stages WHERE id = ?").get(lead.stage_id);
    let cfg = {};
    try { cfg = JSON.parse(etapa?.automation_config || "{}") || {}; } catch (e) { cfg = {}; }
    if (!cfg.ao_pegar_mover_para || cfg.ao_pegar_mover_para === lead.stage_id) return null;
    return moverLead({ leadId, paraEtapaId: cfg.ao_pegar_mover_para, motivo: "automatica", userId, forcar: true });
  } catch (e) {
    console.error("[ao-pegar] não movi o lead:", e.message);
    return null;
  }
}
