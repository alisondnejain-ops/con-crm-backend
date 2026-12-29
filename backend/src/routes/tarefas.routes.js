/* Tarefas agendadas de um lead.

   "Ligar terça de manhã", "levar a pasta na Caixa", "confirmar a visita de
   sábado". Antes isso vivia na cabeça do corretor ou num papel na mesa: a
   gestão não tinha como saber o que estava combinado sem perguntar, e o
   corretor não tinha onde olhar de manhã.

   Deliberadamente pequeno. Não é agenda, não tem repetição, não tem lembrete
   por e-mail: é um compromisso com data e hora, preso ao lead, que dá para
   marcar como feito. O que interessa no card do funil é uma coisa só — tem
   tarefa marcada, e ela já venceu?

   A tarefa nasce de quem está com o lead, mas a supervisão também marca: é
   comum o gestor combinar algo na reunião e precisar deixar registrado para o
   corretor. */

import { Router } from "express";
import { randomUUID } from "crypto";
import db, { emLotes } from "../db.js";
import { authRequired, podeVerLead, supervisiona } from "../auth.js";

const TIPOS = new Set(["visita", "videochamada"]);
import { eventoDaTarefa, apagarEvento, moverEvento } from "../services/google-agenda.js";

/* DOIS routers, com caminhos EXPLÍCITOS na hora de montar.

   Este arquivo já foi montado como `app.use(cobrando, tarefasRoutes)` — sem
   caminho. Sem caminho, o middleware de login passa a valer para TODA rota
   registrada depois dele no server.js, e as que vinham depois eram os webhooks
   da Meta e da Orkesio. Resultado: todo lead que chegava pelo WhatsApp levava
   401 e era descartado.

   O comentário logo acima daquela linha no server.js avisava exatamente isso.
   Por isso agora são dois routers com prefixo próprio: montar errado deixa de
   ser possível sem mudar o prefixo de propósito. */
const r = Router();          // montado em /leads
r.use(authRequired);
const rt = Router();         // montado em /tarefas
rt.use(authRequired);

const doLead = (id) => db.prepare("SELECT * FROM leads WHERE id = ?").get(id);

/* LEMBRETE ANTES DA TAREFA (05/12/2026, pedido do Ali: "etapa Agendamento,
   alerta 1 hora antes da visita"). Escolha da tarefa > padrão da etapa em que
   o lead está > visita e videochamada com 1 hora. 0 = sem lembrete. */
export const LEMBRETES = [0, 15, 30, 60, 120, 1440];
function lembreteDe(body, lead, tipo) {
  if (body?.lembrar_min !== undefined && body?.lembrar_min !== null && body?.lembrar_min !== "") {
    const n = Number(body.lembrar_min);
    if (!LEMBRETES.includes(n)) return { erro: "Escolha quando lembrar." };
    return { valor: n || null };
  }
  const daEtapa = lead.stage_id ? db.prepare("SELECT lembrete_min FROM pipeline_stages WHERE id = ?").get(lead.stage_id)?.lembrete_min : null;
  if (daEtapa) return { valor: daEtapa };
  return { valor: tipo ? 60 : null };
}

export const listar = (leadId) => db.prepare(`
  SELECT t.id, t.titulo, t.quando, t.feito_em, t.user_id, u.name AS de_quem,
    t.google_event_id IS NOT NULL AS na_agenda, t.google_meet AS meet, t.google_erro AS agenda_erro,
    t.cadencia_passo_id IS NOT NULL AS da_cadencia, t.criterio, t.instrucao, t.concluida_por, t.evidencia,
    t.tipo, t.produto_id, p.titulo AS produto_titulo, t.lembrar_min
  FROM tarefas t LEFT JOIN users u ON u.id = t.user_id
  LEFT JOIN produtos p ON p.id = t.produto_id AND p.org_id = t.org_id
  WHERE t.lead_id = ? ORDER BY t.feito_em IS NOT NULL, t.quando ASC`).all(leadId);

