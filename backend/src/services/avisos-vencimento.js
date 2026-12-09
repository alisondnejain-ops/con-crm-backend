/* AVISOS DE VENCIMENTO PARA O CORRETOR (05/12/2026, pedido do Ali).

   1. PRAZO DA ETAPA VENCIDO: a etapa com "Avisar o corretor quando vencer"
      (pipeline_stages.avisar_vencido = 1) manda UM aviso ao dono do lead
      quando o prazo vence — vale junto com qualquer consequência (só marcar
      inclusive). Não repete: `leads.prazo_avisado_em` guarda quando avisou, e
      só vale avisar de novo depois de uma conversa nova (ou de o lead mudar de
      dono ou de etapa), quando o prazo volta a contar e vence outra vez. O que
      segura o prazo segura o aviso: tarefa marcada para o futuro e a conversa
      que o cliente só encerrou ("ok", 👍).

   2. TAREFA VENCIDA: vale para a conta toda (decisão do Ali). Um aviso ao dono
      da tarefa na hora em que ela vence (`tarefas.vencida_avisada_em`). Só
      olha as que venceram nas últimas 2 horas: subir esta versão não pode
      disparar o acúmulo de meses de tarefas antigas no celular de ninguém.

   Os dois rodam no batimento de minuto (server.js, AVISOS_VENCIMENTO=0
   desliga) e nunca lançam. */
import db from "../db.js";
import { avisar } from "./push.js";

const JANELA_TAREFA = 2 * 3600000;

/* De quando o prazo conta: a mesma base do card (última conversa, entrada na
   etapa ou chegada do lead) — e também a chegada ao dono atual. */
const baseDoPrazo = (l) => Math.max(l.last_interaction_at || l.stage_entered_at || l.created_at || 0, l.assigned_at || 0, l.stage_entered_at || 0);

export function prazosParaAvisar(orgId, agora = Date.now()) {
  const linhas = db.prepare(`SELECT l.id, l.name, l.assigned_to, l.last_interaction_at, l.stage_entered_at, l.created_at,
      l.assigned_at, l.prazo_avisado_em, s.sla_minutes, s.name etapa_nome
    FROM leads l JOIN pipeline_stages s ON s.id = l.stage_id JOIN users u ON u.id = l.assigned_to
    WHERE l.org_id = ? AND s.avisar_vencido = 1 AND s.sla_minutes > 0 AND s.is_active = 1
      AND COALESCE(s.status_type, 'aberto') NOT IN ('ganho', 'perdido')
      AND l.closed_at IS NULL AND l.sale_date IS NULL AND l.conversa_encerrada_em IS NULL
      AND u.status = 'ativo' AND COALESCE(u.master, 0) = 0`).all(orgId);
  const tarefaFutura = db.prepare("SELECT 1 FROM tarefas WHERE lead_id = ? AND feito_em IS NULL AND quando >= ? AND cadencia_passo_id IS NULL LIMIT 1");
  return linhas.filter(l => {
    const base = baseDoPrazo(l);
    if (base + l.sla_minutes * 60000 > agora) return false;
    if (l.prazo_avisado_em && l.prazo_avisado_em >= base) return false;
    return !tarefaFutura.get(l.id, agora);
  });
}

export function tarefasParaAvisar(orgId, agora = Date.now()) {
  return db.prepare(`SELECT t.id, t.titulo, t.user_id, t.lead_id, l.name lead_nome
    FROM tarefas t JOIN users u ON u.id = t.user_id LEFT JOIN leads l ON l.id = t.lead_id
    WHERE t.org_id = ? AND t.feito_em IS NULL AND t.vencida_avisada_em IS NULL
      AND t.quando <= ? AND t.quando >= ? AND u.status = 'ativo' AND COALESCE(u.master, 0) = 0`)
    .all(orgId, agora, agora - JANELA_TAREFA);
}

/* 3. LEMBRETE ANTES DA TAREFA (tarefas.lembrar_min): chegou a hora do
   lembrete e a tarefa ainda não aconteceu nem foi feita. Uma vez só; mudar a
   hora ou o lembrete rearma (rota PATCH). */
export function lembretesParaAvisar(orgId, agora = Date.now()) {
  return db.prepare(`SELECT t.id, t.titulo, t.user_id, t.lead_id, t.quando, t.lembrar_min, l.name lead_nome, p.titulo produto
    FROM tarefas t JOIN users u ON u.id = t.user_id LEFT JOIN leads l ON l.id = t.lead_id
    LEFT JOIN produtos p ON p.id = t.produto_id AND p.org_id = t.org_id
    WHERE t.org_id = ? AND t.feito_em IS NULL AND t.lembrete_enviado_em IS NULL AND t.lembrar_min > 0
      AND t.quando > ? AND t.quando - t.lembrar_min * 60000 <= ?
      AND u.status = 'ativo' AND COALESCE(u.master, 0) = 0`).all(orgId, agora, agora);
}
const hora = (t) => new Date(t).toLocaleString("pt-BR", { timeZone: "America/Recife", hour: "2-digit", minute: "2-digit" });
const antes = (m) => m >= 1440 ? "amanhã" : m >= 60 ? `em ${m / 60} h` : `em ${m} min`;

export function avisarVencimentos(orgId, agora = Date.now()) {
  const feitos = { prazos: 0, tarefas: 0, lembretes: 0 };
  for (const t of lembretesParaAvisar(orgId, agora)) {
    db.prepare("UPDATE tarefas SET lembrete_enviado_em = ? WHERE id = ?").run(agora, t.id);
    avisar(t.user_id, { titulo: `Lembrete: ${antes(t.lembrar_min)}, às ${hora(t.quando)}`,
      corpo: `${t.lead_nome ? t.lead_nome + ": " : ""}${t.titulo}${t.produto && !String(t.titulo).includes(t.produto) ? " · " + t.produto : ""}`,
      tipo: "tarefa", leadId: t.lead_id || undefined }).catch(() => {});
    feitos.lembretes++;
  }
  for (const l of prazosParaAvisar(orgId, agora)) {
    db.prepare("UPDATE leads SET prazo_avisado_em = ? WHERE id = ?").run(agora, l.id);
    avisar(l.assigned_to, { titulo: "Prazo da etapa vencido", corpo: `${l.name}: o prazo da etapa ${l.etapa_nome} venceu.`, tipo: "prazo", leadId: l.id }).catch(() => {});
    feitos.prazos++;
  }
  for (const t of tarefasParaAvisar(orgId, agora)) {
    db.prepare("UPDATE tarefas SET vencida_avisada_em = ? WHERE id = ?").run(agora, t.id);
    avisar(t.user_id, { titulo: "Tarefa vencida", corpo: `${t.lead_nome ? t.lead_nome + ": " : ""}${t.titulo}`, tipo: "tarefa", leadId: t.lead_id || undefined }).catch(() => {});
    feitos.tarefas++;
  }
  return feitos;
}

export function avisarVencimentosEmTodas(agora = Date.now()) {
  for (const o of db.prepare("SELECT id FROM orgs").all()) {
    try { avisarVencimentos(o.id, agora); }
    catch (e) { console.error("[avisos] erro na conta:", e.message); }
  }
}
