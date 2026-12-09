/* ===== O WHATSAPP PESSOAL DE QUEM PERDEU O LEAD (05/11/2026) =====

   Pedido do Fernando, decisão do Ali (opção b): quando um lead troca de dono
   — repasse na mão, prazo vencido, tempo da catraca, lote, saída da equipe —,
   o WhatsApp pessoal do dono ANTIGO deixa de fazer parte daquele lead.

   Antes, duas coisas aconteciam sem ninguém ver:
   1. a conversa continuava na linha pessoal do antigo dono, e o que o novo
      dono escrevia SAÍA PELO CELULAR DELE, sem assinatura;
   2. tudo que o antigo dono conversasse com o cliente pelo celular depois
      do repasse continuava entrando na conversa do lead.

   Agora, no repasse (`soltarLinhaDoAntigo`, chamado por `trocarResponsavel`):
   a conversa volta para o número da imobiliária, e a linha pessoal do antigo
   dono fica marcada como SOLTA deste lead. Daí em diante (`linhaSoltaDoLead`,
   chamado no começo do caminho da mensagem que chega), o que passar por ela
   com este cliente NÃO é gravado — nem o que ele digitar, nem o que o cliente
   responder a ele. Quando é o CLIENTE escrevendo, quem está com o lead recebe
   um aviso no celular, SEM o texto: a conversa do antigo dono continua dele,
   e o novo dono sabe que precisa chamar o cliente pelo número da imobiliária.

   O histórico que já estava gravado fica. Se o lead voltar para o antigo
   dono, a marca sai e a linha dele volta a valer. */

import db from "../db.js";

db.exec(`CREATE TABLE IF NOT EXISTS leads_linhas_soltas (
  lead_id TEXT NOT NULL, canal_id TEXT NOT NULL, org_id TEXT NOT NULL,
  user_id TEXT, desde INTEGER NOT NULL, aviso_em INTEGER,
  PRIMARY KEY (lead_id, canal_id))`);

// Um aviso por lead a cada 30 minutos: o cliente que manda cinco mensagens
// seguidas no número antigo não pode tocar o celular cinco vezes.
const INTERVALO_AVISO = 30 * 60 * 1000;

const linhaPessoal = (orgId, userId) => userId
  ? db.prepare("SELECT id, nome FROM canais WHERE org_id = ? AND user_id = ? AND tipo = 'corretor' LIMIT 1").get(orgId, userId) || null
  : null;

/* Chamada dentro da troca de dono. Nunca lança: falha aqui não pode impedir
   um repasse. Devolve true quando a conversa saiu da linha pessoal. */
export function soltarLinhaDoAntigo(lead, novoUserId) {
  try {
    // Voltou para quem já foi dono: a linha dele volta a valer neste lead.
    const doNovo = linhaPessoal(lead.org_id, novoUserId);
    if (doNovo) db.prepare("DELETE FROM leads_linhas_soltas WHERE lead_id = ? AND canal_id = ?").run(lead.id, doNovo.id);

    const doAntigo = linhaPessoal(lead.org_id, lead.assigned_to);
    if (!doAntigo || lead.assigned_to === novoUserId) return false;
    db.prepare(`INSERT OR IGNORE INTO leads_linhas_soltas (lead_id, canal_id, org_id, user_id, desde)
      VALUES (?,?,?,?,?)`).run(lead.id, doAntigo.id, lead.org_id, lead.assigned_to, Date.now());
    if (lead.canal_id === doAntigo.id) {
      db.prepare("UPDATE leads SET canal_id = NULL WHERE id = ?").run(lead.id);
      return true;
    }
    return false;
  } catch (e) {
    console.error("[linha-solta] não consegui soltar a linha do antigo dono:", e.message);
    return false;
  }
}

/* A mensagem chegou por uma linha pessoal que já foi solta deste lead?
   Devolve a marca (com o nome da linha) ou null. Quem está HOJE com o lead
   sendo o dono da linha conta como não solta — é o caso de o lead ter
   voltado para ele por um caminho que não passou pela troca. */