r.get("/:id/tarefas", (req, res) => {
  const lead = doLead(req.params.id);
  if (!podeVerLead(req.user, lead)) return res.status(403).json({ error: "Este lead não está com você" });
  res.json({ tarefas: listar(lead.id) });
});

r.post("/:id/tarefas", async (req, res) => {
  const lead = doLead(req.params.id);
  if (!podeVerLead(req.user, lead)) return res.status(403).json({ error: "Este lead não está com você" });

  const titulo = String(req.body?.titulo || "").replace(/\s+/g, " ").trim().slice(0, 120);
  if (!titulo) return res.status(400).json({ error: "Escreva o que precisa ser feito." });

  /* Sem data a tarefa vira lista de desejos: some no meio das outras e ninguém
     sabe quando cobrar. A data é o que a torna cobrável. */
  const quando = new Date(req.body?.quando || "").getTime();
  if (!isFinite(quando)) return res.status(400).json({ error: "Informe o dia e a hora da tarefa." });

  /* A tarefa é de quem está com o lead, não de quem a escreveu. O gestor que
     combina algo na reunião está criando trabalho para o corretor — se ficasse
     no nome do gestor, não apareceria para quem tem que fazer. */
  let dono = lead.assigned_to || req.user.id;
  /* Quem supervisiona pode pôr a tarefa no nome de outra pessoa ativa da
     conta (a visita que outro corretor faz no plantão). O corretor, não. */
  if (req.body?.user_id && req.body.user_id !== dono && supervisiona(req.user)) {
    const u = db.prepare("SELECT id FROM users WHERE id = ? AND org_id = ? AND status = 'ativo'").get(req.body.user_id, lead.org_id);
    if (!u) return res.status(400).json({ error: "Essa pessoa não está ativa nesta conta." });
    dono = u.id;
  }
  const tipo = TIPOS.has(req.body?.tipo) ? req.body.tipo : null;
  let produto = null;
  if (req.body?.produto_id) {
    const p = db.prepare("SELECT id FROM produtos WHERE id = ? AND org_id = ?").get(req.body.produto_id, lead.org_id);
    if (!p) return res.status(400).json({ error: "Imóvel não encontrado nesta conta." });
    produto = p.id;
  }
  const lembrete = lembreteDe(req.body, lead, tipo);
  if (lembrete.erro) return res.status(400).json({ error: lembrete.erro });
  const id = "tf_" + randomUUID();
  db.prepare(`INSERT INTO tarefas (id,org_id,lead_id,user_id,criado_por,titulo,quando,tipo,produto_id,created_at,lembrar_min)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(id, lead.org_id, lead.id, dono, req.user.id, titulo, quando, tipo, produto, Date.now(), lembrete.valor);
  /* Com o Google ligado por quem é a tarefa, ela vira evento na agenda dele
     (e, se pedido, com link do Meet). Nunca impede a tarefa de existir. */
  const agenda = await eventoDaTarefa(id, { meet: !!req.body?.meet });
  res.json({ ok: true, tarefas: listar(lead.id), agenda });
});

// Marcar como feita, desmarcar, ou mudar o texto e a data.
rt.patch("/:id", (req, res) => {
  const t = db.prepare("SELECT * FROM tarefas WHERE id = ?").get(req.params.id);
  if (!t) return res.status(404).json({ error: "Tarefa não encontrada." });
  const lead = doLead(t.lead_id);
  if (!podeVerLead(req.user, lead)) return res.status(403).json({ error: "Este lead não está com você" });

  const campos = [], valores = [];
  if (req.body?.feito !== undefined) {
    campos.push("feito_em = ?"); valores.push(req.body.feito ? Date.now() : null);
    /* A conclusão à mão fica registrada como tal, com quem marcou (CETRO 10):
       numa tarefa da cadência é o que separa "o sistema viu a ligação" de
       "alguém disse que ligou". */
    campos.push("concluida_por = ?", "concluida_user = ?", "evidencia = ?");
    valores.push(req.body.feito ? "manual" : null, req.body.feito ? req.user.id : null, req.body.feito ? "marcada à mão" : null);
  }
  if (req.body?.titulo !== undefined) {
    const titulo = String(req.body.titulo).replace(/\s+/g, " ").trim().slice(0, 120);
    if (!titulo) return res.status(400).json({ error: "Escreva o que precisa ser feito." });
    campos.push("titulo = ?"); valores.push(titulo);
  }
  if (req.body?.quando !== undefined) {
    const quando = new Date(req.body.quando).getTime();
    if (!isFinite(quando)) return res.status(400).json({ error: "Data inválida." });
    campos.push("quando = ?", "lembrete_enviado_em = NULL", "vencida_avisada_em = NULL"); valores.push(quando);
  }
  if (req.body?.lembrar_min !== undefined) {
    const n = Number(req.body.lembrar_min || 0);
    if (!LEMBRETES.includes(n)) return res.status(400).json({ error: "Escolha quando lembrar." });
    campos.push("lembrar_min = ?", "lembrete_enviado_em = NULL"); valores.push(n || null);
  }
  if (!campos.length) return res.status(400).json({ error: "Nada para mudar." });

  db.prepare(`UPDATE tarefas SET ${campos.join(", ")} WHERE id = ?`).run(...valores, t.id);
  if (req.body?.quando !== undefined || req.body?.titulo !== undefined) moverEvento(t.id).catch(() => {});
  res.json({ ok: true, tarefas: listar(t.lead_id) });
});

rt.delete("/:id", (req, res) => {
  const t = db.prepare("SELECT * FROM tarefas WHERE id = ?").get(req.params.id);
  if (!t) return res.status(404).json({ error: "Tarefa não encontrada." });
  const lead = doLead(t.lead_id);
  if (!podeVerLead(req.user, lead)) return res.status(403).json({ error: "Este lead não está com você" });
  apagarEvento(t).catch(() => {});
  db.prepare("DELETE FROM tarefas WHERE id = ?").run(t.id);
  res.json({ ok: true, tarefas: listar(t.lead_id) });
});

/* O resumo que o FUNIL usa: por lead, quantas tarefas estão em aberto e qual é
   a próxima. Uma consulta para a imobiliária inteira — uma por card deixaria o
   funil lento assim que a base crescesse. */
export function tarefasAbertasPorLead(orgId, ids = null) {
  // Com `ids`, só destes leads (a lista que manda só o que mudou).
  const ler = (sql) => ids
    ? emLotes(ids, (m, lote) => db.prepare(sql(`AND lead_id IN (${m})`)).all(orgId, ...lote))
    : db.prepare(sql("")).all(orgId);
  const linhas = ler((f) => `
    SELECT lead_id, COUNT(*) AS abertas, MIN(quando) AS proxima,
      MAX(CASE WHEN cadencia_passo_id IS NULL THEN quando END) AS ultima
    FROM tarefas WHERE org_id = ? AND feito_em IS NULL ${f}
    GROUP BY lead_id`);
  const titulos = ler((f) => `
    SELECT lead_id, titulo, quando FROM tarefas
    WHERE org_id = ? AND feito_em IS NULL ${f} ORDER BY quando ASC`);
  const primeiro = new Map();
  for (const t of titulos) if (!primeiro.has(t.lead_id)) primeiro.set(t.lead_id, t.titulo);
  return new Map(linhas.map(l => [l.lead_id, {
    abertas: l.abertas, proxima: l.proxima, titulo: primeiro.get(l.lead_id) || null,
    // "Já passou da hora" é o que muda a cor do card. Calculado aqui para a
    // tela não precisar repetir a regra.
    atrasada: l.proxima < Date.now(),
    // Há alguma marcada para agora ou depois? É o que segura o prazo da etapa
    // (`slaDoLead` com `segura`) — a mesma régua do repasse por prazo vencido.
    // A tarefa da CADÊNCIA não segura o prazo (CETRO 10): só a marcada por alguém.
    futura: l.ultima != null && l.ultima >= Date.now(),
  }]));
}

export default r;
export { rt as tarefasPorId };
