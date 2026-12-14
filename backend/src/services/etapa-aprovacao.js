/* AVANÇO DE ETAPA SEM CONVERSA PEDE APROVAÇÃO DA GESTÃO (14/12/2026, pedido do
   Ali depois do caso da Chiabai: o corretor jogava o lead para "EM
   ATENDIMENTO" sem o cliente ter respondido, voltava, e o funil e a catraca
   ficavam com uma leitura falsa).

   Com a opção ligada na conta (`orgs.etapa_aprovacao`), quando quem NÃO
   supervisiona (o corretor) avança o lead para uma etapa mais adiante do
   mesmo funil e ainda não houve conversa com o cliente desde que o lead
   chegou na mão dele, o lead fica onde está e nasce um pedido. A gestão que
   enxerga o lead (o gerente do corretor é avisado no celular) aprova — e aí o
   lead vai, pela porta de sempre — ou recusa.

   "Houve conversa" = o cliente escreveu, alguém da equipe escreveu (inclusive
   direto no WhatsApp, que chega sem autor) ou o corretor registrou ligação.
   Disparo, automação e IA não contam. Voltar etapa, ir para perda e trocar de
   funil não pedem nada. */
import db from "../db.js";
import { randomUUID } from "crypto";
import { supervisiona, podeVerLead } from "../auth.js";
import { semDisparo } from "./marca-disparo.js";
import { ASSINATURA_ROBO } from "./robo.js";
import { gerenteDe } from "./catracas.js";
import { avisar } from "./push.js";
import { moverLead } from "./movimento.js";

export const ligada = (orgId) => !!db.prepare("SELECT etapa_aprovacao FROM orgs WHERE id = ?").get(orgId)?.etapa_aprovacao;
export const ligar = (orgId, sim) => db.prepare("UPDATE orgs SET etapa_aprovacao = ? WHERE id = ?").run(sim ? 1 : null, orgId);

const etapa = (id) => id ? db.prepare("SELECT id, pipeline_id, name, ordem, status_type FROM pipeline_stages WHERE id = ?").get(id) : null;

export function houveConversa(lead) {
  const desde = lead.assigned_at || lead.created_at || 0;
  const msg = db.prepare(`SELECT 1 FROM messages x WHERE x.lead_id = ? AND x.created_at >= ?
    AND (x.direction = 'in' OR (x.direction = 'out' AND (x.from_user_id IS NOT NULL
      OR (${semDisparo("x.")} AND COALESCE(x.from_name, '') <> ?)))) LIMIT 1`).get(lead.id, desde, ASSINATURA_ROBO);
  if (msg) return true;
  return !!db.prepare("SELECT 1 FROM ligacoes WHERE lead_id = ? AND created_at >= ? LIMIT 1").get(lead.id, desde);
}

/* Precisa de aprovação? Só para o avanço de quem não supervisiona, no mesmo
   funil, para uma etapa aberta mais adiante, e sem conversa. */
export function precisaAprovacao(user, lead, destino) {
  if (!user || supervisiona(user) || !lead || !destino || !ligada(lead.org_id)) return false;
  const atual = etapa(lead.stage_id);
  if (!atual || atual.pipeline_id !== destino.pipeline_id) return false;
  if ((destino.status_type || "aberto") !== "aberto") return false;
  if ((destino.ordem ?? 0) <= (atual.ordem ?? 0)) return false;
  return !houveConversa(lead);
}

