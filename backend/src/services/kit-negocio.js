/* A CONTA DE OUTRO RAMO (22/12/2026, pedido do Ali: "o CETRO para outros
   formatos além do imobiliário… um link que uma clínica vai criar uma conta e
   configurar do seu modo… ao criar a conta o cliente fala com uma IA e ela
   configura tudo para o negócio dele").

   A conta é uma imobiliária por dentro (empresa com equipe: recepção,
   consultoras e gestor) e `orgs.negocio` guarda o ramo que o dono escreveu
   ("Clínica de estética"). Com ele:
   - saem Imóveis (com os portais), Plantão, a simulação de financiamento, o
     "Enviar imóvel" e o imóvel de interesse da ficha;
   - "Corretor(a)" aparece como "Consultor(a)" (só o rótulo);
   - a palavra-chave não recomenda etapa (as palavras são do funil imobiliário);
   - nasce UM funil simples, "Atendimento", com os marcos já escolhidos, para a
     conta funcionar antes de qualquer conversa;
   - as mensagens prontas nascem genéricas (as de imobiliária não servem).

   O resto quem monta é a conversa com o assistente (services/assistente.js →
   bloco MONTAGEM): ele pergunta como o negócio funciona e cria os funis, as
   etapas, os campos, as etiquetas, as mensagens e a ordem do Painel pelas
   mesmas rotas da tela. Quando termina, grava `negocio_montado_em`.

   Idempotente: cada peça é procurada pelo nome antes de nascer. */

import db from "../db.js";
import { randomUUID } from "crypto";
import { criarPipeline, inserirEtapa } from "./pipelines.js";
import { TRIAL_DIAS } from "./assinatura.js";
import { MENSAGENS_IMOBILIARIA } from "./mensagens-padrao.js";

// O teste da conta de outro ramo: os mesmos dias do teste de sempre, sem cartão.
export const TRIAL_DIAS_NEGOCIO = TRIAL_DIAS;