export function linhaSoltaDoLead(lead, canal) {
  if (!lead || !canal || canal.tipo !== "corretor") return null;
  if (canal.user_id && lead.assigned_to === canal.user_id) return null;
  const marca = db.prepare("SELECT * FROM leads_linhas_soltas WHERE lead_id = ? AND canal_id = ?").get(lead.id, canal.id);
  if (marca) return marca;
  /* SEM A MARCA, MAS COM OUTRO DONO (06/12/2026, Chiabai). O lead pode ter
     trocado de dono por um caminho que não passou pela troca — e aí a marca
     nunca nasceu, a mensagem do antigo dono entrava e a conversa voltava para
     o celular dele. A regra passa a ser o FATO, não a marca: lead que está com
     uma pessoa não conversa pelo WhatsApp pessoal de outra. Exceção: a linha
     escolhida como entrada de uma catraca (ali o lead é de quem a catraca
     sorteou, de propósito). Lead na fila continua como era. */
  if (!lead.assigned_to || !canal.user_id || linhaDeCatraca(lead.org_id, canal.id)) return null;
  return marcarSolta(lead.id, canal.id, lead.org_id, canal.user_id) ;
}

const linhaDeCatraca = (orgId, canalId) => !!db.prepare(`SELECT 1 FROM catraca_canais x JOIN catracas k ON k.id = x.catraca_id
  WHERE x.org_id = ? AND x.canal = 'linha' AND x.ref = ? AND k.ativa = 1 LIMIT 1`).get(orgId, String(canalId));

function marcarSolta(leadId, canalId, orgId, userId) {
  try {
    db.prepare(`INSERT OR IGNORE INTO leads_linhas_soltas (lead_id, canal_id, org_id, user_id, desde)
      VALUES (?,?,?,?,?)`).run(leadId, canalId, orgId, userId, Date.now());
    db.prepare("UPDATE leads SET canal_id = NULL WHERE id = ? AND canal_id = ?").run(leadId, canalId);
    return db.prepare("SELECT * FROM leads_linhas_soltas WHERE lead_id = ? AND canal_id = ?").get(leadId, canalId);
  } catch (e) {
    console.error("[linha-solta] não consegui marcar a linha:", e.message);
    return null;
  }
}

/* Marca a hora do aviso e diz se ele deve sair agora.

   SÓ AVISA QUANDO O DONO DA LINHA JÁ FOI DONO DO LEAD (09/12/2026, Chiabai).
   O aviso existe para o cliente que procura o ANTIGO corretor pelo número
   dele. Desde 06/12 a linha de qualquer pessoa que não é a dona fica solta —
   inclusive a do gerente que conversa com o cliente pelo celular dele sem
   nunca ter tido o lead. Nesse caso o cliente está falando com quem ele quer,
   e avisar a corretora dona do lead a cada resposta era um alarme sobre uma
   conversa que não é dela. A mensagem continua sem entrar no lead. */
export function podeAvisarLinhaSolta(marca, agora = Date.now()) {
  if (marca.user_id && !db.prepare(`SELECT 1 FROM lead_transfers WHERE lead_id = ? AND (from_user_id = ? OR to_user_id = ?) LIMIT 1`)
    .get(marca.lead_id, marca.user_id, marca.user_id)) return false;
  if (marca.aviso_em && agora - marca.aviso_em < INTERVALO_AVISO) return false;
  db.prepare("UPDATE leads_linhas_soltas SET aviso_em = ? WHERE lead_id = ? AND canal_id = ?").run(agora, marca.lead_id, marca.canal_id);
  return true;
}

/* OS LEADS PRESOS NA LINHA PESSOAL DE OUTRA PESSOA. Roda a CADA start
   (era uma vez só, em 05/11/2026; em 06/12/2026 a Chiabai mostrou leads que
   ficaram presos depois dela, por trocas de dono que não passaram pela regra):
   lead que está com uma pessoa e com a conversa na linha pessoal de OUTRA
   volta para o número da imobiliária, e aquela linha fica solta dele. A
   consulta só acha o que está errado — rodar de novo não mexe em nada certo.
   Lead na fila e linha de entrada de catraca não são tocados. */
try {
  const presos = db.prepare(`SELECT l.id, l.org_id, c.id AS canal_id, c.user_id FROM leads l
    JOIN canais c ON c.id = l.canal_id
    WHERE c.tipo = 'corretor' AND l.assigned_to IS NOT NULL AND c.user_id IS NOT NULL AND c.user_id <> l.assigned_to`).all()
    .filter(p => !linhaDeCatraca(p.org_id, p.canal_id));
  if (presos.length) {
    db.transaction(() => { for (const p of presos) marcarSolta(p.id, p.canal_id, p.org_id, p.user_id); })();
    console.log(`[linha-solta] ${presos.length} lead(s) presos na linha pessoal de outra pessoa voltaram para o número da imobiliária`);
  }
} catch (e) {
  console.error("[linha-solta] ajuste dos leads presos falhou (tenta de novo no próximo start):", e.message);
}