export function pedir(user, lead, destino) {
  db.prepare("UPDATE etapa_pedidos SET status = 'vencido', decidido_em = ? WHERE lead_id = ? AND status = 'pendente'").run(Date.now(), lead.id);
  const id = "ep_" + randomUUID();
  db.prepare(`INSERT INTO etapa_pedidos (id,org_id,lead_id,de_stage_id,para_stage_id,pedido_por,created_at)
    VALUES (?,?,?,?,?,?,?)`).run(id, lead.org_id, lead.id, lead.stage_id, destino.id, user.id, Date.now());
  const g = gerenteDe(lead.org_id, lead.assigned_to || user.id);
  if (g && g !== user.id) avisar(g, { titulo: "Aprovar mudança de etapa",
    corpo: `${user.name} quer mover ${lead.name} para "${destino.name}" sem ter falado com o cliente.`, leadId: lead.id }).catch(() => {});
  return { pendente: true, pedido_id: id, etapa: destino.name,
    aviso: `Ainda não houve conversa com o cliente. O pedido para mover para "${destino.name}" foi para a aprovação do gestor.` };
}

const linha = (p) => {
  const de = etapa(p.de_stage_id), para = etapa(p.para_stage_id);
  return { id: p.id, lead_id: p.lead_id, lead_nome: p.lead_nome, pedido_por: p.pedido_por, pedido_por_nome: p.pedido_por_nome,
    de: de?.name || null, para: para?.name || null, created_at: p.created_at };
};

export function pedidoDoLead(leadId) {
  const p = db.prepare(`SELECT ep.*, u.name pedido_por_nome, l.name lead_nome FROM etapa_pedidos ep
    JOIN users u ON u.id = ep.pedido_por JOIN leads l ON l.id = ep.lead_id
    WHERE ep.lead_id = ? AND ep.status = 'pendente' ORDER BY ep.created_at DESC LIMIT 1`).get(leadId);
  return p ? linha(p) : null;
}

export function pendentes(user) {
  if (!supervisiona(user)) return [];
  const ps = db.prepare(`SELECT ep.*, u.name pedido_por_nome, l.name lead_nome FROM etapa_pedidos ep
    JOIN users u ON u.id = ep.pedido_por JOIN leads l ON l.id = ep.lead_id
    WHERE ep.org_id = ? AND ep.status = 'pendente' ORDER BY ep.created_at LIMIT 200`).all(user.org_id);
  return ps.filter(p => podeVerLead(user, db.prepare("SELECT * FROM leads WHERE id = ?").get(p.lead_id))).map(linha);
}

export function decidir(user, pedidoId, aprovar) {
  const p = db.prepare("SELECT * FROM etapa_pedidos WHERE id = ? AND org_id = ?").get(pedidoId, user.org_id);
  if (!p) return { status: 404, error: "Pedido não encontrado." };
  if (p.status !== "pendente") return { status: 409, error: "Este pedido já foi decidido." };
  const lead = db.prepare("SELECT * FROM leads WHERE id = ?").get(p.lead_id);
  if (!supervisiona(user) || !podeVerLead(user, lead)) return { status: 403, error: "Só a gestão que acompanha este lead decide." };
  const fechar = (status) => db.prepare("UPDATE etapa_pedidos SET status = ?, decidido_por = ?, decidido_em = ? WHERE id = ?")
    .run(status, user.id, Date.now(), p.id);
  if (lead.stage_id !== p.de_stage_id) { fechar("vencido"); return { status: 409, error: "O lead mudou de etapa depois do pedido. Nada foi feito." }; }
  const para = etapa(p.para_stage_id);
  if (!aprovar) {
    fechar("recusado");
    avisar(p.pedido_por, { titulo: "Mudança de etapa recusada", corpo: `${lead.name} continua em "${etapa(p.de_stage_id)?.name || "a etapa atual"}".`, leadId: lead.id }).catch(() => {});
    return { ok: true, recusado: true };
  }
  const r = moverLead({ leadId: lead.id, paraEtapaId: p.para_stage_id, motivo: "mao", userId: p.pedido_por });
  if (r.erro) return { status: 400, error: r.erro };
  if (r.bloqueado) return { status: 422, ...r };
  fechar("aprovado");
  avisar(p.pedido_por, { titulo: "Mudança de etapa aprovada", corpo: `${lead.name} foi para "${para?.name}".`, leadId: lead.id }).catch(() => {});
  return { ok: true, ...r };
}