const chave = (t) => String(t || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();

export function ramoDe(texto) {
  const r = String(texto || "").replace(/\s+/g, " ").trim().slice(0, 60);
  return r.length >= 2 ? r : null;
}

export function negocioDa(orgId) {
  return db.prepare("SELECT negocio FROM orgs WHERE id = ?").get(orgId)?.negocio || null;
}

/* O funil de partida. Os marcos vêm escolhidos para o Painel e os Relatórios
   contarem do primeiro dia, com qualquer nome que a conversa der às etapas. */
const FUNIL = {
  nome: "Atendimento",
  descricao: "Do primeiro contato ao fechamento. O assistente ajusta as etapas ao seu negócio.",
  etapas: [
    { name: "Novo contato", color: "#64748B", sla_minutes: 60 },
    { name: "Em conversa", color: "#0E8F6E", sla_minutes: 1440 },
    { name: "Qualificado", color: "#2563EB", sla_minutes: 1440, marco: "qualificado" },
    { name: "Agendado", color: "#7C3AED", sla_minutes: 2880, marco: "agendado" },
    { name: "Atendido", color: "#D97706", sla_minutes: 2880, marco: "visita" },
    { name: "Proposta", color: "#0891B2", sla_minutes: 4320, marco: "proposta" },
    { name: "Fechado", color: "#16A34A", status_type: "ganho" },
    { name: "Perdido", color: "#9CA3AF", status_type: "perdido" },
  ],
};

const MENSAGENS = [
  ["Boas-vindas", "Olá, {nome}! Tudo bem? Recebemos o seu contato e vou te ajudar. Me conta o que você procura?"],
  ["Agendar", "{nome}, posso agendar um horário para você? Qual dia e período ficam melhores?"],
  ["Confirmar horário", "Oi, {nome}! Passando para confirmar o seu horário. Está tudo certo?"],
  ["Retorno", "Oi, {nome}! Ficou alguma dúvida? Estou à disposição."],
];

/* EMPRESA DE OBRA (01/01/2027): material e entrega, não horário marcado. */
const RAMO_OBRA = "obra, jazida e máquinas";
const MENSAGENS_OBRA = [
  MENSAGENS[0],
  ["Dados da entrega", "{nome}, me passa por favor: o material, a quantidade e o endereço da entrega?"],
  ["Confirmar entrega", "Oi, {nome}! Posso confirmar a entrega? Tem alguém no local para receber?"],
  MENSAGENS[3],
];

/* Ligar ou desligar a empresa de obra. Ela usa as mesmas regras da conta de
   outro ramo (nada de imóvel, corretor nem "imobiliária" na tela), já montada:
   o assistente não abre sozinho para montar a conta. Desligar volta às
   palavras de imobiliária; o funil e as mensagens criados ficam. */
export function definirObra(orgId, ligada, user) {
  db.prepare("UPDATE orgs SET obra = ? WHERE id = ?").run(ligada ? 1 : null, orgId);
  if (!ligada) { db.prepare("UPDATE orgs SET negocio = NULL, negocio_montado_em = NULL WHERE id = ? AND negocio = ?").run(orgId, RAMO_OBRA); return; }
  if (negocioDa(orgId)) return;
  // As mensagens de imóvel nascem sozinhas quando a conversa abre; as que ninguém editou saem.
  for (const m of MENSAGENS_IMOBILIARIA) db.prepare("DELETE FROM mensagens_rapidas WHERE org_id = ? AND corpo = ? AND midia_url IS NULL").run(orgId, m.corpo);
  aplicarKitNegocio(orgId, RAMO_OBRA, user, MENSAGENS_OBRA);
  marcarMontado(orgId);
}

/* Liga o modo e aplica o pacote base. `user` é quem pediu (o dono no cadastro). */
export function aplicarKitNegocio(orgId, ramo, user, mensagens = MENSAGENS) {
  const feito = { funis: 0, mensagens: 0, avisos: [] };
  const r = ramoDe(ramo);
  if (!r) return { erro: "Diga qual é o ramo do negócio." };
  db.prepare("UPDATE orgs SET negocio = ? WHERE id = ?").run(r, orgId);
  const agora = Date.now();

  const semLeads = !db.prepare("SELECT 1 FROM leads WHERE org_id = ? LIMIT 1").get(orgId);
  const existentes = db.prepare("SELECT id, name FROM pipelines WHERE org_id = ?").all(orgId);
  if (!existentes.some(p => chave(p.name) === chave(FUNIL.nome))) {
    const c = criarPipeline(orgId, { name: FUNIL.nome, description: FUNIL.descricao, type: "custom", is_default: semLeads });
    if (c.erro) feito.avisos.push(c.erro);
    else {
      FUNIL.etapas.forEach((e, i) => {
        const id = inserirEtapa(orgId, c.pipeline.id, e, i);
        if (e.marco) db.prepare("UPDATE pipeline_stages SET marco = ? WHERE id = ?").run(e.marco, id);
      });
      feito.funis++;
    }
  }
  // Conta nova: o funil imobiliário, sem lead nenhum, sai de cena.
  if (semLeads)
    for (const p of db.prepare("SELECT id, name FROM pipelines WHERE org_id = ? AND is_active = 1").all(orgId))
      if (chave(p.name) !== chave(FUNIL.nome))
        db.prepare("UPDATE pipelines SET is_active = 0, is_default = 0, updated_at = ? WHERE id = ?").run(agora, p.id);

  // Mensagens prontas genéricas (com elas, as de imobiliária não são semeadas).
  const tem = new Set(db.prepare("SELECT titulo FROM mensagens_rapidas WHERE org_id = ?").all(orgId).map(x => chave(x.titulo)));
  let ordem = db.prepare("SELECT COALESCE(MAX(ordem), -1) m FROM mensagens_rapidas WHERE org_id = ?").get(orgId).m;
  for (const [titulo, corpo] of mensagens) {
    if (tem.has(chave(titulo))) continue;
    db.prepare("INSERT INTO mensagens_rapidas (id,org_id,titulo,corpo,ordem,ativo,criado_por,created_at) VALUES (?,?,?,?,?,1,?,?)")
      .run(randomUUID(), orgId, titulo, corpo, ++ordem, user?.id || null, agora);
    feito.mensagens++;
  }
  return feito;
}

export function marcarMontado(orgId) {
  db.prepare("UPDATE orgs SET negocio_montado_em = ? WHERE id = ? AND negocio IS NOT NULL").run(Date.now(), orgId);
}
